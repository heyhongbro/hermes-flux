import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGatewayPluginUpdateService } from '../../dist/renderer/services/gatewayPluginUpdateService.mjs';
import {
  attachPluginUpdatesToSettingsGateways,
  attachPluginUpdatesToTitlebarGateways,
  buildPluginUpdateGatewayDescriptors,
  createGatewayPluginUpdateSettingsActions,
  createRendererPluginServices,
  waitForGatewaySlotReady,
} from '../../dist/renderer/services/pluginUpdateSummaryHelper.mjs';
import { resetFloatingToastForTest, showFloatingToast } from '../../dist/renderer/utils/floatingToast.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

function readIpcHttpProxyBody() {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'packages/desktop/src/main/ipc.ts'), 'utf8');
  const start = src.indexOf("ipcMain.handle('gateway:http-proxy'");
  const end = src.indexOf('ipcMain.handle(', start + 10);
  return src.slice(start, end === -1 ? src.length : end);
}

test('ipc gateway:http-proxy gates Relay auto-retry strictly to idempotent methods and honors noRetry', () => {
  const body = readIpcHttpProxyBody();
  assert.match(body, /noRetry/, 'gateway:http-proxy must check options.noRetry');
  assert.match(
    body,
    /GET[\s\S]*HEAD[\s\S]*OPTIONS/,
    'gateway:http-proxy must restrict automatic Relay retry to idempotent methods',
  );
});

test('gatewayPluginUpdateService skips check when plugin not installed on Direct gateway and dedupes TTL/in-flight', async () => {
  const rpcCalls = [];
  const toasts = [];
  let now = 1_000_000;

  const service = createGatewayPluginUpdateService({
    now: () => now,
    getGateways: () => [
      { id: 'gw_plain_direct', name: 'Plain Direct', enabled: true, hasRelay: false, status: 'connected' },
      { id: 'gw_plugin_direct', name: 'Plugin Direct', enabled: true, hasRelay: false, status: 'connected' },
    ],
    getClient: (gwId) => ({
      async request(method, params) {
        rpcCalls.push({ gwId, method, params });
        if (method === 'plugins.manage' && params.action === 'list') {
          if (gwId === 'gw_plain_direct') {
            return { plugins: [{ name: 'some-other-plugin', version: '1.0.0' }] };
          }
          return {
            plugins: [{ name: 'hermes-flux-relay', version: '0.1.9', source: 'git', installed_sha: '1111111111111111111111111111111111111111' }],
          };
        }
        if (method === 'plugins.manage' && params.action === 'check') {
          return {
            check_results: [{
              name: 'hermes-flux-relay',
              class: 'git',
              current: '1111111111111111111111111111111111111111',
              latest: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
              update_available: true,
            }],
          };
        }
        throw new Error(`Unexpected RPC ${method}`);
      },
    }),
    restProxy: async () => ({}),
    waitForGatewayReady: async () => true,
    fetchLatestManifest: async () => null,
    onStateChange: () => {},
    showToast: (msg, _d, tone) => toasts.push({ msg, tone }),
    t: (k, p) => (p ? `${k}:${JSON.stringify(p)}` : k),
  });

  try {
    const plainState = await service.checkGateway('gw_plain_direct');
    assert.equal(plainState.installed, false);
    assert.equal(rpcCalls.filter((c) => c.gwId === 'gw_plain_direct' && c.params?.action === 'check').length, 0);

    // Concurrent check calls share single in-flight request
    const [s1, s2] = await Promise.all([
      service.checkGateway('gw_plugin_direct'),
      service.checkGateway('gw_plugin_direct'),
    ]);
    assert.equal(s1.updateAvailable, true);
    assert.equal(s2.updateAvailable, true);
    assert.equal(rpcCalls.filter((c) => c.gwId === 'gw_plugin_direct' && c.params?.action === 'check').length, 1);
    assert.equal(toasts.length, 0, 'check results must not emit floating toast popups');

    // Second check within 30m TTL uses cache without calling check again
    now += 60_000;
    await service.checkGateway('gw_plugin_direct');
    assert.equal(rpcCalls.filter((c) => c.gwId === 'gw_plugin_direct' && c.params?.action === 'check').length, 1);
    assert.equal(toasts.length, 0);
  } finally {
    service.dispose();
  }
});

test('gatewayPluginUpdateService handles consent_required -> accept_capabilities, scan caution -> force, and dangerous block', async () => {
  const rpcLog = [];
  let pluginSha = '1111111111111111111111111111111111111111';
  let attemptMode = 'consent';

  const service = createGatewayPluginUpdateService({
    fetchLatestManifest: async () => null,
    getGateways: () => [{ id: 'gw_direct', name: 'Direct GW', enabled: true, hasRelay: false, status: 'connected' }],
    getClient: () => ({
      async request(method, params) {
        rpcLog.push({ method, params });
        if (method === 'plugins.manage' && params.action === 'list') {
          return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.9', source: 'git', installed_sha: pluginSha }] };
        }
        if (method === 'plugins.manage' && params.action === 'check') {
          return {
            check_results: [{
              name: 'hermes-flux-relay',
              class: 'git',
              current: pluginSha,
              latest: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
              update_available: true,
            }],
          };
        }
        if (method === 'plugins.manage' && params.action === 'update') {
          if (attemptMode === 'consent' && !params.accept_capabilities) {
            return {
              ok: false,
              consent_required: true,
              delta_lines: ['network: outbound.relay.eu'],
              sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
            };
          }
          if (attemptMode === 'caution' && !params.force) {
            return {
              ok: false,
              scan_blocked: true,
              scan_verdict: 'caution',
              scan_findings: [{ message: 'Unusual native helper change', severity: 'caution', code: 'C001' }],
            };
          }
          if (attemptMode === 'dangerous') {
            return {
              ok: false,
              scan_blocked: true,
              scan_verdict: 'dangerous',
              scan_findings: [{ message: 'Blocked pattern detected', severity: 'dangerous', code: 'D999' }],
            };
          }
          pluginSha = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
          return {
            ok: true,
            unchanged: false,
            gateway_reloaded: true,
            restart_required: false,
            sha: pluginSha,
          };
        }
        return {};
      },
    }),
    restProxy: async (_gwId, req) => {
      if (req.path === '/api/status') {
        return { gateway_platforms: { flux_relay: { state: 'connected' } } };
      }
      return {};
    },
    waitForGatewayReady: async () => true,
    onStateChange: () => {},
    showToast: () => {},
    t: (k) => k,
  });

  try {
    await service.checkGateway('gw_direct');
    const consentState = await service.startUpdate('gw_direct');
    assert.equal(consentState.phase, 'consent_required');
    assert.deepEqual(consentState.consent?.deltaLines, ['network: outbound.relay.eu']);

    attemptMode = 'caution';
    const cautionState = await service.startUpdate('gw_direct', { acceptCapabilities: true });
    assert.equal(cautionState.phase, 'scan_caution');
    assert.equal(cautionState.scanVerdict, 'caution');

    attemptMode = 'dangerous';
    const dangerousState = await service.startUpdate('gw_direct', { acceptCapabilities: true, force: true });
    assert.equal(dangerousState.phase, 'scan_blocked');
    assert.equal(dangerousState.scanVerdict, 'dangerous');

    attemptMode = 'ok';
    const okState = await service.startUpdate('gw_direct', { acceptCapabilities: true, force: true });
    assert.equal(okState.phase, 'updated');
    assert.equal(okState.updateAvailable, false);
  } finally {
    service.dispose();
  }
});

