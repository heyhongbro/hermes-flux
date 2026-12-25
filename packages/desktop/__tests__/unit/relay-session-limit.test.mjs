import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildRelaySyntheticOrigin,
  RelayAccountError,
} from '@hermes-flux/core';
import { createDesktopRelayAccountService } from '../../dist/main/relayAccountService.mjs';
import { createMultiGatewayRuntime } from '../../dist/renderer/gateway/multiGatewayRuntime.mjs';
import {
  applyDirectOnlyRoutePolicy,
  createRelaySessionLimitController,
  isGatewayDirectCapable,
} from '../../dist/renderer/services/relaySessionLimitController.mjs';
import { createRelaySessionOverlaySync } from '../../dist/renderer/services/relaySessionOverlaySync.mjs';
import { createSettingsRelayController } from '../../dist/renderer/services/settingsRelayActions.mjs';

const GW_PUB = 'a'.repeat(64);
const QUOTA_ERROR_INFO = {
  limit: 3,
  current: 3,
  activeSessions: [
    { deviceId: 'dev_old', label: 'MacBook-Old', platform: 'macos', lastSeenMs: 1_000 },
    { deviceId: 'dev_mid', label: 'iPhone-15', platform: 'ios', lastSeenMs: 2_000 },
    { deviceId: 'dev_new', label: 'Win-Work', platform: 'windows', lastSeenMs: 3_000 },
  ],
};

function makeRelayConfig(id = 'relay_inst_1', overrides = {}) {
  return {
    id,
    name: 'Home-Server',
    url: buildRelaySyntheticOrigin('inst_1'),
    enabled: true,
    routeKind: 'relay',
    routePolicy: 'auto',
    relay: { instanceId: 'inst_1', gwPubKey: GW_PUB, keyEpoch: 1 },
    endpoints: [],
    ...overrides,
  };
}

function makeDirectConfig(id = 'direct_1', overrides = {}) {
  return {
    id,
    name: 'Office-Mac',
    url: 'http://127.0.0.1:9119',
    enabled: true,
    routeKind: 'direct',
    routePolicy: 'auto',
    endpoints: [],
    ...overrides,
  };
}

function makeQuotaSlot(gatewayId = 'relay_inst_1', quotaLimit = QUOTA_ERROR_INFO) {
  return {
    gatewayId,
    connected: false,
    phase: 'offline',
    reconnectAttempt: 0,
    authError: true,
    reason: 'QUOTA_MAX_CLIENTS',
    quotaLimit,
    sessionDisplaced: false,
  };
}

function makeDisplacedSlot(gatewayId = 'relay_inst_1') {
  return {
    gatewayId,
    connected: false,
    phase: 'offline',
    reconnectAttempt: 0,
    authError: true,
    reason: 'SESSION_DISPLACED',
    sessionDisplaced: true,
  };
}

function makeOnlineSlot(gatewayId = 'direct_1') {
  return {
    gatewayId,
    connected: true,
    phase: 'connected',
    reconnectAttempt: 0,
    authError: false,
    sessionDisplaced: false,
  };
}

function makeSummary(slots) {
  const onlineCount = slots.filter((s) => s.connected).length;
  return {
    totalCount: slots.length,
    onlineCount,
    connectingCount: 0,
    offlineCount: slots.length - onlineCount,
    slots,
  };
}

function createMemorySecretStore() {
  const map = new Map();
  return {
    map,
    async setSecret(k, v) {
      map.set(k, v);
      return true;
    },
    async getSecret(k) {
      return map.get(k) ?? null;
    },
    async getSecretWithStatus(k) {
      return map.has(k) ? { status: 'ok', value: map.get(k) } : { status: 'missing' };
    },
    getFailedDecryptKeys() {
      return [];
    },
    async deleteSecret(k) {
      return map.delete(k);
    },
    async hasSecret(k) {
      return map.has(k);
    },
    async listSecretKeys() {
      return Array.from(map.keys());
    },
  };
}

function createMockSocketFactory() {
  const sockets = [];
  const socketFactory = (url) => {
    const sock = {
      url,
      readyState: 0,
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      sent: [],
      send(raw) {
        this.sent.push(raw);
        const frame = JSON.parse(raw);
        if (frame.id != null) {
          queueMicrotask(() => {
            this.onmessage?.({
              data: JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { ok: true } }),
            });
          });
        }
      },
      close(code = 1000, reason = 'closed') {
        this.readyState = 3;
        this.onclose?.({ code, reason });
      },
    };
    sockets.push(sock);
    queueMicrotask(() => {
      sock.readyState = 1;
      sock.onopen?.();
    });
    return sock;
  };
  return { sockets, socketFactory };
}

test('isGatewayDirectCapable and applyDirectOnlyRoutePolicy handle direct/disabled/relay-only configs', () => {
  assert.equal(isGatewayDirectCapable(undefined), false);
  assert.equal(isGatewayDirectCapable(makeRelayConfig()), false);
  assert.equal(
    isGatewayDirectCapable(
      makeRelayConfig('relay_1', {
        endpoints: [{ id: 'ep1', kind: 'lan', url: 'http://192.168.1.2:9119', label: 'LAN', priority: 1, enabled: false }],
      }),
    ),
    false,
  );
  assert.equal(
    isGatewayDirectCapable(
      makeRelayConfig('relay_1', {
        endpoints: [{ id: 'ep1', kind: 'lan', url: 'http://192.168.1.2:9119', label: 'LAN', priority: 1, enabled: true }],
      }),
    ),
    true,
  );
  assert.equal(isGatewayDirectCapable(makeDirectConfig()), true);

  const configs = [makeRelayConfig('relay_1'), makeDirectConfig('direct_1')];
  const updated = applyDirectOnlyRoutePolicy(configs, 'relay_1');
  assert.equal(updated[0].routePolicy, 'direct-only');
  assert.equal(updated[0].relay.instanceId, 'inst_1');
  assert.equal(updated[1].routePolicy, 'auto');
});

