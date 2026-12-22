import assert from 'node:assert/strict';
import test from 'node:test';

import {
  arbitrateRoute,
  evaluateRouteMerge,
  probeRouteQuality,
  ROUTE_PROBE_DEFAULTS,
  RouteHealthMonitor,
  scoreRouteSamples,
  shouldSwitchBackToDirect,
  shouldSwitchRoute,
  sortRouteCandidates,
} from '../../dist/index.js';

test('sortRouteCandidates retains deterministic tie-breaker order and honors priority', () => {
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

  const customPriority = sortRouteCandidates([
    { kind: 'custom-direct', target: 'https://slow.example.com', priority: 20 },
    { kind: 'custom-direct', target: 'https://fast.example.com', priority: 5 },
  ]);
  assert.deepEqual(
    customPriority.map((c) => c.target),
    ['https://fast.example.com', 'https://slow.example.com'],
  );
});

test('scoreRouteSamples computes median RTT, jitter weight 0.5, loss penalty, and tiers', () => {
  assert.equal(scoreRouteSamples([], 3), null);

  const healthy = scoreRouteSamples([24, 12, 18], 3);
  assert.ok(healthy);
  assert.equal(healthy.tier, 'healthy');
  assert.equal(healthy.lossCount, 0);
  assert.equal(healthy.lossRate, 0);
  assert.equal(healthy.medianRttMs, 18);
  assert.equal(healthy.jitterMs, 12);
  assert.equal(healthy.score, 24); // 18 + 12 * 0.5 + 0

  const degraded = scoreRouteSamples([20, 40], 3);
  assert.ok(degraded);
  assert.equal(degraded.tier, 'degraded');
  assert.equal(degraded.lossCount, 1);
  assert.equal(degraded.medianRttMs, 30);
  assert.equal(degraded.jitterMs, 20);
  assert.equal(degraded.score, 440); // 30 + 20 * 0.5 + 400

  const lastResort = scoreRouteSamples([25], 3);
  assert.ok(lastResort);
  assert.equal(lastResort.tier, 'last-resort');
  assert.equal(lastResort.lossCount, 2);
  assert.equal(lastResort.jitterMs, 0);
  assert.equal(lastResort.score, 2025); // 25 + 0 + 2000
});

test('arbitrateRoute races direct and relay in the same pool purely by quality score', async () => {
  const probeCalls = { lan: 0, relay: 0 };
  // Relay is healthy and fast (15ms); LAN is slow (120ms) and drops 1 packet -> Relay wins
  const relayWins = await arbitrateRoute({
    candidates: [
      { kind: 'lan', target: 'http://192.168.1.20:9119' },
      { kind: 'relay', target: 'https://inst_1.relay.hermes.internal' },
    ],
    probe: async (cand) => {
      if (cand.kind === 'lan') {
        probeCalls.lan += 1;
        if (probeCalls.lan === 2) {
          return { ok: false, latencyMs: 0, error: 'packet lost' };
        }
        return { ok: true, latencyMs: 120, metadata: { via: 'lan' } };
      }
      probeCalls.relay += 1;
      // Warmup has high cold TLS latency (500ms) which must be excluded from median RTT
      if (probeCalls.relay === 1) {
        return { ok: true, latencyMs: 500, metadata: { via: 'relay' } };
      }
      return { ok: true, latencyMs: 15, metadata: { via: 'relay' } };
    },
  });

  assert.equal(probeCalls.lan, 4); // 1 warmup + 3 samples
  assert.equal(probeCalls.relay, 4); // 1 warmup + 3 samples
  assert.equal(relayWins.winner.kind, 'relay');
  assert.equal(relayWins.fallbackUsed, true);
  assert.equal(relayWins.usedCache, false);
  assert.equal(relayWins.latencyMs, 15);
  assert.equal(relayWins.metrics?.lossCount, 0);
  assert.deepEqual(relayWins.metadata, { via: 'relay' });

  // Conversely, when LAN is healthy and faster than Relay, LAN wins
  const lanWins = await arbitrateRoute({
    candidates: [
      { kind: 'relay', target: 'https://inst_1.relay.hermes.internal' },
      { kind: 'lan', target: 'http://192.168.1.20:9119' },
    ],
    probe: async (cand) => ({
      ok: true,
      latencyMs: cand.kind === 'lan' ? 4 : 65,
      metadata: { via: cand.kind },
    }),
  });
  assert.equal(lanWins.winner.kind, 'lan');
  assert.equal(lanWins.fallbackUsed, false);
  assert.equal(lanWins.latencyMs, 4);
  assert.deepEqual(lanWins.metadata, { via: 'lan' });
});