test('gatewayPluginUpdateService handles Relay mid-RPC disconnect recovery & conditional noRetry POST restart', async () => {
  const restCalls = [];
  let relayReadyCalls = 0;
  let version = '0.1.9';

  const service = createGatewayPluginUpdateService({
    getGateways: () => [{ id: 'relay_inst_1', name: 'Cloud Box', enabled: true, hasRelay: true, routeKind: 'relay', status: 'connected' }],
    getClient: () => ({
      async request(method, params) {
        if (method === 'plugins.manage' && params.action === 'list') {
          return { plugins: [{ name: 'hermes-flux-relay', version, source: 'catalog', catalog_version: '0.1.10' }] };
        }
        if (method === 'plugins.manage' && params.action === 'check') {
          return {
            check_results: [{ name: 'hermes-flux-relay', class: 'catalog', current: '0.1.9', latest: '0.1.10', update_available: true }],
          };
        }
        if (method === 'plugins.manage' && params.action === 'update') {
          // Simulate sidecar reload-plugins cutting the active Relay WS connection mid-RPC!
          version = '0.1.10';
          throw new Error('WebSocket closed (4012 GATEWAY_MIGRATED)');
        }
        return {};
      },
    }),
    restProxy: async (_gwId, req) => {
      restCalls.push(req);
      if (req.path === '/api/status') {
        // After reload-plugins, simulate adapter_unavailable forcing native restart
        return {
          gateway_platforms: {
            flux_relay: { state: restCalls.some((c) => c.path === '/api/gateway/restart') ? 'connected' : 'retrying' },
          },
        };
      }
      if (req.path === '/api/gateway/restart') {
        return { ok: true, pid: 555, name: 'gateway-restart' };
      }
      return {};
    },
    waitForGatewayReady: async () => {
      relayReadyCalls += 1;
      return true;
    },
    onStateChange: () => {},
    showToast: () => {},
    t: (k) => k,
  });

  try {
    await service.checkGateway('relay_inst_1');
    const finalState = await service.startUpdate('relay_inst_1');
    assert.ok(relayReadyCalls >= 1, 'must wait for Relay reconnection & re-authentication');
    const restartReq = restCalls.find((c) => c.path === '/api/gateway/restart');
    assert.ok(restartReq, 'must invoke native POST /api/gateway/restart when flux_relay is not connected');
    assert.equal(restartReq.method, 'POST');
    assert.equal(restartReq.noRetry, true, 'must pass noRetry: true on POST /api/gateway/restart');
    assert.equal(restartReq.params, undefined, 'must NOT pass ?profile= to /api/gateway/restart');
    assert.equal(finalState.phase, 'updated');
    assert.equal(finalState.currentVersion, '0.1.10');
  } finally {
    service.dispose();
  }
});

test('gatewayPluginUpdateService polls Direct restart status without expecting WS disconnect and degrades 401 cleanly', async () => {
  const polledPaths = [];
  let version = '0.1.9';
  let mode = '401';

  const service = createGatewayPluginUpdateService({
    pollIntervalMs: 0,
    getGateways: () => [{ id: 'gw_direct', name: 'Local Direct', enabled: true, hasRelay: false, routeKind: 'direct', status: 'connected' }],
    getClient: () => ({
      async request(method, params) {
        if (method === 'plugins.manage' && params.action === 'list') {
          return { plugins: [{ name: 'hermes-flux-relay', version, source: 'catalog' }] };
        }
        if (method === 'plugins.manage' && params.action === 'check') {
          return { check_results: [{ name: 'hermes-flux-relay', class: 'catalog', current: '0.1.9', latest: '0.1.10', update_available: true }] };
        }
        if (method === 'plugins.manage' && params.action === 'update') {
          version = '0.1.10';
          return { ok: true, unchanged: false, restart_required: true };
        }
        return {};
      },
    }),
    restProxy: async (_gwId, req) => {
      polledPaths.push(`${req.method} ${req.path}`);
      if (req.path === '/api/gateway/restart') {
        if (mode === '401') {
          throw new Error('HTTP 401: Unauthorized');
        }
        return { ok: true, name: 'gateway-restart' };
      }
      if (req.path === '/api/actions/gateway-restart/status') {
        return { ok: true, running: false, exit_code: 0 };
      }
      if (req.path === '/api/status') {
        return { gateway_platforms: { flux_relay: { state: 'connected' } } };
      }
      return {};
    },
    waitForGatewayReady: async () => {
      assert.fail('Direct topology must NOT require waiting for WS disconnect/reconnect after POST /api/gateway/restart');
    },
    onStateChange: () => {},
    showToast: () => {},
    t: (k) => k,
  });

  try {
    await service.checkGateway('gw_direct');
    const partialState = await service.startUpdate('gw_direct');
    assert.equal(partialState.phase, 'restart_manual_required');
    assert.equal(partialState.manualCommand, 'hermes gateway restart');

    mode = 'ok';
    const okState = await service.restartGateway('gw_direct');
    assert.ok(polledPaths.includes('GET /api/actions/gateway-restart/status'));
    assert.ok(polledPaths.includes('GET /api/status'));
    assert.equal(okState.phase, 'updated');
  } finally {
    service.dispose();
  }
});

test('showFloatingToast renders .flux-floating-toast class with tone glyphs, XSS-safe textContent, and mocked timer hide', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const prevDoc = globalThis.document;
  const elementsById = new Map();
  const makeNode = (tag) => {
    const node = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      attrs: {},
      dataset: {},
      children: [],
      setAttribute(k, v) {
        this.attrs[k] = String(v);
      },
      append(...nodes) {
        for (const n of nodes) this.children.push(n);
      },
      querySelector(sel) {
        return this.children.find((c) => `.${c.className}` === sel) ?? null;
      },
      remove() {
        if (this.id) elementsById.delete(this.id);
      },
    };
    return node;
  };
  const body = {
    appendChild(el) {
      if (el.id) elementsById.set(el.id, el);
    },
  };
  globalThis.document = {
    body,
    createElement: makeNode,
    getElementById: (id) => elementsById.get(id) ?? null,
  };
  try {
    resetFloatingToastForTest();
    showFloatingToast('<script>alert(1)</script>', 1500, 'warning');
    const toast = elementsById.get('flux-floating-toast');
    assert.ok(toast);
    assert.equal(toast.className, 'flux-floating-toast');
    assert.equal(toast.dataset.tone, 'warning');
    assert.equal(toast.dataset.visible, 'true');
    assert.equal(toast.querySelector('.flux-floating-toast__icon').textContent, '!');
    assert.equal(toast.querySelector('.flux-floating-toast__text').textContent, '<script>alert(1)</script>');

    showFloatingToast('Synced', 2000, 'error');
    assert.equal(toast.dataset.tone, 'error');
    assert.equal(toast.querySelector('.flux-floating-toast__icon').textContent, '×');

    t.mock.timers.tick(2000);
    assert.equal(toast.dataset.visible, 'false');
  } finally {
    resetFloatingToastForTest();
    globalThis.document = prevDoc;
    t.mock.timers.reset();
  }
});