test('relaySessionLimitController auto-pops once per session, respects background direct focus, and handles 4009 displaced', async () => {
  let focusedId = 'direct_1';
  let configs = [makeDirectConfig('direct_1'), makeRelayConfig('relay_inst_1')];
  const slotMap = new Map([
    ['direct_1', makeOnlineSlot('direct_1')],
    ['relay_inst_1', makeQuotaSlot('relay_inst_1')],
  ]);
  const wakeCalls = [];
  let openedDevices = 0;
  let renders = 0;

  const ctrl = createRelaySessionLimitController({
    getDesktopApi: () => ({}),
    getFocusedGatewayId: () => focusedId,
    getGatewayConfigs: () => configs,
    getSlotHealth: (id) => slotMap.get(id),
    reconnectGateway: async () => false,
    wakeSlot: async (id, reason) => {
      wakeCalls.push({ id, reason });
    },
    switchGatewayToDirect: async () => true,
    openDevicesSettings: () => {
      openedDevices += 1;
    },
    render: () => {
      renders += 1;
    },
  });

  // Background Relay quota while focused Direct is online -> MUST NOT auto-popup
  ctrl.handleHealthChange(makeSummary([slotMap.get('direct_1'), slotMap.get('relay_inst_1')]), focusedId);
  assert.equal(ctrl.getModalProps().open, false);
  assert.equal(ctrl.isStatusBarActive(), false);

  // Focusing the Relay gateway opens modal once
  focusedId = 'relay_inst_1';
  ctrl.handleHealthChange(makeSummary([slotMap.get('direct_1'), slotMap.get('relay_inst_1')]), focusedId);
  assert.equal(ctrl.getModalProps().open, true);
  assert.equal(ctrl.getModalProps().current, 3);
  assert.equal(ctrl.getModalProps().canSwitchDirect, false);

  // Dismiss suppresses re-popup and leaves quota status bar active
  ctrl.closeModal();
  assert.equal(ctrl.getModalProps().open, false);
  assert.equal(ctrl.getStatusBarProps().mode, 'quota');
  ctrl.handleHealthChange(makeSummary([slotMap.get('direct_1'), slotMap.get('relay_inst_1')]), focusedId);
  assert.equal(ctrl.getModalProps().open, false);

  // Manual trigger re-enables auto-popup
  ctrl.markManualTrigger('relay_inst_1');
  ctrl.handleHealthChange(makeSummary([slotMap.get('direct_1'), slotMap.get('relay_inst_1')]), focusedId);
  assert.equal(ctrl.getModalProps().open, true);

  // Cold launch with empty focusedId and 0 online gateways opens first enabled Relay slot
  ctrl.closeModal();
  ctrl.markManualTrigger('relay_inst_1');
  focusedId = '';
  configs = [makeRelayConfig('relay_inst_1'), makeDirectConfig('direct_1')];
  slotMap.set('direct_1', { ...makeOnlineSlot('direct_1'), connected: false, phase: 'offline' });
  ctrl.handleHealthChange(makeSummary([slotMap.get('relay_inst_1'), slotMap.get('direct_1')]), '');
  assert.equal(ctrl.getModalProps().open, true);

  // 4009 SESSION_DISPLACED closes quota modal and NEVER auto-pops
  focusedId = 'relay_inst_1';
  slotMap.set('relay_inst_1', makeDisplacedSlot('relay_inst_1'));
  ctrl.handleHealthChange(makeSummary([slotMap.get('relay_inst_1')]), focusedId);
  assert.equal(ctrl.getModalProps().open, false);
  const displacedBar = ctrl.getStatusBarProps('mobile');
  assert.equal(displacedBar.mode, 'displaced');
  displacedBar.onReclaim();
  displacedBar.onOpenDevices();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(wakeCalls, [{ id: 'relay_inst_1', reason: 'manual-retry' }]);
  assert.equal(openedDevices, 1);
  assert.ok(renders > 0);
  ctrl.dispose();
});

