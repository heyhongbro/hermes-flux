import net from 'node:net';
import { performance } from 'node:perf_hooks';
import zlib from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function crc32Table() {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
}

const CRC32_TABLE = crc32Table();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, crcInput, crcBuf]);
}

/**
 * Generates a valid decodable 1x1 RGBA PNG padded via a valid PNG tEXt chunk to at least `targetBytes`.
 */
export function createValidDeliverablePng(targetBytes = 524_288) {
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(1, 0); // width = 1
  ihdr.writeUInt32BE(1, 4); // height = 1
  ihdr[8] = 8; // bit depth = 8
  ihdr[9] = 6; // color type = RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  // Scanline filter=0 + RGBA (0x22, 0x88, 0xee, 0xff)
  const rawScanline = Buffer.from([0x00, 0x22, 0x88, 0xee, 0xff]);
  const idatData = zlib.deflateSync(rawScanline);
  const ihdrChunk = makePngChunk('IHDR', ihdr);
  const idatChunk = makePngChunk('IDAT', idatData);
  const iendChunk = makePngChunk('IEND', Buffer.alloc(0));

  const baseLen = PNG_SIGNATURE.length + ihdrChunk.length + idatChunk.length + iendChunk.length;
  const padBytesNeeded = Math.max(0, targetBytes - baseLen - 12);
  if (padBytesNeeded === 0) {
    return Buffer.concat([PNG_SIGNATURE, ihdrChunk, idatChunk, iendChunk]);
  }
  const key = Buffer.from('HermesPad\0', 'ascii');
  const padValLen = Math.max(0, padBytesNeeded - key.length);
  const textPayload = Buffer.concat([key, Buffer.alloc(padValLen, 0x41)]);
  const textChunk = makePngChunk('tEXt', textPayload);
  return Buffer.concat([PNG_SIGNATURE, ihdrChunk, textChunk, idatChunk, iendChunk]);
}

/**
 * Bidirectional TCP WAN shaper with BDP-aware backpressure so high-RTT links stay accurate without collapsing.
 */
export async function createWanShaperProxy(
  targetPort,
  { mbps = 4, rttMs = 150, host = '127.0.0.1' } = {},
) {
  const bytesPerSec = mbps > 0 ? (mbps * 1_000_000) / 8 : 0;
  const oneWayMs = Math.max(0, rttMs / 2);
  const oneWayBdp =
    bytesPerSec > 0 ? Math.ceil((bytesPerSec * Math.max(oneWayMs, 10)) / 1000) : 0;
  const pauseWatermark = Math.max(65_536, oneWayBdp + 65_536);
  const resumeWatermark = Math.floor(pauseWatermark / 2);
  const sockets = new Set();

  function shapePipe(src, dst) {
    let bufferedBytes = 0;
    let nextSendAtMs = performance.now();
    let srcPaused = false;
    let srcEnded = false;
    let drainTimer = null;
    const queue = [];

    const drain = () => {
      drainTimer = null;
      const now = performance.now();
      while (queue.length > 0 && queue[0].deliverAtMs <= now) {
        const item = queue.shift();
        bufferedBytes = Math.max(0, bufferedBytes - item.chunk.length);
        if (!dst.destroyed) {
          dst.write(item.chunk);
        }
      }
      if (srcPaused && bufferedBytes <= resumeWatermark && !src.destroyed) {
        srcPaused = false;
        src.resume();
      }
      if (queue.length > 0 && drainTimer === null) {
        const waitMs = Math.max(1, Math.ceil(queue[0].deliverAtMs - performance.now()));
        drainTimer = setTimeout(drain, waitMs);
      } else if (queue.length === 0 && srcEnded && !dst.destroyed) {
        dst.end();
      }
    };

    src.on('data', (chunk) => {
      const now = performance.now();
      const serialMs = bytesPerSec > 0 ? (chunk.length * 1000) / bytesPerSec : 0;
      const startAt = Math.max(now, nextSendAtMs);
      nextSendAtMs = startAt + serialMs;
      const deliverAtMs = startAt + oneWayMs;

      queue.push({ chunk, deliverAtMs });
      bufferedBytes += chunk.length;
      if (bufferedBytes >= pauseWatermark && !srcPaused && !src.destroyed) {
        srcPaused = true;
        src.pause();
      }

      if (drainTimer === null) {
        const waitMs = Math.max(0, Math.ceil(queue[0].deliverAtMs - now));
        drainTimer = setTimeout(drain, waitMs);
      }
    });

    src.on('end', () => {
      srcEnded = true;
      if (queue.length === 0 && !dst.destroyed) {
        dst.end();
      }
    });

    const cleanup = () => {
      if (drainTimer !== null) {
        clearTimeout(drainTimer);
        drainTimer = null;
      }
      queue.length = 0;
    };
    src.on('close', (hadError) => {
      if (hadError) cleanup();
    });
    src.on('error', cleanup);
    dst.on('close', cleanup);
    dst.on('error', cleanup);
  }

  const server = net.createServer((clientSock) => {
    const upstreamSock = net.connect({ host, port: targetPort });
    sockets.add(clientSock);
    sockets.add(upstreamSock);
    clientSock.setNoDelay(true);
    upstreamSock.setNoDelay(true);

    const dropBoth = () => {
      // gate-degrade: ignore socket destroy errors during shaper teardown
      try { clientSock.destroy(); } catch {}
      // gate-degrade: ignore socket destroy errors during shaper teardown
      try { upstreamSock.destroy(); } catch {}
    };
    clientSock.on('error', dropBoth);
    upstreamSock.on('error', dropBoth);
    clientSock.on('close', () => sockets.delete(clientSock));
    upstreamSock.on('close', () => sockets.delete(upstreamSock));

    shapePipe(clientSock, upstreamSock);
    shapePipe(upstreamSock, clientSock);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    port,
    close: async () => {
      for (const s of sockets) {
        // gate-degrade: ignore socket destroy errors during shaper close
        try { s.destroy(); } catch {}
      }
      sockets.clear();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve(undefined)));
    },
  };
}
