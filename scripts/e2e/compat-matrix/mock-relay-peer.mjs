/**
 * In-process loopback binary POP + Noise IK + Yamux + Substream peer server for offline CI tests.
 * Validates real RelayTunnelClient 3-arg fetch(path, query, init), Cookie stripping, WS gateway.ready,
 * reconnect resume with fresh single-use POP tickets, and WsOpenAck 403 rejection.
 * (scripts/e2e/compat-matrix/mock-relay-peer.mjs)
 */

import crypto from 'node:crypto';
import http from 'node:http';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeWsBinaryFrame(payload) {
  const buf = Buffer.from(payload);
  const len = buf.length;
  let header;
  if (len < 126) header = Buffer.from([0x82, len]);
  else if (len < 65536) { header = Buffer.alloc(4); header[0] = 0x82; header[1] = 126; header.writeUInt16BE(len, 2); }
  else { header = Buffer.alloc(10); header[0] = 0x82; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2); }
  return Buffer.concat([header, buf]);
}

function decodeWsFrames(chunk, state) {
  state.buf = Buffer.concat([state.buf, chunk]);
  const out = [];
  while (state.buf.length >= 2) {
    const opcode = state.buf[0] & 0x0f;
    const masked = (state.buf[1] & 0x80) !== 0;
    let payloadLen = state.buf[1] & 0x7f;
    let offset = 2;
    if (payloadLen === 126) { if (state.buf.length < 4) break; payloadLen = state.buf.readUInt16BE(2); offset = 4; }
    else if (payloadLen === 127) { if (state.buf.length < 10) break; payloadLen = Number(state.buf.readBigUInt64BE(2)); offset = 10; }
    const frameEnd = offset + (masked ? 4 : 0) + payloadLen;
    if (state.buf.length < frameEnd) break;
    const mask = masked ? state.buf.subarray(offset, offset + 4) : null;
    const raw = Buffer.from(state.buf.subarray(offset + (masked ? 4 : 0), frameEnd));
    if (mask) for (let i = 0; i < raw.length; i += 1) raw[i] ^= mask[i & 3];
    state.buf = state.buf.subarray(frameEnd);
    if (opcode === 0x08) out.push({ type: 'close' });
    else if (opcode === 0x02) out.push({ type: 'binary', data: new Uint8Array(raw) });
  }
  return out;
}

const toAb = (u8) => Uint8Array.from(u8).buffer;
const sha256 = async (d) => new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', toAb(d)));