test('relaySessionLimitController disconnectAndJoin handles 200 (0 & >0), 429 countdown/no-timer, 404, 401, 502, and double-click guard', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  try {
    const slotMap = new Map([['relay_inst_1', makeQuotaSlot('relay_inst_1')]]);
    let disconnectImpl = async () => ({ ok: true, deviceId: 'dev_old', disconnectedCount: 0 });
    let reconnectImpl = async () => true;
    let refreshCount = 0;

    const ctrl = createRelaySessionLimitController({
      getDesktopApi: () => ({
        relayDisconnectSession: (input) => disconnectImpl(input),
      }),
      getFocusedGatewayId: () => 'relay_inst_1',
      getGatewayConfigs: () => [
        makeRelayConfig('relay_inst_1', {
          endpoints: [{ id: 'ep1', kind: 'lan', url: 'http://192.168.1.9:9119', label: 'LAN', priority: 1, enabled: true }],
        }),
      ],
      getSlotHealth: (id) => slotMap.get(id),
      reconnectGateway: () => reconnectImpl(),
      switchGatewayToDirect: async () => true,
      openDevicesSettings: () => {},
      onRefreshRelayAccount: () => {
        refreshCount += 1;
      },
      render: () => {},
    });

    ctrl.openModal('relay_inst_1');
    assert.equal(ctrl.getModalProps().open, true);
    assert.equal(ctrl.getModalProps().canSwitchDirect, true);

    // 429 with Retry-After starts countdown and clears cleanly at 0
    disconnectImpl = async () => ({ ok: false, status: 429, code: 'RATE_LIMITED', retryAfterSec: 3 });
    await ctrl.disconnectAndJoin('dev_old');
    assert.equal(ctrl.getModalProps().error?.kind, 'rate-limit');
    assert.equal(ctrl.getModalProps().cooldownRemainingSec, 3);
    t.mock.timers.tick(2000);
    assert.equal(ctrl.getModalProps().cooldownRemainingSec, 1);
    t.mock.timers.tick(1000);
    assert.equal(ctrl.getModalProps().cooldownRemainingSec, 0);

    // 429 without Retry-After (real backend behavior)
    disconnectImpl = async () => ({ ok: false, status: 429, code: 'RATE_LIMITED', retryAfterSec: null });
    await ctrl.disconnectAndJoin('dev_old');
    assert.equal(ctrl.getModalProps().error?.kind, 'rate-limit');
    assert.equal(ctrl.getModalProps().cooldownRemainingSec, 0);

    // 404 removes stale session from visible list
    disconnectImpl = async () => ({ ok: false, status: 404, code: 'DEVICE_NOT_FOUND' });
    await ctrl.disconnectAndJoin('dev_old');
    assert.equal(ctrl.getModalProps().error?.kind, 'not-found');
    assert.deepEqual(
      ctrl.getModalProps().sessions.map((s) => s.deviceId),
      ['dev_mid', 'dev_new'],
    );

    // 401 unauthorized maps to generic error and refreshes relay account state
    const refreshesBefore401 = refreshCount;
    disconnectImpl = async () => ({ ok: false, status: 401, error: 'Session expired' });
    await ctrl.disconnectAndJoin('dev_mid');
    assert.equal(ctrl.getModalProps().error?.kind, 'generic');
    assert.equal(refreshCount, refreshesBefore401 + 1);

    // 502 / thrown error maps to network error and sets failedDeviceId (not busyDeviceId)
    disconnectImpl = async () => ({ ok: false, status: 502, error: 'POP down' });
    await ctrl.disconnectAndJoin('dev_mid');
    assert.equal(ctrl.getModalProps().error?.kind, 'network');
    assert.equal(ctrl.getModalProps().busyDeviceId, null);
    assert.equal(ctrl.getModalProps().failedDeviceId, 'dev_mid');
    disconnectImpl = async () => {
      throw new Error('fetch boom');
    };
    await ctrl.disconnectAndJoin('dev_mid');
    assert.equal(ctrl.getModalProps().error?.kind, 'network');
    assert.equal(ctrl.getModalProps().failedDeviceId, 'dev_mid');

    // Double-click guard while busy + 200 disconnectedCount: 0 treated as success
    let resolveDisconnect;
    let disconnectCalls = 0;
    disconnectImpl = () => {
      disconnectCalls += 1;
      return new Promise((resolve) => {
        resolveDisconnect = resolve;
      });
    };
    const p1 = ctrl.disconnectAndJoin('dev_mid');
    const p2 = ctrl.disconnectAndJoin('dev_new');
    assert.equal(disconnectCalls, 1);
    assert.equal(ctrl.getModalProps().busyPhase, 'closing');
    ctrl.closeModal(); // blocked while busy
    assert.equal(ctrl.getModalProps().open, true);
    resolveDisconnect({ ok: true, deviceId: 'dev_mid', disconnectedCount: 0 });
    await Promise.all([p1, p2]);
    assert.equal(ctrl.getModalProps().open, false);
    assert.equal(refreshCount, 2);
    assert.equal(ctrl.getStatusBarProps().mode, 'connected');
    assert.equal(ctrl.getStatusBarProps().connectedVia, 'relay');
    assert.equal(ctrl.getStatusBarProps().disconnectedDeviceLabel, 'iPhone-15');
    // Stale connectedNotice clears automatically when a previously connected slot drops offline
    slotMap.set('relay_inst_1', makeOnlineSlot('relay_inst_1'));
    ctrl.handleHealthChange(makeSummary([slotMap.get('relay_inst_1')]), 'relay_inst_1');
    assert.equal(ctrl.getStatusBarProps().mode, 'connected');
    slotMap.set('relay_inst_1', { ...makeOnlineSlot('relay_inst_1'), connected: false, phase: 'offline' });
    ctrl.handleHealthChange(makeSummary([slotMap.get('relay_inst_1')]), 'relay_inst_1');
    assert.equal(ctrl.getStatusBarProps().mode, 'hidden');

    // Reconnect failure after 200 keeps modal open with clean generic error (no raw backend leak)
    slotMap.set('relay_inst_1', makeQuotaSlot('relay_inst_1'));
    ctrl.openModal('relay_inst_1');
    disconnectImpl = async () => ({ ok: true, deviceId: 'dev_new', disconnectedCount: 1 });
    reconnectImpl = async () => false;
    await ctrl.disconnectAndJoin('dev_new');
    assert.equal(ctrl.getModalProps().open, true);
    assert.equal(ctrl.getModalProps().error?.kind, 'generic');
    assert.equal(ctrl.getModalProps().error?.message, undefined);

    // Modal onRetryConnect recovers from throw (does NOT permanently lock modal) and guards double click
    let retryCalls = 0;
    reconnectImpl = async () => {
      retryCalls += 1;
      throw new Error('retry exploded');
    };
    ctrl.getModalProps().onRetryConnect();
    ctrl.getModalProps().onRetryConnect();
    await new Promise((r) => setImmediate(r));
    assert.equal(retryCalls, 1);
    assert.equal(ctrl.getModalProps().busyPhase, null);
    assert.equal(ctrl.getModalProps().error?.kind, 'network');

    // Modal onRetryConnect recovers and sets connected banner
    reconnectImpl = async () => true;
    ctrl.getModalProps().onRetryConnect();
    await new Promise((r) => setImmediate(r));
    assert.equal(ctrl.getModalProps().open, false);
    assert.equal(ctrl.getStatusBarProps().mode, 'connected');

    // Direct switch async connect: waits for slot.connected before showing green banner
    slotMap.set('relay_inst_1', makeQuotaSlot('relay_inst_1'));
    ctrl.openModal('relay_inst_1');
    await ctrl.switchToDirect('relay_inst_1');
    assert.equal(ctrl.getModalProps().open, false);
    assert.equal(ctrl.getStatusBarProps().mode, 'quota');
    slotMap.set('relay_inst_1', makeOnlineSlot('relay_inst_1'));
    ctrl.handleHealthChange(makeSummary([slotMap.get('relay_inst_1')]), 'relay_inst_1');
    assert.equal(ctrl.getStatusBarProps().mode, 'connected');
    assert.equal(ctrl.getStatusBarProps().connectedVia, 'direct');
    const snap = ctrl.getOverlaySnapshot('mobile');
    assert.equal(snap.relaySessionBar?.mode, 'connected');
    assert.equal(snap.relayLimitModal, undefined);

    ctrl.dispose();
  } finally {
    t.mock.timers.reset();
  }
});

test('relaySessionLimitController switchToDirect handles failure/throw and missing disconnect bridge', async () => {
  const slotMap = new Map([['relay_inst_1', makeQuotaSlot('relay_inst_1')]]);
  let switchImpl = async () => false;

  const ctrl = createRelaySessionLimitController({
    getDesktopApi: () => ({}),
    getFocusedGatewayId: () => 'relay_inst_1',
    getGatewayConfigs: () => [makeRelayConfig('relay_inst_1')],
    getSlotHealth: (id) => slotMap.get(id),
    reconnectGateway: async () => false,
    switchGatewayToDirect: () => switchImpl(),
    openDevicesSettings: () => {},
    render: () => {},
  });

  ctrl.openModal('relay_inst_1');
  await ctrl.disconnectAndJoin('dev_old');
  assert.equal(ctrl.getModalProps().error?.kind, 'network');

  await ctrl.switchToDirect('relay_inst_1');
  assert.equal(ctrl.getModalProps().open, true);
  assert.equal(ctrl.getModalProps().error?.kind, 'network');

  switchImpl = async () => {
    throw new Error('direct failed');
  };
  await ctrl.switchToDirect('relay_inst_1');
  assert.equal(ctrl.getModalProps().error?.message, 'direct failed');

  // openDevicesSettings from modal closes modal first
  ctrl.getModalProps().onOpenDevices();
  assert.equal(ctrl.getModalProps().open, false);
  ctrl.dispose();
});