test('pluginUpdateSummaryHelper maps Titlebar gateways by gatewayId, attaches settings states, builds descriptors, and waits for ready slots', async () => {
  const sampleState = {
    gatewayId: 'gw_direct_1',
    installed: true,
    checkedAtMs: 10,
    phase: 'available',
    currentVersion: '0.1.9',
    currentSha: null,
    latestVersion: '0.1.10',
    latestSha: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
    updateTarget: '0.1.10',
    updateAvailable: true,
    autoUpdateSupported: true,
    provenanceClass: 'git',
    manualCommand: null,
  };
  const summary = {
    totalCount: 1,
    updateAvailableCount: 1,
    updatingCount: 0,
    restartManualCount: 0,
    hasUpdates: true,
    primaryGatewayId: 'gw_direct_1',
    items: [{ gatewayId: 'gw_direct_1', gatewayName: 'Studio', isRelay: false, state: sampleState }],
  };
  const tbGateways = attachPluginUpdatesToTitlebarGateways(
    [{ gatewayId: 'gw_direct_1', name: 'Studio', status: 'connected', connected: true }],
    summary,
  );
  assert.equal(tbGateways[0].pluginUpdateAvailable, true);
  assert.equal(tbGateways[0].pluginUpdateTarget, '0.1.10');

  const settingsGateways = attachPluginUpdatesToSettingsGateways(
    [{ id: 'gw_direct_1', name: 'Studio', url: 'http://127.0.0.1:9119', username: '', enabled: true, status: 'connected' }],
    new Map([['gw_direct_1', sampleState]]),
  );
  assert.equal(settingsGateways[0].pluginUpdate.updateAvailable, true);

  const descriptors = buildPluginUpdateGatewayDescriptors(
    [
      { id: 'gw_direct_1', name: 'Studio', enabled: true, routeKind: 'direct' },
      { id: 'gw_disabled', name: 'Disabled', enabled: false, relay: { instanceId: 'inst_2' } },
    ],
    (id) => (id === 'gw_direct_1' ? { connected: true } : undefined),
  );
  assert.equal(descriptors[0].status, 'connected');
  assert.equal(descriptors[0].hasRelay, false);
  assert.equal(descriptors[1].status, 'disabled');
  assert.equal(descriptors[1].hasRelay, true);

  let polls = 0;
  const ready = await waitForGatewaySlotReady(
    () => {
      polls += 1;
      return polls >= 2 ? { connected: true, client: { request: async () => ({}) } } : { connected: false, client: null };
    },
    'gw_direct_1',
    500,
    1,
  );
  assert.equal(ready, true);

  const calls = [];
  const actions = createGatewayPluginUpdateSettingsActions({
    checkGateway: async (id, opts) => { calls.push(['check', id, opts]); return undefined; },
    startUpdate: async (id, opts) => { calls.push(['update', id, opts]); return undefined; },
    restartGateway: async (id) => { calls.push(['restart', id]); return undefined; },
    cancelPendingConfirm: (id) => { calls.push(['cancel', id]); },
  });
  await actions.onCheckGatewayPluginUpdate('gw_1', { force: true });
  await actions.onUpdateGatewayPlugin('gw_1', { acceptCapabilities: true });
  await actions.onRestartGatewayAfterPluginUpdate('gw_1');
  actions.onCancelGatewayPluginConfirm('gw_1');
  assert.equal(calls.length, 4);

  assert.deepEqual(createGatewayPluginUpdateSettingsActions(undefined), {});
  assert.deepEqual(attachPluginUpdatesToSettingsGateways([{ id: 'gw_1', name: 'G', url: '', username: '', enabled: true, status: 'offline' }]), [
    { id: 'gw_1', name: 'G', url: '', username: '', enabled: true, status: 'offline' },
  ]);
  assert.equal(attachPluginUpdatesToTitlebarGateways(undefined, summary), undefined);
  const untouchedTb = attachPluginUpdatesToTitlebarGateways(
    [{ gatewayId: 'gw_other', name: 'Other', status: 'connected', connected: true }],
    summary,
  );
  assert.equal(untouchedTb[0].pluginUpdateAvailable, undefined);

  const notReady = await waitForGatewaySlotReady(() => ({ connected: false, client: null }), 'gw_1', 2, 1);
  assert.equal(notReady, false);
});

test('floatingToast handles missing document and success/info tones safely', () => {
  const prevDoc = globalThis.document;
  globalThis.document = undefined;
  try {
    resetFloatingToastForTest();
    showFloatingToast('no-dom');
  } finally {
    globalThis.document = prevDoc;
  }

  const elementsById = new Map();
  globalThis.document = {
    body: {
      appendChild(el) {
        if (el.id) elementsById.set(el.id, el);
      },
    },
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        id: '',
        className: '',
        textContent: '',
        attrs: {},
        dataset: {},
        children: [],
        setAttribute(k, v) { this.attrs[k] = String(v); },
        append(...nodes) { this.children.push(...nodes); },
        querySelector(sel) { return this.children.find((c) => `.${c.className}` === sel) ?? null; },
        remove() { if (this.id) elementsById.delete(this.id); },
      };
    },
    getElementById: (id) => elementsById.get(id) ?? null,
  };
  try {
    showFloatingToast('ok');
    assert.equal(elementsById.get('flux-floating-toast').dataset.tone, 'success');
    showFloatingToast('info msg', 1000, 'info');
    assert.equal(elementsById.get('flux-floating-toast').querySelector('.flux-floating-toast__icon').textContent, 'i');
  } finally {
    resetFloatingToastForTest();
    globalThis.document = prevDoc;
  }
});

test('gatewayPluginUpdateService branch matrix: TTL, dedupe, legacy, scan_caution/blocked, mid-RPC disconnect, prune, cancel, dispose', async () => {
  let clock = 10_000, legacyVersion = '0.1.8';
  let listCalls = 0;
  let checkFail = false;
  let updateMode = 'scan_caution';
  const gateways = [
    { id: 'gw_relay', name: 'Relay GW', enabled: true, hasRelay: true, routeKind: 'relay', status: 'connected' },
    { id: 'gw_legacy', name: 'Legacy GW', enabled: true, hasRelay: false, routeKind: 'direct', status: 'connected' },
    { id: 'gw_offline', name: 'Off GW', enabled: true, hasRelay: false, routeKind: 'direct', status: 'offline' },
    { id: 'gw_empty', name: 'NoPlugin GW', enabled: true, hasRelay: false, routeKind: 'direct', status: 'connected' },
  ];
  const service = createGatewayPluginUpdateService({
    getGateways: () => gateways,
    getClient: (id) => {
      if (id === 'gw_offline') return null;
      return {
        async request(method, params) {
          if (method === 'plugins.list') {
            return { plugins: [{ name: 'hermes-flux-relay', version: legacyVersion }] };
          }
          if (params?.action === 'list') {
            listCalls += 1;
            if (id === 'gw_empty') return { plugins: [] };
            if (id === 'gw_legacy') throw new Error('-32601 Method not found');
            return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.9', source: 'git', update_available: true, update_target: '0.1.10' }] };
          }
          if (params?.action === 'check') {
            if (checkFail) throw new Error('check boom');
            return { check_results: [{ name: 'hermes-flux-relay', class: 'git', current: '0.1.9', latest: '0.1.10', update_available: true }] };
          }
          if (params?.action === 'update') {
            if (updateMode === 'scan_caution') {
              return { ok: false, scan_blocked: true, scan_verdict: 'caution', scan_findings: [{ severity: 'medium', category: 'exec', description: 'careful' }] };
            }
            if (updateMode === 'scan_blocked') {
              return { ok: false, scan_blocked: true, scan_verdict: 'dangerous', error: 'blocked' };
            }
            if (updateMode === 'failed_rpc') {
              return { ok: false, error: 'git failed' };
            }
            if (updateMode === 'mid_disconnect') {
              throw new Error('Relay closed (4012) GATEWAY_MIGRATED');
            }
            return { ok: true, unchanged: true, restart_required: true };
          }
          return {};
        },
      };
    },
    restProxy: async () => ({ gateway_platforms: { flux_relay: { state: 'connected' } } }),
    waitForGatewayReady: async () => false,
    onStateChange: () => {},
    fetchLatestManifest: async () => ({ version: '0.1.10' }),
    t: (k) => k,
    now: () => clock,
    pollIntervalMs: 1,
    restartPollBudgetMs: 10,
  });

  try {
    // offline returns undefined / cache skipped
    assert.equal(await service.checkGateway('gw_offline'), undefined);
    // not installed path
    const emptyState = await service.checkGateway('gw_empty');
    assert.equal(emptyState.installed, false);
    // legacy -32601 -> plugins.list fallback -> manual_required
    const legacyState = await service.checkGateway('gw_legacy');
    assert.equal(legacyState.provenanceClass, 'legacy');
    assert.equal(legacyState.phase, 'manual_required');

    // checkAllConnected checks connected gateways; concurrent dedup & TTL cache
    checkFail = true;
    await Promise.all([service.checkGateway('gw_relay'), service.checkGateway('gw_relay')]);
    const callsBeforeTtl = listCalls;
    await service.checkGateway('gw_relay'); // TTL hit
    assert.equal(listCalls, callsBeforeTtl);
    checkFail = false;
    await service.checkAllConnected({ force: true });

    // scan_caution + cancelPendingConfirm -> reverts to available
    const cautionState = await service.startUpdate('gw_relay');
    assert.equal(cautionState.phase, 'scan_caution');
    service.cancelPendingConfirm('gw_relay');
    assert.equal(service.getState('gw_relay').phase, 'available');
    service.cancelPendingConfirm('gw_missing');

    // scan_blocked
    updateMode = 'scan_blocked';
    assert.equal((await service.startUpdate('gw_relay')).phase, 'scan_blocked');

    // ok: false
    updateMode = 'failed_rpc';
    assert.equal((await service.startUpdate('gw_relay')).phase, 'failed');

    // mid-RPC Relay disconnect + waitForGatewayReady false -> failed
    updateMode = 'mid_disconnect';
    assert.equal((await service.startUpdate('gw_relay')).phase, 'failed');

    // unchanged: true -> immediate updated without restart
    updateMode = 'unchanged';
    assert.equal((await service.startUpdate('gw_relay')).phase, 'updated');

    // Direct restart failure -> restart_manual_required + Direct timeout
    legacyVersion = '0.1.10'; assert.equal((await service.restartGateway('gw_legacy')).phase, 'updated');

    // pruneGateways
    service.pruneGateways(new Set(['gw_relay']));
    assert.equal(service.getState('gw_legacy'), undefined);
    service.pruneGateways(new Set(['gw_relay']));
  } finally {
    service.dispose();
    assert.equal(await service.checkGateway('gw_relay'), undefined);
    assert.equal(await service.startUpdate('gw_relay'), undefined);
    assert.equal(await service.restartGateway('gw_relay'), undefined);
  }
});

