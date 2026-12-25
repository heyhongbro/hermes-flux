import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ModalShell,
  RelayClientLimitModal,
  RelaySessionStatusBar,
} from '../dist/components-react/patterns/index.js';
import { Button } from '../dist/components-react/primitives/Button.js';
import { GatewayDevicesSubpage } from '../dist/components-react/settings/GatewayDevicesSubpage.js';
import { setLocale } from '../dist/i18n/index.js';

const NOW = Date.now();
const SAMPLE_SESSIONS = [
  { deviceId: 'dev_new', label: 'iPhone 16 Pro', platform: 'ios', lastSeenMs: NOW - 4 * 60_000 },
  { deviceId: 'dev_old', label: 'MacBook Pro', platform: 'macos', lastSeenMs: NOW - 2 * 3600_000 },
  { deviceId: 'dev_web', label: 'Chrome Web', platform: 'web', lastSeenMs: NOW - 35 * 60_000 },
];

test('ModalShell footerStacked renders vertical full-width container without altering default layout', () => {
  const stackedHtml = renderToStaticMarkup(
    React.createElement(ModalShell, {
      open: true,
      onOpenChange: () => {},
      portal: false,
      mobileSheet: true,
      footerStacked: true,
      title: 'Stacked',
      footer: React.createElement(Button, { fullWidth: true }, 'OK'),
      children: React.createElement('div', null, 'body'),
    }),
  );
  assert.ok(stackedHtml.includes('flex w-full flex-col gap-2'));

  const defaultHtml = renderToStaticMarkup(
    React.createElement(ModalShell, {
      open: true,
      onOpenChange: () => {},
      portal: false,
      title: 'Default',
      footer: React.createElement(Button, null, 'OK'),
      children: React.createElement('div', null, 'body'),
    }),
  );
  assert.equal(defaultHtml.includes('flex w-full flex-col gap-2'), false);
});

test('RelayClientLimitModal desktop & mobile: sorts oldest first, zero trigger badge or pop IDs, Switch to Direct primary', () => {
  setLocale('zh-CN');
  const closed = renderToStaticMarkup(
    React.createElement(RelayClientLimitModal, {
      open: false,
      limit: 3,
      current: 3,
      sessions: SAMPLE_SESSIONS,
      onClose: () => {},
      onDisconnectAndJoin: () => {},
    }),
  );
  assert.equal(closed, '');

  const desktopHtml = renderToStaticMarkup(
    React.createElement(RelayClientLimitModal, {
      open: true,
      portal: false,
      limit: 3,
      current: 3,
      sessions: SAMPLE_SESSIONS,
      canSwitchDirect: true,
      onClose: () => {},
      onDisconnectAndJoin: () => {},
      onSwitchDirect: () => {},
    }),
  );
  assert.ok(desktopHtml.includes('云端中继设备已满'));
  assert.ok(desktopHtml.includes('3 / 3'));
  assert.ok(desktopHtml.includes('最久未活跃'));
  assert.ok(desktopHtml.includes('断开并连入'));
  assert.ok(desktopHtml.includes('改用直连'));
  assert.equal(desktopHtml.includes('pop-us-'), false);
  assert.equal(desktopHtml.includes('触发：'), false);

  // Oldest device must appear before newer devices
  const idxOld = desktopHtml.indexOf('MacBook Pro');
  const idxWeb = desktopHtml.indexOf('Chrome Web');
  const idxNew = desktopHtml.indexOf('iPhone 16 Pro');
  assert.ok(idxOld > 0 && idxOld < idxWeb && idxWeb < idxNew);

  // Direct switch button uses primary default variant
  const directBtn = desktopHtml.match(/<button[^>]*data-testid="relay-limit-switch-direct-btn"[^>]*>/)?.[0] ?? '';
  assert.ok(directBtn.includes('data-variant="default"'));

  // Mobile sheet uses stacked footer & concise swap label
  const mobileHtml = renderToStaticMarkup(
    React.createElement(RelayClientLimitModal, {
      open: true,
      portal: false,
      mobileSheet: true,
      limit: 3,
      current: 3,
      sessions: SAMPLE_SESSIONS,
      canSwitchDirect: true,
      onClose: () => {},
      onDisconnectAndJoin: () => {},
      onSwitchDirect: () => {},
    }),
  );
  assert.ok(mobileHtml.includes('data-mobile-sheet="true"'));
  assert.ok(mobileHtml.includes('flex w-full flex-col gap-2'));
  assert.ok(mobileHtml.includes('>换入<'));
  assert.equal(mobileHtml.includes('>断开并连入<'), false);
});

