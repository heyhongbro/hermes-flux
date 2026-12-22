import test from 'node:test';
import assert from 'node:assert/strict';
import { createGatewayPluginUpdateService } from '../../dist/renderer/services/gatewayPluginUpdateService.mjs';

function createBaseService(overrides = {}) {
  const rpcCalls = [];
  const restCalls = [];
  let manifestVersion = '0.1.13';
  const service = createGatewayPluginUpdateService({
    getGateways: () => [{ id: 'gw_1', name: 'GW 1', enabled: true, hasRelay: true, status: 'connected' }],
    getClient: () => ({
      async request(method, params, timeoutMs) {
        rpcCalls.push({ method, params, timeoutMs });
        if (overrides.onRpc) return overrides.onRpc(method, params, timeoutMs);
        return {};
      },
    }),
    restProxy: async (gwId, req) => {
      restCalls.push({ gwId, req });
      if (overrides.onRest) return overrides.onRest(gwId, req);
      return null;
    },
    waitForGatewayReady: async () => true,
    fetchLatestManifest: async () => (overrides.manifest === undefined ? { version: manifestVersion, tag: `v${manifestVersion}` } : overrides.manifest),
    onStateChange: overrides.onStateChange ?? (() => {}),
    t: (k) => k,
    now: overrides.now ?? (() => 10_000),
    pollIntervalMs: 0,
    restartPollBudgetMs: 1_000,
    ...overrides.deps,
  });
  return {
    service,
    rpcCalls,
    restCalls,
    setManifestVersion: (v) => {
      manifestVersion = v;
    },
  };
}

test('fast path: /status returns installed+version -> resolves available with zero plugins.manage calls', async () => {
  const ctx = createBaseService({
    onRest: async (_gwId, req) => {
      if (req.path === '/api/plugins/hermes-flux-relay/status') {
        return { installed: true, enrolled: true, pluginVersion: '0.1.12' };
      }
      return {};
    },
  });
  try {
    const res = await ctx.service.checkGateway('gw_1');
    assert.equal(res?.installed, true);
    assert.equal(res?.currentVersion, '0.1.12');
    assert.equal(res?.latestVersion, '0.1.13');
    assert.equal(res?.updateAvailable, true);
    assert.equal(res?.autoUpdateSupported, true);
    assert.equal(res?.phase, 'available');
    assert.equal(ctx.rpcCalls.length, 0);
    assert.equal(ctx.restCalls.length, 1);
    assert.equal(ctx.restCalls[0].req.method, 'GET');
    assert.equal(ctx.restCalls[0].req.path, '/api/plugins/hermes-flux-relay/status');
    assert.equal(ctx.restCalls[0].req.noRetry, true);
  } finally {
    ctx.service.dispose();
  }
});

test('fast path: /status matches latest.json -> resolves up_to_date with zero plugins.manage calls', async () => {
  const ctx = createBaseService({
    manifest: { version: '0.1.12', tag: 'v0.1.12' },
    onRest: async () => ({ installed: true, pluginVersion: '0.1.12' }),
  });
  try {
    const res = await ctx.service.checkGateway('gw_1');
    assert.equal(res?.installed, true);
    assert.equal(res?.currentVersion, '0.1.12');
    assert.equal(res?.updateAvailable, false);
    assert.equal(res?.phase, 'up_to_date');
    assert.equal(ctx.rpcCalls.length, 0);
  } finally {
    ctx.service.dispose();
  }
});

test('fallback: /status 404 or invalid payloads fall back to plugins.manage list', async () => {
  const cases = [
    async () => {
      throw new Error('HTTP 404 Not Found');
    },
    async () => ({ installed: false, pluginVersion: '0.1.12' }),
    async () => ({ installed: true, pluginVersion: '   ' }),
    async () => 'not-an-object',
  ];
  for (const onRest of cases) {
    const ctx = createBaseService({
      manifest: { version: '0.1.12', tag: 'v0.1.12' },
      onRest,
      onRpc: async (method, params) => {
        if (method === 'plugins.manage' && params?.action === 'list') {
          return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.12', source: 'git', status: 'enabled' }] };
        }
        return {};
      },
    });
    try {
      const res = await ctx.service.checkGateway('gw_1', { force: true });
      assert.equal(res?.installed, true);
      assert.equal(res?.phase, 'up_to_date');
      assert.deepEqual(
        ctx.rpcCalls.map((c) => [c.method, c.params?.action]),
        [['plugins.manage', 'list']],
      );
    } finally {
      ctx.service.dispose();
    }
  }
});