test('multiGatewayRuntime propagates quotaLimit only when no direct route wins and skips POP refresh on 4009', async () => {
  const { sockets, socketFactory } = createMockSocketFactory();
  const connectRequests = [];
  let relayConnectImpl = async () => ({
    ok: false,
    code: 'QUOTA_MAX_CLIENTS',
    status: 403,
    error: 'QUOTA_MAX_CLIENTS: max 3 clients',
    quotaLimit: QUOTA_ERROR_INFO,
  });
  let authImpl = async () => ({ ok: false, message: 'network timeout', latency: 50 });
  const healthEvents = [];

  const runtime = createMultiGatewayRuntime({
    getDesktopApi: () => ({
      relayConnectInstance: async (req) => {
        connectRequests.push(req);
        return relayConnectImpl(req);
      },
      authenticateGateway: async (req) => authImpl(req),
    }),
    resolvePassword: async () => '',
    socketFactory,
    enableHeartbeat: false,
    enableLifecycleWake: false,
    routeCacheStorage: null,
    onHealthChange: (s) => healthEvents.push(s),
  });

  try {
    // 1. Single-candidate relay quota failure propagates quotaLimit
    runtime.syncGateways([makeRelayConfig('gw_single', { routePolicy: 'relay-only' })]);
    const okSingle = await runtime.connectGateway('gw_single');
    assert.equal(okSingle, false);
    const singleHealth = runtime.getHealthSummary().slots.find((s) => s.gatewayId === 'gw_single');
    assert.deepEqual(singleHealth?.quotaLimit, QUOTA_ERROR_INFO);

    // 2. Multi-candidate: relay hits 3/3, direct succeeds -> direct wins with NO quotaLimit
    authImpl = async (req) =>
      req.probeOnly ? { ok: true, latency: 20 } : { ok: true, ticket: 'tk_dir', latency: 20 };
    runtime.syncGateways([
      makeRelayConfig('gw_dual', {
        endpoints: [{ id: 'ep1', kind: 'lan', url: 'http://127.0.0.1:9119', label: 'LAN', priority: 1, enabled: true }],
      }),
    ]);
    const okDual = await runtime.connectGateway('gw_dual');
    assert.equal(okDual, true);
    await new Promise((r) => setImmediate(r));
    const dualHealth = runtime.getHealthSummary().slots.find((s) => s.gatewayId === 'gw_dual');
    assert.equal(dualHealth?.connected, true);
    assert.equal(dualHealth?.quotaLimit, undefined);

    // 3. Multi-candidate: relay hits 3/3, direct fails transiently -> returns quotaLimit
    authImpl = async () => ({ ok: false, message: 'connect ECONNREFUSED', latency: 20 });
    const okBothFail = await runtime.reconnectGateway('gw_dual');
    assert.equal(okBothFail, false);
    const bothFailHealth = runtime.getHealthSummary().slots.find((s) => s.gatewayId === 'gw_dual');
    assert.deepEqual(bothFailHealth?.quotaLimit, QUOTA_ERROR_INFO);

    // 4. Multi-candidate: relay hits 3/3, direct fails with 401 authError -> direct authError wins WITHOUT quotaLimit
    authImpl = async () => ({
      ok: false,
      authError: true,
      authRequired: true,
      message: 'HTTP 401 Unauthorized',
      latency: 20,
    });
    const okAuthFail = await runtime.reconnectGateway('gw_dual');
    assert.equal(okAuthFail, false);
    const authFailHealth = runtime.getHealthSummary().slots.find((s) => s.gatewayId === 'gw_dual');
    assert.equal(authFailHealth?.quotaLimit, undefined);
    assert.equal(authFailHealth?.authError, true);

    // 4b. QUOTA_MAX_CLIENTS WITHOUT structured quotaLimit payload still returns authError: true
    relayConnectImpl = async () => ({
      ok: false,
      code: 'QUOTA_MAX_CLIENTS',
      status: 403,
      error: 'QUOTA_MAX_CLIENTS',
    });
    authImpl = async () => ({ ok: false, message: 'connect ECONNREFUSED', latency: 20 });
    const okNoPayload = await runtime.reconnectGateway('gw_dual');
    assert.equal(okNoPayload, false);
    const noPayloadHealth = runtime.getHealthSummary().slots.find((s) => s.gatewayId === 'gw_dual');
    assert.equal(noPayloadHealth?.authError, true);

    // 5. 4009 SESSION_DISPLACED close MUST NOT set forceRefreshPop on next manual reconnect
    connectRequests.length = 0;
    relayConnectImpl = async () => ({
      ok: true,
      gatewayUrl: buildRelaySyntheticOrigin('inst_1'),
      popId: 'pop-1',
      regionId: 'us',
    });
    authImpl = async () => ({ ok: true, ticket: 'tk_rel', latency: 20 });
    runtime.syncGateways([makeRelayConfig('gw_disp', { routePolicy: 'relay-only' })]);
    const okDisp = await runtime.connectGateway('gw_disp');
    assert.equal(okDisp, true);
    const lastSock = sockets[sockets.length - 1];
    lastSock.close(4009, 'SESSION_DISPLACED');
    await new Promise((r) => setImmediate(r));
    connectRequests.length = 0;
    const okReclaim = await runtime.wakeSlot('gw_disp', 'manual-retry');
    assert.ok(okReclaim);
    assert.ok(connectRequests.every((r) => r.forceRefreshPop !== true));
    assert.ok(healthEvents.length > 0);
  } finally {
    runtime.dispose();
  }
});

test('createRelaySessionOverlaySync mounts, updates, unmounts, and disposes status bar and modal hosts', () => {
  const origDoc = globalThis.document;
  const elementsById = new Map();
  const created = [];

  function makeEl(id = '') {
    const el = {
      id,
      nodeType: 1,
      dataset: {},
      style: {},
      children: [],
      isConnected: true,
      parentElement: null,
      appendChild(child) {
        child.parentElement = this;
        child.isConnected = true;
        this.children.push(child);
        if (child.id) elementsById.set(child.id, child);
        return child;
      },
      insertBefore(child, ref) {
        child.parentElement = this;
        child.isConnected = true;
        const idx = this.children.indexOf(ref);
        if (idx >= 0) this.children.splice(idx, 0, child);
        else this.children.push(child);
        if (child.id) elementsById.set(child.id, child);
        return child;
      },
      querySelector(sel) {
        return sel === '#conversation-stream' ? stream : null;
      },
      remove() {
        this.isConnected = false;
        if (this.id) elementsById.delete(this.id);
      },
    };
    created.push(el);
    return el;
  }

  const stream = makeEl('conversation-stream');
  const middlePod = makeEl('middle-pod');
  middlePod.appendChild(stream);
  const body = makeEl('body');

  globalThis.document = {
    body,
    createElement: () => makeEl(''),
    getElementById: (id) => elementsById.get(id) ?? null,
    querySelector: (sel) => (sel === '.flux-middle-pod' ? middlePod : null),
  };

  try {
    let mode = 'hidden';
    let current = 3;
    let modalOpen = false;
    let barMounts = 0;
    let barUpdates = 0;
    let barUnmounts = 0;
    let modalMounts = 0;
    let modalUpdates = 0;
    let modalUnmounts = 0;
    const sync = createRelaySessionOverlaySync(
      () => ({
        isStatusBarActive: () => mode !== 'hidden',
        getStatusBarProps: () => ({ mode, gatewayName: 'Home-Server', current, limit: 3 }),
        getModalProps: () => ({
          open: modalOpen,
          limit: 3,
          current,
          sessions: QUOTA_ERROR_INFO.activeSessions,
          onClose: () => {},
          onDisconnectAndJoin: () => {},
        }),
      }),
      {
        mountBar: () => {
          barMounts += 1;
          return {
            update: () => { barUpdates += 1; },
            unmount: () => { barUnmounts += 1; },
          };
        },
        mountModal: () => {
          modalMounts += 1;
          return {
            update: () => { modalUpdates += 1; },
            unmount: () => { modalUnmounts += 1; },
          };
        },
      },
    );

    // Hidden -> no hosts created
    sync.sync();
    assert.equal(elementsById.get('react-conv-relay-bar-host'), undefined);
    assert.equal(elementsById.get('react-relay-limit-modal-host'), undefined);
    assert.equal(barMounts, 0);

    // Mount status bar above scrim & modal on body
    mode = 'quota';
    modalOpen = true;
    sync.sync();
    const barHost = elementsById.get('react-conv-relay-bar-host');
    assert.ok(barHost);
    assert.equal(barHost.style.position, 'relative');
    assert.equal(barHost.style.zIndex, '35');
    assert.equal(barMounts, 1);
    assert.equal(modalMounts, 1);

    // Same key skips update; changed key updates
    sync.sync();
    assert.equal(barUpdates, 0);
    assert.equal(modalUpdates, 0);
    current = 2;
    sync.sync();
    assert.equal(barUpdates, 1);
    assert.equal(modalUpdates, 1);

    // dispose unmounts AND removes host elements from DOM
    sync.dispose();
    assert.equal(barUnmounts, 1);
    assert.equal(modalUnmounts, 1);
    assert.equal(elementsById.get('react-conv-relay-bar-host'), undefined);
    assert.equal(elementsById.get('react-relay-limit-modal-host'), undefined);
  } finally {
    globalThis.document = origDoc;
  }
});