test('RelayClientLimitModal handles busy state, 429 with/without timer, 502 retry, 404, and empty sessions', () => {
  setLocale('zh-CN');
  const busyHtml = renderToStaticMarkup(
    React.createElement(RelayClientLimitModal, {
      open: true,
      portal: false,
      limit: 3,
      current: 3,
      sessions: SAMPLE_SESSIONS,
      busyDeviceId: 'dev_old',
      busyPhase: 'closing',
      onClose: () => {},
      onDisconnectAndJoin: () => {},
    }),
  );
  assert.ok(busyHtml.includes('断开中…'));
  assert.ok(busyHtml.includes('aria-busy="true"'));

  const rateLimitTimerHtml = renderToStaticMarkup(
    React.createElement(RelayClientLimitModal, {
      open: true,
      portal: false,
      limit: 3,
      current: 3,
      sessions: SAMPLE_SESSIONS,
      error: { kind: 'rate-limit', retryAfterSec: 12 },
      cooldownRemainingSec: 9,
      onClose: () => {},
      onDisconnectAndJoin: () => {},
    }),
  );
  assert.ok(rateLimitTimerHtml.includes('role="alert"'));
  assert.ok(rateLimitTimerHtml.includes('9 秒后重试'));

  const rateLimitNoTimerHtml = renderToStaticMarkup(
    React.createElement(RelayClientLimitModal, {
      open: true,
      portal: false,
      limit: 3,
      current: 3,
      sessions: SAMPLE_SESSIONS,
      error: { kind: 'rate-limit', retryAfterSec: null },
      onClose: () => {},
      onDisconnectAndJoin: () => {},
    }),
  );
  assert.ok(rateLimitNoTimerHtml.includes('操作过于频繁，请稍后再试'));

  const netErrHtml = renderToStaticMarkup(
    React.createElement(RelayClientLimitModal, {
      open: true,
      portal: false,
      limit: 3,
      current: 3,
      sessions: SAMPLE_SESSIONS,
      failedDeviceId: 'dev_old',
      error: { kind: 'network' },
      onClose: () => {},
      onDisconnectAndJoin: () => {},
    }),
  );
  assert.ok(netErrHtml.includes('重试断开'));
  assert.ok(netErrHtml.includes('旧设备未断开'));

  const notFoundHtml = renderToStaticMarkup(
    React.createElement(RelayClientLimitModal, {
      open: true,
      portal: false,
      limit: 3,
      current: 3,
      sessions: SAMPLE_SESSIONS,
      error: { kind: 'not-found' },
      onClose: () => {},
      onDisconnectAndJoin: () => {},
    }),
  );
  assert.ok(notFoundHtml.includes('会话已结束'));

  const emptyHtml = renderToStaticMarkup(
    React.createElement(RelayClientLimitModal, {
      open: true,
      portal: false,
      limit: 3,
      current: 3,
      sessions: [],
      onClose: () => {},
      onDisconnectAndJoin: () => {},
      onRetryConnect: () => {},
      onOpenDevices: () => {},
    }),
  );
  assert.ok(emptyHtml.includes('data-testid="relay-limit-empty-sessions"'));
  assert.ok(emptyHtml.includes('data-testid="relay-limit-empty-retry-btn"'));
  assert.ok(emptyHtml.includes('data-testid="relay-limit-open-devices-btn"'));
});