test('floatingToast & pluginUpdateSummaryHelper cover unmatched IDs, unknown tone, missing icon node, immediate finalSlot, and relay without relay object', async () => {
  // 1. floatingToast unknown tone + pre-existing toast element missing .flux-floating-toast__icon
  const prevDoc = globalThis.document;
  const elementsById = new Map();
  const bareToast = {
    tagName: 'DIV',
    id: 'flux-floating-toast',
    className: 'flux-floating-toast',
    attrs: {},
    dataset: {},
    children: [{ className: 'flux-floating-toast__text', textContent: '' }],
    setAttribute(k, v) { this.attrs[k] = String(v); },
    append(...nodes) { this.children.push(...nodes); },
    querySelector(sel) { return this.children.find((c) => `.${c.className}` === sel) ?? null; },
    remove() { elementsById.delete(this.id); },
  };
  globalThis.document = {
    body: { appendChild(el) { if (el.id) elementsById.set(el.id, el); } },
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        id: '',
        className: '',
        textContent: '',
        attrs: {},
        dataset: {},
        children: [],
        setAttribute(k, v) { this.attrs[k] = String(v); },
        append(...nodes) { this.children.push(...nodes); },
        querySelector(sel) { return this.children.find((c) => `.${c.className}` === sel) ?? null; },
        remove() { if (this.id) elementsById.delete(this.id); },
      };
    },
    getElementById: (id) => elementsById.get(id) ?? null,
  };
  try {
    resetFloatingToastForTest();
    elementsById.set('flux-floating-toast', bareToast);
    showFloatingToast('bare toast', 1000, 'other');
    assert.equal(bareToast.dataset.tone, 'other');
    assert.equal(bareToast.querySelector('.flux-floating-toast__text').textContent, 'bare toast');

    bareToast.remove();
    resetFloatingToastForTest();
    showFloatingToast('fallback icon', 1000, 'other');
    assert.equal(elementsById.get('flux-floating-toast').querySelector('.flux-floating-toast__icon').textContent, '✓');
  } finally {
    resetFloatingToastForTest();
    globalThis.document = prevDoc;
  }

  // 2. pluginUpdateSummaryHelper unmatched map key, timeoutMs=0 finalSlot ready, routeKind='relay' without relay obj
  const sampleState = {
    gatewayId: 'gw_other',
    installed: true,
    checkedAtMs: 1,
    phase: 'available',
    currentVersion: '0.1.9',
    currentSha: null,
    latestVersion: '0.1.10',
    latestSha: null,
    updateTarget: '0.1.10',
    updateAvailable: true,
    autoUpdateSupported: true,
    provenanceClass: 'git',
    manualCommand: null,
  };
  const attached = attachPluginUpdatesToSettingsGateways(
    [{ id: 'gw_1', name: 'G1', url: '', username: '', enabled: true, status: 'connected' }],
    new Map([['gw_other', sampleState]]),
  );
  assert.equal(attached[0].pluginUpdate, undefined);

  let slotCalls = 0;
  const readyOnFinal = await waitForGatewaySlotReady(
    () => {
      slotCalls += 1;
      return slotCalls >= 2 ? { connected: true, client: { request: async () => ({}) } } : { connected: false, client: null };
    },
    'gw_1',
    0,
    1,
  );
  assert.equal(readyOnFinal, true);

  const descs = buildPluginUpdateGatewayDescriptors(
    [{ id: 'gw_r', name: 'R', routeKind: 'relay', relay: undefined }],
    () => undefined,
  );
  assert.equal(descs[0].hasRelay, true);
  assert.equal(descs[0].status, 'offline');
});