test('DesktopRelayAccountService caches quotaLimit online devices, clears on success/logout, and disconnectSession handles all statuses', async () => {
  const store = createMemorySecretStore();
  let connected = false;
  const fakeBridge = {
    manager: {
      getClient: () => (connected ? { isConnected: () => true } : undefined),
      openRpcSocketForUrl: () => ({ readyState: 0, send() {}, close() {} }),
      disposeSession: () => true,
      clearPinnedGwKey: () => {},
    },
    fetchImpl: globalThis.fetch,
    registerSession: () => ({
      connect: async () => {
        connected = true;
      },
    }),
    isRelayUrl: () => true,
    disposeAll: () => {
      connected = false;
    },
  };

  let assignBehavior = () => {
    throw new RelayAccountError('QUOTA_MAX_CLIENTS', 403, 'QUOTA_MAX_CLIENTS', {
      error: 'QUOTA_MAX_CLIENTS',
      limit: 3,
      current: 3,
      activeSessions: QUOTA_ERROR_INFO.activeSessions,
    });
  };
  let disconnectBehavior = async () => ({ ok: true, deviceId: 'dev_old', disconnectedCount: 0 });

  const accountClient = {
    async login() {
      return {
        ok: true,
        sessionToken: 'tok_1',
        expiresAtMs: Date.now() + 60_000,
        user: { userId: 'u1', email: 'a@b.com', displayName: 'A', policyId: 'free', disabled: false, hasPassword: true, createdAtMs: 1 },
      };
    },
    async getMe() {
      return {
        ok: true,
        user: { userId: 'u1', email: 'a@b.com', displayName: 'A', policyId: 'free', disabled: false, hasPassword: true, createdAtMs: 1 },
        quotaPolicy: { max_clients: 3 },
        instances: [
          { instanceId: 'inst_1', hostname: 'h1', gwPubKeyHex: GW_PUB, keyEpoch: 1, activePopId: 'p1', standbyPopId: null, activePopRegion: 'us', activePopHealthy: true, devices: [] },
        ],
        devices: [],
      };
    },
    async authorizeDevice() {
      return { ok: true, device: { deviceId: 'd_self', userId: 'u1', instanceId: 'inst_1', clientPubKeyHex: 'b'.repeat(64), label: 'self', revokedAtMs: null, revocationEpoch: 0 } };
    },
    async assignClientTicket() {
      return assignBehavior();
    },
    async disconnectUserSession(input) {
      return disconnectBehavior(input);
    },
    async logout() {
      return { ok: true };
    },
  };

  const svc = createDesktopRelayAccountService({
    relayBridge: fakeBridge,
    getSecretStore: () => store,
    accountClient,
    hostname: 'test-host',
    platform: 'linux',
  });

  // Missing deviceId & not logged in
  assert.equal((await svc.disconnectSession({ deviceId: '   ' })).status, 400);
  assert.equal((await svc.disconnectSession({ deviceId: 'dev_old' })).status, 401);

  await svc.login({ email: 'a@b.com', password: 'pw' });

  // connectInstance hits 403 QUOTA_MAX_CLIENTS -> returns quotaLimit & enriches getStatus()
  const qRes = await svc.connectInstance({ instanceId: 'inst_1', gwPubKeyHex: GW_PUB });
  assert.equal(qRes.ok, false);
  assert.deepEqual(qRes.quotaLimit, QUOTA_ERROR_INFO);
  const statusWithCache = await svc.getStatus();
  assert.deepEqual(statusWithCache.onlineRelayDeviceIds, ['dev_old', 'dev_mid', 'dev_new']);
  assert.equal(statusWithCache.maxRelayClients, 3);

  // 200 disconnectedCount: 0 removes dev_old from cached onlineRelayDeviceIds
  const d200 = await svc.disconnectSession({ deviceId: 'dev_old' });
  assert.equal(d200.ok, true);
  assert.equal(d200.disconnectedCount, 0);
  assert.deepEqual((await svc.getStatus()).onlineRelayDeviceIds, ['dev_mid', 'dev_new']);

  // Strict cross-realm non-Error plain object with name === 'RelayAccountError'
  disconnectBehavior = async () => {
    throw { name: 'RelayAccountError', status: 429, code: 'RATE_LIMITED', message: 'limited' };
  };
  const dCrossRealm = await svc.disconnectSession({ deviceId: 'dev_mid' });
  assert.equal(dCrossRealm.status, 429);
  assert.equal(dCrossRealm.code, 'RATE_LIMITED');

  // 429 without Retry-After
  disconnectBehavior = async () => {
    throw new RelayAccountError('RATE_LIMITED', 429, 'RATE_LIMITED', { error: 'RATE_LIMITED', code: 'RATE_LIMITED' });
  };
  const d429 = await svc.disconnectSession({ deviceId: 'dev_mid' });
  assert.equal(d429.ok, false);
  assert.equal(d429.status, 429);
  assert.equal(d429.retryAfterSec, null);

  // 404 removes stale device from cached onlineRelayDeviceIds
  disconnectBehavior = async () => {
    throw new RelayAccountError('DEVICE_NOT_FOUND', 404, 'DEVICE_NOT_FOUND', { error: 'DEVICE_NOT_FOUND' });
  };
  const d404 = await svc.disconnectSession({ deviceId: 'dev_mid' });
  assert.equal(d404.status, 404);
  assert.deepEqual((await svc.getStatus()).onlineRelayDeviceIds, ['dev_new']);

  // Successful connectInstance clears cached quota online IDs
  assignBehavior = async () => ({
    primaryPop: { popId: 'p1', wsUrl: 'wss://pop.example/ws', regionId: 'us' },
    standbyPop: null,
    popTicketB64: Buffer.from('ticket').toString('base64'),
  });
  const okConn = await svc.connectInstance({ instanceId: 'inst_1', gwPubKeyHex: GW_PUB });
  assert.equal(okConn.ok, true);
  assert.equal((await svc.getStatus()).onlineRelayDeviceIds, undefined);

  // 401 clears stored session & returns signed-out accountStatus
  disconnectBehavior = async () => {
    throw new RelayAccountError('UNAUTHORIZED', 401, 'UNAUTHORIZED', { error: 'UNAUTHORIZED' });
  };
  const d401 = await svc.disconnectSession({ deviceId: 'dev_new' });
  assert.equal(d401.status, 401);
  assert.equal(d401.accountStatus?.loggedIn, false);
});