test('RelaySessionStatusBar covers hidden, quota (1-btn & 2-btn direct), displaced, and connected across desktop/mobile', () => {
  setLocale('zh-CN');
  assert.equal(renderToStaticMarkup(React.createElement(RelaySessionStatusBar, { mode: 'hidden' })), '');

  // Desktop quota with direct available: both buttons primary default
  const dQuota = renderToStaticMarkup(
    React.createElement(RelaySessionStatusBar, {
      mode: 'quota',
      density: 'desktop',
      current: 3,
      limit: 3,
      canSwitchDirect: true,
      onOpenSwapModal: () => {},
      onSwitchDirect: () => {},
    }),
  );
  assert.ok(dQuota.includes('data-flux-island=""'));
  assert.ok(dQuota.includes('role="alert"'));
  assert.ok(dQuota.includes('云端中继设备已满（3/3）'));
  assert.ok(dQuota.includes('断开旧设备'));
  assert.ok(dQuota.includes('改用直连'));
  assert.ok(dQuota.includes('specular-top'));
  assert.ok(dQuota.includes('shadow-dock'));
  const directBtn = dQuota.match(/<button[^>]*data-testid="relay-status-bar-direct-btn"[^>]*>/)?.[0] ?? '';
  const swapBtn = dQuota.match(/<button[^>]*data-testid="relay-status-bar-swap-btn"[^>]*>/)?.[0] ?? '';
  assert.ok(directBtn.includes('data-variant="default"'));
  assert.ok(swapBtn.includes('data-variant="default"'));

  // Mobile 1-action quota: inset rounded matte card
  const mQuota1 = renderToStaticMarkup(
    React.createElement(RelaySessionStatusBar, {
      mode: 'quota',
      density: 'mobile',
      current: 3,
      limit: 3,
      onOpenSwapModal: () => {},
    }),
  );
  assert.ok(mQuota1.includes('mx-3 mt-2 bg-card shadow-card'));
  assert.ok(mQuota1.includes('m-no-swipe'));
  assert.ok(mQuota1.includes('data-gesture-ignore="pan-x"'));
  assert.ok(mQuota1.includes('云端中继已满 (3/3)'));
  assert.ok(mQuota1.includes('断开旧设备'));

  // Mobile 2-action quota with direct available
  const mQuota2 = renderToStaticMarkup(
    React.createElement(RelaySessionStatusBar, {
      mode: 'quota',
      density: 'mobile',
      current: 3,
      limit: 3,
      canSwitchDirect: true,
      onOpenSwapModal: () => {},
      onSwitchDirect: () => {},
    }),
  );
  assert.ok(mQuota2.includes('支持直连'));
  assert.ok(mQuota2.includes('flex-1'));

  // Displaced (desktop + mobile)
  const mDisplaced = renderToStaticMarkup(
    React.createElement(RelaySessionStatusBar, {
      mode: 'displaced',
      density: 'mobile',
      onReclaim: () => {},
      onOpenDevices: () => {},
    }),
  );
  assert.ok(mDisplaced.includes('云端中继已在其他设备接管'));
  assert.ok(mDisplaced.includes('重新接管'));
  assert.ok(mDisplaced.includes('管理设备'));

  // Connected notice uses role="status"
  const connected = renderToStaticMarkup(
    React.createElement(RelaySessionStatusBar, {
      mode: 'connected',
      density: 'desktop',
      gatewayName: 'Home-Server',
      connectedVia: 'direct',
      onDismissConnected: () => {},
    }),
  );
  assert.ok(connected.includes('role="status"'));
  assert.ok(connected.includes('已连接 Home-Server'));
  assert.ok(connected.includes('直连'));
});

