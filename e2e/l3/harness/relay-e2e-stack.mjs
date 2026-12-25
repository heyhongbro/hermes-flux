import crypto from 'node:crypto';
import http from 'node:http';
import {
  bytesToHex,
  decodeTunnelFrame,
  encodeCanonicalPrologue,
  encodeLengthPrefixedSubstream,
  encodeNoiseNonce,
  encodeTunnelFrame,
  encodeYamuxFrame,
  generateX25519KeyPairRaw,
  NOISE_PROTOCOL_NAME,
  NoiseCipherState,
  SubstreamFrameAccumulator,
  x25519DhRaw,
  YAMUX_FLAG_ACK,
  YAMUX_FLAG_FIN,
  YAMUX_FLAG_SYN,
  YAMUX_TYPE_DATA,
  YAMUX_TYPE_PING,
  YamuxParser,
} from '@hermes-flux/core';
import { createEphemeralGateway } from './ephemeral-gateway-harness.mjs';
import { createWanShaperProxy } from './wan-shaper-proxy.mjs';

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function readJsonReqBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(text ? JSON.parse(text) : {});
      } catch {
        resolve({});
      }
    });
  });
}

function encodeWsBinaryFrame(payload, opcode = 0x2) {
  const buf = Buffer.from(payload);
  const len = buf.length;
  let hdr;
  if (len < 126) {
    hdr = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    hdr = Buffer.from([0x80 | opcode, 126, (len >> 8) & 0xff, len & 0xff]);
  } else {
    hdr = Buffer.alloc(10);
    hdr[0] = 0x80 | opcode;
    hdr[1] = 127;
    hdr.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([hdr, buf]);
}

function parseWsFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const b0 = buffer[offset];
    const b1 = buffer[offset + 1];
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let cursor = offset + 2;
    if (len === 126) {
      if (cursor + 2 > buffer.length) break;
      len = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (len === 127) {
      if (cursor + 8 > buffer.length) break;
      len = Number(buffer.readBigUInt64BE(cursor));
      cursor += 8;
    }
    const maskBytes = masked ? 4 : 0;
    if (cursor + maskBytes + len > buffer.length) break;
    const payload = Buffer.from(buffer.subarray(cursor + maskBytes, cursor + maskBytes + len));
    if (masked) {
      const mask = buffer.subarray(cursor, cursor + 4);
      for (let i = 0; i < len; i += 1) {
        payload[i] ^= mask[i & 3];
      }
    }
    frames.push({ fin, opcode, payload });
    offset = cursor + maskBytes + len;
  }
  return { frames, remaining: buffer.subarray(offset) };
}

async function sha256Bytes(data) {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const out = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
  return new Uint8Array(out);
}

