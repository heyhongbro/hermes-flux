import assert from 'node:assert/strict';
import test from 'node:test';

import {
  arbitrateRoute,
  evaluateRouteMerge,
  shouldSwitchBackToDirect,
  sortRouteCandidates,
} from '../../dist/index.js';

test('sortRouteCandidates orders direct routes (custom-direct -> lan -> tailscale -> public -> p2p-direct) before relay', () => {
  const sorted = sortRouteCandidates([
    { kind: 'relay', target: 'https://inst_1.relay.hermes.internal' },
    { kind: 'p2p-direct', target: 'quic://203.0.113.5:4443' },
    { kind: 'public', target: 'https://fn.example.com:1519' },
    { kind: 'lan', target: 'http://192.168.1.20:9119' },
    { kind: 'custom-direct', target: 'https://gw.local' },
    { kind: 'tailscale', target: 'http://100.64.0.2:9119' },
  ]);
  assert.deepEqual(
    sorted.map((c) => c.kind),
    ['custom-direct', 'lan', 'tailscale', 'public', 'p2p-direct', 'relay'],
  );
});

test('arbitrateRoute picks direct route inside budget and skips relay', async () => {
  let relayProbed = false;
  const res = await arbitrateRoute({
    directBudgetMs: 100,
    candidates: [
      { kind: 'relay', target: 'https://inst_1.relay.hermes.internal' },
      { kind: 'lan', target: 'http://192.168.1.20:9119' },
    ],
    probe: async (cand) => {
      if (cand.kind === 'relay') relayProbed = true;
      return { ok: true, latencyMs: 12 };
    },
  });
  assert.equal(res.winner.kind, 'lan');
  assert.equal(res.fallbackUsed, false);
  assert.equal(relayProbed, false);
});