test('GatewayDevicesSubpage Option B shows Cloud Relay quota badge, online pill, and disconnect button only on remote online non-current rows', () => {
  setLocale('zh-CN');
  const relayAccount = {
    status: 'signed_in',
    controlPlaneUrl: 'https://broker.example.com',
    deviceId: 'dev_current',
    busy: false,
    instances: [{ instanceId: 'inst_1', hostname: 'home', displayName: 'Home-Server', gwPubKeyHex: 'aa', activePopId: null, activePopRegion: null, activePopHealthy: true, deviceCount: 3 }],
    devices: [
      { deviceId: 'dev_current', userId: 'u1', instanceId: 'inst_1', clientPubKeyHex: '1', label: 'This Laptop', revokedAtMs: null, revocationEpoch: 1 },
      { deviceId: 'dev_other_online', userId: 'u1', instanceId: 'inst_1', clientPubKeyHex: '2', label: 'MacBook Office', revokedAtMs: null, revocationEpoch: 1 },
      { deviceId: 'dev_other_offline', userId: 'u1', instanceId: 'inst_1', clientPubKeyHex: '3', label: 'iPad Study', revokedAtMs: null, revocationEpoch: 1 },
    ],
  };

  // Legacy mode without onlineDeviceIds hides quota badge and disconnect buttons
  const legacyHtml = renderToStaticMarkup(
    React.createElement(GatewayDevicesSubpage, {
      relayAccount,
      onBack: () => {},
      onRevokeDevice: async () => ({ ok: true }),
    }),
  );
  assert.equal(legacyHtml.includes('data-testid="cloud-devices-quota-badge"'), false);
  assert.equal(legacyHtml.includes('cloud-disconnect-device-'), false);

  // Enhanced Option B mode (desktop + mobile hideBackHeader)
  const enhancedHtml = renderToStaticMarkup(
    React.createElement(GatewayDevicesSubpage, {
      relayAccount,
      onlineDeviceIds: ['dev_current', 'dev_other_online'],
      maxRelayClients: 3,
      onBack: () => {},
      onDisconnectDevice: async () => ({ ok: true }),
      onRevokeDevice: async () => ({ ok: true }),
    }),
  );
  assert.ok(enhancedHtml.includes('云端中继 2 / 3'));
  assert.ok(enhancedHtml.includes('data-testid="cloud-device-relay-badge-dev_current"'));
  assert.ok(enhancedHtml.includes('data-testid="cloud-device-relay-badge-dev_other_online"'));
  assert.equal(enhancedHtml.includes('data-testid="cloud-device-relay-badge-dev_other_offline"'), false);
  // Disconnect ONLY on non-current online device
  assert.ok(enhancedHtml.includes('data-testid="cloud-disconnect-device-dev_other_online"'));
  assert.equal(enhancedHtml.includes('data-testid="cloud-disconnect-device-dev_current"'), false);
  assert.equal(enhancedHtml.includes('data-testid="cloud-disconnect-device-dev_other_offline"'), false);
  // Existing revoke button preserved
  assert.ok(enhancedHtml.includes('data-testid="cloud-revoke-device-dev_other_online"'));
  assert.ok(enhancedHtml.includes('吊销'));

  // Mobile hideBackHeader still shows quota badge & stacks actions
  const mobileHtml = renderToStaticMarkup(
    React.createElement(GatewayDevicesSubpage, {
      relayAccount,
      hideBackHeader: true,
      mobileSheet: true,
      onlineDeviceIds: ['dev_other_online'],
      maxRelayClients: 3,
      onBack: () => {},
      onDisconnectDevice: async () => ({ ok: true }),
      onRevokeDevice: async () => ({ ok: true }),
    }),
  );
  assert.ok(mobileHtml.includes('云端中继 1 / 3'));
  assert.ok(mobileHtml.includes('flex-col'));
});