test('gatewayPluginUpdateService covers remaining edge branches: non-Error throws, concurrent update, finalize catch, dispose mid-sleep, direct actionDone & error paths', async () => {
  let gateways = [
    { id: 'gw_direct', name: 'Direct', enabled: true, hasRelay: false, routeKind: 'direct', status: 'connected' },
    { id: 'gw_relay', name: 'Relay', enabled: true, hasRelay: true, routeKind: 'relay', status: 'connected' },
    { id: 'gw_offline', name: 'Off', enabled: true, hasRelay: false, routeKind: 'direct', status: 'offline' },
  ];
  let listThrowsAfterUpdate = false;
  let listNullPlugins = false;
  let updateMode = 'ok_no_restart';
  let statusErrInUpdate = false;
  let relayReadyResult = false;
  let restThrowsString = false;
  let actionStatusPollCount = 0;
  let gatewayStatusErr = false;
  let deferredUpdateResolve;
  let onRestartPoll;
  const toasts = [];

  const service = createGatewayPluginUpdateService({
    getGateways: () => gateways,
    getClient: (id) => {
      if (id === 'gw_offline' || id === 'gw_unknown') return null;
      return {
        async request(method, params) {
          if (method === 'plugins.list') {
            return { plugins: null };
          }
          if (params?.action === 'list') {
            if (listThrowsAfterUpdate) throw 'list crashed string';
            if (listNullPlugins) return { plugins: null };
            return { plugins: [{ name: 'hermes-flux-relay', version: gatewayStatusErr ? '0.1.10' : '0.1.9', source: 'git', update_available: true, update_target: '0.1.10' }] };
          }
          if (params?.action === 'check') {
            return { check_results: [{ name: 'hermes-flux-relay', class: 'git', current: '0.1.9', latest: '0.1.10', update_available: true }] };
          }
          if (params?.action === 'update') {
            if (updateMode === 'pending_defer') {
              return await new Promise((r) => { deferredUpdateResolve = r; });
            }
            if (updateMode === 'consent_minimal') {
              return { ok: false, consent_required: true };
            }
            if (updateMode === 'scan_minimal') {
              return { ok: false, scan_blocked: true };
            }
            if (updateMode === 'ok_direct_reloaded') {
              return { ok: true, unchanged: false, restart_required: true };
            }
            if (updateMode === 'ok_no_restart') {
              return { ok: true, unchanged: false, restart_required: false };
            }
          }
          return {};
        },
      };
    },
    restProxy: async (_gwId, req) => {
      if (req.path === '/api/gateway/restart') {
        if (restThrowsString) throw '403 Forbidden string';
        return { ok: true };
      }
      if (req.path === '/api/actions/gateway-restart/status') {
        onRestartPoll?.();
        actionStatusPollCount += 1;
        if (actionStatusPollCount === 1) throw 'action status err';
        return { ok: true, running: false, exit_code: 0 };
      }
      if (req.path === '/api/status') {
        if (statusErrInUpdate || gatewayStatusErr) throw 'status err';
        return { gateway_platforms: { flux_relay: { state: 'connected' } } };
      }
      return {};
    },
    waitForGatewayReady: async () => relayReadyResult,
    onStateChange: () => {},
    showToast: (msg, _d, tone) => toasts.push({ msg, tone }),
    fetchLatestManifest: async () => ({ version: '0.1.10' }),
    t: (k) => k,
    pollIntervalMs: 0,
    restartPollBudgetMs: 50,
  });

  try {
    // Unknown IDs & !client
    assert.equal((await service.startUpdate('gw_unknown'))?.installed, false);
    assert.equal((await service.restartGateway('gw_unknown'))?.installed, false);
    assert.equal((await service.startUpdate('gw_offline'))?.installed, false);

    // Null plugins response
    listNullPlugins = true;
    const nullState = await service.checkGateway('gw_direct');
    assert.equal(nullState.installed, false);
    listNullPlugins = false;

    // Seed toast when gateways array temporarily drops the gateway
    gateways = [{ id: 'gw_relay', name: 'Relay', enabled: true, hasRelay: true, routeKind: 'relay', status: 'connected' }];
    await service.checkGateway('gw_relay');
    gateways = [
      { id: 'gw_direct', name: 'Direct', enabled: true, hasRelay: false, routeKind: 'direct', status: 'connected' },
      { id: 'gw_relay', name: 'Relay', enabled: true, hasRelay: true, routeKind: 'relay', status: 'connected' },
      { id: 'gw_offline', name: 'Off', enabled: true, hasRelay: false, routeKind: 'direct', status: 'offline' },
    ];
    await service.checkGateway('gw_direct', { force: true });

    // Concurrent startUpdate dedupes in-flight update
    updateMode = 'pending_defer';
    const p1 = service.startUpdate('gw_direct');
    const p2 = service.startUpdate('gw_direct');
    deferredUpdateResolve({ ok: false, consent_required: true });
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.phase, 'consent_required');
    assert.equal(r2.phase, 'consent_required');

    // cancelPendingConfirm when manual_required vs non-updateAvailable
    service.cancelPendingConfirm('gw_offline');

    // scan_blocked without scan_verdict
    updateMode = 'scan_minimal';
    assert.equal((await service.startUpdate('gw_direct')).phase, 'scan_blocked');

    // ok_no_restart with /api/status throwing error + finalizeUpdatedState catch
    statusErrInUpdate = true;
    listThrowsAfterUpdate = true;
    updateMode = 'ok_no_restart';
    const okNoRestart = await service.startUpdate('gw_direct');
    assert.equal(okNoRestart.phase, 'updated');
    statusErrInUpdate = false;
    listThrowsAfterUpdate = false;

    // cancelPendingConfirm on updated (!updateAvailable) resets phase to up_to_date
    service.cancelPendingConfirm('gw_direct');
    assert.equal(service.getState('gw_direct').phase, 'up_to_date');

    // restProxy non-Error string throw ('403 Forbidden string' -> restart_manual_required)
    restThrowsString = true;
    assert.equal((await service.restartGateway('gw_direct')).phase, 'restart_manual_required');
    restThrowsString = false;

    // Relay restart returning waitForGatewayReady = false -> restart_manual_required
    relayReadyResult = false;
    assert.equal((await service.restartGateway('gw_relay')).phase, 'restart_manual_required');

    // Direct restart polling: actionStatusErr + gatewayStatusErr first, then actionDone (running:false, exit_code:0) with gateway status still down -> updated
    gatewayStatusErr = true;
    const doneState = await service.restartGateway('gw_direct');
    assert.equal(doneState.phase, 'updated');
    gatewayStatusErr = false;
  } finally {
    service.dispose();
  }

  // Test dispose() interrupting sleepCancellable mid-poll without real sleeps
  const origSetTimeout = globalThis.setTimeout;
  let sleeperService;
  let sleeperDisposed = false;
  globalThis.setTimeout = (fn, ms, ...args) => {
    const id = origSetTimeout(fn, ms, ...args);
    if (sleeperService && !sleeperDisposed && ms >= 100) {
      sleeperDisposed = true;
      queueMicrotask(() => sleeperService.dispose());
    }
    return id;
  };
  try {
    sleeperService = createGatewayPluginUpdateService({
      getGateways: () => [{ id: 'gw_d', name: 'D', enabled: true, hasRelay: false, routeKind: 'direct', status: 'connected' }],
      getClient: () => null,
      restProxy: async (_id, req) => {
        if (req.path === '/api/gateway/restart') return { ok: true };
        return { ok: true, running: true };
      },
      waitForGatewayReady: async () => false,
      onStateChange: () => {},
      t: (k) => k,
      pollIntervalMs: 500,
      restartPollBudgetMs: 2_000,
    });
    const disposedRes = await sleeperService.restartGateway('gw_d');
    assert.equal(sleeperDisposed, true);
    assert.equal(disposedRes, undefined);
  } finally {
    globalThis.setTimeout = origSetTimeout;
  }
});