test('settingsRelayActions maps onlineRelayDeviceIds/maxRelayClients and handles onRelayDisconnectDevice branches', async () => {
  let api = {};
  const controller = createSettingsRelayController({
    getState: () => ({ gatewayUrl: '', password: '', isSettingsOpen: true }),
    getDesktopApi: () => api,
    getGatewayConfigs: () => [],
    saveGatewayConfigs: () => null,
    render: () => {},
    bootLog: { warn() {} },
    showToast: () => {},
    t: (k, params) => (params ? `${k}:${JSON.stringify(params)}` : k),
  });

  // Missing bridge
  const missing = await controller.actions.onRelayDisconnectDevice('dev_1');
  assert.equal(missing.ok, false);

  api = {
    relayGetCachedAccountStatus: async () => ({
      loggedIn: true,
      controlPlaneUrl: 'https://broker.hermesflux.com',
      deviceId: 'self',
      clientPubKeyHex: 'b'.repeat(64),
      user: { userId: 'u1', email: 'a@b.com', displayName: 'A', policyId: 'free', disabled: false, hasPassword: true, createdAtMs: 1 },
      instances: [],
      devices: [],
      onlineRelayDeviceIds: ['dev_1', 'dev_2', 'dev_3'],
      maxRelayClients: 3,
    }),
    relayDisconnectSession: async () => ({ ok: true, deviceId: 'dev_1', disconnectedCount: 1 }),
  };

  await controller.hydrateCachedStatus();
  assert.deepEqual(controller.getSnapshot().onlineRelayDeviceIds, ['dev_1', 'dev_2', 'dev_3']);
  assert.equal(controller.getSnapshot().maxRelayClients, 3);

  // 200 optimistic removal
  const r200 = await controller.actions.onRelayDisconnectDevice('dev_1');
  assert.equal(r200.ok, true);
  assert.deepEqual(controller.getSnapshot().onlineRelayDeviceIds, ['dev_2', 'dev_3']);

  // 404 optimistic removal + localized message
  api.relayDisconnectSession = async () => ({ ok: false, status: 404, code: 'DEVICE_NOT_FOUND' });
  const r404 = await controller.actions.onRelayDisconnectDevice('dev_2');
  assert.equal(r404.ok, false);
  assert.deepEqual(controller.getSnapshot().onlineRelayDeviceIds, ['dev_3']);

  // 429 with & without countdown
  api.relayDisconnectSession = async () => ({ ok: false, status: 429, retryAfterSec: 12 });
  const r429a = await controller.actions.onRelayDisconnectDevice('dev_3');
  assert.match(r429a.message, /12/);
  api.relayDisconnectSession = async () => ({ ok: false, status: 429, retryAfterSec: null });
  const r429b = await controller.actions.onRelayDisconnectDevice('dev_3');
  assert.match(r429b.message, /relayLimitRateLimitNoTimer/);

  // 401 updates signed-out status
  api.relayDisconnectSession = async () => ({
    ok: false,
    status: 401,
    error: 'expired',
    accountStatus: {
      loggedIn: false,
      controlPlaneUrl: 'https://broker.hermesflux.com',
      deviceId: '',
      clientPubKeyHex: '',
      instances: [],
      devices: [],
    },
  });
  const r401 = await controller.actions.onRelayDisconnectDevice('dev_3');
  assert.equal(r401.ok, false);
  assert.equal(controller.getSnapshot().status, 'signed_out');

  // Thrown error
  api.relayDisconnectSession = async () => {
    throw new Error('network exploded');
  };
  const rErr = await controller.actions.onRelayDisconnectDevice('dev_3');
  assert.equal(rErr.ok, false);
  assert.equal(rErr.message, 'network exploded');
});