async function hkdf2(ck, ikm) {
  const subtle = globalThis.crypto.subtle;
  const toAb = (u8) => Uint8Array.from(u8).buffer;
  const prkKey = await subtle.importKey('raw', toAb(ck), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const prk = new Uint8Array(await subtle.sign('HMAC', prkKey, toAb(ikm)));
  const okmKey = await subtle.importKey('raw', toAb(prk), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const t1 = new Uint8Array(await subtle.sign('HMAC', okmKey, toAb(Uint8Array.of(1))));
  const t2In = new Uint8Array(t1.length + 1);
  t2In.set(t1);
  t2In[t1.length] = 2;
  const t2 = new Uint8Array(await subtle.sign('HMAC', okmKey, toAb(t2In)));
  return [t1, t2];
}

async function aesGcmEnc(keyBytes, nonceBytes, ad, pt) {
  const subtle = globalThis.crypto.subtle;
  const toAb = (u8) => Uint8Array.from(u8).buffer;
  const key = await subtle.importKey('raw', toAb(keyBytes), { name: 'AES-GCM' }, false, ['encrypt']);
  const out = await subtle.encrypt(
    { name: 'AES-GCM', iv: toAb(nonceBytes), additionalData: toAb(ad), tagLength: 128 },
    key,
    toAb(pt),
  );
  return new Uint8Array(out);
}

async function aesGcmDec(keyBytes, nonceBytes, ad, ct) {
  const subtle = globalThis.crypto.subtle;
  const toAb = (u8) => Uint8Array.from(u8).buffer;
  const key = await subtle.importKey('raw', toAb(keyBytes), { name: 'AES-GCM' }, false, ['decrypt']);
  const out = await subtle.decrypt(
    { name: 'AES-GCM', iv: toAb(nonceBytes), additionalData: toAb(ad), tagLength: 128 },
    key,
    toAb(ct),
  );
  return new Uint8Array(out);
}

async function startRelayInstancePop(spec) {
  const gatewayPassword = spec.gatewayPassword ?? 'relay-e2e-gw-pass';
  const gatewayUsername = spec.gatewayUsername ?? 'admin';
  const instanceId = spec.instanceId ?? `inst_${crypto.randomBytes(4).toString('hex')}`;
  const displayName = spec.displayName ?? 'RelayE2EGW';
  const hostname = spec.hostname ?? `${instanceId}.local`;
  const gwTag = spec.gatewayTag ?? spec.gatewayOptions?.tag ?? 'RelayE2E';
  const installId = spec.installId ?? spec.gatewayOptions?.installId ?? `install_${instanceId}`;

  const defaultWorkspaceCwd = spec.gatewayOptions?.defaultWorkspaceCwd ?? `/workspace/${gwTag}`;
  const relayPluginInstalled = spec.relayPluginInstalled !== false;
  const relayPluginVersion = spec.relayPluginVersion ?? '0.1.17';
  const userCustomRpcHandler = spec.gatewayOptions?.customRpcHandler;
  const gw = await createEphemeralGateway({
    defaultWorkspaceCwd,
    ...(spec.gatewayOptions || {}),
    customRpcHandler: (method, params, replyOk, replyError) => {
      if (userCustomRpcHandler && userCustomRpcHandler(method, params, replyOk, replyError) === true) {
        return true;
      }
      if (method === 'plugins.manage') {
        const action = String(params?.action || '');
        if (action === 'list') {
          replyOk({
            plugins: relayPluginInstalled
              ? [
                  {
                    name: 'hermes-flux-relay',
                    version: relayPluginVersion,
                    enabled: true,
                    status: 'enabled',
                    source: 'git',
                  },
                ]
              : [],
          });
          return true;
        }
        if (action === 'check') {
          replyOk({
            check_results: relayPluginInstalled
              ? [
                  {
                    name: 'hermes-flux-relay',
                    current: relayPluginVersion,
                    latest: relayPluginVersion,
                    class: 'git',
                    update_available: false,
                  },
                ]
              : [],
          });
          return true;
        }
      }
      if (method === 'plugins.list') {
        replyOk({
          plugins: relayPluginInstalled
            ? [
                {
                  name: 'hermes-flux-relay',
                  version: relayPluginVersion,
                  enabled: true,
                  status: 'enabled',
                  source: 'git',
                },
              ]
            : [],
        });
        return true;
      }
      return false;
    },
    tag: gwTag,
    installId,
    username: gatewayUsername,
    password: gatewayPassword,
  });

  const gwKp = await generateX25519KeyPairRaw();
  const gwPubKeyHex = bytesToHex(gwKp.publicKeyRaw);
  const authorizedClients = new Map(); // pubKeyHex -> active deviceRecord (revokedAtMs === null)
  const revokedDevices = new Map(); // pubKeyHex -> revoked deviceRecord (revokedAtMs !== null)
  const unauthorizedPubKeys = new Set(); // lowercase pubKeyHex
  const stats = {
    assigns: 0,
    noiseHandshakes: 0,
    httpRequests: 0,
    wsOpens: 0,
    wsMessages: 0,
  };

  let currentRoutePolicy = spec.routePolicy ?? 'relay-only';
  let currentRelayEnabled = spec.relayEnabled !== false;
  let currentEndpoints = Array.isArray(spec.endpoints)
    ? [...spec.endpoints]
    : [{ id: `ep_direct_${instanceId}`, kind: 'public', url: gw.baseUrl, priority: 1, enabled: true }];
  let currentDisplayName = displayName;

  const popSockets = new Set();
  const popServer = http.createServer((_req, res) => {
    res.writeHead(404);
    res.end('POP WS only');
  });

  popServer.on('upgrade', (req, socket) => {
    socket.on('error', () => {});
    const reqKey = String(req.headers['sec-websocket-key'] || '');
    if (!reqKey) {
      socket.destroy();
      return;
    }
    const accept = crypto.createHash('sha1').update(`${reqKey}${WS_MAGIC}`).digest('base64');
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '',
        '',
      ].join('\r\n'),
    );
    popSockets.add(socket);

    let wsBuf = Buffer.alloc(0);
    let fragChunks = [];
    let clientId = 'cli_e2e';
    let clientPubKey = null;
    let respSend = null;
    let respRecv = null;
    const respParser = new YamuxParser();
    const httpStreams = new Map();
    const wsStreams = new Map();
    const streamAccumulators = new Map();
    let queue = Promise.resolve();

    const sendTunnelFrame = (body) => {
      if (socket.destroyed) return;
      const bytes = encodeTunnelFrame({ version: 1, clientId, transportEpoch: 0, body });
      socket.write(encodeWsBinaryFrame(bytes, 0x2));
    };

    const sendEncryptedYamux = async (frameType, flags, streamId, length, data = new Uint8Array(0)) => {
      if (!respSend || socket.destroyed) return;
      const yf = encodeYamuxFrame({ frameType, flags, streamId, length, data });
      const ct = await respSend.encrypt(yf);
      sendTunnelFrame({ kind: 'noiseData', value: { ciphertext: ct } });
    };

    const sendSubstream = async (streamId, subFrame, flags = 0) => {
      const payload = encodeLengthPrefixedSubstream(subFrame);
      await sendEncryptedYamux(YAMUX_TYPE_DATA, flags, streamId, payload.length, payload);
    };

    const handleHttpRequest = async (streamId, head, bodyChunks) => {
      stats.httpRequests += 1;
      const qs = head.query ? `?${head.query}` : '';
      const targetUrl = `${gw.baseUrl}${head.path}${qs}`;
      const headers = new Headers();
      for (const h of head.headers || []) {
        const lower = String(h.name || '').toLowerCase();
        if (lower === 'host' || lower === 'content-length') continue;
        headers.append(h.name, h.value);
      }
      const method = String(head.method || 'GET').toUpperCase();
      const bodyBuf = bodyChunks.length > 0 ? Buffer.concat(bodyChunks) : undefined;
      const upstreamRes = await fetch(targetUrl, {
        method,
        headers,
        body: method === 'GET' || method === 'HEAD' ? undefined : bodyBuf,
      });

      const resHeaders = [];
      const setCookies = typeof upstreamRes.headers.getSetCookie === 'function'
        ? upstreamRes.headers.getSetCookie()
        : [];
      for (const sc of setCookies) {
        resHeaders.push({ name: 'set-cookie', value: sc });
      }
      upstreamRes.headers.forEach((value, name) => {
        if (name.toLowerCase() === 'set-cookie') return;
        resHeaders.push({ name, value });
      });

      const resBytes = new Uint8Array(await upstreamRes.arrayBuffer());
      const hasBody = resBytes.length > 0;
      await sendSubstream(
        streamId,
        { payload: { kind: 'httpResHead', value: { status: upstreamRes.status, headers: resHeaders, hasBody } } },
        hasBody ? 0 : YAMUX_FLAG_FIN,
      );
      if (hasBody) {
        const chunkLen = 16_384;
        for (let off = 0; off < resBytes.length; off += chunkLen) {
          const slice = resBytes.subarray(off, Math.min(resBytes.length, off + chunkLen));
          const isLast = off + slice.length >= resBytes.length;
          await sendSubstream(
            streamId,
            { payload: { kind: 'httpBodyChunk', value: { data: slice, eof: isLast } } },
            isLast ? YAMUX_FLAG_FIN : 0,
          );
        }
      }
    };

    const handleWsOpen = (streamId, openVal) => {
      stats.wsOpens += 1;
      const qs = openVal.query ? `?${openVal.query}` : '';
      const gwWsBase = gw.baseUrl.replace(/^http:/, 'ws:').replace(/^https:/, 'wss:');
      const targetWsUrl = `${gwWsBase}${openVal.path}${qs}`;
      const upstreamWs = new WebSocket(targetWsUrl);
      wsStreams.set(streamId, upstreamWs);
      upstreamWs.addEventListener('open', () => {
        queue = queue.then(() =>
          sendSubstream(streamId, { payload: { kind: 'wsOpenAck', value: { ok: true, status: 101, errorMessage: '' } } }),
        );
      });
      upstreamWs.addEventListener('message', (ev) => {
        stats.wsMessages += 1;
        const dataBytes =
          typeof ev.data === 'string'
            ? new TextEncoder().encode(ev.data)
            : new Uint8Array(ev.data instanceof ArrayBuffer ? ev.data : []);
        queue = queue.then(() =>
          sendSubstream(streamId, {
            payload: { kind: 'wsFrame', value: { isBinary: typeof ev.data !== 'string', data: dataBytes } },
          }),
        );
      });
      upstreamWs.addEventListener('close', (ev) => {
        wsStreams.delete(streamId);
        queue = queue.then(() =>
          sendSubstream(
            streamId,
            { payload: { kind: 'wsClose', value: { code: ev.code || 1000, reason: ev.reason || '' } } },
            YAMUX_FLAG_FIN,
          ),
        );
      });
      upstreamWs.addEventListener('error', () => {
        wsStreams.delete(streamId);
        queue = queue.then(() =>
          sendSubstream(
            streamId,
            { payload: { kind: 'wsOpenAck', value: { ok: false, status: 502, errorMessage: 'Upstream WS error' } } },
            YAMUX_FLAG_FIN,
          ),
        );
      });
    };

    const handleTunnelBytes = async (raw) => {
      const tf = decodeTunnelFrame(raw);
      if (tf.clientId) clientId = tf.clientId;
      if (tf.body?.kind === 'authHello') {
        sendTunnelFrame({
          kind: 'quotaState',
          value: {
            throttled: false,
            sustainedBps: 10_000_000,
            throttledBps: 1_000_000,
            recommendedChunkBytes: 16384,
            recommendedWindowBytes: 65536,
            monthlyRemainingBytes: 10_000_000_000,
            attachmentWarnBytes: 25_000_000,
          },
        });
        const peerProfile = Number(tf.body.value.transportProfile || 0);
        const negotiatedProfile = Math.max(1, Math.min(2, peerProfile > 0 ? peerProfile : 1));
        sendTunnelFrame({
          kind: 'authAck',
          value: {
            ok: true,
            popId: `pop-${instanceId}`,
            errorCode: '',
            transportProfile: negotiatedProfile,
            agentVersion: 'relay-e2e-stack/2',
          },
        });
        return;
      }
      if (tf.body?.kind === 'connectReq') {
        const reqPubHex = bytesToHex(tf.body.value.clientPubKey || new Uint8Array(0)).toLowerCase();
        if (unauthorizedPubKeys.has(reqPubHex)) {
          sendTunnelFrame({
            kind: 'connectAck',
            value: { ok: false, errorCode: 'UNAUTHORIZED_CLIENT' },
          });
          return;
        }
        sendTunnelFrame({ kind: 'connectAck', value: { ok: true, errorCode: '' } });
        return;
      }
      if (tf.body?.kind === 'noiseData' && !respSend) {
        const msg1 = tf.body.value.ciphertext;
        const re = msg1.subarray(0, 32);
        const encS = msg1.subarray(32, 80);
        const encP1 = msg1.subarray(80, 96);

        const candidates = [...authorizedClients.keys()];
        let matchedClientPub = null;
        let decryptedSI = null;
        let finalH = null;
        let finalCk = null;

        for (const pubHex of candidates) {
          const candPub = new Uint8Array(Buffer.from(pubHex, 'hex'));
          try {
            const prologue = encodeCanonicalPrologue({
              version: '1',
              instanceId,
              clientPubKey: candPub,
              gwPubKey: gwKp.publicKeyRaw,
              tunnelKind: 'client_admin',
            });
            const h0 = new Uint8Array(32);
            h0.set(NOISE_PROTOCOL_NAME);
            let ck = Uint8Array.from(h0);
            let h = await sha256Bytes(Uint8Array.from([...h0, ...prologue]));
            h = await sha256Bytes(Uint8Array.from([...h, ...gwKp.publicKeyRaw]));
            h = await sha256Bytes(Uint8Array.from([...h, ...re]));
            let k;
            [ck, k] = await hkdf2(ck, await x25519DhRaw(gwKp.privateKeyRaw, re));
            const sI = await aesGcmDec(k, encodeNoiseNonce(0n), h, encS);
            h = await sha256Bytes(Uint8Array.from([...h, ...encS]));
            [ck, k] = await hkdf2(ck, await x25519DhRaw(gwKp.privateKeyRaw, sI));
            await aesGcmDec(k, encodeNoiseNonce(0n), h, encP1);
            h = await sha256Bytes(Uint8Array.from([...h, ...encP1]));
            matchedClientPub = candPub;
            decryptedSI = sI;
            finalH = h;
            finalCk = ck;
            break;
          // gate-degrade: try next authorized client key during Noise_IK handshake candidate scan
          } catch {
            // try next authorized client key
          }
        }
        if (!matchedClientPub || !decryptedSI || !finalH || !finalCk) {
          socket.destroy();
          return;
        }
        clientPubKey = matchedClientPub;
        const eR = await generateX25519KeyPairRaw();
        let h = await sha256Bytes(Uint8Array.from([...finalH, ...eR.publicKeyRaw]));
        let ck = finalCk;
        let k;
        [ck, k] = await hkdf2(ck, await x25519DhRaw(eR.privateKeyRaw, re));
        [ck, k] = await hkdf2(ck, await x25519DhRaw(eR.privateKeyRaw, decryptedSI));
        const encP2 = await aesGcmEnc(k, encodeNoiseNonce(0n), h, new Uint8Array(0));
        const [cI2R, cR2I] = await hkdf2(ck, new Uint8Array(0));
        respRecv = new NoiseCipherState(cI2R);
        respSend = new NoiseCipherState(cR2I);
        stats.noiseHandshakes += 1;

        const msg2 = new Uint8Array(48);
        msg2.set(eR.publicKeyRaw, 0);
        msg2.set(encP2, 32);
        sendTunnelFrame({ kind: 'noiseData', value: { ciphertext: msg2 } });
        return;
      }
      if (tf.body?.kind === 'noiseData' && respRecv && clientPubKey) {
        const pt = await respRecv.decrypt(tf.body.value.ciphertext);
        for (const yf of respParser.push(pt)) {
          if (yf.frameType === YAMUX_TYPE_PING && (yf.flags & YAMUX_FLAG_SYN) !== 0) {
            await sendEncryptedYamux(YAMUX_TYPE_PING, YAMUX_FLAG_ACK, 0, yf.length);
            continue;
          }
          if (yf.frameType !== YAMUX_TYPE_DATA) continue;
          let acc = streamAccumulators.get(yf.streamId);
          if (!acc) {
            acc = new SubstreamFrameAccumulator();
            streamAccumulators.set(yf.streamId, acc);
          }
          for (const sf of acc.push(yf.data)) {
            const p = sf.payload;
            if (!p) continue;
            if (p.kind === 'httpReqHead') {
              const entry = { head: p.value, chunks: [] };
              if (!p.value.hasBody) {
                await handleHttpRequest(yf.streamId, entry.head, entry.chunks);
              } else {
                httpStreams.set(yf.streamId, entry);
              }
            } else if (p.kind === 'httpBodyChunk') {
              const entry = httpStreams.get(yf.streamId);
              if (entry) {
                entry.chunks.push(Buffer.from(p.value.data));
                if (p.value.eof) {
                  httpStreams.delete(yf.streamId);
                  await handleHttpRequest(yf.streamId, entry.head, entry.chunks);
                }
              }
            } else if (p.kind === 'wsOpen') {
              handleWsOpen(yf.streamId, p.value);
            } else if (p.kind === 'wsFrame') {
              const upstreamWs = wsStreams.get(yf.streamId);
              if (upstreamWs && upstreamWs.readyState === WebSocket.OPEN) {
                if (p.value.isBinary) {
                  upstreamWs.send(p.value.data);
                } else {
                  upstreamWs.send(new TextDecoder().decode(p.value.data));
                }
              }
            } else if (p.kind === 'wsClose') {
              const upstreamWs = wsStreams.get(yf.streamId);
              wsStreams.delete(yf.streamId);
              if (upstreamWs) {
                try {
                  upstreamWs.close(p.value.code || 1000, p.value.reason || '');
                // gate-degrade: ignore close errors when upstream WebSocket is already torn down
                } catch {}
              }
            }
          }
        }
      }
    };

    socket.on('data', (chunk) => {
      wsBuf = Buffer.concat([wsBuf, chunk]);
      const parsed = parseWsFrames(wsBuf);
      wsBuf = parsed.remaining;
      for (const f of parsed.frames) {
        if (f.opcode === 0x8) {
          socket.end();
          return;
        }
        if (f.opcode === 0x9) {
          socket.write(encodeWsBinaryFrame(f.payload, 0xa));
          continue;
        }
        if (f.opcode === 0x2 || f.opcode === 0x0) {
          fragChunks.push(f.payload);
          if (f.fin) {
            const full = fragChunks.length === 1 ? fragChunks[0] : Buffer.concat(fragChunks);
            fragChunks = [];
            queue = queue.then(() => handleTunnelBytes(new Uint8Array(full))).catch(() => {
              // gate-degrade: tear down POP socket on malformed or failed tunnel frame processing
              try { socket.destroy(); } catch {}
            });
          }
        }
      }
    });

    socket.on('close', () => {
      popSockets.delete(socket);
      for (const uws of wsStreams.values()) {
        // gate-degrade: ignore upstream WS close errors during POP disconnect cleanup
        try { uws.close(); } catch {}
      }
      wsStreams.clear();
    });
  });

  await new Promise((resolve) => popServer.listen(0, '127.0.0.1', resolve));
  const rawPopPort = popServer.address().port;
  const wanMbps = Number(spec.wanMbps ?? process.env.E2E_WAN_MBPS ?? 0);
  const wanRttMs = Number(spec.wanRttMs ?? process.env.E2E_WAN_RTT_MS ?? 0);
  const shaper =
    wanMbps > 0 || wanRttMs > 0
      ? await createWanShaperProxy(rawPopPort, { mbps: wanMbps > 0 ? wanMbps : 100, rttMs: wanRttMs > 0 ? wanRttMs : 0 })
      : null;
  const popPort = shaper ? shaper.port : rawPopPort;
  const popWsUrl = `ws://127.0.0.1:${popPort}/v1/tunnel/client`;
  const deliverablePath = `${defaultWorkspaceCwd}/deliverables/e2e-deliverable-512k.png`;

  return {
    instanceId,
    hostname,
    displayName,
    gateway: gw,
    gatewayUsername,
    gatewayPassword,
    gwPubKeyHex,
    popPort,
    popWsUrl,
    deliverablePath,
    authorizedClients,
    revokedDevices,
    unauthorizedPubKeys,
    seedUnauthorizedClientPubKey: (pubHex) => {
      if (pubHex) unauthorizedPubKeys.add(String(pubHex).trim().toLowerCase());
    },
    clearUnauthorizedClientPubKeys: () => {
      unauthorizedPubKeys.clear();
    },
    seedRevokedDevice: (deviceId, pubKeyHex) => {
      const targetPub = pubKeyHex ? String(pubKeyHex).trim().toLowerCase() : '';
      let matched = false;
      for (const [k, rec] of [...authorizedClients.entries()]) {
        if ((deviceId && rec.deviceId === deviceId) || (targetPub && k === targetPub)) {
          authorizedClients.delete(k);
          revokedDevices.set(k, {
            ...rec,
            revokedAtMs: Date.now(),
            revocationEpoch: (rec.revocationEpoch ?? 0) + 1,
          });
          matched = true;
        }
      }
      if (!matched && targetPub) {
        revokedDevices.set(targetPub, {
          deviceId: deviceId || `dev_${crypto.randomBytes(6).toString('hex')}`,
          userId: 'usr_relay_e2e',
          instanceId,
          clientPubKeyHex: targetPub,
          label: 'Revoked Device',
          revokedAtMs: Date.now(),
          revocationEpoch: 1,
          lastSeenMs: Date.now(),
        });
      }
    },
    clearRevokedDevices: () => {
      revokedDevices.clear();
    },
    stats,
    getRoutePolicy: () => currentRoutePolicy,
    setRoutePolicy: (pol) => { currentRoutePolicy = pol; },
    getRelayEnabled: () => currentRelayEnabled,
    setRelayEnabled: (enabled) => { currentRelayEnabled = Boolean(enabled); },
    hardStopPopConnections: () => {
      for (const s of [...popSockets]) {
        // gate-degrade: ignore socket close/destroy errors during simulated POP hard-stop
        try {
          if (!s.destroyed) {
            const reasonBuf = Buffer.from('GATEWAY_MIGRATED', 'utf8');
            const body = Buffer.alloc(2 + reasonBuf.length);
            body.writeUInt16BE(4012, 0);
            reasonBuf.copy(body, 2);
            s.write(encodeWsBinaryFrame(body, 0x8));
            s.end();
          }
        } catch {}
        // gate-degrade: ensure socket is torn down after close frame
        try { s.destroy(); } catch {}
      }
      popSockets.clear();
    },
    getEndpoints: () => currentEndpoints,
    setEndpoints: (eps) => { currentEndpoints = eps; },
    getDisplayName: () => currentDisplayName,
    setDisplayName: (name) => { currentDisplayName = name; },
    getStats: () => ({ ...stats }),
    close: async () => {
      if (shaper) {
        await shaper.close();
      }
      for (const s of popSockets) {
        // gate-degrade: ignore socket destroy errors during POP shutdown
        try { s.destroy(); } catch {}
      }
      popServer.closeAllConnections?.();
      await Promise.all([
        new Promise((r) => popServer.close(() => r(undefined))),
        gw.close(),
      ]);
    },
  };
}