test('probeRouteQuality eliminates warmup failures immediately and enforces 1200ms / 3000ms timeouts', async (t) => {
  let calls = 0;
  const warmupFailed = await probeRouteQuality({
    candidate: { kind: 'lan', target: 'http://192.168.1.50:9119' },
    probe: async () => {
      calls += 1;
      return { ok: false, latencyMs: 0, error: 'ECONNREFUSED' };
    },
  });
  assert.equal(warmupFailed.ok, false);
  assert.equal(calls, 1);

  // Use mock timers to deterministically verify 1200ms single probe timeout & 3000ms route budget
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    let attempt = 0;
    const probePromise = probeRouteQuality({
      candidate: { kind: 'public', target: 'https://fn.example.com' },
      singleProbeTimeoutMs: ROUTE_PROBE_DEFAULTS.singleProbeTimeoutMs,
      routeTotalTimeoutMs: ROUTE_PROBE_DEFAULTS.routeTotalTimeoutMs,
      probe: async (_cand, signal) => {
        attempt += 1;
        // Warmup succeeds immediately; Sample #1 hangs forever; Samples #2 and #3 succeed at 20ms
        if (attempt === 2) {
          return await new Promise((resolve) => {
            signal.addEventListener(
              'abort',
              () => resolve({ ok: false, latencyMs: 0, error: 'aborted' }),
              { once: true },
            );
          });
        }
        return { ok: true, latencyMs: 20 };
      },
    });

    // Advance microtasks until Sample #1 registers its 1200ms timer, then trigger timeout
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
    t.mock.timers.tick(1250);
    for (let i = 0; i < 12; i += 1) await Promise.resolve();

    const res = await probePromise;
    assert.equal(res.ok, true);
    assert.equal(attempt, 4);
    assert.equal(res.metrics?.lossCount, 1);
    assert.equal(res.metrics?.tier, 'degraded');
    assert.equal(res.metrics?.medianRttMs, 20);
  } finally {
    t.mock.timers.reset();
  }
});

test('arbitrateRoute uses cachedTarget fast-path (1200ms) and falls back to full multi-sample probe on cache failure', async (t) => {
  const calls = [];
  const cacheHit = await arbitrateRoute({
    cachedTarget: 'https://cached.example.com',
    candidates: [
      { kind: 'relay', target: 'https://inst_1.relay.hermes.internal' },
      { kind: 'public', target: 'https://cached.example.com' },
    ],
    probe: async (cand) => {
      calls.push(cand.target);
      return { ok: true, latencyMs: 22, metadata: { hit: true } };
    },
  });
  assert.equal(cacheHit.winner.target, 'https://cached.example.com');
  assert.equal(cacheHit.usedCache, true);
  assert.deepEqual(calls, ['https://cached.example.com']);

  // Cache fast-path times out after 1200ms -> falls back to parallel 1+3 probing across all candidates
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const fullCalls = [];
    const fallbackPromise = arbitrateRoute({
      cachedTarget: 'https://dead-cache.example.com',
      candidates: [
        { kind: 'public', target: 'https://dead-cache.example.com' },
        { kind: 'relay', target: 'https://inst_1.relay.hermes.internal' },
      ],
      probe: async (cand, signal) => {
        fullCalls.push(cand.target);
        if (cand.target === 'https://dead-cache.example.com') {
          return await new Promise((resolve) => {
            signal.addEventListener(
              'abort',
              () => resolve({ ok: false, latencyMs: 0, error: 'aborted' }),
              { once: true },
            );
          });
        }
        return { ok: true, latencyMs: 35 };
      },
    });

    // Flush microtasks so cache fast-path schedules its 1200ms timer
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
    t.mock.timers.tick(1250);
    // Flush microtasks so full parallel probe's dead-cache warmup schedules its 1200ms timer
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
    t.mock.timers.tick(1250);
    for (let i = 0; i < 12; i += 1) await Promise.resolve();

    const fallbackRes = await fallbackPromise;
    assert.equal(fallbackRes.usedCache, false);
    assert.equal(fallbackRes.winner.kind, 'relay');
    assert.equal(fallbackRes.latencyMs, 35);
    assert.ok(fullCalls.filter((x) => x === 'https://inst_1.relay.hermes.internal').length === 4);
  } finally {
    t.mock.timers.reset();
  }
});