async function hkdf2(ck, ikm) {
  const subtle = globalThis.crypto.subtle;
  const prk = new Uint8Array(await subtle.sign('HMAC', await subtle.importKey('raw', toAb(ck), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), toAb(ikm)));
  const okmKey = await subtle.importKey('raw', toAb(prk), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const t1 = new Uint8Array(await subtle.sign('HMAC', okmKey, toAb(Uint8Array.of(1))));
  const t2In = new Uint8Array(t1.length + 1);
  t2In.set(t1);
  t2In[t1.length] = 2;
  return [t1, new Uint8Array(await subtle.sign('HMAC', okmKey, toAb(t2In)))];
}

async function aesGcm(op, key, nonce, ad, data) {
  const subtle = globalThis.crypto.subtle;
  const k = await subtle.importKey('raw', toAb(key), { name: 'AES-GCM' }, false, [op]);
  return new Uint8Array(await subtle[op]({ name: 'AES-GCM', iv: toAb(nonce), additionalData: toAb(ad), tagLength: 128 }, k, toAb(data)));
}

async function completeNoiseResponder(core, { instanceId, clientPubKey, gwKp, msg1 }) {
  const re = msg1.subarray(0, 32);
  const encS = msg1.subarray(32, 80);
  const encP1 = msg1.subarray(80, 96);
  const prologue = core.encodeCanonicalPrologue({ version: '1', instanceId, clientPubKey, gwPubKey: gwKp.publicKeyRaw, tunnelKind: 'client_admin' });
  const h0 = new Uint8Array(32);
  h0.set(core.NOISE_PROTOCOL_NAME);
  let ck = Uint8Array.from(h0);
  let h = await sha256(Uint8Array.from([...h0, ...prologue]));
  h = await sha256(Uint8Array.from([...h, ...gwKp.publicKeyRaw]));
  h = await sha256(Uint8Array.from([...h, ...re]));
  let k;
  [ck, k] = await hkdf2(ck, await core.x25519DhRaw(gwKp.privateKeyRaw, re));
  const sI = await aesGcm('decrypt', k, core.encodeNoiseNonce(0n), h, encS);
  h = await sha256(Uint8Array.from([...h, ...encS]));
  [ck, k] = await hkdf2(ck, await core.x25519DhRaw(gwKp.privateKeyRaw, sI));
  await aesGcm('decrypt', k, core.encodeNoiseNonce(0n), h, encP1);
  h = await sha256(Uint8Array.from([...h, ...encP1]));
  const eR = await core.generateX25519KeyPairRaw();
  h = await sha256(Uint8Array.from([...h, ...eR.publicKeyRaw]));
  [ck, k] = await hkdf2(ck, await core.x25519DhRaw(eR.privateKeyRaw, re));
  [ck, k] = await hkdf2(ck, await core.x25519DhRaw(eR.privateKeyRaw, sI));
  const encP2 = await aesGcm('encrypt', k, core.encodeNoiseNonce(0n), h, new Uint8Array(0));
  const [cI2R, cR2I] = await hkdf2(ck, new Uint8Array(0));
  const msg2 = new Uint8Array(48);
  msg2.set(eR.publicKeyRaw, 0);
  msg2.set(encP2, 32);
  return { msg2, recv: new core.NoiseCipherState(cI2R), send: new core.NoiseCipherState(cR2I) };
}

/**
 * Start a real loopback WebSocket POP + sidecar binary peer forwarding to an upstream loopback gateway.
 * Enforces single-use POP tickets, valid leading-slash path (matching guard.rs:127-131), Set-Cookie
 * jar interception, WS /api/ws bridging, and 403 WsOpenAck rejection on forbidden WS paths.
 */
export async function startMockRelayBinaryPeer({ core, upstreamUrl, instanceId = 'inst_mock_relay', clientKp, gwKp, duplicateMintedTicket = false }) {
  const activeTickets = new Set();
  const redeemedTickets = new Set();
  let fixedTicketHex = '';
  const recordedHttpRequests = [];
  const recordedWsOpens = [];
  const observedRejectedAcks = [];
  let cookieJarHeader = '';
  let tunnelConnections = 0;
  const activeSockets = new Set();

  const sendSubstream = async (socket, respSend, streamId, payload, flags = 0) => {
    const lp = core.encodeLengthPrefixedSubstream({ payload });
    const ct = await respSend.encrypt(core.encodeYamuxFrame({ frameType: core.YAMUX_TYPE_DATA, flags, streamId, length: 0, data: lp }));
    const tf = core.encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'noiseData', value: { ciphertext: ct } } });
    if (!socket.destroyed) socket.write(encodeWsBinaryFrame(tf));
  };

  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/mint-pop-ticket') {
      const hex = duplicateMintedTicket && fixedTicketHex ? fixedTicketHex : crypto.randomBytes(16).toString('hex');
      fixedTicketHex = hex;
      activeTickets.add(hex);
      const body = JSON.stringify({ popTicketHex: hex });
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) });
      return res.end(body);
    }
    res.writeHead(404);
    res.end();
  });

  server.on('upgrade', (req, socket) => {
    const accept = crypto.createHash('sha1').update(`${req.headers['sec-websocket-key'] || ''}${WS_GUID}`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    activeSockets.add(socket);
    tunnelConnections += 1;

    const wsState = { buf: Buffer.alloc(0) };
    const yamuxParser = new core.YamuxParser();
    const substreams = new Map();
    const httpStreams = new Map();
    const upstreamWsByStream = new Map();
    let respSend = null;
    let respRecv = null;
    let queue = Promise.resolve();

    socket.on('close', () => {
      activeSockets.delete(socket);
      for (const uws of upstreamWsByStream.values()) {
        if (uws.readyState < 2) uws.close();
      }
      upstreamWsByStream.clear();
    });

    const handleHttpComplete = async (streamId, st) => {
      const bodyText = Buffer.concat(st.chunks).toString('utf8');
      recordedHttpRequests.push({ method: st.head.method, path: st.head.path, query: st.head.query, bodyText });
      if (!st.head.path.startsWith('/') || st.head.path.startsWith('//') || st.head.path.includes('..')) {
        await sendSubstream(socket, respSend, streamId, { kind: 'httpResHead', value: { status: 403, headers: [{ name: 'content-type', value: 'text/plain' }] } });
        await sendSubstream(socket, respSend, streamId, { kind: 'httpBodyChunk', value: { data: new TextEncoder().encode('forbidden path'), eof: true } }, core.YAMUX_FLAG_FIN);
        return;
      }
      const reqHeaders = { origin: upstreamUrl };
      for (const h of st.head.headers || []) {
        if (h.name.toLowerCase() !== 'cookie') reqHeaders[h.name] = h.value;
      }
      if (cookieJarHeader) reqHeaders.cookie = cookieJarHeader;
      const targetUrl = `${upstreamUrl}${st.head.path}${st.head.query ? `?${st.head.query}` : ''}`;
      const upRes = await fetch(targetUrl, {
        method: st.head.method,
        headers: reqHeaders,
        ...(st.head.hasBody ? { body: Buffer.concat(st.chunks) } : {}),
      });
      const setCookies = typeof upRes.headers.getSetCookie === 'function' ? upRes.headers.getSetCookie() : [];
      if (setCookies.length > 0) cookieJarHeader = setCookies.map((sc) => sc.split(';')[0].trim()).filter(Boolean).join('; ');
      const respHeaders = [];
      upRes.headers.forEach((value, name) => {
        if (name.toLowerCase() !== 'set-cookie') respHeaders.push({ name, value });
      });
      const respBuf = new Uint8Array(await upRes.arrayBuffer());
      await sendSubstream(socket, respSend, streamId, { kind: 'httpResHead', value: { status: upRes.status, headers: respHeaders } });
      await sendSubstream(socket, respSend, streamId, { kind: 'httpBodyChunk', value: { data: respBuf, eof: true } }, core.YAMUX_FLAG_FIN);
    };

    socket.on('data', (chunk) => {
      for (const f of decodeWsFrames(chunk, wsState)) {
        if (f.type === 'close') { socket.end(); return; }
        queue = queue.then(async () => {
          const tf = core.decodeTunnelFrame(f.data);
          if (tf.body?.kind === 'authHello') {
            const ticketHex = Buffer.from(tf.body.value.popTicket ?? []).toString('hex');
            const ok = activeTickets.has(ticketHex) && !redeemedTickets.has(ticketHex);
            if (ok) { activeTickets.delete(ticketHex); redeemedTickets.add(ticketHex); }
            const ack = core.encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'authAck', value: { ok, popId: 'mock-pop', errorCode: ok ? '' : 'INVALID_TICKET' } } });
            socket.write(encodeWsBinaryFrame(ack));
          } else if (tf.body?.kind === 'connectReq') {
            const ack = core.encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'connectAck', value: { ok: true, errorCode: '' } } });
            socket.write(encodeWsBinaryFrame(ack));
          } else if (tf.body?.kind === 'noiseData' && !respSend) {
            const hs = await completeNoiseResponder(core, { instanceId, clientPubKey: clientKp.publicKeyRaw, gwKp, msg1: tf.body.value.ciphertext });
            respSend = hs.send;
            respRecv = hs.recv;
            const m2 = core.encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'noiseData', value: { ciphertext: hs.msg2 } } });
            socket.write(encodeWsBinaryFrame(m2));
          } else if (tf.body?.kind === 'noiseData' && respRecv) {
            const pt = await respRecv.decrypt(tf.body.value.ciphertext);
            for (const yf of yamuxParser.push(pt)) {
              if (yf.frameType !== core.YAMUX_TYPE_DATA) continue;
              let acc = substreams.get(yf.streamId);
              if (!acc) { acc = new core.SubstreamFrameAccumulator(); substreams.set(yf.streamId, acc); }
              for (const sf of acc.push(yf.data)) {
                if (sf.payload?.kind === 'httpReqHead') {
                  const st = { head: sf.payload.value, chunks: [] };
                  httpStreams.set(yf.streamId, st);
                  if (!st.head.hasBody) { httpStreams.delete(yf.streamId); await handleHttpComplete(yf.streamId, st); }
                } else if (sf.payload?.kind === 'httpBodyChunk') {
                  const st = httpStreams.get(yf.streamId);
                  if (st) {
                    if (sf.payload.value.data?.length) st.chunks.push(Buffer.from(sf.payload.value.data));
                    if (sf.payload.value.eof) { httpStreams.delete(yf.streamId); await handleHttpComplete(yf.streamId, st); }
                  }
                } else if (sf.payload?.kind === 'wsOpen') {
                  const { path: wsPath, query: wsQuery } = sf.payload.value;
                  recordedWsOpens.push({ path: wsPath, query: wsQuery });
                  if (wsPath !== '/api/ws') {
                    const ackPayload = { kind: 'wsOpenAck', value: { ok: false, status: 403, errorMessage: 'forbidden ws path' } };
                    const decoded = core.decodeSubstreamFrame(core.encodeLengthPrefixedSubstream({ payload: ackPayload }).subarray(4));
                    observedRejectedAcks.push(decoded.payload?.kind === 'wsOpenAck' ? decoded.payload.value.status : 0);
                    await sendSubstream(socket, respSend, yf.streamId, ackPayload, core.YAMUX_FLAG_FIN);
                    continue;
                  }
                  const uws = new WebSocket(`${upstreamUrl.replace(/^http/, 'ws')}${wsPath}${wsQuery ? `?${wsQuery}` : ''}`);
                  upstreamWsByStream.set(yf.streamId, uws);
                  uws.addEventListener('open', () => {
                    queue = queue.then(() => sendSubstream(socket, respSend, yf.streamId, { kind: 'wsOpenAck', value: { ok: true, status: 101, errorMessage: '' } }));
                  });
                  uws.addEventListener('message', (ev) => {
                    const bytes = new TextEncoder().encode(String(ev.data));
                    queue = queue.then(() => sendSubstream(socket, respSend, yf.streamId, { kind: 'wsFrame', value: { isBinary: false, data: bytes } }));
                  });
                  uws.addEventListener('close', () => {
                    upstreamWsByStream.delete(yf.streamId);
                    queue = queue.then(() => sendSubstream(socket, respSend, yf.streamId, { kind: 'wsClose', value: { code: 1000, reason: '' } }, core.YAMUX_FLAG_FIN));
                  });
                } else if (sf.payload?.kind === 'wsFrame') {
                  const uws = upstreamWsByStream.get(yf.streamId);
                  if (uws && uws.readyState === 1) uws.send(new TextDecoder().decode(sf.payload.value.data));
                } else if (sf.payload?.kind === 'wsClose') {
                  const uws = upstreamWsByStream.get(yf.streamId);
                  if (uws && uws.readyState < 2) uws.close();
                }
              }
            }
          }
        });
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    popWsUrl: `ws://127.0.0.1:${port}/relay`,
    ticketMintUrl: `http://127.0.0.1:${port}/mint-pop-ticket`,
    getStats: () => ({
      tunnelConnections,
      redeemedTicketCount: redeemedTickets.size,
      recordedHttpRequests: [...recordedHttpRequests],
      recordedWsOpens: [...recordedWsOpens],
      observedRejectedAcks: [...observedRejectedAcks],
    }),
    close: async () => {
      for (const s of activeSockets) s.destroy();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
