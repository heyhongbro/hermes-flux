/**
 * Subtask 1B Round 5 regression tests (Core) — Strict SemVer 2.0 validation (R4-P1-6),
 * mid-flight restart invalidation during handshake inspection / ticket minting (R4-P1-2),
 * and complete Windows/POSIX path sanitization without leaking dotted accounts or Unicode segments (R4-P2-2).
 * (packages/core/__tests__/gateway/compat-1b-round5-regressions.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GatewayConnectionPool,
  classifySkillsRestError,
  classifySkillsRpcError,
  compareGatewaySemver,
  createGatewayCapabilityStore,
  renameProjectDirectory,
  sanitizeCapabilityNoticeText,
} from '../../dist/index.js';

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function flushMicrotasks(rounds = 8) {
  let p = Promise.resolve();
  for (let i = 0; i < rounds; i += 1) {
    p = p.then(() => undefined);
  }
  return p;
}

function createFakeSocketFactory() {
  const sockets = [];
  const factory = (url) => {
    const s = {
      url,
      readyState: 0,
      closed: false,
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      sent: [],
      send(raw) {
        this.sent.push(raw);
        try {
          const msg = JSON.parse(raw);
          if (msg.method === 'ping' && msg.id != null) {
            queueMicrotask(() => {
              this.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }) });
            });
          }
        } catch {
          // ignore
        }
      },
      close(code = 1000, reason = '') {
        this.closed = true;
        this.readyState = 3;
        this.onclose?.({ code, reason });
      },
      triggerOpen() {
        this.readyState = 1;
        this.onopen?.({});
      },
      triggerClose(code, reason = '') {
        this.readyState = 3;
        this.onclose?.({ code, reason });
      },
    };
    sockets.push(s);
    return s;
  };
  return { sockets, factory };
}

test('R4-P1-6: invalid SemVer 2.0 strings (empty identifiers, leading zeros) parse to null, produce unknown fsRename, and trigger 0 shell calls', async () => {
  const invalidVersions = [
    '1.0.7-..',
    '0.22.5+..',
    '0.22.5-.1',
    '0.22.5+1.',
    '0.22.5-01',
    '0.22.5-00',
    '0.22.5-alpha.01',
    '00.22.5',
    '0.022.5',
    '0.22.05',
  ];

  for (const bad of invalidVersions) {
    assert.equal(
      compareGatewaySemver(bad, '1.0.7'),
      null,
      `compareGatewaySemver("${bad}", "1.0.7") must return null`,
    );

    const store = createGatewayCapabilityStore();
    store.applyStatusSnapshot('gw-bad-ver', {
      verified: true,
      rawVersion: bad,
      installId: 'inst-bad',
      profile: 'default',
    });
    const fsCap = store.getProfileCapabilities('gw-bad-ver', 'default').fsRename;
    assert.equal(fsCap, 'unknown', `invalid version "${bad}" must produce fsRename="unknown"`);

    let shellCalls = 0;
    const res = await renameProjectDirectory('/srv/alpha', 'beta', {
      gatewayUrl: 'https://gw.example',
      profile: 'default',
      fsRenameCapability: fsCap,
      execShell: async () => {
        shellCalls += 1;
        return { code: 0 };
      },
    });
    assert.equal(res.ok, false, `invalid version "${bad}" must not authorize shell rename`);
    assert.equal(shellCalls, 0, `invalid version "${bad}" must invoke 0 shell calls`);
  }

  // Valid SemVer 2.0 controls still work cleanly
  assert.equal(compareGatewaySemver('0.22.5', '1.0.7'), -1);
  assert.equal(compareGatewaySemver('1.1.0-alpha.1', '1.1.0'), -1);
  assert.equal(compareGatewaySemver('1.1.0-01a', '1.1.0'), -1);
  assert.equal(compareGatewaySemver('1.1.2+001', '1.1.2'), 0);
});

test('R4-P1-2 (Core Pool): restart during held inspection or held ticket minting rejects both probe and cached 0.22.5 legacy snapshots', async () => {
  for (const holdPhase of ['inspection', 'ticket']) {
    const { sockets, factory } = createFakeSocketFactory();
    const inspectGate = createDeferred();
    const ticketGate = createDeferred();

    const pool = new GatewayConnectionPool({
      socketFactory: factory,
      enableLifecycleWake: false,
      enableHeartbeat: false,
      authenticateGateway: async () => ({
        ok: true,
        ticket: 't-1',
        version: '0.22.5',
        rawVersion: '0.22.5',
        versionSource: 'status',
        installId: 'inst-0225',
        authRequired: true,
        statusVerified: true,
      }),
      inspectHandshakeRejection: async () => {
        if (holdPhase === 'inspection') {
          await inspectGate.promise;
        }
        return {
          ok: true,
          status: 200,
          authRequired: true,
          statusSnapshot: {
            rawVersion: '0.22.5',
            versionSource: 'status',
            installId: 'inst-0225',
            authRequired: true,
            verified: true,
          },
        };
      },
      refreshWsTicket: async () => {
        if (holdPhase === 'ticket') {
          await ticketGate.promise;
        }
        return { ok: true, status: 200, ticket: 't-2' };
      },
    });

    pool.addGateway({
      id: 'gw-r4-p1-2',
      name: 'LegacyGW',
      url: 'https://legacy.example',
      enabled: true,
    });

    await pool.connectGateway('gw-r4-p1-2');
    const capStore = pool.getSlot('gw-r4-p1-2').capabilityStore;
    assert.equal(capStore.getProfileCapabilities('gw-r4-p1-2', 'default').fsRename, 'legacy');
    assert.equal(sockets.length, 1);

    // Pre-open 1006 triggers handshake inspection
    sockets[0].triggerClose(1006, '');
    await flushMicrotasks();

    // Restart occurs while inspection or ticket minting is held
    capStore.recordGatewayRestartCompleted('gw-r4-p1-2');
    if (holdPhase === 'inspection') {
      inspectGate.resolve();
    } else {
      ticketGate.resolve();
    }
    await flushMicrotasks(16);

    assert.equal(sockets.length, 2, `${holdPhase}: single ticket retry opens 2nd socket`);
    sockets[1].triggerOpen();
    await flushMicrotasks(16);

    const prof = capStore.getProfile('gw-r4-p1-2');
    const fsCap = capStore.getProfileCapabilities('gw-r4-p1-2', 'default').fsRename;
    assert.equal(
      prof.rawVersion,
      null,
      `${holdPhase}: post-restart ticket retry MUST NOT restore pre-restart rawVersion 0.22.5`,
    );
    assert.equal(
      fsCap,
      'unknown',
      `${holdPhase}: post-restart ticket retry MUST leave fsRename unknown instead of restoring legacy`,
    );
    pool.disconnectGateway('gw-r4-p1-2');
  }
});

test('R4-P2-2 (Core Sanitization): strips dotted Windows account paths and Unicode POSIX paths across zh and en while keeping 1.1.2', () => {
  const cases = [
    {
      input: 'Revoked at C:\\Users\\alice.smith\\skills\\alpha by policy',
      forbidden: ['C:\\Users', 'alice.smith', '\\skills\\alpha', 'skills\\alpha'],
    },
    {
      input: 'Revoked at /home/用户名/skills due to security policy',
      forbidden: ['/home/', '用户名', '用户名/skills', '/skills'],
    },
    {
      input: 'Failure at wss://private.example/ws /data/user/0/skills',
      forbidden: ['wss://', 'private.example', '/data/user/0/skills', 'user/0'],
    },
  ];

  for (const c of cases) {
    const cleaned = sanitizeCapabilityNoticeText(c.input);
    for (const bad of c.forbidden) {
      assert.ok(!cleaned.includes(bad), `sanitizeCapabilityNoticeText leaked "${bad}" in "${cleaned}"`);
    }

    for (const lang of ['zh', 'en']) {
      const restErr = classifySkillsRestError({ status: 409, detail: c.input }, '/api/skills/toggle', lang);
      const rpcErr = classifySkillsRpcError({ code: -32000, message: c.input }, lang);
      for (const bad of c.forbidden) {
        assert.ok(
          !restErr.userMessage.includes(bad),
          `REST(${lang}) leaked "${bad}" in "${restErr.userMessage}"`,
        );
        assert.ok(
          !rpcErr.userMessage.includes(bad),
          `RPC(${lang}) leaked "${bad}" in "${rpcErr.userMessage}"`,
        );
      }
    }
  }

  assert.ok(
    sanitizeCapabilityNoticeText('Requires Hermes Gateway 1.1.2 or newer').includes('1.1.2'),
    '3-segment SemVer 1.1.2 must be preserved',
  );
});
