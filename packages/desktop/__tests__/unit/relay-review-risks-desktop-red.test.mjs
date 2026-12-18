import assert from 'node:assert/strict';
import test from 'node:test';

import { createMediaResolver } from '../../dist/renderer/services/mediaResolver.mjs';

test('RISK-P1-6c: mediaResolver Relay concurrency waiter queue skips aborted requests when AbortSignal fires', async () => {
  const state = {
    platform: 'win32',
    gatewayUrl: 'https://inst_media_q.relay.hermes.internal',
    profileName: 'default',
    activeSessionId: 'sess-q',
    messages: [],
  };

  const startedPaths = [];
  const deferredByPath = new Map();

  const resolver = createMediaResolver({
    getState: () => state,
    getGatewayClient: () => null,
    getDesktopApi: () => ({
      httpProxy: async (opts) => {
        startedPaths.push(opts.path);
        return await new Promise((resolve) => {
          deferredByPath.set(opts.path, () => resolve('data:image/png;base64,R0lGODlh'));
        });
      },
    }),
  });

  // Occupy all 3 desktop Relay concurrency slots
  const p1 = resolver.resolveMediaUrl('/img/1.png');
  const p2 = resolver.resolveMediaUrl('/img/2.png');
  const p3 = resolver.resolveMediaUrl('/img/3.png');
  for (let i = 0; i < 20 && startedPaths.length < 3; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
  }
  assert.equal(startedPaths.length, 3, 'expected 3 active Relay slots filled');

  // Queue #4 (with AbortSignal) and #5 behind the full concurrency semaphore
  const ac = new AbortController();
  const p4 = resolver.resolveMediaUrl('/img/4-stale.png', { signal: ac.signal });
  const p5 = resolver.resolveMediaUrl('/img/5-live.png');

  // Abort #4 while it is still waiting in relayWaiters
  ac.abort();

  // Release slot #1 -> #4 must NOT consume a slot or invoke httpProxy; #5 should start immediately
  for (const [k, resolveFn] of deferredByPath.entries()) {
    if (k.includes('1.png')) {
      resolveFn();
      deferredByPath.delete(k);
    }
  }
  for (let i = 0; i < 20 && !startedPaths.some((p) => p.includes('5-live.png')); i += 1) {
    await new Promise((r) => setTimeout(r, 0));
  }

  const staleStarted = startedPaths.some((p) => p.includes('4-stale.png'));

  // Drain any remaining deferred requests (including #5 after it enters httpProxy) so all promises settle cleanly
  for (let round = 0; round < 10; round += 1) {
    if (deferredByPath.size > 0) {
      for (const [k, resolveFn] of Array.from(deferredByPath.entries())) {
        deferredByPath.delete(k);
        resolveFn();
      }
    }
    await new Promise((r) => setTimeout(r, 0));
  }
  await Promise.allSettled([p1, p2, p3, p4, p5]);

  assert.equal(
    staleStarted,
    false,
    `aborted queued media request /img/4-stale.png still invoked httpProxy (startedPaths=${JSON.stringify(startedPaths)})`,
  );
  const res4 = await p4;
  assert.equal(res4, null, 'aborted queued media request must resolve null');
});
