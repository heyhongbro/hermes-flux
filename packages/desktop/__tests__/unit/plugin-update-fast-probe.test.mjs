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

test('fast list succeeds -> zero /status REST calls (avoids spurious 404/502)', async () => {
  const ctx = createBaseService({
    manifest: { version: '0.1.12', tag: 'v0.1.12' },
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.12', source: 'git', status: 'enabled' }] };
      }
      return {};
    },
  });
  try {
    const res = await ctx.service.checkGateway('gw_1');
    assert.equal(res?.installed, true);
    assert.equal(res?.currentVersion, '0.1.12');
    assert.equal(res?.phase, 'up_to_date');
    assert.equal(ctx.restCalls.length, 0);
    assert.deepEqual(
      ctx.rpcCalls.map((c) => [c.method, c.params?.action]),
      [['plugins.manage', 'list']],
    );
  } finally {
    ctx.service.dispose();
  }
});

test('timeout fallback: plugins.manage list timeout falls back to /status first and resolves available/up_to_date', async () => {
  const ctxAvail = createBaseService({
    manifest: { version: '0.1.13', tag: 'v0.1.13' },
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        throw new Error("RPC request 'plugins.manage' with id 3 timed out after 12000ms");
      }
      return {};
    },
    onRest: async (_gwId, req) => {
      if (req.path === '/api/plugins/hermes-flux-relay/status') {
        return { installed: true, enrolled: true, pluginVersion: '0.1.12' };
      }
      return {};
    },
  });
  try {
    const res = await ctxAvail.service.checkGateway('gw_1');
    assert.equal(res?.installed, true);
    assert.equal(res?.currentVersion, '0.1.12');
    assert.equal(res?.latestVersion, '0.1.13');
    assert.equal(res?.updateAvailable, true);
    assert.equal(res?.autoUpdateSupported, true);
    assert.equal(res?.phase, 'available');
    assert.equal(ctxAvail.restCalls.length, 1);
    assert.equal(ctxAvail.restCalls[0].req.method, 'GET');
    assert.equal(ctxAvail.restCalls[0].req.path, '/api/plugins/hermes-flux-relay/status');
    assert.equal(ctxAvail.restCalls[0].req.noRetry, true);
    assert.deepEqual(
      ctxAvail.rpcCalls.map((c) => [c.method, c.params?.action]),
      [['plugins.manage', 'list']],
    );
  } finally {
    ctxAvail.service.dispose();
  }

  const ctxUpToDate = createBaseService({
    manifest: { version: '0.1.12', tag: 'v0.1.12' },
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        throw new Error("RPC request 'plugins.manage' timed out after 12000ms");
      }
      return {};
    },
    onRest: async () => ({ installed: true, pluginVersion: '0.1.12' }),
  });
  try {
    const res = await ctxUpToDate.service.checkGateway('gw_1');
    assert.equal(res?.installed, true);
    assert.equal(res?.phase, 'up_to_date');
    assert.deepEqual(
      ctxUpToDate.rpcCalls.map((c) => [c.method, c.params?.action]),
      [['plugins.manage', 'list']],
    );
  } finally {
    ctxUpToDate.service.dispose();
  }
});