test('RelayClientLimitModal, RelaySessionStatusBar, and GatewayDevicesSubpage cover fallback & edge branches', () => {
  setLocale('zh-CN');
  const now = Date.now();
  const edgeSessions = [
    { deviceId: 'dev_mobile_guess', label: 'Pixel 9 Pro', platform: null, lastSeenMs: null },
    { deviceId: 'dev_desktop_guess', label: 'Workstation', platform: null, lastSeenMs: now - 15_000 },
    { deviceId: 'dev_blank', label: '', platform: null, lastSeenMs: now - 3 * 86_400_000 },
  ];

  // Desktop direct-busy + platform inference + time edge cases + generic error fallback
  const directBusyDesktop = renderToStaticMarkup(
    React.createElement(RelayClientLimitModal, {
      open: true,
      portal: false,
      limit: 3,
      current: 3,
      sessions: edgeSessions,
      canSwitchDirect: true,
      busyPhase: 'direct',
      busyDeviceId: 'dev_blank',
      error: { kind: 'generic' },
      onClose: () => {},
      onDisconnectAndJoin: () => {},
      onSwitchDirect: () => {},
    }),
  );
  assert.ok(directBusyDesktop.includes('dev_blank'));
  assert.ok(directBusyDesktop.includes('Pixel 9 Pro'));
  assert.ok(directBusyDesktop.includes('Workstation'));

  // Mobile direct-busy + joining + generic error with custom message + no direct button
  const mobileJoining = renderToStaticMarkup(
    React.createElement(RelayClientLimitModal, {
      open: true,
      portal: false,
      mobileSheet: true,
      limit: 3,
      current: 3,
      sessions: edgeSessions,
      canSwitchDirect: false,
      busyPhase: 'joining',
      busyDeviceId: 'dev_mobile_guess',
      error: { kind: 'generic', message: 'custom err' },
      onClose: () => {},
      onDisconnectAndJoin: () => {},
    }),
  );
  assert.ok(mobileJoining.includes('custom err'));
  assert.equal(mobileJoining.includes('relay-limit-switch-direct-btn'), false);

  const mobileDirectBusy = renderToStaticMarkup(
    React.createElement(RelayClientLimitModal, {
      open: true,
      portal: false,
      mobileSheet: true,
      limit: 3,
      current: 3,
      sessions: edgeSessions,
      canSwitchDirect: true,
      busyPhase: 'direct',
      onClose: () => {},
      onDisconnectAndJoin: () => {},
      onSwitchDirect: () => {},
    }),
  );
  assert.ok(mobileDirectBusy.includes('aria-busy="true"'));

  // RelaySessionStatusBar connected via relay (desktop & mobile)
  const relayConnected = renderToStaticMarkup(
    React.createElement(RelaySessionStatusBar, {
      mode: 'connected',
      density: 'mobile',
      gatewayName: 'Home-Server',
      connectedVia: 'relay',
      disconnectedDeviceLabel: 'Old-Mac',
      onDismissConnected: () => {},
    }),
  );
  assert.ok(relayConnected.includes('Old-Mac'));

  // GatewayDevicesSubpage maxRelayClients fallback chain + web/revoked devices
  const subpageHtml = renderToStaticMarkup(
    React.createElement(GatewayDevicesSubpage, {
      relayAccount: {
        status: 'signed_in',
        controlPlaneUrl: 'https://broker.example.com',
        deviceId: 'dev_self',
        busy: false,
        maxRelayClients: 5,
        onlineRelayDeviceIds: ['dev_web'],
        instances: [{ instanceId: 'inst_1', hostname: 'h', displayName: 'Home', gwPubKeyHex: 'aa', activePopId: null, activePopRegion: null, activePopHealthy: true, deviceCount: 2 }],
        devices: [
          { deviceId: 'dev_web', userId: 'u1', instanceId: 'inst_1', clientPubKeyHex: '1', label: 'Chrome', platform: 'web', revokedAtMs: null, revocationEpoch: 1 },
          { deviceId: 'dev_revoked', userId: 'u1', instanceId: 'inst_1', clientPubKeyHex: '2', label: 'Old Phone', platform: 'ios', revokedAtMs: now - 1000, revocationEpoch: 2 },
        ],
      },
      onBack: () => {},
      onDisconnectDevice: async () => ({ ok: true }),
      onRevokeDevice: async () => ({ ok: true }),
    }),
  );
  assert.ok(subpageHtml.includes('云端中继 1 / 5'));
  assert.ok(subpageHtml.includes('data-testid="cloud-device-relay-badge-dev_web"'));

  const subpageDefaultLimit = renderToStaticMarkup(
    React.createElement(GatewayDevicesSubpage, {
      relayAccount: {
        status: 'signed_in',
        controlPlaneUrl: 'https://broker.example.com',
        deviceId: 'dev_self',
        busy: false,
        onlineRelayDeviceIds: [],
        instances: [],
        devices: [],
      },
      onBack: () => {},
      onRevokeDevice: async () => ({ ok: true }),
    }),
  );
  assert.ok(subpageDefaultLimit.includes('云端中继 0 / 3'));
});