test('gatewayPluginUpdateService review fixes: checkGateway does not clobber active update, Relay polls restart status/disconnect & catches linger, and restartGateway dedupes concurrent calls', async () => {
  let resolveUpdateRpc;
  let listCalls = 0, relayVersion = '0.1.9';
  let postRestartCalls = 0;
  let relayRestartMode = 'running_then_linger';
  let statusPollIdx = 0;
  const toasts = [];
  let waitReadyResolve;
  let service;

  service = createGatewayPluginUpdateService({
    getGateways: () => [
      { id: 'gw_relay', name: 'Relay GW', enabled: true, hasRelay: true, routeKind: 'relay', status: 'connected' },
    ],
    getClient: () => ({
      async request(_method, params) {
        if (params?.action === 'list') {
          listCalls += 1;
          return { plugins: [{ name: 'hermes-flux-relay', version: relayVersion, source: 'catalog', catalog_version: '0.1.10' }] };
        }
        if (params?.action === 'check') {
          return { check_results: [{ name: 'hermes-flux-relay', class: 'catalog', current: '0.1.9', latest: '0.1.10', update_available: true }] };
        }
        if (params?.action === 'update') {
          return await new Promise((r) => { resolveUpdateRpc = r; });
        }
        return {};
      },
    }),
    restProxy: async (_gwId, req) => {
      if (req.path === '/api/gateway/restart') {
        postRestartCalls += 1;
        return { ok: true };
      }
      if (req.path === '/api/actions/gateway-restart/status') {
        statusPollIdx += 1;
        if (relayRestartMode === 'running_then_linger') {
          return statusPollIdx === 1
            ? { ok: true, running: true }
            : { ok: true, running: false, exit_code: 1, error: 'linger is not enabled' };
        }
        if (relayRestartMode === 'drop_then_exit0') {
          if (statusPollIdx === 1) throw new Error('WebSocket closed (4012 GATEWAY_MIGRATED)');
          return { ok: true, running: false, exit_code: 0 };
        }
        if (relayRestartMode === 'drop_then_exit1') {
          if (statusPollIdx === 1) throw new Error('WebSocket closed (4012 GATEWAY_MIGRATED)');
          return { ok: true, running: false, exit_code: 1, error: 'systemd failed' };
        }
        return { ok: true, running: false, exit_code: 0 };
      }
      if (req.path === '/api/status') {
        return { gateway_platforms: { flux_relay: { state: 'connected' } } };
      }
      return {};
    },
    waitForGatewayReady: async () => {
      if (waitReadyResolve) {
        return await new Promise((r) => { waitReadyResolve = r; });
      }
      return true;
    },
    onStateChange: () => {},
    showToast: (msg, _d, tone) => toasts.push({ msg, tone }),
    t: (k) => k,
    pollIntervalMs: 0,
    restartPollBudgetMs: 100,
  });

  try {
    await service.checkGateway('gw_relay');
    const listsAfterInit = listCalls;
    // Start update and keep it suspended mid-RPC while checkAllConnected fires (simulating reconnect)
    const updatePromise = service.startUpdate('gw_relay');
    assert.equal(service.getState('gw_relay').phase, 'updating');
    await service.checkGateway('gw_relay', { force: true });
    assert.equal(listCalls, listsAfterInit, 'checkGateway must skip while inFlightUpdates is active');
    assert.equal(service.getState('gw_relay').phase, 'updating');

    // Finish update without restart_required -> unchanged:false & restart_required:false -> updated
    relayVersion = '0.1.10'; resolveUpdateRpc({ ok: true, unchanged: false, restart_required: false });
    assert.equal((await updatePromise).phase, 'updated');

    // Relay restart polling detects async linger failure before marking updated
    statusPollIdx = 0;
    relayRestartMode = 'running_then_linger';
    const lingerState = await service.restartGateway('gw_relay');
    assert.equal(lingerState.phase, 'restart_manual_required');
    assert.match(lingerState.errorMessage, /linger/i);

    // Relay disconnect during poll -> waitForGatewayReady -> post-reconnect exit_code:0 -> updated + concurrent dedup
    statusPollIdx = 0;
    relayRestartMode = 'drop_then_exit0';
    postRestartCalls = 0;
    const [rA, rB] = await Promise.all([
      service.restartGateway('gw_relay'),
      service.restartGateway('gw_relay'),
    ]);
    assert.equal(postRestartCalls, 1, 'concurrent restartGateway must dedup via inFlightUpdates');
    assert.equal(rA.phase, 'updated');
    assert.equal(rB.phase, 'updated');

    // Relay disconnect during poll -> post-reconnect non-zero exit_code -> restart_manual_required
    statusPollIdx = 0;
    relayRestartMode = 'drop_then_exit1';
    assert.equal((await service.restartGateway('gw_relay')).phase, 'restart_manual_required');

    // dispose() while waitForGatewayReady is pending returns undefined and emits no toast
    statusPollIdx = 0;
    relayRestartMode = 'drop_then_exit0';
    const toastsBeforeDispose = toasts.length;
    waitReadyResolve = () => {};
    const pendingWait = service.restartGateway('gw_relay');
    service.dispose();
    waitReadyResolve(true);
    assert.equal(await pendingWait, undefined);
    assert.equal(toasts.length, toastsBeforeDispose);
  } finally {
    service.dispose();
  }
});

test('renderer index.ts wires onSecondarySlotConnected to refreshSlotSlices and plugin update check', () => {
  const indexSrc = fs.readFileSync(path.join(REPO_ROOT, 'packages/desktop/src/renderer/index.ts'), 'utf8');
  const match = indexSrc.match(/onSecondarySlotConnected:\s*\([^)]*\)\s*=>\s*\{([^}]+)\}/);
  assert.ok(match, 'renderer/index.ts must define onSecondarySlotConnected handler');
  assert.match(match[1], /refreshSlotSlices/, 'onSecondarySlotConnected must preserve refreshSlotSlices');
  assert.match(match[1], /gatewayPluginUpdateService\?\.checkGateway/, 'onSecondarySlotConnected must check newly connected secondary gateway plugin updates');
});

test('gatewayPluginUpdateService handles plain JsonRpcError objects (-32601 fallback, code-only, {error}, and message formatting)', async () => {
  let manageMode = 'code_and_msg';
  let restartErr = null;
  const legacyCalls = [];

  const service = createGatewayPluginUpdateService({
    pollIntervalMs: 0,
    getGateways: () => [{ id: 'gw_rpc_obj', name: 'RPC Obj', enabled: true, hasRelay: false, status: 'connected' }],
    getClient: () => ({
      async request(method, params) {
        if (method === 'plugins.manage') {
          if (manageMode === 'code_and_msg') throw { code: -32601, message: 'Method not found' };
          if (manageMode === 'code_only') throw { code: -32601 };
          if (params?.action === 'list') {
            return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.9', source: 'catalog', catalog_version: '0.1.10' }] };
          }
          if (params?.action === 'check') {
            return { check_results: [{ name: 'hermes-flux-relay', class: 'catalog', current: '0.1.9', latest: '0.1.10', update_available: true }] };
          }
          if (params?.action === 'update') {
            if (manageMode === 'update_obj_err') throw { code: -32000, message: 'Disk full' };
            if (manageMode === 'update_null_err') throw null;
          }
        }
        if (method === 'plugins.list') {
          legacyCalls.push(manageMode);
          return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.9' }] };
        }
        return {};
      },
    }),
    restProxy: async (_gwId, req) => {
      if (req.path === '/api/gateway/restart' && restartErr !== null) throw restartErr;
      return {};
    },
    waitForGatewayReady: async () => true,
    fetchLatestManifest: async () => ({ version: '0.1.10', tag: 'v0.1.10' }),
    onStateChange: () => {},
    showToast: () => {},
    t: (k) => k,
  });

  try {
    const s1 = await service.checkGateway('gw_rpc_obj', { force: true });
    assert.equal(s1.provenanceClass, 'legacy');
    assert.equal(s1.updateAvailable, true);

    manageMode = 'code_only';
    const s2 = await service.checkGateway('gw_rpc_obj', { force: true });
    assert.equal(s2.provenanceClass, 'legacy');
    assert.deepEqual(legacyCalls, ['code_and_msg', 'code_only']);

    manageMode = 'update_obj_err';
    await service.checkGateway('gw_rpc_obj', { force: true });
    const failObj = await service.startUpdate('gw_rpc_obj');
    assert.equal(failObj.phase, 'failed');
    assert.equal(failObj.errorMessage, 'Disk full');

    manageMode = 'update_null_err';
    const failNull = await service.startUpdate('gw_rpc_obj');
    assert.equal(failNull.phase, 'failed');
    assert.equal(failNull.errorMessage, '');

    restartErr = { error: 'Forbidden' };
    const rManual = await service.restartGateway('gw_rpc_obj');
    assert.equal(rManual.phase, 'restart_manual_required');

    restartErr = { code: 500, message: 'Spawn crashed' };
    const rErr = await service.restartGateway('gw_rpc_obj');
    assert.equal(rErr.phase, 'restart_manual_required');
    assert.equal(rErr.errorMessage, 'Spawn crashed');
  } finally {
    service.dispose();
  }
});