test('shouldSwitchRoute enforces hysteresis (>=50ms & >=30%), loss upgrades, streaming lock, and 2m cooldown', () => {
  const currentOk = scoreRouteSamples([100, 100, 100], 3);
  const slightlyBetter = scoreRouteSamples([75, 75, 75], 3); // -25ms / -25% -> reject
  const clearlyBetter = scoreRouteSamples([50, 50, 50], 3); // -50ms / -50% -> approve
  const currentWithLoss = scoreRouteSamples([100, 100], 3); // score 500, loss 1
  const cleanZeroLoss = scoreRouteSamples([120, 120, 120], 3); // score 120, loss 0

  assert.equal(shouldSwitchRoute({ currentMetrics: currentOk, candidateMetrics: slightlyBetter }), false);
  assert.equal(shouldSwitchRoute({ currentMetrics: currentOk, candidateMetrics: clearlyBetter, nowMs: 500_000 }), true);

  // Blocked while streaming
  assert.equal(
    shouldSwitchRoute({ currentMetrics: currentOk, candidateMetrics: clearlyBetter, isStreaming: true }),
    false,
  );
  // Blocked during 2-minute switch cooldown
  assert.equal(
    shouldSwitchRoute({
      currentMetrics: currentOk,
      candidateMetrics: clearlyBetter,
      lastSwitchAtMs: 500_000,
      nowMs: 560_000,
    }),
    false,
  );
  // Allowed once cooldown elapses
  assert.equal(
    shouldSwitchRoute({
      currentMetrics: currentOk,
      candidateMetrics: clearlyBetter,
      lastSwitchAtMs: 500_000,
      nowMs: 625_000,
    }),
    true,
  );
  // Lossy -> clean 0-loss route allowed
  assert.equal(
    shouldSwitchRoute({ currentMetrics: currentWithLoss, candidateMetrics: cleanZeroLoss }),
    true,
  );
});

test('RouteHealthMonitor triggers on 3x >600ms or >=2/5 loss, backs off (2m->5m->10m) on all-bad, and resets on network change', () => {
  const monitor = new RouteHealthMonitor();

  // Single 850ms jitter spike must not trigger
  assert.equal(monitor.recordSample({ ok: true, rttMs: 850, nowMs: 1_000 }).degraded, false);
  assert.equal(monitor.recordSample({ ok: true, rttMs: 40, nowMs: 2_000 }).degraded, false);

  // 3 consecutive >600ms pings trigger high-rtt degradation
  assert.equal(monitor.recordSample({ ok: true, rttMs: 650, nowMs: 10_000 }).degraded, false);
  assert.equal(monitor.recordSample({ ok: true, rttMs: 700, nowMs: 20_000 }).degraded, false);
  const highRtt = monitor.recordSample({ ok: true, rttMs: 620, nowMs: 30_000 });
  assert.equal(highRtt.degraded, true);
  assert.equal(highRtt.reason, 'high-rtt');

  // Reprobe fails to find a better route -> enters 2m backoff (30_000 + 120_000 = 150_000)
  monitor.recordReprobeOutcome({ switched: false, nowMs: 30_000 });
  assert.equal(monitor.getBackoffUntilMs(), 150_000);

  // High RTT during backoff is suppressed
  monitor.recordSample({ ok: true, rttMs: 700, nowMs: 60_000 });
  monitor.recordSample({ ok: true, rttMs: 700, nowMs: 70_000 });
  const suppressed = monitor.recordSample({ ok: true, rttMs: 700, nowMs: 80_000 });
  assert.equal(suppressed.degraded, false);
  assert.equal(suppressed.suppressedByBackoff, true);

  // Severe packet loss (>=2 in 5 samples) bypasses high-RTT backoff for rapid escape
  assert.equal(monitor.recordSample({ ok: false, nowMs: 90_000 }).degraded, false);
  const lossEsc = monitor.recordSample({ ok: false, nowMs: 100_000 });
  assert.equal(lossEsc.degraded, true);
  assert.equal(lossEsc.reason, 'packet-loss');

  // Network change clears backoff & failure counts immediately
  monitor.recordReprobeOutcome({ switched: false, nowMs: 100_000 }); // 5m backoff now
  assert.equal(monitor.getAllBadFailureCount(), 2);
  monitor.onNetworkChange();
  assert.equal(monitor.getAllBadFailureCount(), 0);
  assert.equal(monitor.getBackoffUntilMs(), 0);
});