test('fallback: /status hanging past 4s falls back cleanly to plugins.manage list via virtual timer', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ctx = createBaseService({
    manifest: { version: '0.1.12', tag: 'v0.1.12' },
    onRest: () => new Promise(() => {}),
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.12', source: 'git', status: 'enabled' }] };
      }
      return {};
    },
  });
  try {
    const pending = ctx.service.checkGateway('gw_1');
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    assert.equal(ctx.rpcCalls.length, 0);
    t.mock.timers.tick(4_000);
    const res = await pending;
    assert.equal(res?.installed, true);
    assert.equal(res?.phase, 'up_to_date');
    assert.deepEqual(
      ctx.rpcCalls.map((c) => [c.method, c.params?.action]),
      [['plugins.manage', 'list']],
    );
  } finally {
    ctx.service.dispose();
    t.mock.timers.reset();
  }
});

test('timeout fallback: plugins.manage list timeout falls back to in-memory plugins.list and normalizes "?" version', async () => {
  // 1. Installed with version '?' -> normalized to null, nativeManageSupported: true
  const ctx1 = createBaseService({
    manifest: { version: '0.1.12', tag: 'v0.1.12' },
    onRest: async () => {
      throw new Error('HTTP 404');
    },
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        throw new Error("RPC request 'plugins.manage' with id 7 timed out after 12000ms");
      }
      if (method === 'plugins.list') {
        return { plugins: [{ name: 'hermes-flux-relay', version: '?', enabled: true }] };
      }
      if (method === 'plugins.manage' && params?.action === 'check') {
        throw new Error('check unreachable');
      }
      return {};
    },
  });
  try {
    const res = await ctx1.service.checkGateway('gw_1');
    assert.equal(res?.installed, true);
    assert.equal(res?.currentVersion, null);
    assert.equal(res?.nativeManageSupported, true);
    assert.equal(res?.phase, 'up_to_date');
    assert.deepEqual(
      ctx1.rpcCalls.map((c) => [c.method, c.params?.action ?? null]),
      [
        ['plugins.manage', 'list'],
        ['plugins.list', null],
        ['plugins.manage', 'check'],
      ],
    );
  } finally {
    ctx1.service.dispose();
  }

  // 2. Empty plugins.list -> confirmed not installed (not failed)
  const ctx2 = createBaseService({
    onRest: async () => null,
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        throw new Error("RPC request 'plugins.manage' timed out after 12000ms");
      }
      if (method === 'plugins.list') return { plugins: [] };
      return {};
    },
  });
  try {
    const res = await ctx2.service.checkGateway('gw_1');
    assert.equal(res?.installed, false);
    assert.equal(res?.phase, 'up_to_date');
    assert.equal(res?.nativeManageSupported, true);
  } finally {
    ctx2.service.dispose();
  }

  // 3. plugins.list also throws -> failed with error message
  const ctx3 = createBaseService({
    onRest: async () => null,
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        throw new Error("RPC request 'plugins.manage' timed out after 12000ms");
      }
      if (method === 'plugins.list') throw new Error('plugins.list crashed');
      return {};
    },
  });
  try {
    const res = await ctx3.service.checkGateway('gw_1');
    assert.equal(res?.installed, false);
    assert.equal(res?.phase, 'failed');
    assert.equal(res?.errorMessage, 'plugins.list crashed');
  } finally {
    ctx3.service.dispose();
  }
});

test('finalizeUpdatedState prefers /status fast path and skips plugins.manage list after update', async () => {
  let installedVersion = '0.1.12';
  const ctx = createBaseService({
    manifest: { version: '0.1.13', tag: 'v0.1.13' },
    onRest: async (_gwId, req) => {
      if (req.path === '/api/plugins/hermes-flux-relay/status') {
        return { installed: true, pluginVersion: installedVersion };
      }
      return {};
    },
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'update') {
        installedVersion = '0.1.13';
        return { ok: true, restart_required: false };
      }
      return {};
    },
  });
  try {
    await ctx.service.checkGateway('gw_1');
    const updated = await ctx.service.startUpdate('gw_1');
    assert.equal(updated?.phase, 'updated');
    assert.equal(updated?.currentVersion, '0.1.13');
    assert.equal(
      ctx.rpcCalls.some((c) => c.method === 'plugins.manage' && c.params?.action === 'list'),
      false,
    );
  } finally {
    ctx.service.dispose();
  }
});