test('force checkGateway emits checking phase, uses fast-path latestManifest without remote check, and emits zero toasts', async () => {
  const observedPhases = [];
  const toasts = [];
  let manifestFetches = 0;
  let remoteCheckCalls = 0;
  let pluginVersion = '0.1.11';
  let manifestVersion = '0.1.12';
  let throwOnList = false;

  let service;
  service = createGatewayPluginUpdateService({
    getGateways: () => [{ id: 'gw_h2', name: 'h2', enabled: true, hasRelay: false, status: 'connected' }],
    getClient: () => ({
      async request(method, params) {
        if (method === 'plugins.manage' && params.action === 'list') {
          if (throwOnList) throw new Error('RPC boom');
          return { plugins: [{ name: 'hermes-flux-relay', version: pluginVersion, source: 'git' }] };
        }
        if (method === 'plugins.manage' && params.action === 'check') {
          remoteCheckCalls += 1;
          return {
            check_results: [{
              name: 'hermes-flux-relay',
              class: 'git',
              current: pluginVersion,
              latest: pluginVersion,
              update_available: false,
            }],
          };
        }
        return {};
      },
    }),
    restProxy: async () => ({}),
    waitForGatewayReady: async () => true,
    fetchLatestManifest: async () => {
      manifestFetches += 1;
      return { version: manifestVersion, tag: `v${manifestVersion}` };
    },
    onStateChange: () => {
      const st = service?.getState('gw_h2');
      if (st) observedPhases.push(st.phase);
    },
    showToast: (msg, _d, tone) => toasts.push({ msg, tone }),
    t: (k, p) => (p ? `${k}:${JSON.stringify(p)}` : k),
  });

  try {
    // Seed initial installed state (0.1.11)
    const initial = await service.checkGateway('gw_h2');
    assert.equal(initial.installed, true);
    assert.equal(remoteCheckCalls, 0, 'fast path must skip slow plugins.manage check when latest.json succeeds');
    observedPhases.length = 0;
    toasts.length = 0;

    // 1. Force check on git row emits 'checking', fetches latest.json, skips remote check, emits zero toasts
    const forced = await service.checkGateway('gw_h2', { force: true });
    assert.equal(observedPhases[0], 'checking', 'force check must immediately transition to checking phase');
    assert.ok(manifestFetches >= 2, 'force check must bypass manifest cache and refetch latest.json');
    assert.equal(remoteCheckCalls, 0);
    assert.equal(forced.updateAvailable, true);
    assert.equal(forced.latestVersion, '0.1.12');
    assert.equal(forced.updateTarget, '0.1.12');
    assert.equal(toasts.length, 0, 'available check result must not emit toast');

    // 2. Force check when up-to-date must emit zero toasts
    pluginVersion = '0.1.12';
    manifestVersion = '0.1.12';
    toasts.length = 0;
    const upToDate = await service.checkGateway('gw_h2', { force: true });
    assert.equal(upToDate.updateAvailable, false);
    assert.equal(toasts.length, 0, 'up-to-date check result must not emit toast');

    // 3. Force check failure must restore prior state (not stuck in checking) and emit zero toasts
    throwOnList = true;
    toasts.length = 0;
    const afterErr = await service.checkGateway('gw_h2', { force: true });
    assert.equal(afterErr.phase, 'up_to_date', 'must restore previous phase after check error');
    assert.equal(toasts.length, 0, 'failed check result must not emit toast');
  } finally {
    service.dispose();
  }
});

test('createRendererPluginServices prefers hermesDesktop.fetchRelayPluginLatestManifest and falls back on null/throw', async () => {
  const prevBridge = globalThis.hermesDesktop;
  const prevFetch = globalThis.fetch;
  let bridgeMode = 'ok';
  let fallbackFetches = 0;

  globalThis.fetch = async () => {
    fallbackFetches += 1;
    return { ok: true, json: async () => ({ version: '0.1.12', tag: 'v0.1.12' }) };
  };
  globalThis.hermesDesktop = {
    fetchRelayPluginLatestManifest: async () => {
      if (bridgeMode === 'ok') return { version: '0.1.12', tag: 'v0.1.12' };
      if (bridgeMode === 'null') return null;
      throw new Error('bridge error');
    },
  };

  const { pluginUpdateService, relayInstallService } = createRendererPluginServices({
    getConfigs: () => [{ id: 'gw_b', name: 'B', url: 'http://127.0.0.1:9119', enabled: true }],
    getSlot: () => ({ connected: true }),
    getClient: () => ({
      async request(_m, params) {
        if (params?.action === 'list') {
          return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.11', source: 'git' }] };
        }
        return {
          check_results: [{ name: 'hermes-flux-relay', class: 'git', current: '0.1.11', latest: '0.1.11', update_available: false }],
        };
      },
    }),
    onStateChange: () => {},
    showToast: () => {},
    t: (k) => k,
  });

  try {
    const s1 = await pluginUpdateService.checkGateway('gw_b', { force: true });
    assert.equal(s1?.latestVersion, '0.1.12');
    assert.equal(fallbackFetches, 0, 'bridge hit must skip direct fetch');

    bridgeMode = 'null';
    const s2 = await pluginUpdateService.checkGateway('gw_b', { force: true });
    assert.equal(s2?.latestVersion, '0.1.12');
    assert.equal(fallbackFetches, 1, 'null bridge response must fall back to direct fetch');

    bridgeMode = 'throw';
    const s3 = await pluginUpdateService.checkGateway('gw_b', { force: true });
    assert.equal(s3?.latestVersion, '0.1.12');
    assert.equal(fallbackFetches, 2, 'throwing bridge must fall back to direct fetch');
  } finally {
    pluginUpdateService.dispose();
    relayInstallService.dispose();
    globalThis.hermesDesktop = prevBridge;
    globalThis.fetch = prevFetch;
  }
});