test('shouldSwitchBackToDirect blocks switch during active streaming', () => {
  assert.equal(shouldSwitchBackToDirect({ activeKind: 'relay', directRecovered: true, isStreaming: true }), false);
  assert.equal(shouldSwitchBackToDirect({ activeKind: 'relay', directRecovered: true, isStreaming: false }), true);
  assert.equal(shouldSwitchBackToDirect({ activeKind: 'lan', directRecovered: true, isStreaming: false }), false);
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

test('routeArbitrator edge branches: empty/failing candidates, tie-breakers, last-resort isolation, abort signals, and 10m backoff cap', async (t) => {
  await assert.rejects(() => arbitrateRoute({ candidates: [], probe: async () => ({ ok: true, latencyMs: 1 }) }), /No route candidates/);

  await assert.rejects(
    () =>
      arbitrateRoute({
        cachedTarget: 'https://not-in-list.example.com',
        candidates: [{ kind: 'lan', target: 'http://192.168.1.9:9119' }],
        probe: async () => {
          throw new Error('boom');
        },
      }),
    /All routes failed/,
  );

  // Equal score tie-breaker falls back to ROUTE_PRIORITY_ORDER then priority, and last-resort ranks strictly after degraded
  let lanCalls = 0;
  const ranked = await arbitrateRoute({
    warmup: false,
    candidates: [
      { kind: 'relay', target: 'https://r.relay.hermes.internal', priority: 5 },
      { kind: 'lan', target: 'http://192.168.1.10:9119', priority: 2 },
      { kind: 'custom-direct', target: 'https://c1.example.com', priority: 10 },
      { kind: 'custom-direct', target: 'https://c2.example.com', priority: 1 },
    ],
    probe: async (cand) => {
      if (cand.kind === 'lan') {
        lanCalls += 1;
        return lanCalls === 1 ? { ok: true, latencyMs: 5 } : { ok: false, latencyMs: 0, error: 'drop' };
      }
      return { ok: true, latencyMs: 25 };
    },
  });
  assert.equal(ranked.winner.target, 'https://c2.example.com');
  assert.ok(ranked.allResults?.some((r) => r.candidate.kind === 'lan' && r.metrics?.tier === 'last-resort'));

  // Non-last-resort must not switch to last-resort; currentMetrics === null allows switch
  const degradedCurrent = scoreRouteSamples([40, 60], 3);
  const lastResortCand = scoreRouteSamples([10], 3);
  assert.equal(shouldSwitchRoute({ currentMetrics: degradedCurrent, candidateMetrics: lastResortCand }), false);
  assert.equal(shouldSwitchRoute({ currentMetrics: null, candidateMetrics: lastResortCand }), true);

  // Pre-aborted outerSignal & total route budget exhaustion
  const ac = new AbortController();
  ac.abort();
  const preAborted = await probeRouteQuality({
    candidate: { kind: 'lan', target: 'http://192.168.1.1:9119' },
    outerSignal: ac.signal,
    probe: async () => ({ ok: true, latencyMs: 5 }),
  });
  assert.equal(preAborted.ok, false);

  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    let n = 0;
    const budgetP = probeRouteQuality({
      candidate: { kind: 'public', target: 'https://slow-budget.example.com' },
      sampleCount: 3,
      singleProbeTimeoutMs: 1200,
      routeTotalTimeoutMs: 2000,
      probe: async (_c, sig) => {
        n += 1;
        if (n === 1) return { ok: true, latencyMs: 10 };
        return await new Promise((resolve) => {
          sig.addEventListener('abort', () => resolve({ ok: false, latencyMs: 0, error: 'aborted' }), { once: true });
        });
      },
    });
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
    t.mock.timers.tick(2100);
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
    const budgetRes = await budgetP;
    assert.equal(budgetRes.ok, false);
  } finally {
    t.mock.timers.reset();
  }

  // RouteHealthMonitor sliding window >5 eviction, getRecentQualityMetrics, and 10m backoff cap
  const mon = new RouteHealthMonitor();
  assert.equal(mon.getRecentQualityMetrics(), null);
  for (let i = 0; i < 6; i += 1) {
    mon.recordSample({ ok: true, rttMs: 30 + i * 10, nowMs: 1_000 + i * 1000 });
  }
  const recent = mon.getRecentQualityMetrics();
  assert.ok(recent && recent.sampleCount === 5);

  mon.recordReprobeOutcome({ switched: false, nowMs: 10_000 }); // +120_000
  mon.recordReprobeOutcome({ switched: false, nowMs: 200_000 }); // +300_000
  mon.recordReprobeOutcome({ switched: false, nowMs: 600_000 }); // +600_000 (capped)
  mon.recordReprobeOutcome({ switched: false, nowMs: 1_300_000 }); // still +600_000
  assert.equal(mon.getBackoffUntilMs(), 1_900_000);

  // Independent hysteresis checks: delta >= 50 & ratio < 0.30 -> false; ratio >= 0.30 & delta < 50 -> false
  const m400 = scoreRouteSamples([400, 400, 400], 3);
  const m340 = scoreRouteSamples([340, 340, 340], 3); // delta 60, ratio 15%
  const m100 = scoreRouteSamples([100, 100, 100], 3);
  const m60 = scoreRouteSamples([60, 60, 60], 3); // delta 40, ratio 40%
  assert.equal(shouldSwitchRoute({ currentMetrics: m400, candidateMetrics: m340 }), false);
  assert.equal(shouldSwitchRoute({ currentMetrics: m100, candidateMetrics: m60 }), false);
  // Lossy current (score 500) -> clean 0-loss candidate worse than current (score 550) -> false
  assert.equal(
    shouldSwitchRoute({ currentMetrics: scoreRouteSamples([100, 100], 3), candidateMetrics: scoreRouteSamples([550, 550, 550], 3) }),
    false,
  );

  // Exact rttMs === 600 must NOT count as > 600ms; switched: true updates getLastSwitchAtMs
  const exact600Mon = new RouteHealthMonitor();
  exact600Mon.recordSample({ ok: true, rttMs: 600, nowMs: 1_000 });
  exact600Mon.recordSample({ ok: true, rttMs: 600, nowMs: 2_000 });
  assert.equal(exact600Mon.recordSample({ ok: true, rttMs: 600, nowMs: 3_000 }).degraded, false);
  exact600Mon.recordReprobeOutcome({ switched: true, nowMs: 42_000 });
  assert.equal(exact600Mon.getLastSwitchAtMs(), 42_000);

  // All last-resort fallback & mid-flight outerSignal abort
  const perKindCalls = { lan: 0, relay: 0 };
  const allLastResort = await arbitrateRoute({
    warmup: false,
    candidates: [
      { kind: 'lan', target: 'http://192.168.1.1:9119' },
      { kind: 'relay', target: 'https://r.relay.hermes.internal' },
    ],
    probe: async (cand) => {
      perKindCalls[cand.kind] += 1;
      return perKindCalls[cand.kind] === 1
        ? { ok: true, latencyMs: cand.kind === 'relay' ? 15 : 40 }
        : { ok: false, latencyMs: 0, error: 'drop' };
    },
  });
  assert.equal(allLastResort.metrics?.tier, 'last-resort');
  assert.equal(allLastResort.winner.kind, 'relay');

  const midAc = new AbortController();
  const midAbortRes = await probeRouteQuality({
    candidate: { kind: 'lan', target: 'http://192.168.1.2:9119' },
    outerSignal: midAc.signal,
    probe: async (_c, sig) => {
      queueMicrotask(() => midAc.abort());
      return await new Promise((resolve) => {
        sig.addEventListener('abort', () => resolve({ ok: false, latencyMs: 0, error: 'aborted' }), { once: true });
      });
    },
  });
  assert.equal(midAbortRes.ok, false);
});

test('probeRouteQuality stops immediately when prepare, warmup, or sample returns terminal: true', async () => {
  let probeCalls = 0;
  const prepTerminal = await probeRouteQuality({
    candidate: { kind: 'lan', target: 'http://192.168.1.10:9119' },
    prepareCandidate: async () => ({ ok: false, error: 'AUTH_REQUIRED', terminal: true }),
    probe: async () => {
      probeCalls += 1;
      return { ok: true, latencyMs: 10 };
    },
  });
  assert.equal(prepTerminal.ok, false);
  assert.equal(prepTerminal.terminal, true);
  assert.equal(prepTerminal.error, 'AUTH_REQUIRED');
  assert.equal(probeCalls, 0);

  let warmupCalls = 0;
  const warmupTerminal = await probeRouteQuality({
    candidate: { kind: 'lan', target: 'http://192.168.1.11:9119' },
    warmup: true,
    probe: async () => {
      warmupCalls += 1;
      return { ok: false, latencyMs: 12, error: 'HTTP 401', terminal: true };
    },
  });
  assert.equal(warmupTerminal.ok, false);
  assert.equal(warmupTerminal.terminal, true);
  assert.equal(warmupCalls, 1);

  let sampleCalls = 0;
  const sampleTerminal = await probeRouteQuality({
    candidate: { kind: 'lan', target: 'http://192.168.1.12:9119' },
    warmup: true,
    sampleCount: 3,
    probe: async () => {
      sampleCalls += 1;
      if (sampleCalls === 1) return { ok: true, latencyMs: 10 };
      return { ok: false, latencyMs: 11, error: 'Missing credentials', terminal: true };
    },
  });
  assert.equal(sampleTerminal.ok, false);
  assert.equal(sampleTerminal.terminal, true);
  assert.equal(sampleTerminal.error, 'Missing credentials');
  assert.equal(sampleCalls, 2);
});

test('arbitrateRoute aborts sibling candidates immediately on terminal failure and skips cached retry', async () => {
  let relayAborted = false;
  let cachedRetryCalls = 0;

  await assert.rejects(
    () =>
      arbitrateRoute({
        candidates: [
          { kind: 'custom-direct', target: 'http://192.168.1.99:9119' },
          { kind: 'lan', target: 'http://192.168.1.20:9119' },
          { kind: 'relay', target: 'https://inst_term.relay.hermes.internal' },
        ],
        cachedTarget: 'http://192.168.1.99:9119',
        fastWinnerGraceMs: 0,
        prepareCandidate: async (cand, signal) => {
          if (cand.kind !== 'relay') return { ok: true };
          return await new Promise((resolve) => {
            signal.addEventListener(
              'abort',
              () => {
                relayAborted = true;
                resolve({ ok: false, error: 'aborted' });
              },
              { once: true },
            );
          });
        },
        probe: async (cand) => {
          if (cand.kind === 'custom-direct') {
            cachedRetryCalls += 1;
            return { ok: false, latencyMs: 5, error: 'temp fail' };
          }
          if (cand.kind === 'lan') {
            return { ok: false, latencyMs: 8, error: 'auth_required_terminal', terminal: true };
          }
          return { ok: true, latencyMs: 50 };
        },
      }),
    /auth_required_terminal/,
  );
  assert.equal(relayAborted, true, 'sibling relay prepare must be aborted immediately');
  assert.equal(cachedRetryCalls, 1, 'terminal failure must skip retryFailedCached');

  let batchLaunched = false;
  await assert.rejects(
    () =>
      arbitrateRoute({
        candidates: [
          { kind: 'lan', target: 'http://192.168.1.21:9119' },
          { kind: 'relay', target: 'https://inst_term2.relay.hermes.internal' },
        ],
        cachedTarget: 'http://192.168.1.21:9119',
        probe: async (cand) => {
          if (cand.kind === 'relay') {
            batchLaunched = true;
            return { ok: true, latencyMs: 20 };
          }
          return { ok: false, latencyMs: 4, error: 'cached_401_terminal', terminal: true };
        },
      }),
    /cached_401_terminal/,
  );
  assert.equal(batchLaunched, false, 'cached terminal failure must not fall through to primaryBatch');
});