test('relaySessionLimitController switchToDirect switches all eligible direct-capable Relay gateways (batch & single fallback)', async () => {
  const directEndpoint = (port) => [
    { id: `ep_${port}`, kind: 'lan', url: `http://192.168.1.${port}:9119`, label: 'LAN', priority: 1, enabled: true },
  ];
  const configs = [
    makeRelayConfig('gw1', { endpoints: directEndpoint(1) }),
    makeRelayConfig('gw2', { endpoints: directEndpoint(2), relay: { instanceId: 'inst_2', gwPubKey: GW_PUB, keyEpoch: 1 } }),
    makeRelayConfig('gw3', { endpoints: [], relay: { instanceId: 'inst_3', gwPubKey: GW_PUB, keyEpoch: 1 } }),
    makeRelayConfig('gw4', { endpoints: directEndpoint(4), relay: { instanceId: 'inst_4', gwPubKey: GW_PUB, keyEpoch: 1 } }),
    makeRelayConfig('gw5', { enabled: false, endpoints: directEndpoint(5), relay: { instanceId: 'inst_5', gwPubKey: GW_PUB, keyEpoch: 1 } }),
    makeDirectConfig('gw6'),
    makeRelayConfig('gw7', { endpoints: directEndpoint(7), routePolicy: 'auto', relay: { instanceId: 'inst_7', gwPubKey: GW_PUB, keyEpoch: 1 } }),
    makeRelayConfig('gw8', { endpoints: directEndpoint(8), relay: { instanceId: 'inst_8', gwPubKey: GW_PUB, keyEpoch: 1 } }),
    makeRelayConfig('gw9', { endpoints: directEndpoint(9), routePolicy: 'relay-only', relay: { instanceId: 'inst_9', gwPubKey: GW_PUB, keyEpoch: 1 } }),
    makeRelayConfig('gw10', { endpoints: directEndpoint(10), routePolicy: 'relay-only', relay: { instanceId: 'inst_10', gwPubKey: GW_PUB, keyEpoch: 1 } }),
    makeRelayConfig('gw11', { endpoints: directEndpoint(11), routePolicy: 'auto', relay: { instanceId: 'inst_11', gwPubKey: GW_PUB, keyEpoch: 1 } }),
  ];

  // applyDirectOnlyRoutePolicy supports array and single string without stripping relay metadata
  const updatedBatch = applyDirectOnlyRoutePolicy(configs, ['gw1', 'gw2']);
  assert.equal(updatedBatch.find((c) => c.id === 'gw1')?.routePolicy, 'direct-only');
  assert.equal(updatedBatch.find((c) => c.id === 'gw2')?.routePolicy, 'direct-only');
  assert.equal(updatedBatch.find((c) => c.id === 'gw2')?.relay?.instanceId, 'inst_2');
  assert.equal(updatedBatch.find((c) => c.id === 'gw3')?.routePolicy, 'auto');
  const updatedSingle = applyDirectOnlyRoutePolicy(configs, 'gw1');
  assert.equal(updatedSingle.find((c) => c.id === 'gw1')?.routePolicy, 'direct-only');
  assert.equal(updatedSingle.find((c) => c.id === 'gw2')?.routePolicy, 'auto');

  const slotMap = new Map([
    ['gw1', makeQuotaSlot('gw1')],
    ['gw2', makeQuotaSlot('gw2')],
    ['gw3', makeQuotaSlot('gw3')],
    ['gw4', makeOnlineSlot('gw4')],
    ['gw5', makeQuotaSlot('gw5')],
    ['gw6', { gatewayId: 'gw6', connected: false, phase: 'offline', reconnectAttempt: 0, authError: true, reason: 'ECONNREFUSED', sessionDisplaced: false }],
    ['gw7', { gatewayId: 'gw7', connected: false, phase: 'connecting', reconnectAttempt: 0, authError: false, reason: '', sessionDisplaced: false }],
    ['gw8', { gatewayId: 'gw8', connected: false, phase: 'offline', reconnectAttempt: 0, authError: true, reason: 'QUOTA_MAX_CLIENTS', sessionDisplaced: false }],
    ['gw9', makeDisplacedSlot('gw9')],
    ['gw10', { gatewayId: 'gw10', connected: false, phase: 'offline', reconnectAttempt: 0, authError: false, reason: 'RELAY_DISCONNECTED', sessionDisplaced: false }],
    ['gw11', { gatewayId: 'gw11', connected: false, phase: 'offline', reconnectAttempt: 0, authError: true, reason: 'AUTH_INVALID', sessionDisplaced: false }],
  ]);

  const batchCalls = [];
  const ctrl = createRelaySessionLimitController({
    getDesktopApi: () => ({}),
    getFocusedGatewayId: () => 'gw1',
    getGatewayConfigs: () => configs,
    getSlotHealth: (id) => slotMap.get(id),
    reconnectGateway: async () => false,
    switchGatewayToDirect: async () => false,
    switchGatewaysToDirect: async (ids) => {
      batchCalls.push([...ids]);
      return Object.fromEntries(ids.map((id) => [id, true]));
    },
    openDevicesSettings: () => {},
    render: () => {},
  });

  // Dismiss gw2 auto-popup first so we can verify success clears dismissal for all targets
  ctrl.openModal('gw2');
  ctrl.closeModal();
  ctrl.openModal('gw1');
  await ctrl.switchToDirect('gw1');
  assert.deepEqual(batchCalls, [['gw1', 'gw2', 'gw7', 'gw8', 'gw9', 'gw10']]);
  assert.equal(ctrl.getModalProps().open, false);

  // gw2 dismissal was cleared so focusing gw2 re-triggers modal if it hits quota again
  ctrl.handleHealthChange(makeSummary([slotMap.get('gw2')]), 'gw2');
  assert.equal(ctrl.getModalProps().open, true);
  ctrl.dispose();

  // Single-callback fallback: partial failure (gw2 fails, gw1 succeeds) still closes modal; gw1 failure keeps modal open
  const singleCalls = [];
  let singleImpl = async (id) => id === 'gw1';
  const fallbackConfigs = [
    makeRelayConfig('gw1', { endpoints: directEndpoint(1) }),
    makeRelayConfig('gw2', { endpoints: directEndpoint(2), relay: { instanceId: 'inst_2', gwPubKey: GW_PUB, keyEpoch: 1 } }),
  ];
  const fallbackSlots = new Map([
    ['gw1', makeQuotaSlot('gw1')],
    ['gw2', makeQuotaSlot('gw2')],
  ]);
  const fallbackCtrl = createRelaySessionLimitController({
    getDesktopApi: () => ({}),
    getFocusedGatewayId: () => 'gw1',
    getGatewayConfigs: () => fallbackConfigs,
    getSlotHealth: (id) => fallbackSlots.get(id),
    reconnectGateway: async () => false,
    switchGatewayToDirect: (id) => {
      singleCalls.push(id);
      return singleImpl(id);
    },
    openDevicesSettings: () => {},
    render: () => {},
  });

  fallbackCtrl.openModal('gw1');
  await fallbackCtrl.switchToDirect('gw1');
  assert.deepEqual(singleCalls, ['gw1', 'gw2']);
  assert.equal(fallbackCtrl.getModalProps().open, false);

  singleCalls.length = 0;
  singleImpl = async (id) => id === 'gw2';
  fallbackCtrl.openModal('gw1');
  await fallbackCtrl.switchToDirect('gw1');
  assert.deepEqual(singleCalls, ['gw1', 'gw2']);
  assert.equal(fallbackCtrl.getModalProps().open, true);
  assert.equal(fallbackCtrl.getModalProps().error?.kind, 'network');
  fallbackCtrl.dispose();
});