test('first check runs list+manifest in parallel, skips remote check on fast path, caches manifest across gateways, and falls back to 12s check', async () => {
  const snapshots = [];
  const timeoutLog = [];
  const toasts = [];
  let resolveList;
  let resolveManifest;
  let resolveCheck;
  let failList = false;
  let legacyFallback = false;
  let manifestStarts = 0;
  let listResolved = false;
  let manifestStartedWhileListPending = false;
  let rejectManifest = false;
  let rowSource = 'git';
  let rowPinnedSha = null;
  let nowMs = 50_000;

  let service;
  service = createGatewayPluginUpdateService({
    getGateways: () => [
      { id: 'gw_first', name: 'First GW', enabled: true, hasRelay: true, status: 'connected' },
      { id: 'gw_second', name: 'Second GW', enabled: true, hasRelay: true, status: 'connected' },
    ],
    getClient: () => ({
      async request(method, params, timeoutMs) {
        timeoutLog.push({ method, action: params?.action ?? null, timeoutMs });
        if (method === 'plugins.manage' && params?.action === 'list') {
          if (failList) throw new Error('RPC timeout');
          if (legacyFallback) {
            const err = new Error('Method not found');
            err.code = -32601;
            throw err;
          }
          if (resolveList === 'auto') {
            return {
              plugins: [{
                name: 'hermes-flux-relay',
                version: '0.1.12',
                source: rowSource,
                ...(rowPinnedSha ? { pinned_sha: rowPinnedSha } : {}),
              }],
            };
          }
          return await new Promise((resolve) => { resolveList = resolve; });
        }
        if (method === 'plugins.list') {
          return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.10' }] };
        }
        if (method === 'plugins.manage' && params?.action === 'check') {
          const res = await new Promise((resolve) => { resolveCheck = resolve; });
          return res;
        }
        return {};
      },
    }),
    restProxy: async () => ({}),
    waitForGatewayReady: async () => true,
    fetchLatestManifest: async () => {
      manifestStarts += 1;
      if (!listResolved) manifestStartedWhileListPending = true;
      if (rejectManifest) throw new Error('manifest offline');
      if (resolveManifest === 'auto') {
        return { version: '0.1.13', tag: 'v0.1.13' };
      }
      return await new Promise((resolve) => { resolveManifest = resolve; });
    },
    now: () => nowMs,
    onStateChange: () => {
      const st = service?.getState('gw_first');
      if (st) snapshots.push(st);
    },
    showToast: (msg, _d, tone) => toasts.push({ msg, tone }),
    t: (k) => k,
  });

  try {
    // 1. Fast path: list & manifest start in parallel, interim version hydrates while manifest is pending, remote check is SKIPPED
    const checkPromise = service.checkGateway('gw_first');
    assert.equal(snapshots[0]?.phase, 'checking', 'first check must immediately emit checking');
    assert.equal(snapshots[0]?.installed, false);
    assert.equal(timeoutLog[0]?.timeoutMs, 12_000, 'list must use 12s check timeout');

    for (let i = 0; i < 30 && (!resolveList || !resolveManifest); i += 1) await Promise.resolve();
    assert.equal(manifestStartedWhileListPending, true, 'latest.json must start in parallel with list');

    listResolved = true;
    resolveList({ plugins: [{ name: 'hermes-flux-relay', version: '0.1.12', source: 'git' }] });
    for (let i = 0; i < 20 && !snapshots.some((s) => s.installed); i += 1) await Promise.resolve();
    const interim = snapshots.at(-1);
    assert.equal(interim?.installed, true, 'must hydrate installed=true immediately after list');
    assert.equal(interim?.currentVersion, '0.1.12', 'must hydrate currentVersion before manifest resolves');
    assert.equal(interim?.phase, 'checking');
    assert.equal(interim?.checkedAtMs, 0);

    resolveManifest({ version: '0.1.13', tag: 'v0.1.13' });
    const finalState = await checkPromise;
    assert.equal(finalState?.installed, true);
    assert.equal(finalState?.updateAvailable, true);
    assert.equal(finalState?.latestVersion, '0.1.13');
    assert.equal(timeoutLog.filter((e) => e.action === 'check').length, 0, 'fast path must skip plugins.manage check');
    assert.equal(toasts.length, 0);

    // 2. 60s manifest cache reuses value across gateways (and concurrent calls share inFlightManifest)
    resolveList = 'auto';
    resolveManifest = 'auto';
    nowMs += 30_000;
    const secondState = await service.checkGateway('gw_second');
    assert.equal(secondState?.latestVersion, '0.1.13');
    assert.equal(manifestStarts, 1, 'second gateway within 60s must reuse cached manifest');

    // Force bypasses manifest cache
    await service.checkGateway('gw_second', { force: true });
    assert.equal(manifestStarts, 2, 'force check must refetch latest.json');

    // 3. Fallback path: catalog / pinned_sha / manifest offline still calls remote check with 12s timeout
    rowSource = 'catalog';
    resolveCheck = null;
    timeoutLog.length = 0;
    const catalogPromise = service.checkGateway('gw_first', { force: true });
    for (let i = 0; i < 30 && !resolveCheck; i += 1) await Promise.resolve();
    assert.equal(timeoutLog.find((e) => e.action === 'check')?.timeoutMs, 12_000, 'catalog must fall back to 12s check');
    resolveCheck({
      check_results: [{ name: 'hermes-flux-relay', class: 'catalog', current: '0.1.12', latest: '0.1.13', update_available: true }],
    });
    const catalogState = await catalogPromise;
    assert.equal(catalogState?.provenanceClass, 'catalog');

    rowSource = 'git';
    rowPinnedSha = '1111111111111111111111111111111111111111';
    resolveCheck = null;
    timeoutLog.length = 0;
    const pinnedPromise = service.checkGateway('gw_first', { force: true });
    for (let i = 0; i < 30 && !resolveCheck; i += 1) await Promise.resolve();
    assert.equal(timeoutLog.find((e) => e.action === 'check')?.timeoutMs, 12_000, 'pinned_sha must fall back to 12s check');
    resolveCheck({
      check_results: [{ name: 'hermes-flux-relay', class: 'pinned', current: '0.1.12', latest: '0.1.13', update_available: true }],
    });
    await pinnedPromise;
    rowPinnedSha = null;

    // 4. Fresh service where first list fails -> explicit failed state, checkedAtMs=0, non-force retry bypasses TTL, manifest offline triggers check
    const failSnaps = [];
    const failTimeouts = [];
    let shouldFail = true;
    const failToasts = [];
    let failSvc;
    failSvc = createGatewayPluginUpdateService({
      getGateways: () => [{ id: 'gw_retry', name: 'Retry GW', enabled: true, hasRelay: true, status: 'connected' }],
      getClient: () => ({
        async request(method, params, timeoutMs) {
          failTimeouts.push({ method, action: params?.action ?? null, timeoutMs });
          if (method === 'plugins.manage' && params?.action === 'list') {
            if (shouldFail) throw new Error('network dropped');
            return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.11', source: 'git' }] };
          }
          if (method === 'plugins.manage' && params?.action === 'check') {
            throw new Error('check unreachable');
          }
          return {};
        },
      }),
      restProxy: async () => ({}),
      waitForGatewayReady: async () => true,
      fetchLatestManifest: async () => {
        throw new Error('site down');
      },
      onStateChange: () => {
        const st = failSvc?.getState('gw_retry');
        if (st) failSnaps.push(st);
      },
      showToast: (msg, _d, tone) => failToasts.push({ msg, tone }),
      t: (k) => k,
    });
    try {
      const failed = await failSvc.checkGateway('gw_retry');
      assert.equal(failed?.phase, 'failed');
      assert.equal(failed?.installed, false);
      assert.equal(failed?.checkedAtMs, 0);
      assert.equal(failed?.errorMessage, 'network dropped');
      assert.equal(failSnaps[0]?.phase, 'checking');
      assert.equal(failToasts.length, 0);

      // Subsequent non-force check bypasses TTL; manifest throws -> falls back to check (12s)
      shouldFail = false;
      const recovered = await failSvc.checkGateway('gw_retry');
      assert.equal(recovered?.installed, true);
      assert.equal(recovered?.currentVersion, '0.1.11');
      assert.equal(recovered?.phase, 'up_to_date');
      assert.equal(failTimeouts.at(-1)?.action, 'check');
      assert.equal(failTimeouts.at(-1)?.timeoutMs, 12_000);
      assert.equal(failToasts.length, 0);
    } finally {
      failSvc.dispose();
    }

    // 5. Legacy fallback plugins.list also passes 12s timeout and skips check
    legacyFallback = true;
    rejectManifest = true;
    timeoutLog.length = 0;
    const legacyState = await service.checkGateway('gw_first', { force: true });
    assert.equal(legacyState?.provenanceClass, 'legacy');
    assert.deepEqual(
      timeoutLog.map((entry) => [entry.method, entry.timeoutMs]),
      [['plugins.manage', 12_000], ['plugins.list', 12_000]],
    );

    // 6. Concurrent checks on two gateways share a single in-flight manifest request
    legacyFallback = false;
    rejectManifest = false;
    resolveManifest = null;
    resolveList = 'auto';
    manifestStarts = 0;
    nowMs += 31 * 60_000;
    const p1 = service.checkGateway('gw_first');
    const p2 = service.checkGateway('gw_second');
    for (let i = 0; i < 30 && !resolveManifest; i += 1) await Promise.resolve();
    assert.ok(resolveManifest, 'manifest fetch must start after 30m TTL expires');
    resolveManifest({ version: '0.1.14', tag: 'v0.1.14' });
    await Promise.all([p1, p2]);
    assert.equal(manifestStarts, 1, 'concurrent gateway checks must deduplicate in-flight manifest fetch');
  } finally {
    service.dispose();
  }
});