test('arbitrateRoute starts relay concurrently after directBudgetMs and falls back on slow/failing direct', async () => {
  const res = await arbitrateRoute({
    directBudgetMs: 1,
    candidates: [
      { kind: 'lan', target: 'http://192.168.1.20:9119' },
      { kind: 'relay', target: 'https://inst_1.relay.hermes.internal' },
    ],
    probe: async (cand, signal) => {
      if (cand.kind === 'lan') {
        await new Promise((resolve) => {
          if (signal.aborted) {
            resolve();
            return;
          }
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
        return { ok: false, latencyMs: 0, error: 'aborted' };
      }
      return { ok: true, latencyMs: 18 };
    },
  });
  assert.equal(res.winner.kind, 'relay');
  assert.equal(res.fallbackUsed, true);
});

test('shouldSwitchBackToDirect blocks switch during active streaming', () => {
  assert.equal(
    shouldSwitchBackToDirect({ activeKind: 'relay', directRecovered: true, isStreaming: true }),
    false,
  );
  assert.equal(
    shouldSwitchBackToDirect({ activeKind: 'relay', directRecovered: true, isStreaming: false }),
    true,
  );
  assert.equal(
    shouldSwitchBackToDirect({ activeKind: 'lan', directRecovered: true, isStreaming: false }),
    false,
  );
});

test('evaluateRouteMerge merges matching installId+fingerprint and blocks cloned installId collisions', () => {
  assert.equal(
    evaluateRouteMerge({
      existingInstallId: 'gw-1',
      incomingInstallId: 'gw-1',
      existingFingerprint: 'AA:BB',
      incomingFingerprint: 'aa:bb',
    }),
    'merge',
  );
  assert.equal(
    evaluateRouteMerge({
      existingInstallId: 'gw-1',
      incomingInstallId: 'gw-1',
      existingFingerprint: 'aa:bb',
      incomingFingerprint: 'cc:dd',
    }),
    'collision_block',
  );
  assert.equal(
    evaluateRouteMerge({
      existingInstallId: 'gw-1',
      incomingInstallId: 'gw-2',
      existingFingerprint: 'aa:bb',
      incomingFingerprint: 'aa:bb',
    }),
    'separate',
  );
});

test('L1: sortRouteCandidates orders custom-direct -> lan -> tailscale -> public -> relay and honors priority', () => {
  const ordered = sortRouteCandidates([
    { kind: 'relay', target: 'https://inst.relay.hermes.internal' },
    { kind: 'public', target: 'https://fn.example.com:1519' },
    { kind: 'custom-direct', target: 'https://gw.local:9119' },
    { kind: 'tailscale', target: 'http://100.64.0.2:9119' },
    { kind: 'lan', target: 'http://192.168.1.50:9119' },
  ]);
  assert.deepEqual(
    ordered.map((c) => c.kind),
    ['custom-direct', 'lan', 'tailscale', 'public', 'relay'],
  );

  const customPriority = sortRouteCandidates([
    { kind: 'custom-direct', target: 'https://slow.example.com', priority: 20 },
    { kind: 'custom-direct', target: 'https://fast.example.com', priority: 5 },
  ]);
  assert.deepEqual(
    customPriority.map((c) => c.target),
    ['https://fast.example.com', 'https://slow.example.com'],
  );
});

test('arbitrateRoute preserves typed probe metadata for winner and fallback paths', async () => {
  const directWin = await arbitrateRoute({
    candidates: [
      { kind: 'custom-direct', target: 'https://fn.example.com' },
      { kind: 'relay', target: 'https://inst.relay.hermes.internal' },
    ],
    directBudgetMs: 100,
    probe: async (cand) => ({
      ok: true,
      latencyMs: 12,
      metadata: { target: cand.target, kind: cand.kind },
    }),
  });
  assert.equal(directWin.winner.kind, 'custom-direct');
  assert.deepEqual(directWin.metadata, { target: 'https://fn.example.com', kind: 'custom-direct' });

  const relayFallback = await arbitrateRoute({
    candidates: [
      { kind: 'custom-direct', target: 'https://fn.example.com' },
      { kind: 'relay', target: 'https://inst.relay.hermes.internal' },
    ],
    directBudgetMs: 1,
    probe: async (cand, signal) => {
      if (cand.kind !== 'relay') {
        await new Promise((resolve) => {
          if (signal.aborted) {
            resolve();
            return;
          }
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
        return { ok: false, latencyMs: 0, error: 'timeout' };
      }
      return { ok: true, latencyMs: 35, metadata: { via: 'relay-pop' } };
    },
  });
  assert.equal(relayFallback.winner.kind, 'relay');
  assert.equal(relayFallback.fallbackUsed, true);
  assert.deepEqual(relayFallback.metadata, { via: 'relay-pop' });
});

test('arbitrateRoute prefers LAN over faster Public inside grace window, and falls back to Public when LAN blackholes', async (t) => {
  // 1. Public returns before LAN while grace window is open -> LAN still wins
  let resolveLan;
  let resolvePublic;
  const lanDeferred = new Promise((r) => { resolveLan = r; });
  const publicDeferred = new Promise((r) => { resolvePublic = r; });

  const lanWinPromise = arbitrateRoute({
    candidates: [
      { kind: 'public', target: 'https://fn.example.com:1519' },
      { kind: 'lan', target: 'http://192.168.1.50:9119' },
      { kind: 'relay', target: 'https://inst.relay.hermes.internal' },
    ],
    directBudgetMs: 500,
    directPriorityGraceMs: 200,
    probe: async (cand) => {
      if (cand.kind === 'public') return publicDeferred;
      if (cand.kind === 'lan') return lanDeferred;
      return { ok: true, latencyMs: 80 };
    },
  });
  resolvePublic({ ok: true, latencyMs: 5 });
  await Promise.resolve();
  await Promise.resolve();
  resolveLan({ ok: true, latencyMs: 30 });
  const lanWin = await lanWinPromise;
  assert.equal(lanWin.winner.kind, 'lan');
  assert.equal(lanWin.fallbackUsed, false);

  // 2. LAN blackholes, Public succeeds -> Public wins at grace window without hitting Relay
  let relayCalled = false;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const publicWinPromise = arbitrateRoute({
      candidates: [
        { kind: 'lan', target: 'http://192.168.1.50:9119' },
        { kind: 'public', target: 'https://fn.example.com:1519' },
        { kind: 'relay', target: 'https://inst.relay.hermes.internal' },
      ],
      directBudgetMs: 400,
      directPriorityGraceMs: 40,
      probe: async (cand, signal) => {
        if (cand.kind === 'lan') {
          await new Promise((resolve) => {
            if (signal.aborted) { resolve(); return; }
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
          return { ok: false, latencyMs: 0, error: 'aborted' };
        }
        if (cand.kind === 'public') {
          return { ok: true, latencyMs: 10 };
        }
        relayCalled = true;
        return { ok: true, latencyMs: 60 };
      },
    });
    await Promise.resolve();
    await Promise.resolve();
    t.mock.timers.tick(45);
    const publicWin = await publicWinPromise;
    assert.equal(publicWin.winner.kind, 'public');
    assert.equal(publicWin.fallbackUsed, false);
    assert.equal(relayCalled, false);
  } finally {
    t.mock.timers.reset();
  }
});

test('TC-SW-P1-02: custom-direct wins immediately with zero interference when relay candidate fails (CP outage)', async () => {
  const res = await arbitrateRoute({
    candidates: [
      { kind: 'relay', target: 'https://inst.relay.hermes.internal' },
      { kind: 'custom-direct', target: 'https://direct.home.arpa:9119' },
      { kind: 'lan', target: 'http://192.168.1.50:9119' },
    ],
    directBudgetMs: 100,
    probe: async (cand) => {
      if (cand.kind === 'relay') {
        return { ok: false, latencyMs: 0, error: '503 control-plane unavailable' };
      }
      return { ok: true, latencyMs: cand.kind === 'custom-direct' ? 14 : 25 };
    },
  });
  assert.equal(res.winner.kind, 'custom-direct');
  assert.equal(res.winner.target, 'https://direct.home.arpa:9119');
  assert.equal(res.fallbackUsed, false);
});