/**
 * Starts a deterministic local Relay full-stack test environment supporting N simultaneous
 * Relay instances (each with its own Ephemeral Gateway, X25519 Noise_IK key, and Yamux POP)
 * registered on one shared Ephemeral Cloud Control Plane.
 */
export async function startMultiRelayE2EStack(opts = {}) {
  const email = opts.email ?? 'e2e-relay@hermesflux.test';
  const password = opts.password ?? 'relay-e2e-pass';
  const instanceSpecs = Array.isArray(opts.instances) && opts.instances.length > 0
    ? opts.instances
    : [
        { instanceId: 'inst_relay_a', displayName: 'Relay Alpha', gatewayTag: 'RelayA' },
        { instanceId: 'inst_relay_b', displayName: 'Relay Beta', gatewayTag: 'RelayB' },
      ];

  const maxGateways = typeof opts.maxGateways === 'number' ? opts.maxGateways : 10;
  const maxClients = typeof opts.maxClients === 'number' ? opts.maxClients : 10;
  const normalizedSpecs = [];
  let autoAdmitted = 0;
  for (const rawSpec of instanceSpecs) {
    let relayEnabled = rawSpec.relayEnabled;
    if (relayEnabled === undefined) {
      relayEnabled = maxGateways <= 0 || autoAdmitted < maxGateways;
    }
    if (relayEnabled) autoAdmitted += 1;
    normalizedSpecs.push({ ...rawSpec, relayEnabled });
  }
  const pops = await Promise.all(normalizedSpecs.map((spec) => startRelayInstancePop(spec)));
  const byInstanceId = new Map(pops.map((p) => [p.instanceId.toLowerCase(), p]));
  const cpStats = { logins: 0, deviceAuthCalls: 0, otpRequests: [], relayAccessUpdates: [] };
  const userId = 'usr_relay_e2e';
  const sessions = new Set();
  const sessionBoundDevice = new Map(); // sessionToken -> deviceId
  const sessionMismatchDeviceIds = [];
  let strictSessionBinding = Boolean(opts.strictSessionBinding);
  let forcedConflictDeviceIds = new Set();

  const cpServer = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const p = urlObj.pathname;
    const auth = String(req.headers.authorization || '');
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';

    const send = (status, data) => {
      const body = Buffer.from(JSON.stringify(data), 'utf8');
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Content-Length': body.length,
        'Access-Control-Allow-Origin': '*',
      });
      res.end(body);
    };

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, Accept-Language',
      });
      res.end();
      return;
    }

    if (req.method === 'POST' && p === '/v1/auth/otp/request') {
      const body = await readJsonReqBody(req);
      const rawLocale = typeof body.locale === 'string' && body.locale.trim()
        ? body.locale.trim()
        : String(req.headers['accept-language'] || '').split(',')[0]?.split(';')[0]?.trim() || '';
      const resolvedLocale = /^zh(?:$|[-_])/i.test(rawLocale) ? 'zh-CN' : 'en-US';
      cpStats.otpRequests.push({
        email: String(body.email || '').trim().toLowerCase(),
        locale: typeof body.locale === 'string' ? body.locale.trim() : '',
        acceptLanguage: String(req.headers['accept-language'] || ''),
        platform: typeof body.platform === 'string' ? body.platform.trim() : '',
        turnstileToken: typeof body.turnstileToken === 'string' ? body.turnstileToken.trim() : '',
        resolvedLocale,
      });
      return send(200, {
        ok: true,
        expiresInSec: 300,
        retryAfterSec: 60,
        requestTag: 'E2E1',
        resolvedLocale,
      });
    }

    if (req.method === 'GET' && p === '/auth/challenge') {
      const langParam = String(urlObj.searchParams.get('lang') || '');
      const resolvedLocale = /^zh(?:$|[-_])/i.test(langParam) ? 'zh-CN' : 'en-US';
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!DOCTYPE html><html lang="${resolvedLocale}"><body><h1>${resolvedLocale === 'zh-CN' ? '安全人机验证' : 'Security Verification'}</h1></body></html>`);
      return;
    }

    if (req.method === 'POST' && p === '/v1/auth/login') {
      cpStats.logins += 1;
      const body = await readJsonReqBody(req);
      if (String(body.email || '').trim().toLowerCase() !== email || String(body.password || '') !== password) {
        return send(401, { error: 'INVALID_CREDENTIALS' });
      }
      const sessionToken = `sess_e2e_${crypto.randomBytes(10).toString('hex')}`;
      sessions.add(sessionToken);
      return send(200, {
        ok: true,
        sessionToken,
        expiresAtMs: Date.now() + 3600_000,
        user: {
          userId,
          email,
          displayName: 'E2E User',
          policyId: 'pro',
          disabled: false,
          hasPassword: true,
          createdAtMs: 1,
        },
      });
    }

    if (req.method === 'POST' && p === '/v1/auth/logout') {
      if (token) {
        sessions.delete(token);
        sessionBoundDevice.delete(token);
      }
      return send(200, { ok: true });
    }

    if (!token || !sessions.has(token)) {
      return send(401, { error: 'UNAUTHORIZED' });
    }

    if (req.method === 'POST' && p === '/v1/auth/pre-auth-keys') {
      const body = await readJsonReqBody(req);
      const rawTtl = Number(body?.ttlSec);
      const ttlSec = Number.isFinite(rawTtl) && rawTtl >= 60 ? Math.min(Math.floor(rawTtl), 86_400) : 300;
      const preAuthKey = `hf_pre_l3_${crypto.randomBytes(8).toString('hex')}`;
      return send(200, {
        ok: true,
        preAuthKey,
        expiresAtMs: Date.now() + ttlSec * 1000,
        ttlSec,
      });
    }

    if (req.method === 'GET' && p === '/v1/me') {
      // Match real Control Plane projection: top-level devices has active-only (revokedAtMs === null),
      // while each instances[i].devices retains both active and revoked records.
      const allActiveDevices = pops.flatMap((inst) => [...inst.authorizedClients.values()]);
      return send(200, {
        ok: true,
        user: {
          userId,
          email,
          displayName: 'E2E User',
          policyId: 'pro',
          disabled: false,
          hasPassword: true,
          createdAtMs: 1,
        },
        usage: { monthlyBytes: 0, limitBytes: 10 * 1024 * 1024 * 1024 },
        quotaPolicy: { max_gateways: maxGateways, max_clients: maxClients },
        devices: allActiveDevices,
        instances: pops.map((inst) => ({
          instanceId: inst.instanceId,
          installId: inst.gateway.installId,
          hostname: inst.hostname,
          displayName: inst.getDisplayName(),
          gwPubKeyHex: inst.gwPubKeyHex,
          keyEpoch: 1,
          hasRelay: true,
          relayEnabled: inst.getRelayEnabled(),
          endpoints: inst.getEndpoints(),
          routePolicy: inst.getRoutePolicy(),
          activePopId: `pop-${inst.instanceId}`,
          standbyPopId: null,
          activePopRegion: 'ci-local',
          activePopHealthy: true,
          online: inst.getRelayEnabled(),
          lastSeenMs: Date.now(),
          devices: [...inst.authorizedClients.values(), ...inst.revokedDevices.values()],
        })),
      });
    }

    const authDevMatch = /^\/v1\/instances\/([^/]+)\/devices$/.exec(p);
    if (req.method === 'POST' && authDevMatch) {
      cpStats.deviceAuthCalls += 1;
      const targetId = decodeURIComponent(authDevMatch[1]).toLowerCase();
      const target = byInstanceId.get(targetId) ?? pops[0];
      const body = await readJsonReqBody(req);
      const pubHex = String(body.client_pub_key_hex || '').trim().toLowerCase();
      const reqDevId = String(body.device_id || `dev_${crypto.randomBytes(6).toString('hex')}`);
      if (forcedConflictDeviceIds.has(reqDevId)) {
        return send(409, { error: 'DEVICE_ID_CONFLICT', code: 'DEVICE_ID_CONFLICT' });
      }
      if (strictSessionBinding) {
        const bound = sessionBoundDevice.get(token);
        if (bound && bound !== reqDevId) {
          sessionMismatchDeviceIds.push(reqDevId);
          return send(403, { error: 'SESSION_DEVICE_MISMATCH', code: 'SESSION_DEVICE_MISMATCH' });
        }
      }
      const existingById = [...target.authorizedClients.values()].find(
        (d) => d.deviceId === reqDevId && d.revokedAtMs === null,
      );
      if (existingById && existingById.clientPubKeyHex !== pubHex) {
        return send(409, { error: 'DEVICE_ID_CONFLICT', code: 'DEVICE_ID_CONFLICT' });
      }
      const dev = {
        deviceId: reqDevId,
        userId,
        instanceId: target.instanceId,
        clientPubKeyHex: pubHex,
        label: String(body.label || 'e2e-client'),
        ...(typeof body.platform === 'string' && body.platform.trim() ? { platform: body.platform.trim() } : {}),
        ...(typeof body.app_version === 'string' && body.app_version.trim()
          ? { appVersion: body.app_version.trim() }
          : {}),
        ...(typeof body.os_major === 'string' && body.os_major.trim() ? { osMajor: body.os_major.trim() } : {}),
        revokedAtMs: null,
        revocationEpoch: 0,
        lastSeenMs: Date.now(),
      };
      target.revokedDevices.delete(pubHex);
      target.authorizedClients.set(pubHex, dev);
      if (strictSessionBinding && !sessionBoundDevice.has(token)) {
        sessionBoundDevice.set(token, reqDevId);
      }
      return send(200, { ok: true, device: dev });
    }

    if (req.method === 'POST' && p === '/v1/scheduler/assign') {
      const body = await readJsonReqBody(req);
      const targetId = String(body.instance_id || body.instanceId || '').trim().toLowerCase();
      const target = byInstanceId.get(targetId) ?? pops[0];
      if (!target.getRelayEnabled()) {
        const admittedCount = pops.filter((inst) => inst.getRelayEnabled()).length;
        return send(403, {
          error: 'GATEWAY_RELAY_DISABLED',
          code: 'GATEWAY_RELAY_DISABLED',
          instanceId: target.instanceId,
          limit: maxGateways,
          admittedCount,
          onlineCount: admittedCount,
          gateways: pops.map((inst) => ({
            instanceId: inst.instanceId,
            label: inst.getDisplayName() || inst.hostname || inst.instanceId,
            hostname: inst.hostname,
            relayEnabled: inst.getRelayEnabled(),
            online: inst.getRelayEnabled(),
            hasDirectEndpoints: inst.getEndpoints().some((e) => e.enabled !== false),
            lastSeenMs: Date.now(),
          })),
        });
      }
      target.stats.assigns += 1;
      return send(200, {
        primaryPop: {
          popId: `pop-${target.instanceId}`,
          wsUrl: target.popWsUrl,
          regionId: 'ci-local',
        },
        standbyPop: null,
        popTicketB64: Buffer.from(`ci-pop-ticket-${target.instanceId}`).toString('base64'),
        popManifestB64: '',
      });
    }

    if (req.method === 'PUT' && p === '/v1/me/instances/relay-access') {
      const body = await readJsonReqBody(req);
      if (!Array.isArray(body?.admittedInstanceIds)) {
        return send(400, { error: 'INVALID_REQUEST', code: 'INVALID_REQUEST' });
      }
      const uniqueIds = Array.from(
        new Set(body.admittedInstanceIds.map((id) => String(id ?? '').trim()).filter(Boolean)),
      );
      for (const id of uniqueIds) {
        if (!byInstanceId.has(id.toLowerCase())) {
          return send(404, { error: 'INSTANCE_NOT_FOUND', code: 'INSTANCE_NOT_FOUND' });
        }
      }
      if (maxGateways > 0 && uniqueIds.length > maxGateways) {
        return send(403, {
          error: 'QUOTA_MAX_GATEWAYS',
          code: 'QUOTA_MAX_GATEWAYS',
          limit: maxGateways,
          current: uniqueIds.length,
        });
      }
      const admitSet = new Set(uniqueIds.map((id) => id.toLowerCase()));
      const admittedInstanceIds = [];
      const pausedInstanceIds = [];
      const stoppedInstanceIds = [];
      for (const inst of pops) {
        const prev = inst.getRelayEnabled();
        const next = admitSet.has(inst.instanceId.toLowerCase());
        inst.setRelayEnabled(next);
        if (next) {
          admittedInstanceIds.push(inst.instanceId);
        } else {
          pausedInstanceIds.push(inst.instanceId);
          if (prev) {
            inst.hardStopPopConnections();
            stoppedInstanceIds.push(inst.instanceId);
          }
        }
      }
      cpStats.relayAccessUpdates.push([...admittedInstanceIds]);
      return send(200, {
        ok: true,
        maxGateways,
        admittedCount: admittedInstanceIds.length,
        admittedInstanceIds,
        pausedInstanceIds,
        stoppedInstanceIds,
      });
    }

    const endpointsMatch = /^\/v1\/me\/instances\/([^/]+)\/endpoints$/.exec(p);
    if (req.method === 'PUT' && endpointsMatch) {
      const targetId = decodeURIComponent(endpointsMatch[1]).toLowerCase();
      const target = byInstanceId.get(targetId);
      if (!target) return send(404, { error: 'NOT_FOUND' });
      const body = await readJsonReqBody(req);
      if (Array.isArray(body.endpoints)) target.setEndpoints(body.endpoints);
      if (body.routePolicy) target.setRoutePolicy(body.routePolicy);
      return send(200, {
        ok: true,
        instanceId: target.instanceId,
        endpoints: target.getEndpoints(),
        routePolicy: target.getRoutePolicy(),
      });
    }

    const renameMatch = /^\/v1\/me\/instances\/([^/]+)$/.exec(p);
    if (req.method === 'PATCH' && renameMatch) {
      const targetId = decodeURIComponent(renameMatch[1]).toLowerCase();
      const target = byInstanceId.get(targetId);
      if (!target) return send(404, { error: 'NOT_FOUND' });
      const body = await readJsonReqBody(req);
      target.setDisplayName(body.displayName ?? null);
      return send(200, { ok: true, instanceId: target.instanceId, displayName: target.getDisplayName() });
    }

    return send(404, { error: 'NOT_FOUND' });
  });

  await new Promise((resolve) => cpServer.listen(0, '127.0.0.1', resolve));
  const cpPort = cpServer.address().port;

  return {
    controlPlaneUrl: `http://127.0.0.1:${cpPort}`,
    controlPlanePort: cpPort,
    email,
    password,
    instances: pops.map((inst) => ({
      instanceId: inst.instanceId,
      displayName: inst.displayName,
      popPort: inst.popPort,
      popWsUrl: inst.popWsUrl,
      deliverablePath: inst.deliverablePath,
      gateway: inst.gateway,
      gatewayUsername: inst.gatewayUsername,
      gatewayPassword: inst.gatewayPassword,
      gwPubKeyHex: inst.gwPubKeyHex,
      getStats: () => inst.getStats(),
    })),
    getStats: () => {
      const byInstance = {};
      let assigns = 0;
      let noiseHandshakes = 0;
      let httpRequests = 0;
      let wsOpens = 0;
      let wsMessages = 0;
      for (const inst of pops) {
        const s = inst.getStats();
        byInstance[inst.instanceId] = s;
        assigns += s.assigns;
        noiseHandshakes += s.noiseHandshakes;
        httpRequests += s.httpRequests;
        wsOpens += s.wsOpens;
        wsMessages += s.wsMessages;
      }
      return {
        logins: cpStats.logins,
        deviceAuthCalls: cpStats.deviceAuthCalls,
        assigns,
        noiseHandshakes,
        httpRequests,
        wsOpens,
        wsMessages,
        otpRequests: [...cpStats.otpRequests],
        relayAccessUpdates: cpStats.relayAccessUpdates.map((ids) => [...ids]),
        authorizedDevices: pops.flatMap((inst) => [...inst.authorizedClients.values()].map((d) => ({ ...d }))),
        revokedDevices: pops.flatMap((inst) => [...inst.revokedDevices.values()].map((d) => ({ ...d }))),
        sessionMismatchDeviceIds: [...sessionMismatchDeviceIds],
        byInstance,
      };
    },
    addDynamicRelayInstance: async (spec) => {
      const inst = await startRelayInstancePop(spec);
      pops.push(inst);
      byInstanceId.set(inst.instanceId.toLowerCase(), inst);
      return {
        instanceId: inst.instanceId,
        displayName: inst.displayName,
        popPort: inst.popPort,
        popWsUrl: inst.popWsUrl,
        gwPubKeyHex: inst.gwPubKeyHex,
        relayEnabled: inst.getRelayEnabled(),
        getStats: () => inst.getStats(),
      };
    },
    seedDeviceIdConflict: (deviceId) => {
      if (deviceId) forcedConflictDeviceIds.add(String(deviceId));
    },
    clearDeviceIdConflicts: () => {
      forcedConflictDeviceIds.clear();
    },
    seedUnauthorizedClientPubKey: (pubHex) => {
      for (const inst of pops) inst.seedUnauthorizedClientPubKey(pubHex);
    },
    clearUnauthorizedClientPubKeys: () => {
      for (const inst of pops) inst.clearUnauthorizedClientPubKeys();
    },
    seedRevokedDevice: (deviceId, pubKeyHex) => {
      for (const inst of pops) inst.seedRevokedDevice(deviceId, pubKeyHex);
    },
    clearRevokedDevices: () => {
      for (const inst of pops) inst.clearRevokedDevices();
    },
    setStrictSessionBinding: (enabled) => {
      strictSessionBinding = Boolean(enabled);
    },
    close: async () => {
      cpServer.closeAllConnections?.();
      await Promise.all([
        new Promise((r) => cpServer.close(() => r(undefined))),
        ...pops.map((inst) => inst.close()),
      ]);
    },
  };
}

