import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import type net from 'node:net';
import type { IBinaryWsTransport } from '@hermes-flux/core';

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeClientFrame(opcode: number, payload: Uint8Array): Buffer {
  const len = payload.length;
  let headerLen = 2;
  if (len >= 126 && len < 65536) {
    headerLen = 4;
  } else if (len >= 65536) {
    headerLen = 10;
  }

  const mask = crypto.randomBytes(4);
  const frame = Buffer.allocUnsafe(headerLen + 4 + len);
  frame[0] = 0x80 | (opcode & 0x0f);
  if (len < 126) {
    frame[1] = 0x80 | len;
  } else if (len < 65536) {
    frame[1] = 0x80 | 126;
    frame.writeUInt16BE(len, 2);
  } else {
    frame[1] = 0x80 | 127;
    frame.writeBigUInt64BE(BigInt(len), 2);
  }

  mask.copy(frame, headerLen);
  const dataOff = headerLen + 4;
  for (let i = 0; i < len; i += 1) {
    frame[dataOff + i] = payload[i] ^ mask[i & 3];
  }
  return frame;
}

function encodeClosePayload(code: number, reason: string): Buffer {
  const reasonBuf = Buffer.from(reason, 'utf8');
  const buf = Buffer.allocUnsafe(2 + reasonBuf.length);
  buf.writeUInt16BE(code, 0);
  reasonBuf.copy(buf, 2);
  return buf;
}

/**
 * 纯 Node RFC 6455 二进制 WebSocket 客户端传输实现。
 * 用于 Electron 主进程（Node 20.18 无全局 `WebSocket`），零第三方依赖。
 */