test('timeout fallback: list timeout + /status 404 or invalid payloads fall back to plugins.list and normalize "?"', async () => {
  const badRestCases = [
    async () => {
      throw new Error('HTTP 404 Not Found');
    },
    async () => ({ installed: false, pluginVersion: '0.1.12' }),
    async () => ({ installed: true, pluginVersion: '   ' }),
    async () => 'not-an-object',
  ];
  for (const onRest of badRestCases) {
    const ctx = createBaseService({
      manifest: { version: '0.1.12', tag: 'v0.1.12' },
      onRest,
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
      const res = await ctx.service.checkGateway('gw_1', { force: true });
      assert.equal(res?.installed, true);
      assert.equal(res?.currentVersion, null);
      assert.equal(res?.nativeManageSupported, true);
      assert.equal(res?.phase, 'up_to_date');
      assert.deepEqual(
        ctx.rpcCalls.map((c) => [c.method, c.params?.action ?? null]),
        [
          ['plugins.manage', 'list'],
          ['plugins.list', null],
          ['plugins.manage', 'check'],
        ],
      );
    } finally {
      ctx.service.dispose();
    }
  }

  // Empty plugins.list -> confirmed not installed (not failed)
  const ctxEmpty = createBaseService({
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
    const res = await ctxEmpty.service.checkGateway('gw_1');
    assert.equal(res?.installed, false);
    assert.equal(res?.phase, 'up_to_date');
    assert.equal(res?.nativeManageSupported, true);
  } finally {
    ctxEmpty.service.dispose();
  }

  // plugins.list also throws -> failed with error message
  const ctxErr = createBaseService({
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
    const res = await ctxErr.service.checkGateway('gw_1');
    assert.equal(res?.installed, false);
    assert.equal(res?.phase, 'failed');
    assert.equal(res?.errorMessage, 'plugins.list crashed');
  } finally {
    ctxErr.service.dispose();
  }
});

test('timeout fallback: /status hanging past 4s falls back cleanly to plugins.list via virtual timer', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ctx = createBaseService({
    manifest: { version: '0.1.12', tag: 'v0.1.12' },
    onRest: () => new Promise(() => {}),
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        throw new Error("RPC request 'plugins.manage' timed out after 12000ms");
      }
      if (method === 'plugins.list') {
        return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.12', enabled: true }] };
      }
      return {};
    },
  });
  try {
    const pending = ctx.service.checkGateway('gw_1');
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    assert.equal(ctx.rpcCalls.length, 1);
    assert.equal(ctx.restCalls.length, 1);
    t.mock.timers.tick(4_000);
    const res = await pending;
    assert.equal(res?.installed, true);
    assert.equal(res?.currentVersion, '0.1.12');
    assert.equal(res?.phase, 'up_to_date');
    assert.deepEqual(
      ctx.rpcCalls.map((c) => [c.method, c.params?.action ?? null]),
      [
        ['plugins.manage', 'list'],
        ['plugins.list', null],
        ['plugins.manage', 'check'],
      ],
    );
  } finally {
    ctx.service.dispose();
    t.mock.timers.reset();
  }
});

test('self_cloned provenance: git row with installed_sha still calls plugins.manage check', async () => {
  const ctx = createBaseService({
    manifest: { version: '0.1.10', tag: 'v0.1.10' },
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        return {
          plugins: [{
            name: 'hermes-flux-relay',
            version: '0.1.9',
            source: 'git',
            installed_sha: '1111111111111111111111111111111111111111',
          }],
        };
      }
      if (method === 'plugins.manage' && params?.action === 'check') {
        return {
          check_results: [{
            name: 'hermes-flux-relay',
            class: 'self_cloned',
            current: '1111111111111111111111111111111111111111',
            latest: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
            update_available: true,
            reason: 'Editable install linked to /opt/dev/hermes-flux-relay-plugin',
          }],
        };
      }
      return {};
    },
  });
  try {
    const res = await ctx.service.checkGateway('gw_1');
    assert.equal(res?.provenanceClass, 'self_cloned');
    assert.equal(res?.phase, 'manual_required');
    assert.equal(res?.reason, 'Editable install linked to /opt/dev/hermes-flux-relay-plugin');
    assert.equal(ctx.restCalls.length, 0);
    assert.deepEqual(
      ctx.rpcCalls.map((c) => [c.method, c.params?.action]),
      [
        ['plugins.manage', 'list'],
        ['plugins.manage', 'check'],
      ],
    );
  } finally {
    ctx.service.dispose();
  }
});

test('finalizeUpdatedState falls back to /status when post-update plugins.manage list times out', async () => {
  let updated = false;
  const ctx = createBaseService({
    manifest: { version: '0.1.13', tag: 'v0.1.13' },
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        if (!updated) {
          return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.12', source: 'git', status: 'enabled' }] };
        }
        throw new Error("RPC request 'plugins.manage' timed out after 12000ms");
      }
      if (method === 'plugins.manage' && params?.action === 'update') {
        updated = true;
        return { ok: true, restart_required: false };
      }
      return {};
    },
    onRest: async (_gwId, req) => {
      if (req.path === '/api/plugins/hermes-flux-relay/status') {
        return { installed: true, pluginVersion: '0.1.13' };
      }
      return {};
    },
  });
  try {
    await ctx.service.checkGateway('gw_1');
    assert.equal(ctx.restCalls.length, 0);
    const res = await ctx.service.startUpdate('gw_1');
    assert.equal(res?.phase, 'updated');
    assert.equal(res?.currentVersion, '0.1.13');
    assert.equal(
      ctx.restCalls.filter((c) => c.req.path === '/api/plugins/hermes-flux-relay/status').length,
      1,
    );
  } finally {
    ctx.service.dispose();
  }
});