test('relaySessionLimitController disconnectAndJoin and onRetryConnect reconnect all quota-blocked sibling gateways', async () => {
  const configs = [
    makeRelayConfig('gw1'),
    makeRelayConfig('gw2', { relay: { instanceId: 'inst_2', gwPubKey: GW_PUB, keyEpoch: 1 } }),
    makeDirectConfig('gw3'),
    makeRelayConfig('gw4', { relay: { instanceId: 'inst_4', gwPubKey: GW_PUB, keyEpoch: 1 } }),
    makeRelayConfig('gw5', { enabled: false, relay: { instanceId: 'inst_5', gwPubKey: GW_PUB, keyEpoch: 1 } }),
    makeRelayConfig('gw6', { relay: { instanceId: 'inst_6', gwPubKey: GW_PUB, keyEpoch: 1 } }),
    makeRelayConfig('gw7', { relay: { instanceId: 'inst_7', gwPubKey: GW_PUB, keyEpoch: 1 } }),
  ];
  const slotMap = new Map([
    ['gw1', makeQuotaSlot('gw1')],
    ['gw2', makeQuotaSlot('gw2')],
    ['gw3', makeOnlineSlot('gw3')],
    ['gw4', { gatewayId: 'gw4', connected: false, phase: 'offline', reconnectAttempt: 0, authError: true, reason: 'AUTH_INVALID', sessionDisplaced: false }],
    ['gw5', makeQuotaSlot('gw5')],
    ['gw6', { gatewayId: 'gw6', connected: false, phase: 'offline', reconnectAttempt: 0, authError: true, reason: 'QUOTA_MAX_CLIENTS', sessionDisplaced: false }],
    ['gw7', makeDisplacedSlot('gw7')],
  ]);

  const reconnectCalls = [];
  let reconnectImpl = async (id) => {
    reconnectCalls.push(id);
    if (id === 'gw1') {
      slotMap.set('gw1', makeOnlineSlot('gw1'));
      return true;
    }
    return true;
  };
  let refreshCount = 0;

  const ctrl = createRelaySessionLimitController({
    getDesktopApi: () => ({
      relayDisconnectSession: async ({ deviceId }) => ({ ok: true, deviceId, disconnectedCount: 1 }),
    }),
    getFocusedGatewayId: () => 'gw1',
    getGatewayConfigs: () => configs,
    getSlotHealth: (id) => slotMap.get(id),
    reconnectGateway: (id) => reconnectImpl(id),
    switchGatewayToDirect: async () => false,
    openDevicesSettings: () => {},
    onRefreshRelayAccount: () => {
      refreshCount += 1;
    },
    render: () => {},
  });

  // Primary reconnect succeeds -> closes modal and reconnects gw2 & gw6 (skips gw3, gw4, gw5)
  ctrl.openModal('gw1');
  await ctrl.disconnectAndJoin('dev_old');
  assert.equal(ctrl.getModalProps().open, false);
  assert.equal(ctrl.getStatusBarProps().mode, 'connected');
  assert.equal(refreshCount, 1);
  assert.deepEqual(reconnectCalls, ['gw1', 'gw2', 'gw6', 'gw7']);

  // Primary reconnect fails while STILL quota-blocked -> modal stays open and does NOT spam siblings
  reconnectCalls.length = 0;
  slotMap.set('gw1', makeQuotaSlot('gw1'));
  reconnectImpl = async (id) => {
    reconnectCalls.push(id);
    return false;
  };
  ctrl.openModal('gw1');
  await ctrl.disconnectAndJoin('dev_old');
  assert.equal(ctrl.getModalProps().open, true);
  assert.equal(ctrl.getModalProps().error?.kind, 'generic');
  assert.deepEqual(reconnectCalls, ['gw1']);

  // Primary reconnect fails with NON-quota error (slot freed) -> siblings still reconnect even though gw1 is no longer quota-blocked
  reconnectCalls.length = 0;
  reconnectImpl = async (id) => {
    reconnectCalls.push(id);
    if (id === 'gw1') {
      slotMap.set('gw1', { gatewayId: 'gw1', connected: false, phase: 'offline', reconnectAttempt: 0, authError: false, reason: 'TIMEOUT', sessionDisplaced: false });
      return false;
    }
    return true;
  };
  await ctrl.disconnectAndJoin('dev_old');
  assert.equal(ctrl.getModalProps().open, false);
  assert.deepEqual(reconnectCalls, ['gw1', 'gw2', 'gw6', 'gw7']);

  // Modal onRetryConnect fails with NON-quota error -> siblings still reconnect
  reconnectCalls.length = 0;
  slotMap.set('gw1', makeQuotaSlot('gw1'));
  reconnectImpl = async (id) => {
    reconnectCalls.push(id);
    if (id === 'gw1') {
      slotMap.set('gw1', { gatewayId: 'gw1', connected: false, phase: 'offline', reconnectAttempt: 0, authError: false, reason: 'TIMEOUT', sessionDisplaced: false });
      return false;
    }
    return true;
  };
  ctrl.getModalProps().onRetryConnect();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(reconnectCalls, ['gw1', 'gw2', 'gw6', 'gw7']);

  // Modal onRetryConnect succeeds on gw1 -> also reconnects sibling quota & displaced gateways
  reconnectCalls.length = 0;
  slotMap.set('gw1', makeQuotaSlot('gw1'));
  reconnectImpl = async (id) => {
    reconnectCalls.push(id);
    if (id === 'gw1') {
      slotMap.set('gw1', makeOnlineSlot('gw1'));
      return true;
    }
    return true;
  };
  ctrl.getModalProps().onRetryConnect();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(ctrl.getModalProps().open, false);
  assert.deepEqual(reconnectCalls, ['gw1', 'gw2', 'gw6', 'gw7']);
  ctrl.dispose();
});

test('relaySessionLimitController reclaimDisplaced wakes all enabled displaced gateways', async () => {
  const configs = [
    makeRelayConfig('gw1'),
    makeRelayConfig('gw2', { relay: { instanceId: 'inst_2', gwPubKey: GW_PUB, keyEpoch: 1 } }),
    makeDirectConfig('gw3'),
    makeRelayConfig('gw4', { enabled: false, relay: { instanceId: 'inst_4', gwPubKey: GW_PUB, keyEpoch: 1 } }),
    makeRelayConfig('gw5', { relay: { instanceId: 'inst_5', gwPubKey: GW_PUB, keyEpoch: 1 } }),
  ];
  const slotMap = new Map([
    ['gw1', makeDisplacedSlot('gw1')],
    ['gw2', makeDisplacedSlot('gw2')],
    ['gw3', makeOnlineSlot('gw3')],
    ['gw4', makeDisplacedSlot('gw4')],
    ['gw5', makeQuotaSlot('gw5')],
  ]);
  const wakeCalls = [];

  const ctrl = createRelaySessionLimitController({
    getDesktopApi: () => ({}),
    getFocusedGatewayId: () => 'gw1',
    getGatewayConfigs: () => configs,
    getSlotHealth: (id) => slotMap.get(id),
    reconnectGateway: async () => false,
    wakeSlot: async (id, reason) => {
      wakeCalls.push({ id, reason });
    },
    switchGatewayToDirect: async () => false,
    openDevicesSettings: () => {},
    render: () => {},
  });

  await ctrl.reclaimDisplaced('gw1');
  assert.deepEqual(wakeCalls, [
    { id: 'gw1', reason: 'manual-retry' },
    { id: 'gw2', reason: 'manual-retry' },
    { id: 'gw5', reason: 'manual-retry' },
  ]);
  ctrl.dispose();
});
