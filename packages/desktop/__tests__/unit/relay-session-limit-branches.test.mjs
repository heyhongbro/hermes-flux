import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildRelaySyntheticOrigin,
  RelayAccountError,
} from '@hermes-flux/core';
import { createDesktopRelayAccountService } from '../../dist/main/relayAccountService.mjs';
import { createRelaySessionLimitController } from '../../dist/renderer/services/relaySessionLimitController.mjs';
import { createRelaySessionOverlaySync } from '../../dist/renderer/services/relaySessionOverlaySync.mjs';
import { createSettingsRelayController } from '../../dist/renderer/services/settingsRelayActions.mjs';

const GW_PUB = 'a'.repeat(64);
const QUOTA_ERROR_INFO = {
  limit: 3,
  current: 3,
  activeSessions: [
    { deviceId: 'dev_old', label: 'MacBook-Old', platform: 'macos', lastSeenMs: 1_000 },
    { deviceId: 'dev_mid', label: 'iPhone-15', platform: 'ios', lastSeenMs: 2_000 },
  ],
};

function makeRelayConfig(id = 'relay_1', overrides = {}) {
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

function makeQuotaSlot(gatewayId = 'relay_1', quotaLimit = QUOTA_ERROR_INFO) {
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

function makeOnlineSlot(gatewayId = 'relay_1') {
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

test('relaySessionLimitController covers remaining timer, focus, name, and lifecycle branches', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  try {
    // Blank gateway name, 0 / 2 enabled configs with no focus
    let configs = [makeRelayConfig('gw1', { name: '   ' }), makeRelayConfig('gw2', { name: 'GW2' })];
    let focusedId = '';
    const slotMap = new Map([
      ['gw1', makeQuotaSlot('gw1')],
      ['gw2', makeOnlineSlot('gw2')],
    ]);

    let ctrl = createRelaySessionLimitController({
      getDesktopApi: () => ({
        relayDisconnectSession: async () => ({ ok: false, status: 429, retryAfterSec: 5 }),
      }),
      getFocusedGatewayId: () => focusedId,
      getGatewayConfigs: () => configs,
      getSlotHealth: (id) => slotMap.get(id),
      reconnectGateway: async () => false,
      switchGatewayToDirect: async () => true,
      openDevicesSettings: () => {},
      render: () => {},
    });

    // No focus + 2 enabled configs -> hidden bar / no-op modal/switch/reclaim
    assert.equal(ctrl.getStatusBarProps().mode, 'hidden');
    ctrl.openModal();
    assert.equal(ctrl.getModalProps().open, false);
    ctrl.closeModal(); // modalGatewayId is null
    ctrl.dismissConnectedNotice(); // connectedNotice is null
    ctrl.getModalProps().onDisconnectAndJoin('noop');
    await ctrl.switchToDirect();
    await ctrl.reclaimDisplaced();

    // Missing focused slot falls back to single enabled config, and >0 online with 1 slot hits slots[0]
    configs = [makeRelayConfig('gw1', { name: '   ' })];
    focusedId = 'nonexistent';
    ctrl.handleHealthChange(makeSummary([slotMap.get('gw1')]), focusedId);
    assert.equal(ctrl.getModalProps().open, true);
    assert.equal(ctrl.getStatusBarProps().mode, 'hidden');
    ctrl.closeModal();

    configs = [makeRelayConfig('gw1', { name: '   ' }), makeRelayConfig('gw2', { name: 'GW2' })];
    ctrl.handleHealthChange(makeSummary([makeOnlineSlot('gw_other')]), 'missing');
    assert.equal(ctrl.getModalProps().open, false);
    ctrl.handleHealthChange(makeSummary([makeOnlineSlot('gw_other'), makeQuotaSlot('gw1')]), 'missing');
    assert.equal(ctrl.getModalProps().open, false);

    // Blank name falls back to gatewayId in status bar
    focusedId = 'gw1';
    assert.equal(ctrl.getStatusBarProps().gatewayName, 'gw1');
    // openModal returns early when slot has no quotaLimit
    slotMap.set('gw1', makeOnlineSlot('gw1'));
    ctrl.openModal('gw1');
    assert.equal(ctrl.getModalProps().open, false);
    // offline slot without displaced/quota -> hidden
    slotMap.set('gw1', { gatewayId: 'gw1', connected: false, phase: 'offline', reconnectAttempt: 0, authError: false, reason: 'TIMEOUT', sessionDisplaced: false });
    assert.equal(ctrl.getStatusBarProps().mode, 'hidden');
    // missing slot -> hidden
    slotMap.delete('gw1');
    assert.equal(ctrl.getStatusBarProps().mode, 'hidden');

    // Auto-close open modal on slot.connected, clear pendingDirectNotice on error, clear connectedNotice on displaced
    slotMap.set('gw1', makeQuotaSlot('gw1'));
    ctrl.markManualTrigger('gw1');
    ctrl.handleHealthChange(makeSummary([slotMap.get('gw1')]), 'gw1');
    assert.equal(ctrl.getModalProps().open, true);
    ctrl.handleHealthChange(makeSummary([makeOnlineSlot('gw1')]), 'gw1');
    assert.equal(ctrl.getModalProps().open, false);

    // Trigger direct switch from status bar (modal closed), then clear pendingDirectNotice on authError
    slotMap.set('gw1', makeQuotaSlot('gw1'));
    configs = [
      makeRelayConfig('gw1', {
        name: 'GW1',
        endpoints: [{ id: 'ep1', kind: 'lan', url: 'http://127.0.0.1:9119', label: 'LAN', priority: 1, enabled: true }],
      }),
    ];
    let switchOk = true;
    const directCtrl = createRelaySessionLimitController({
      getDesktopApi: () => ({
        relayDisconnectSession: async () => ({ ok: false, status: 429, retryAfterSec: 4 }),
      }),
      getFocusedGatewayId: () => 'gw1',
      getGatewayConfigs: () => configs,
      getSlotHealth: (id) => slotMap.get(id),
      reconnectGateway: async () => false,
      switchGatewayToDirect: async () => switchOk,
      openDevicesSettings: () => {},
      render: () => {},
    });

    // Status bar quota callbacks (onOpenSwapModal & onSwitchDirect)
    const quotaBar = directCtrl.getStatusBarProps('desktop');
    assert.equal(quotaBar.mode, 'quota');
    quotaBar.onOpenSwapModal();
    assert.equal(directCtrl.getModalProps().open, true);
    directCtrl.closeModal();

    // Direct switch when NOT connected -> sets pendingDirectNotice, cleared on authError
    await directCtrl.switchToDirect('gw1');
    slotMap.set('gw1', { gatewayId: 'gw1', connected: false, phase: 'offline', reconnectAttempt: 0, authError: true, reason: 'AUTH', sessionDisplaced: false });
    directCtrl.handleHealthChange(makeSummary([slotMap.get('gw1')]), 'gw1');

    // Direct switch when ALREADY connected -> sets connectedNotice immediately
    slotMap.set('gw1', makeOnlineSlot('gw1'));
    await directCtrl.switchToDirect('gw1');
    assert.equal(directCtrl.getStatusBarProps().mode, 'connected');
    // Re-switch when offline clears stale connectedNotice
    slotMap.set('gw1', makeQuotaSlot('gw1'));
    await directCtrl.switchToDirect('gw1');
    assert.equal(directCtrl.getStatusBarProps().mode, 'quota');
    // Mark manual trigger clears connectedNotice
    slotMap.set('gw1', makeOnlineSlot('gw1'));
    await directCtrl.switchToDirect('gw1');
    directCtrl.markManualTrigger('gw1');
    assert.equal(directCtrl.getStatusBarProps().mode, 'hidden');
    // Direct switch failure when modal closed does not throw or open modal
    switchOk = false;
    slotMap.set('gw1', makeQuotaSlot('gw1'));
    await directCtrl.switchToDirect('gw1');
    assert.equal(directCtrl.getModalProps().open, false);

    // ConnectedNotice cleared on sessionDisplaced & on auto-popup
    switchOk = true;
    slotMap.set('gw1', makeOnlineSlot('gw1'));
    await directCtrl.switchToDirect('gw1');
    assert.equal(directCtrl.getStatusBarProps().mode, 'connected');
    slotMap.set('gw1', { gatewayId: 'gw1', connected: false, phase: 'offline', reconnectAttempt: 0, authError: false, reason: 'SESSION_DISPLACED', sessionDisplaced: true });
    directCtrl.handleHealthChange(makeSummary([slotMap.get('gw1')]), 'gw1');
    assert.equal(directCtrl.getStatusBarProps().mode, 'displaced');

    slotMap.set('gw1', makeOnlineSlot('gw1'));
    await directCtrl.switchToDirect('gw1');
    directCtrl.dismissConnectedNotice();
    assert.equal(directCtrl.getStatusBarProps().mode, 'hidden');

    slotMap.set('gw1', makeOnlineSlot('gw1'));
    await directCtrl.switchToDirect('gw1');
    assert.equal(directCtrl.getStatusBarProps().mode, 'connected');
    slotMap.set('gw1', makeQuotaSlot('gw1'));
    directCtrl.handleHealthChange(makeSummary([slotMap.get('gw1')]), 'gw1');
    assert.equal(directCtrl.getModalProps().open, true);
    assert.equal(directCtrl.getStatusBarProps().mode, 'quota');

    // Start cooldown, dispose while active, tick interval to hit disposed timer branch
    await directCtrl.disconnectAndJoin('dev_old');
    assert.equal(directCtrl.getModalProps().cooldownRemainingSec, 4);
    // Double dispose & post-dispose no-ops
    directCtrl.dispose();
    t.mock.timers.tick(1000);
    directCtrl.handleHealthChange(makeSummary([slotMap.get('gw1')]), 'gw1');
    await directCtrl.disconnectAndJoin('dev_old');
    await directCtrl.switchToDirect('gw1');
    await directCtrl.reclaimDisplaced('gw1');

    // Exercise cooldown interval hitting disposed before clear
    ctrl.openModal('gw1');
    slotMap.set('gw1', makeQuotaSlot('gw1'));
    ctrl.openModal('gw1');
    await ctrl.disconnectAndJoin('dev_old');
    ctrl.dispose();
    t.mock.timers.tick(1000);
  } finally {
    t.mock.timers.reset();
  }
});

test('relaySessionLimitController covers 404 repeat, non-Error throws, modal callbacks, reconnect fallback, and mid-flight dispose', async () => {
  const configs = [
    makeRelayConfig('gw1', {
      endpoints: [{ id: 'ep1', kind: 'lan', url: 'http://127.0.0.1:9119', label: 'LAN', priority: 1, enabled: true }],
    }),
  ];
  const slotMap = new Map([['gw1', makeQuotaSlot('gw1')]]);
  let disconnectImpl = async () => ({ ok: false, status: 404 });
  let reconnectImpl = async () => false;
  let switchImpl = async () => {
    throw 'raw-switch-fail';
  };
  let renders = 0;

  const ctrl = createRelaySessionLimitController({
    getDesktopApi: () => ({
      relayDisconnectSession: (arg) => disconnectImpl(arg),
    }),
    getFocusedGatewayId: () => 'gw1',
    getGatewayConfigs: () => configs,
    getSlotHealth: (id) => slotMap.get(id),
    reconnectGateway: (id) => reconnectImpl(id),
    // No wakeSlot provided -> falls back to reconnectGateway
    switchGatewayToDirect: () => switchImpl(),
    openDevicesSettings: () => {},
    render: () => {
      renders += 1;
    },
  });

  // Open modal, invoke getOverlaySnapshot('desktop')
  ctrl.openModal('gw1');
  const snap = ctrl.getOverlaySnapshot('desktop');
  assert.equal(snap.relayLimitModal?.open, true);
  assert.equal(snap.relaySessionBar?.mode, 'quota');

  // Hit 404 twice (creates removedSet then reuses it)
  await ctrl.disconnectAndJoin('dev_old');
  await ctrl.disconnectAndJoin('dev_mid');
  assert.deepEqual(ctrl.getModalProps().sessions, []);

  // Modal onDisconnectAndJoin / onSwitchDirect wiring + non-Error throws
  disconnectImpl = async () => {
    throw 'raw-disconnect-fail';
  };
  ctrl.getModalProps().onDisconnectAndJoin('dev_unknown');
  await new Promise((r) => setImmediate(r));
  assert.equal(ctrl.getModalProps().error?.message, 'raw-disconnect-fail');

  disconnectImpl = async () => ({ ok: true, deviceId: 'dev_unknown', disconnectedCount: 1 });
  reconnectImpl = async () => {
    throw 'raw-reconnect-fail';
  };
  await ctrl.disconnectAndJoin('dev_unknown');
  assert.equal(ctrl.getModalProps().error?.message, 'raw-reconnect-fail');

  // switchToDirect non-Error throw
  ctrl.getModalProps().onSwitchDirect();
  await new Promise((r) => setImmediate(r));
  assert.equal(ctrl.getModalProps().error?.message, 'raw-switch-fail');

  // onRetryConnect returns false while still quota-blocked -> generic error; throws non-Error -> network error
  reconnectImpl = async () => false;
  ctrl.getModalProps().onRetryConnect();
  await new Promise((r) => setImmediate(r));
  assert.equal(ctrl.getModalProps().error?.kind, 'generic');

  reconnectImpl = async () => {
    throw 'raw-retry-fail';
  };
  ctrl.getModalProps().onRetryConnect();
  await new Promise((r) => setImmediate(r));
  assert.equal(ctrl.getModalProps().error?.message, 'raw-retry-fail');

  // reclaimDisplaced double-click guard + fallback to reconnectGateway
  let resolveReclaim;
  let reclaimCalls = 0;
  reconnectImpl = () => {
    reclaimCalls += 1;
    return new Promise((resolve) => {
      resolveReclaim = resolve;
    });
  };
  const rp1 = ctrl.reclaimDisplaced('gw1');
  const rp2 = ctrl.reclaimDisplaced('gw1');
  assert.equal(reclaimCalls, 1);
  resolveReclaim(true);
  await Promise.all([rp1, rp2]);
  assert.ok(renders > 0);

  // Mid-flight dispose branches: disconnect resolve/reject, reconnect resolve/reject, switch resolve/reject, retry resolve/reject
  const cases = ['disconnect-resolve', 'disconnect-reject', 'reconnect-resolve', 'reconnect-reject', 'switch-resolve', 'switch-reject', 'retry-resolve', 'retry-reject'];
  for (const mode of cases) {
    let settle;
    const c = createRelaySessionLimitController({
      getDesktopApi: () => ({
        relayDisconnectSession: () =>
          mode.startsWith('disconnect')
            ? new Promise((res, rej) => {
                settle = mode.endsWith('resolve') ? () => res({ ok: true }) : () => rej(new Error('x'));
              })
            : Promise.resolve({ ok: true }),
      }),
      getFocusedGatewayId: () => 'gw1',
      getGatewayConfigs: () => configs,
      getSlotHealth: (id) => slotMap.get(id),
      reconnectGateway: () =>
        mode.startsWith('reconnect') || mode.startsWith('retry')
          ? new Promise((res, rej) => {
              settle = mode.endsWith('resolve') ? () => res(true) : () => rej(new Error('x'));
            })
          : Promise.resolve(true),
      switchGatewayToDirect: () =>
        new Promise((res, rej) => {
          settle = mode.endsWith('resolve') ? () => res(true) : () => rej(new Error('x'));
        }),
      openDevicesSettings: () => {},
      render: () => {},
    });
    c.openModal('gw1');
    let p;
    if (mode.startsWith('disconnect') || mode.startsWith('reconnect')) {
      p = c.disconnectAndJoin('dev_old');
      if (mode.startsWith('reconnect')) await new Promise((r) => setImmediate(r));
    } else if (mode.startsWith('switch')) {
      p = c.switchToDirect('gw1');
    } else {
      c.getModalProps().onRetryConnect();
      p = new Promise((r) => setImmediate(r));
    }
    c.dispose();
    settle();
    await p;
    await new Promise((r) => setImmediate(r));
  }
});

test('createRelaySessionOverlaySync covers default deps, undefined document/controller, appendChild fallback, host replacement, and dispose', () => {
  const originalDoc = globalThis.document;
  try {
    // Default deps omitted + undefined document
    const defaultSync = createRelaySessionOverlaySync(() => ({
      isStatusBarActive: () => false,
      getStatusBarProps: () => ({ mode: 'hidden', density: 'desktop' }),
      getModalProps: () => ({ open: false, limit: 3, current: 0, sessions: [], onClose: () => {}, onDisconnectAndJoin: () => {} }),
    }));
    globalThis.document = undefined;
    defaultSync.sync();
    defaultSync.dispose();

    // Undefined controller
    const undefCtrlSync = createRelaySessionOverlaySync(() => undefined);
    undefCtrlSync.sync();
    undefCtrlSync.dispose();

    const makeEl = (id = '') => {
      const children = [];
      return {
        id,
        nodeType: 1,
        isConnected: true,
        dataset: {},
        style: {},
        removed: false,
        children,
        appendChild(child) {
          children.push(child);
        },
        insertBefore(child) {
          children.unshift(child);
        },
        querySelector: () => null,
        remove() {
          this.removed = true;
          byId.delete(this.id);
        },
      };
    };

    const byId = new Map();
    const middlePod = makeEl('middle');
    const body = makeEl('body');
    globalThis.document = {
      body,
      getElementById: (id) => byId.get(id) ?? null,
      querySelector: (sel) => (sel === '.flux-middle-pod' ? middlePod : null),
      createElement: () => {
        const el = makeEl();
        const origAppend = middlePod.appendChild.bind(middlePod);
        middlePod.appendChild = (c) => {
          byId.set(c.id, c);
          origAppend(c);
        };
        const origBodyAppend = body.appendChild.bind(body);
        body.appendChild = (c) => {
          byId.set(c.id, c);
          origBodyAppend(c);
        };
        return el;
      },
    };

    let barProps = { mode: 'connected', density: 'desktop', gatewayName: 'GW', connectedVia: 'direct' };
    let modalProps = {
      open: true,
      limit: 3,
      current: 3,
      sessions: [{ deviceId: 'd1', label: 'Mac', platform: 'macos', lastSeenMs: null }],
      onClose: () => {},
      onDisconnectAndJoin: () => {},
    };
    let barMounts = 0;
    let barUpdates = 0;
    let barUnmounts = 0;
    let modalMounts = 0;
    let modalUpdates = 0;
    let modalUnmounts = 0;

    const sync = createRelaySessionOverlaySync(
      () => ({
        isStatusBarActive: () => barProps.mode !== 'hidden',
        getStatusBarProps: () => barProps,
        getModalProps: () => modalProps,
      }),
      {
        mountBar: () => {
          barMounts += 1;
          return { update: () => { barUpdates += 1; }, unmount: () => { barUnmounts += 1; } };
        },
        mountModal: () => {
          modalMounts += 1;
          return { update: () => { modalUpdates += 1; }, unmount: () => { modalUnmounts += 1; } };
        },
      },
    );

    // Mount via appendChild fallback (no #conversation-stream)
    sync.sync();
    assert.equal(barMounts, 1);
    assert.equal(modalMounts, 1);
    // Unchanged key -> no updates
    sync.sync();
    assert.equal(barUpdates, 0);
    assert.equal(modalUpdates, 0);

    // Changed bar & modal keys -> update()
    barProps = { mode: 'quota', density: 'desktop', gatewayName: 'GW', current: 3, limit: 3, canSwitchDirect: true };
    modalProps = { ...modalProps, busyDeviceId: 'd1', busyPhase: 'closing', error: { kind: 'network', message: 'boom' }, cooldownRemainingSec: 5 };
    sync.sync();
    assert.equal(barUpdates, 1);
    assert.equal(modalUpdates, 1);

    // Replace both host DOM nodes -> unmount old handles & mount new ones
    const replacementBar = makeEl('react-conv-relay-bar-host');
    const replacementModal = makeEl('react-relay-limit-modal-host');
    byId.set('react-conv-relay-bar-host', replacementBar);
    byId.set('react-relay-limit-modal-host', replacementModal);
    sync.sync();
    assert.equal(barMounts, 2);
    assert.equal(barUnmounts, 1);
    assert.equal(modalMounts, 2);
    assert.equal(modalUnmounts, 1);

    // Hide bar & modal -> unmount handles and remove hosts
    barProps = { mode: 'hidden', density: 'desktop' };
    modalProps = { ...modalProps, open: false };
    sync.sync();
    assert.equal(barUnmounts, 2);
    assert.equal(modalUnmounts, 2);
    sync.dispose();
  } finally {
    globalThis.document = originalDoc;
  }
});

test('DesktopRelayAccountService covers getMe activeClientSessions clearing, revokeDevice cleanup, and disconnectSession fallbacks', async () => {
  const store = createMemorySecretStore();
  let returnActiveSessionsInMe = false;
  let disconnectImpl = async () => ({ ok: false });
  const fakeBridge = {
    manager: {
      getClient: () => undefined,
      openRpcSocketForUrl: () => ({ readyState: 0, send() {}, close() {} }),
      disposeSession: () => true,
      clearPinnedGwKey: () => {},
    },
    fetchImpl: globalThis.fetch,
    registerSession: () => ({ connect: async () => {} }),
    isRelayUrl: () => true,
    disposeAll: () => {},
  };
  const accountClient = {
    async login() {
      return {
        ok: true,
        sessionToken: 'tok_2',
        expiresAtMs: Date.now() + 60_000,
        user: { userId: 'u1', email: 'a@b.com', displayName: 'A', policyId: 'free', disabled: false, hasPassword: true, createdAtMs: 1 },
      };
    },
    async getMe() {
      return {
        ok: true,
        user: { userId: 'u1', email: 'a@b.com', displayName: 'A', policyId: 'free', disabled: false, hasPassword: true, createdAtMs: 1 },
        quotaPolicy: { max_clients: 3 },
        instances: [{ instanceId: 'inst_1', hostname: 'h1', gwPubKeyHex: GW_PUB, keyEpoch: 1, activePopId: 'p1', standbyPopId: null, activePopRegion: 'us', activePopHealthy: true, devices: [] }],
        devices: [],
        ...(returnActiveSessionsInMe ? { activeClientSessions: [{ deviceId: 'd_live', label: 'Live', platform: 'macos', lastSeenMs: 100 }] } : {}),
      };
    },
    async authorizeDevice() {
      return { ok: true, device: { deviceId: 'd_self', userId: 'u1', instanceId: 'inst_1', clientPubKeyHex: 'b'.repeat(64), label: 'self', revokedAtMs: null, revocationEpoch: 0 } };
    },
    async assignClientTicket() {
      throw new RelayAccountError('QUOTA_MAX_CLIENTS', 403, 'QUOTA_MAX_CLIENTS', {
        error: 'QUOTA_MAX_CLIENTS',
        limit: 3,
        current: 3,
        activeSessions: QUOTA_ERROR_INFO.activeSessions,
      });
    },
    async revokeUserDevice() {
      return { ok: true };
    },
    async disconnectUserSession(input) {
      return disconnectImpl(input);
    },
    async logout() {
      return { ok: true };
    },
  };

  const svc = createDesktopRelayAccountService({
    relayBridge: fakeBridge,
    getSecretStore: () => store,
    accountClient,
    hostname: 'h',
    platform: 'linux',
  });
  await svc.login({ email: 'a@b.com', password: 'pw' });
  await svc.connectInstance({ instanceId: 'inst_1', gwPubKeyHex: GW_PUB });
  assert.deepEqual((await svc.getStatus()).onlineRelayDeviceIds, ['dev_old', 'dev_mid']);

  // revokeDevice removes dev_old from cached onlineRelayDeviceIds
  await svc.revokeDevice({ deviceId: 'dev_old' });
  assert.deepEqual((await svc.getStatus()).onlineRelayDeviceIds, ['dev_mid']);

  // getMe returning activeClientSessions clears cached quota online IDs
  returnActiveSessionsInMe = true;
  assert.deepEqual((await svc.getStatus()).onlineRelayDeviceIds, ['d_live']);

  // disconnectSession returning { ok: false } with missing fields
  const dFalse = await svc.disconnectSession({ deviceId: 'dev_mid' });
  assert.equal(dFalse.ok, false);
  assert.equal(dFalse.deviceId, 'dev_mid');
  assert.equal(dFalse.disconnectedCount, 0);

  // 401 with code & without code
  disconnectImpl = async () => {
    throw new RelayAccountError('UNAUTH', 401, 'TOKEN_EXPIRED', { error: 'UNAUTH' });
  };
  assert.equal((await svc.disconnectSession({ deviceId: 'dev_mid' })).code, 'TOKEN_EXPIRED');

  // Re-login and test plain Error (no status/code) & 429 with retryAfterSec
  await svc.login({ email: 'a@b.com', password: 'pw' });
  disconnectImpl = async () => {
    throw new RelayAccountError('LIMIT', 429, 'RATE_LIMITED', { error: 'LIMIT', retryAfterSec: 9 });
  };
  const d429 = await svc.disconnectSession({ deviceId: 'dev_mid' });
  assert.equal(d429.retryAfterSec, 9);
  assert.equal(d429.code, 'RATE_LIMITED');

  disconnectImpl = async () => {
    throw new Error('plain failure');
  };
  const dPlain = await svc.disconnectSession({ deviceId: 'dev_mid' });
  assert.equal(dPlain.ok, false);
  assert.equal(dPlain.status, undefined);
});

test('settingsRelayActions covers onlineRelayDeviceIds undefined, fallback error messages, and non-Error throw', async () => {
  let api = {
    relayGetCachedAccountStatus: async () => ({
      loggedIn: true,
      controlPlaneUrl: 'https://broker.hermesflux.com',
      deviceId: 'self',
      clientPubKeyHex: 'b'.repeat(64),
      user: { userId: 'u1', email: 'a@b.com', displayName: 'A', policyId: 'free', disabled: false, hasPassword: true, createdAtMs: 1 },
      instances: [],
      devices: [],
    }),
    relayDisconnectSession: async () => ({ ok: true, deviceId: 'd1', disconnectedCount: 1 }),
  };

  const ctrl = createSettingsRelayController({
    getState: () => ({ gatewayUrl: '', password: '', isSettingsOpen: true }),
    getDesktopApi: () => api,
    getGatewayConfigs: () => [],
    saveGatewayConfigs: () => null,
    render: () => {},
    bootLog: { warn() {} },
    showToast: () => {},
    t: (k, params) => (params ? `${k}:${JSON.stringify(params)}` : k),
  });
  await ctrl.hydrateCachedStatus();

  // 200 when onlineRelayDeviceIds is undefined
  assert.equal((await ctrl.actions.onRelayDisconnectDevice('d1')).ok, true);
  // 404 when onlineRelayDeviceIds is undefined
  api.relayDisconnectSession = async () => ({ ok: false, status: 404 });
  assert.equal((await ctrl.actions.onRelayDisconnectDevice('d1')).ok, false);
  // 401 with accountStatus & missing res.error -> fallback i18n message
  api.relayDisconnectSession = async () => ({
    ok: false,
    status: 401,
    accountStatus: { loggedIn: false, controlPlaneUrl: 'https://broker.hermesflux.com', deviceId: '', clientPubKeyHex: '', instances: [], devices: [] },
  });
  assert.equal((await ctrl.actions.onRelayDisconnectDevice('d1')).message, 'settings.cloudActionFailed');
  // 500 with empty error -> fallback message
  api.relayDisconnectSession = async () => ({ ok: false, status: 500 });
  assert.equal((await ctrl.actions.onRelayDisconnectDevice('d1')).message, 'settings.cloudActionFailed');
  // Thrown non-Error string
  api.relayDisconnectSession = async () => {
    throw 'raw-boom';
  };
  assert.equal((await ctrl.actions.onRelayDisconnectDevice('d1')).message, 'raw-boom');
});