export function createNodeBinaryWsTransport(rawUrl: string): IBinaryWsTransport {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    throw new Error(`Unsupported WebSocket URL scheme: ${parsed.protocol}`);
  }

  const isTls = parsed.protocol === 'wss:';
  const port = parsed.port ? Number(parsed.port) : isTls ? 443 : 80;
  const key = crypto.randomBytes(16).toString('base64');
  const expectedAccept = crypto
    .createHash('sha1')
    .update(`${key}${WS_MAGIC_GUID}`)
    .digest('base64');

  const openHandlers = new Set<() => void>();
  const msgHandlers = new Set<(data: Uint8Array) => void>();
  const closeHandlers = new Set<(code: number, reason: string) => void>();
  const errorHandlers = new Set<(err: Error) => void>();

  let socket: net.Socket | null = null;
  let opened = false;
  let closed = false;
  let closeSent = false;
  let recvBuf: Buffer = Buffer.alloc(0);
  let fragOpcode = 0;
  let fragChunks: Buffer[] = [];
  const pendingFrames: Buffer[] = [];

  const emitError = (err: Error): void => {
    for (const fn of errorHandlers) fn(err);
  };

  const emitClose = (code: number, reason: string): void => {
    if (closed) return;
    closed = true;
    for (const fn of closeHandlers) fn(code, reason);
  };

  const writeFrame = (frame: Buffer): void => {
    if (closed) return;
    if (!opened || !socket || socket.destroyed) {
      pendingFrames.push(frame);
      return;
    }
    socket.write(frame);
  };

  const handleDataFrame = (opcode: number, payload: Buffer): void => {
    if (opcode === 0x09) {
      writeFrame(encodeClientFrame(0x0a, payload));
      return;
    }
    if (opcode === 0x0a) {
      return;
    }
    if (opcode === 0x08) {
      let code = 1005;
      let reason = '';
      if (payload.length >= 2) {
        code = payload.readUInt16BE(0);
        reason = payload.subarray(2).toString('utf8');
      }
      if (!closeSent && socket && !socket.destroyed) {
        closeSent = true;
        socket.write(encodeClientFrame(0x08, encodeClosePayload(code, reason)));
        socket.end();
      }
      emitClose(code, reason);
      return;
    }
    if (opcode === 0x02 || opcode === 0x01) {
      const out = new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
      for (const fn of msgHandlers) fn(new Uint8Array(out));
    }
  };

  const drainFrames = (): void => {
    while (recvBuf.length >= 2 && !closed) {
      const b0 = recvBuf[0];
      const b1 = recvBuf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;

      if (len === 126) {
        if (recvBuf.length < 4) break;
        len = recvBuf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (recvBuf.length < 10) break;
        len = Number(recvBuf.readBigUInt64BE(2));
        off = 10;
      }

      const maskBytes = masked ? 4 : 0;
      if (recvBuf.length < off + maskBytes + len) break;

      let payload: Buffer = Buffer.from(
        recvBuf.subarray(off + maskBytes, off + maskBytes + len),
      );
      if (masked) {
        const mask = recvBuf.subarray(off, off + 4);
        for (let i = 0; i < payload.length; i += 1) {
          payload[i] ^= mask[i & 3];
        }
      }
      recvBuf = Buffer.from(recvBuf.subarray(off + maskBytes + len));

      // Control frames (0x8..0xF) may be interleaved inside fragmented messages
      if ((opcode & 0x08) !== 0) {
        handleDataFrame(opcode, payload);
        continue;
      }

      if (opcode !== 0x00) {
        if (fin) {
          handleDataFrame(opcode, payload);
        } else {
          fragOpcode = opcode;
          fragChunks = [payload];
        }
      } else if (fragChunks.length > 0) {
        fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(fragChunks);
          const op = fragOpcode;
          fragOpcode = 0;
          fragChunks = [];
          handleDataFrame(op, full);
        }
      }
    }
  };

  const reqFn = isTls ? https.request : http.request;
  const req = reqFn({
    hostname: parsed.hostname,
    port,
    path: `${parsed.pathname || '/'}${parsed.search}`,
    method: 'GET',
    headers: {
      Host: parsed.host,
      Upgrade: 'websocket',
      Connection: 'Upgrade',
      'Sec-WebSocket-Key': key,
      'Sec-WebSocket-Version': '13',
    },
  });

  req.on('upgrade', (res, sock, head) => {
    const accept = String(res.headers['sec-websocket-accept'] || '');
    if (accept !== expectedAccept) {
      sock.destroy();
      emitError(new Error('Invalid Sec-WebSocket-Accept header'));
      emitClose(1002, 'Invalid Sec-WebSocket-Accept');
      return;
    }

    socket = sock;
    opened = true;
    while (pendingFrames.length > 0) {
      const f = pendingFrames.shift();
      if (f && !sock.destroyed) sock.write(f);
    }
    for (const fn of openHandlers) fn();

    if (head.length > 0) {
      recvBuf = Buffer.concat([recvBuf, head]);
      drainFrames();
    }

    sock.on('data', (chunk: Buffer) => {
      recvBuf = Buffer.concat([recvBuf, chunk]);
      drainFrames();
    });
    sock.on('error', (err) => {
      emitError(err);
    });
    sock.on('close', () => {
      emitClose(1006, '');
    });
  });

  req.on('response', (res) => {
    const code = res.statusCode ?? 0;
    res.resume();
    emitError(new Error(`WebSocket upgrade failed: HTTP ${code}`));
    emitClose(1006, `HTTP ${code}`);
  });

  req.on('error', (err) => {
    emitError(err);
    emitClose(1006, err.message);
  });

  req.end();

  return {
    sendBinary(data: Uint8Array): void {
      writeFrame(encodeClientFrame(0x02, data));
    },
    close(code = 1000, reason = ''): void {
      if (closed) return;
      if (opened && socket && !socket.destroyed && !closeSent) {
        closeSent = true;
        try {
          socket.write(encodeClientFrame(0x08, encodeClosePayload(code, reason)));
          socket.end();
        // gate-degrade: 关闭过程中底层 socket 可能已半开/销毁，忽略写入异常并确保清理闭环
        } catch {
          socket.destroy();
        }
      } else {
        try {
          req.destroy();
        // gate-degrade: 握手未完成时销毁请求以释放句柄
        } catch {
          // ignore destroy error
        }
      }
      emitClose(code, reason);
    },
    onOpen(handler: () => void): () => void {
      openHandlers.add(handler);
      return () => openHandlers.delete(handler);
    },
    onBinaryMessage(handler: (data: Uint8Array) => void): () => void {
      msgHandlers.add(handler);
      return () => msgHandlers.delete(handler);
    },
    onClose(handler: (code: number, reason: string) => void): () => void {
      closeHandlers.add(handler);
      return () => closeHandlers.delete(handler);
    },
    onError(handler: (err: Error) => void): () => void {
      errorHandlers.add(handler);
      return () => errorHandlers.delete(handler);
    },
  };
}