/**
 * Backwards-compatible single-instance Relay full-stack test environment.
 */
export async function startRelayE2EStack(opts = {}) {
  const instanceId = opts.instanceId ?? 'inst_relay_e2e';
  const displayName = opts.displayName ?? 'RelayE2EGW';
  const multi = await startMultiRelayE2EStack({
    email: opts.email,
    password: opts.password,
    strictSessionBinding: opts.strictSessionBinding,
    instances: [
      {
        instanceId,
        displayName,
        hostname: 'relay-e2e.local',
        gatewayTag: opts.gatewayTag ?? 'RelayE2E',
        installId: opts.installId ?? 'install_relay_e2e',
        gatewayUsername: opts.gatewayUsername ?? 'admin',
        gatewayPassword: opts.gatewayPassword ?? 'relay-e2e-gw-pass',
        routePolicy: opts.routePolicy ?? 'relay-only',
        wanMbps: opts.wanMbps,
        wanRttMs: opts.wanRttMs,
        gatewayOptions: opts.gatewayOptions,
      },
    ],
  });
  const inst = multi.instances[0];
  return {
    controlPlaneUrl: multi.controlPlaneUrl,
    controlPlanePort: multi.controlPlanePort,
    popPort: inst.popPort,
    popWsUrl: inst.popWsUrl,
    deliverablePath: inst.deliverablePath,
    email: multi.email,
    password: multi.password,
    instanceId: inst.instanceId,
    displayName: inst.displayName,
    gateway: inst.gateway,
    gatewayUsername: inst.gatewayUsername,
    gatewayPassword: inst.gatewayPassword,
    gwPubKeyHex: inst.gwPubKeyHex,
    getStats: () => multi.getStats(),
    seedDeviceIdConflict: (deviceId) => multi.seedDeviceIdConflict(deviceId),
    clearDeviceIdConflicts: () => multi.clearDeviceIdConflicts(),
    seedUnauthorizedClientPubKey: (pubHex) => multi.seedUnauthorizedClientPubKey(pubHex),
    clearUnauthorizedClientPubKeys: () => multi.clearUnauthorizedClientPubKeys(),
    seedRevokedDevice: (deviceId, pubKeyHex) => multi.seedRevokedDevice(deviceId, pubKeyHex),
    clearRevokedDevices: () => multi.clearRevokedDevices(),
    setStrictSessionBinding: (enabled) => multi.setStrictSessionBinding(enabled),
    close: () => multi.close(),
  };
}
