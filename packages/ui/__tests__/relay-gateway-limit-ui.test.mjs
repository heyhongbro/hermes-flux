import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { setLocale } from '../dist/i18n/index.js';
import { gatewayFeedback } from '../dist/i18n/gatewayFeedback.js';
import { createHookDriver, findAll, findByTestId, flushMicrotasks } from './helpers/reactHookDriver.mjs';
import { ConnectionStatusPill } from '../dist/components-react/ConnectionStatusPill.js';
import { GatewayHealthPopover } from '../dist/components-react/GatewayHealthPopover.js';
import { GatewayScopeGuard } from '../dist/components-react/patterns/GatewaySwitcher.js';
import { GatewayCloudAccountCard } from '../dist/components-react/settings/GatewayCloudAccountCard.js';
import { GatewayRelayAccessSubpage } from '../dist/components-react/settings/GatewayRelayAccessSubpage.js';
import { GatewayRouteSection } from '../dist/components-react/settings/GatewayRouteSection.js';
import { GatewayDirectInstallModal } from '../dist/components-react/settings/GatewayDirectInstallModal.js';
import { GatewaySettingsDialogs } from '../dist/components-react/settings/GatewaySettingsDialogs.js';
import { GatewaySettingsPanel } from '../dist/components-react/settings/GatewaySettingsPanel.js';
import { MobileRoutePickerSheet } from '../dist/components-react/settings/MobileRoutePickerSheet.js';
import { MobileGatewayListCard } from '../dist/components-react/settings/GatewayMobileViews.js';
import {
  OnboardingGatewayLoginStep,
  OnboardingPluginWizardStep,
} from '../dist/components-react/onboarding/GatewayOnboardingCloudSteps.js';
import { Switch } from '../dist/components-react/primitives/Switch.js';

const RELAY_ACCOUNT = {
  status: 'signed_in',
  controlPlaneUrl: 'https://broker.example',
  email: 'dev@example.com',
  maxRelayGateways: 2,
  busy: false,
  instances: [
    { instanceId: 'inst_1', hostname: 'mac-office', displayName: 'Office', gwPubKeyHex: 'a'.repeat(64), hasRelay: true, relayEnabled: true, online: true, activePopId: 'p1', activePopRegion: 'us', activePopHealthy: true, deviceCount: 1 },
    { instanceId: 'inst_2', hostname: 'home-nas', displayName: 'Home', gwPubKeyHex: 'b'.repeat(64), hasRelay: true, relayEnabled: true, online: false, activePopId: null, activePopRegion: null, activePopHealthy: false, deviceCount: 1 },
    { instanceId: 'inst_3', hostname: 'lab-node', displayName: 'Lab', gwPubKeyHex: 'c'.repeat(64), hasRelay: true, relayEnabled: false, online: false, activePopId: null, activePopRegion: null, activePopHealthy: false, deviceCount: 0 },
  ],
  devices: [],
};

const GATEWAYS = [
  { id: 'relay_inst_1', name: 'Office', url: 'https://inst_1.relay.hermes.internal', enabled: true, status: 'connected', routeKind: 'relay', hasRelay: true, relayEnabled: true, relayInstanceId: 'inst_1', relayOnline: true },
  { id: 'relay_inst_2', name: 'Home', url: 'https://inst_2.relay.hermes.internal', enabled: true, status: 'offline', routeKind: 'relay', hasRelay: true, relayEnabled: true, relayInstanceId: 'inst_2', relayOnline: false },
  { id: 'relay_inst_3', name: 'Lab', url: 'https://inst_3.relay.hermes.internal', enabled: true, status: 'offline', routeKind: 'relay', hasRelay: true, relayEnabled: false, relayInstanceId: 'inst_3', relayOnline: false, error: 'GATEWAY_RELAY_DISABLED' },
];

test('Zero-Modal invariant: no Workspace RelayGatewayAccessModal or gateway limit banner exists in UI package', () => {
  const patternsDir = path.resolve(import.meta.dirname, '../src/components-react/patterns');
  const files = fs.readdirSync(patternsDir);
  assert.equal(files.some((f) => /RelayGatewayAccessModal|GatewayLimitModal/i.test(f)), false);
  const statusBar = fs.readFileSync(path.join(patternsDir, 'RelaySessionStatusBar.tsx'), 'utf8');
  assert.equal(/max_gateways|QUOTA_MAX_GATEWAYS|GATEWAY_RELAY_DISABLED/.test(statusBar), false);
});

test('GatewayRelayAccessSubpage desktop & mobile locks unchecked switches at cap and shows swap banner', () => {
  setLocale('zh-CN');
  const html = renderToStaticMarkup(
    React.createElement(GatewayRelayAccessSubpage, {
      relayAccount: RELAY_ACCOUNT,
      gateways: GATEWAYS,
      targetInstanceId: 'inst_3',
      onBack: () => {},
      onSave: async () => ({ ok: true }),
    }),
  );
  assert.ok(html.includes('2 / 2'));
  assert.ok(html.includes('data-testid="gateway-relay-access-swap-banner"'));
  assert.equal(html.includes('data-testid="gateway-relay-access-full-hint"'), false);
  const inst3Btn = html.match(/<button[^>]*data-testid="gateway-relay-access-switch-inst_3"[^>]*>/)?.[0] ?? '';
  assert.ok(inst3Btn.includes('disabled=""') || inst3Btn.includes(' disabled'));

  const noTargetHtml = renderToStaticMarkup(
    React.createElement(GatewayRelayAccessSubpage, {
      relayAccount: RELAY_ACCOUNT,
      gateways: GATEWAYS,
      onBack: () => {},
      onSave: async () => ({ ok: true }),
    }),
  );
  assert.equal(noTargetHtml.includes('data-testid="gateway-relay-access-swap-banner"'), false);
  assert.ok(noTargetHtml.includes('data-testid="gateway-relay-access-full-hint"'));

  // Mobile sheet + hideBackHeader + inst.endpoints direct badge + unlimited (maxRelayGateways: 0)
  const mobileHtml = renderToStaticMarkup(
    React.createElement(GatewayRelayAccessSubpage, {
      relayAccount: {
        ...RELAY_ACCOUNT,
        maxRelayGateways: 0,
        instances: [
          { instanceId: 'inst_1', hostname: 'same-name', displayName: 'same-name', gwPubKeyHex: 'a'.repeat(64), relayEnabled: true, online: true, endpoints: [{ id: 'e1', kind: 'lan', url: 'http://192.168.1.9:9119', enabled: true }], activePopId: 'p1', activePopRegion: null, activePopHealthy: true, deviceCount: 0 },
        ],
      },
      gateways: [],
      mobileSheet: true,
      hideBackHeader: true,
      onBack: () => {},
      onSave: async () => ({ ok: true }),
    }),
  );
  assert.ok(mobileHtml.includes('1 / ∞'));
  assert.ok(mobileHtml.includes('直连可用'));
  assert.equal(mobileHtml.includes('data-testid="gateway-relay-access-full-hint"'), false);
});

test('GatewayCloudAccountCard renders Relay Access button (desktop) and row (mobile)', () => {
  setLocale('zh-CN');
  const desktopHtml = renderToStaticMarkup(
    React.createElement(GatewayCloudAccountCard, {
      relayAccount: RELAY_ACCOUNT,
      syncedGatewayCount: 3,
      onlineRelayCount: 1,
      relayGatewayCount: 3,
      admittedRelayCount: 2,
      maxRelayGateways: 2,
      onOpenCloudLogin: () => {},
      onRefresh: () => {},
      onOpenDevices: () => {},
      onOpenRelayAccess: () => {},
      onLogout: () => {},
    }),
  );
  assert.ok(desktopHtml.includes('data-testid="gateway-open-relay-access-btn"'));
  assert.ok(desktopHtml.includes('中继接入 (2/2)'));

  const mobileHtml = renderToStaticMarkup(
    React.createElement(GatewayCloudAccountCard, {
      relayAccount: RELAY_ACCOUNT,
      syncedGatewayCount: 3,
      onlineRelayCount: 1,
      relayGatewayCount: 3,
      admittedRelayCount: 2,
      maxRelayGateways: 2,
      mobileSheet: true,
      onOpenCloudLogin: () => {},
      onRefresh: () => {},
      onOpenDevices: () => {},
      onOpenRelayAccess: () => {},
      onLogout: () => {},
    }),
  );
  assert.ok(mobileHtml.includes('云端中继接入'));
  assert.ok(mobileHtml.includes('2 / 2'));
});

test('GatewaySettingsPanel keeps 1 Switch per row and shows calm paused status + switch CTA', () => {
  setLocale('zh-CN');
  const html = renderToStaticMarkup(
    React.createElement(GatewaySettingsPanel, {
      snapshot: {
        isOpen: true,
        section: 'gateway',
        theme: 'jade-white',
        locale: 'zh',
        fontPrefs: { sizeScale: 'medium', uiFont: 'inter', monoFont: 'jetbrains-mono' },
        activityVariant: 'dot',
        conversationWidth: 'wide',
        presenceLayout: 'stage',
        platform: 'win32',
        busy: false,
        profiles: { status: 'idle' },
        mcp: { status: 'idle' },
        skills: { status: 'idle' },
        bots: [],
        botManagement: { status: { status: 'idle', activeBotId: '' }, roster: [], activeBotId: '', availableModels: [], isBusy: false, wizard: { open: false, draft: { mode: 'blank', name: '', displayName: '', description: '', model: '', provider: '', cloneFrom: '', cloneChannels: false, mirrorCredentials: false }, busy: false }, exitPrompt: null },
        scopedProfile: '',
        providerViews: { status: 'idle' },
        providerFailures: [],
        subscriptionCatalog: { status: 'idle' },
        customEndpoints: { status: 'idle' },
        endpointProfiles: {},
        endpointFailures: [],
        providerAdminBusy: false,
        gateway: { url: '', username: '', hasStoredPassword: false, profileName: 'default', status: 'disconnected', latencyMs: 0 },
        gateways: GATEWAYS,
        relayAccount: RELAY_ACCOUNT,
      },
      gateway: { draft: { url: '', username: '', password: '', profileName: 'default' }, onDraftChange: () => {}, testedDraft: null, onTested: () => {} },
      actions: { onToggleGatewayEnabled: async () => {}, onRelayUpdateGatewayAccess: async () => ({ ok: true }) },
    }),
  );
  assert.equal((html.match(/data-atom="switch"/g) ?? []).length, 3);
  assert.ok(html.includes('中继未接入'));
  assert.ok(html.includes('data-testid="gateway-switch-relay-btn-relay_inst_3"'));
  assert.equal(html.includes('认证失败'), false);
});

test('GatewayRouteSection locks relay-only when relayEnabled=false and GatewayDirectInstallModal finishes cleanly when paused', () => {
  setLocale('zh-CN');
  const routeHtml = renderToStaticMarkup(
    React.createElement(GatewayRouteSection, {
      gateway: GATEWAYS[2],
      density: 'desktop',
      cloudSignedIn: true,
      hasRelay: true,
      isEnabled: true,
      busy: false,
      directEndpoints: [],
      normalizedPolicy: 'auto',
      policyDescKey: 'settings.gatewayRoutePolicyDescAuto',
      undoDelete: null,
      normalizeUrl: (u) => u,
      admittedRelayCount: 2,
      maxRelayGateways: 2,
      onChangePolicy: () => {},
      onAddAddress: () => {},
      onEditAddress: () => {},
      onRemoveAddress: () => {},
      onUndoRemoveAddress: () => {},
      onBindRelay: () => {},
      onOpenRelayAccess: () => {},
    }),
  );
  assert.ok(routeHtml.includes('data-testid="gateway-detail-switch-relay-btn"'));
  assert.ok(routeHtml.includes('当前网关未开启云端中继接入'));

  const modalHtml = renderToStaticMarkup(
    React.createElement(GatewayDirectInstallModal, {
      open: true,
      presentation: 'modal',
      density: 'desktop',
      gateway: {
        ...GATEWAYS[2],
        relayInstall: { targetKey: 'url:x', gatewayId: 'relay_inst_3', updatedAtMs: 0, phase: 'done', mode: 'install_and_bind', steps: { install: 'done', restart: 'done', enroll: 'done' }, technicalLog: [] },
      },
      actions: {},
      admittedRelayCount: 2,
      maxRelayGateways: 2,
      onClose: () => {},
      onSwitchToManualInstall: () => {},
      onSwitchPolicy: () => {},
      onManageRelayAccess: () => {},
    }),
  );
  assert.ok(modalHtml.includes('已完成云端绑定 · 当前中继名额已满'));
  assert.ok(modalHtml.includes('data-testid="gateway-direct-install-keep-direct-btn"'));
  assert.ok(modalHtml.includes('data-testid="gateway-direct-install-manage-relay-btn"'));

  const reauthHtml = renderToStaticMarkup(
    React.createElement(GatewaySettingsDialogs, {
      density: 'desktop',
      isMobileShell: false,
      hasSubpage: false,
      addChoiceOpen: false,
      onAddChoiceOpenChange: () => {},
      onChooseRelay: () => {},
      onChooseDirect: () => {},
      reauthTarget: GATEWAYS[2],
      reauthUser: 'admin',
      reauthPass: '',
      showReauthPass: false,
      reauthSubmitting: false,
      reauthError: null,
      onReauthClose: () => {},
      onReauthUserChange: () => {},
      onReauthPassChange: () => {},
      onToggleReauthPass: () => {},
      onSubmitReauth: () => {},
      removeTarget: null,
      removing: false,
      removeError: null,
      onRemoveClose: () => {},
      onConfirmRemove: () => {},
    }),
  );
  assert.ok(reauthHtml.includes('data-testid="gateway-reauth-paused-hint"'));
  assert.ok(reauthHtml.includes('保存登录凭据（暂不连接）'));
});

test('Quiet offline surfaces show non-auth copy and settings action for GATEWAY_RELAY_DISABLED', () => {
  setLocale('zh-CN');
  const pillHtml = renderToStaticMarkup(
    React.createElement(ConnectionStatusPill, {
      phase: 'offline',
      isAuthError: false,
      reason: 'GATEWAY_RELAY_DISABLED',
      layout: 'stage',
      onOpenSettings: () => {},
    }),
  );
  assert.ok(pillHtml.includes('data-auth-error="false"'));
  assert.ok(pillHtml.includes('未开启云端中继接入'));
  assert.ok(pillHtml.includes('设置'));

  const popoverHtml = renderToStaticMarkup(
    React.createElement(GatewayHealthPopover, {
      gateways: [{ gatewayId: 'relay_inst_3', name: 'Lab', status: 'offline', connected: false, routeKind: 'relay', reason: 'GATEWAY_RELAY_DISABLED' }],
      onManageGateways: () => {},
      onClose: () => {},
    }),
  );
  assert.ok(popoverHtml.includes('未开启云端中继接入'));
  assert.ok(popoverHtml.includes('设置'));

  const guardHtml = renderToStaticMarkup(
    React.createElement(GatewayScopeGuard, {
      gateways: GATEWAYS,
      selectedGatewayId: 'relay_inst_3',
      onConnectGateway: () => {},
      onOpenGatewaySettings: () => {},
      children: React.createElement('div', null, 'inner'),
    }),
  );
  assert.ok(guardHtml.includes('未开启云端中继接入'));
  assert.equal(guardHtml.includes('settings-scope-reconnect-btn'), false);
});

test('Interactive branches: GatewayRelayAccessSubpage toggle/save/error, Onboarding swap & offline save, and GatewaySettingsPanel relay-access flows', async () => {
  setLocale('zh-CN');
  // 1. GatewayRelayAccessSubpage interactive toggle, error, throw, and success -> onBack
  let saveImpl = async () => ({ ok: false, message: 'save failed' });
  let backCalls = 0;
  const savedArgs = [];
  const driver = createHookDriver({}, { shallowComponents: [Switch] });
  const view = driver.mount(() =>
    React.createElement(GatewayRelayAccessSubpage, {
      relayAccount: RELAY_ACCOUNT,
      gateways: [
        ...GATEWAYS.slice(0, 2),
        { ...GATEWAYS[2], endpoints: [{ id: 'ep1', kind: 'lan', url: 'http://192.168.1.9:9119', enabled: true }] },
      ],
      targetInstanceId: 'inst_3',
      onBack: () => { backCalls += 1; },
      onSave: async (ids) => { savedArgs.push(ids); return saveImpl(ids); },
    }),
  );
  try {
    const sw2 = findByTestId(view.tree, 'gateway-relay-access-switch-inst_2');
    const sw3 = findByTestId(view.tree, 'gateway-relay-access-switch-inst_3');
    // Blocked while at cap
    sw3.props.onCheckedChange(true);
    view.rerender();
    // Swap inst_2 OFF, inst_3 ON
    findByTestId(view.tree, 'gateway-relay-access-switch-inst_2').props.onCheckedChange(false);
    view.rerender();
    findByTestId(view.tree, 'gateway-relay-access-switch-inst_3').props.onCheckedChange(true);
    view.rerender();
    // Save error branch
    findByTestId(view.tree, 'gateway-relay-access-save-btn').props.onClick();
    await flushMicrotasks();
    view.rerender();
    assert.ok(findByTestId(view.tree, 'gateway-relay-access-error'));
    assert.equal(backCalls, 0);
    // Save throw branch
    saveImpl = async () => { throw new Error('network down'); };
    findByTestId(view.tree, 'gateway-relay-access-save-btn').props.onClick();
    await flushMicrotasks();
    view.rerender();
    assert.ok(findByTestId(view.tree, 'gateway-relay-access-error'));
    // Save non-Error throw & empty message error branch
    saveImpl = async () => { throw 'raw-fail'; };
    findByTestId(view.tree, 'gateway-relay-access-save-btn').props.onClick();
    await flushMicrotasks();
    view.rerender();
    saveImpl = async () => ({ ok: false });
    findByTestId(view.tree, 'gateway-relay-access-save-btn').props.onClick();
    await flushMicrotasks();
    view.rerender();
    // Save success branch
    saveImpl = async () => ({ ok: true });
    findByTestId(view.tree, 'gateway-relay-access-save-btn').props.onClick();
    await flushMicrotasks();
    view.rerender();
    assert.equal(backCalls, 1);
    assert.ok(savedArgs.length === 5);
    assert.ok(sw2);
  } finally {
    view.unmount();
  }

  // 2. GatewaySettingsPanel focusRequest -> relay-access & pause relay-only hybrid auto-downgrade
  const updatedPolicies = [];
  const savedAccess = [];
  const notices = [];
  let panelFocus = null;
  const panelDriver = createHookDriver({}, { shallowComponents: [Switch] });
  const panelView = panelDriver.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      focusRequest: panelFocus,
      snapshot: {
        isOpen: true,
        section: 'gateway',
        theme: 'jade-white',
        locale: 'zh',
        fontPrefs: { sizeScale: 'medium', uiFont: 'inter', monoFont: 'jetbrains-mono' },
        activityVariant: 'dot',
        conversationWidth: 'wide',
        presenceLayout: 'stage',
        platform: 'win32',
        busy: false,
        profiles: { status: 'idle' },
        mcp: { status: 'idle' },
        skills: { status: 'idle' },
        bots: [],
        botManagement: { status: { status: 'idle', activeBotId: '' }, roster: [], activeBotId: '', availableModels: [], isBusy: false, wizard: { open: false, draft: { mode: 'blank', name: '', displayName: '', description: '', model: '', provider: '', cloneFrom: '', cloneChannels: false, mirrorCredentials: false }, busy: false }, exitPrompt: null },
        scopedProfile: '',
        providerViews: { status: 'idle' },
        providerFailures: [],
        subscriptionCatalog: { status: 'idle' },
        customEndpoints: { status: 'idle' },
        endpointProfiles: {},
        endpointFailures: [],
        providerAdminBusy: false,
        gateway: { url: '', username: '', hasStoredPassword: false, profileName: 'default', status: 'disconnected', latencyMs: 0 },
        gateways: [
          { ...GATEWAYS[0], routePolicy: 'relay-only', endpoints: [{ id: 'ep1', kind: 'lan', url: 'http://192.168.1.9:9119', enabled: true }] },
          GATEWAYS[1],
          GATEWAYS[2],
        ],
        relayAccount: RELAY_ACCOUNT,
      },
      gateway: { draft: { url: '', username: '', password: '', profileName: 'default' }, onDraftChange: () => {}, testedDraft: null, onTested: () => {} },
      actions: {
        onNotify: (m) => notices.push(m),
        onToggleGatewayEnabled: async () => {},
        onRelayUpdateGatewayAccess: async (ids) => { savedAccess.push(ids); return { ok: true }; },
        onUpdateGateway: async (id, d) => { updatedPolicies.push({ id, policy: d.routePolicy }); return { ok: true }; },
      },
    }),
  );
  try {
    panelFocus = { anchorId: 'gateway-relay-access', gatewayId: 'relay_inst_3', seq: 1 };
    panelView.rerender();
    assert.ok(findByTestId(panelView.tree, 'gateway-relay-access-subpage'));
    findByTestId(panelView.tree, 'gateway-relay-access-switch-inst_1').props.onCheckedChange(false);
    panelView.rerender();
    findByTestId(panelView.tree, 'gateway-relay-access-switch-inst_3').props.onCheckedChange(true);
    panelView.rerender();
    findByTestId(panelView.tree, 'gateway-relay-access-save-btn').props.onClick();
    await flushMicrotasks();
    panelView.rerender();
    assert.equal(savedAccess.length, 1);
    assert.deepEqual(updatedPolicies, [{ id: 'relay_inst_1', policy: 'auto' }]);
    assert.equal(notices.length, 1);
    // Open via switch CTA on list row & cancel back
    findByTestId(panelView.tree, 'gateway-switch-relay-btn-relay_inst_3').props.onClick();
    panelView.rerender();
    assert.ok(findByTestId(panelView.tree, 'gateway-relay-access-subpage'));
    // Unsaved toggle stays intact on identical initialAdmittedKey, then cancel back
    findByTestId(panelView.tree, 'gateway-relay-access-switch-inst_2').props.onCheckedChange(false);
    panelView.rerender();
    findByTestId(panelView.tree, 'gateway-relay-access-cancel-btn').props.onClick();
    panelView.rerender();
    // focusRequest without gatewayId
    panelFocus = { anchorId: 'gateway-relay-access', seq: 2 };
    panelView.rerender();
    assert.ok(findByTestId(panelView.tree, 'gateway-relay-access-subpage'));
    findByTestId(panelView.tree, 'gateway-relay-access-cancel-btn').props.onClick();
    panelView.rerender();
  } finally {
    panelView.unmount();
  }

  // 3. OnboardingPluginWizardStep paused discovery swap + offline button, and OnboardingGatewayLoginStep offline save
  const loginTargets = [];
  const swapCalls = [];
  const wizardDriver = createHookDriver();
  const baseSnap = {
    isOpen: true, section: 'gateway', theme: 'jade-white', locale: 'zh',
    fontPrefs: { sizeScale: 'medium', uiFont: 'inter', monoFont: 'jetbrains-mono' },
    activityVariant: 'dot', conversationWidth: 'wide', presenceLayout: 'stage', platform: 'win32', busy: false,
    profiles: { status: 'idle' }, mcp: { status: 'idle' }, skills: { status: 'idle' }, bots: [],
    botManagement: { status: { status: 'idle', activeBotId: '' }, roster: [], activeBotId: '', availableModels: [], isBusy: false, wizard: { open: false, draft: { mode: 'blank', name: '', displayName: '', description: '', model: '', provider: '', cloneFrom: '', cloneChannels: false, mirrorCredentials: false }, busy: false }, exitPrompt: null },
    scopedProfile: '', providerViews: { status: 'idle' }, providerFailures: [], subscriptionCatalog: { status: 'idle' },
    customEndpoints: { status: 'idle' }, endpointProfiles: {}, endpointFailures: [], providerAdminBusy: false,
    gateway: { url: '', username: '', hasStoredPassword: false, profileName: 'default', status: 'disconnected', latencyMs: 0 },
    gateways: [],
    relayAccount: { ...RELAY_ACCOUNT, instances: RELAY_ACCOUNT.instances.slice(0, 2) },
  };
  let wizardSnap = baseSnap;
  let wizardSwapRes = { ok: false, message: 'swap fail' };
  const wizardView = wizardDriver.mount(() =>
    React.createElement(OnboardingPluginWizardStep, {
      snapshot: wizardSnap,
      actions: {
        onRelayCreateBindingCode: async () => ({ ok: true, preAuthKey: 'hf_pre_1', expiresAtMs: Date.now() + 60_000, ttlSec: 60 }),
        onRelayUpdateGatewayAccess: async (ids) => { swapCalls.push(ids); return wizardSwapRes; },
        onCopy: async () => true,
        onNotify: () => {},
      },
      onSkip: () => {},
      onSelectGatewayForLogin: (id) => loginTargets.push(id),
    }),
  );
  try {
  // New paused instance arrives after baseline latch
    wizardSnap = { ...baseSnap, relayAccount: RELAY_ACCOUNT };
    wizardView.rerender();
    assert.ok(findByTestId(wizardView.tree, 'onboard-discovered-paused-card'));
    findByTestId(wizardView.tree, 'onboard-swap-option-inst_2').props.onClick();
    wizardView.rerender();
    findByTestId(wizardView.tree, 'onboard-discovered-swap-login-btn').props.onClick();
    await flushMicrotasks();
    wizardView.rerender();
    // Empty message & throw branches on swap
    wizardSwapRes = { ok: false };
    findByTestId(wizardView.tree, 'onboard-discovered-swap-login-btn').props.onClick();
    await flushMicrotasks();
    wizardView.rerender();
    wizardSwapRes = { ok: true };
    findByTestId(wizardView.tree, 'onboard-discovered-swap-login-btn').props.onClick();
    await flushMicrotasks();
    wizardView.rerender();
    findByTestId(wizardView.tree, 'onboard-discovered-save-offline-btn').props.onClick();
    assert.deepEqual(loginTargets, ['relay_inst_3', 'relay_inst_3']);
    assert.ok(swapCalls.length === 3);
  } finally {
    wizardView.unmount();
  }

  // Baseline latch starting from idle -> signed_in + MobileGatewayListCard paused + gatewayFeedback
  let lateSnap = { ...baseSnap, relayAccount: { ...RELAY_ACCOUNT, status: 'idle', busy: true, instances: [] } };
  const lateDriver = createHookDriver();
  const lateView = lateDriver.mount(() =>
    React.createElement(OnboardingPluginWizardStep, {
      snapshot: lateSnap,
      actions: {
        onRelayCreateBindingCode: async () => ({ ok: true, preAuthKey: 'hf_pre_2', expiresAtMs: Date.now() + 60_000, ttlSec: 60 }),
        onRelayUpdateGatewayAccess: async () => { throw new Error('swap boom'); },
        onCopy: async () => true,
        onNotify: () => {},
      },
      onSkip: () => {},
      onSelectGatewayForLogin: () => {},
    }),
  );
  try {
    lateSnap = { ...baseSnap, relayAccount: { ...RELAY_ACCOUNT, status: 'signed_in', busy: false, instances: RELAY_ACCOUNT.instances.slice(0, 2) } };
    lateView.rerender();
    lateSnap = { ...baseSnap, relayAccount: { ...RELAY_ACCOUNT, status: 'signed_in', busy: false, instances: [...RELAY_ACCOUNT.instances.slice(0, 2), { ...RELAY_ACCOUNT.instances[2], hasRelay: undefined }] } };
    lateView.rerender();
    assert.ok(findByTestId(lateView.tree, 'onboard-discovered-paused-card'));
    findByTestId(lateView.tree, 'onboard-discovered-swap-login-btn').props.onClick();
    await flushMicrotasks();
    lateView.rerender();
  } finally {
    lateView.unmount();
  }

  const mobileListHtml = renderToStaticMarkup(
    React.createElement(MobileGatewayListCard, {
      gateways: GATEWAYS,
      optimisticEnabled: {},
      canToggleEnabled: true,
      onSelectGateway: () => {},
      onToggleEnabled: () => {},
      renderRecoveryAction: () => null,
      gatewayFeedback,
    }),
  );
  assert.ok(mobileListHtml.includes('中继未接入'));
  assert.equal(gatewayFeedback('QUOTA_MAX_GATEWAYS'), '在线网关数已达上限');
  assert.equal(gatewayFeedback('GATEWAY_RELAY_DISABLED'), '未开启云端中继接入');

  // OnboardingGatewayLoginStep saveOfflineOnly
  const reauthCalls = [];
  const loginDriver = createHookDriver();
  const loginView = loginDriver.mount(() =>
    React.createElement(OnboardingGatewayLoginStep, {
      snapshot: { ...baseSnap, relayAccount: { ...RELAY_ACCOUNT, instances: [RELAY_ACCOUNT.instances[2]] } },
      initialTargetGatewayId: 'relay_inst_3',
      actions: {
        onReauthGateway: async (id, creds, opts) => { reauthCalls.push({ id, creds, opts }); return { ok: true }; },
      },
      onBindNew: () => {},
    }),
  );
  try {
    assert.ok(findByTestId(loginView.tree, 'onboard-gw-login-paused-banner'));
    findByTestId(loginView.tree, 'onboard-gw-submit-btn').props.onClick();
    await flushMicrotasks();
    loginView.rerender();
    assert.deepEqual(reauthCalls[0].opts, { saveOfflineOnly: true });
    assert.ok(findByTestId(loginView.tree, 'onboard-gw-login-saved-offline'));
  } finally {
    loginView.unmount();
  }

  // 4. GatewayRouteSection, MobileRoutePickerSheet, GatewayDirectInstallModal, GatewayHealthPopover click branches
  let openedAccess = 0;
  let managedPop = 0;
  let closedPop = 0;
  const routeDriver = createHookDriver({}, { shallowComponents: [Switch] });
  const routeView = routeDriver.mount(() =>
    React.createElement(GatewayRouteSection, {
      gateway: GATEWAYS[2],
      density: 'desktop',
      cloudSignedIn: true,
      hasRelay: true,
      isEnabled: true,
      busy: false,
      directEndpoints: [],
      normalizedPolicy: 'auto',
      policyDescKey: 'settings.gatewayRoutePolicyDescAuto',
      undoDelete: null,
      normalizeUrl: (u) => u,
      admittedRelayCount: 2,
      maxRelayGateways: 2,
      onChangePolicy: () => {},
      onAddAddress: () => {},
      onEditAddress: () => {},
      onRemoveAddress: () => {},
      onUndoRemoveAddress: () => {},
      onBindRelay: () => {},
      onOpenRelayAccess: () => { openedAccess += 1; },
    }),
  );
  try {
    findByTestId(routeView.tree, 'gateway-manage-relay-access-cta').props.onClick();
    assert.equal(openedAccess, 1);
  } finally {
    routeView.unmount();
  }

  const pickerDriver = createHookDriver();
  const pickerView = pickerDriver.mount(() =>
    React.createElement(MobileRoutePickerSheet, {
      view: 'picker',
      onViewChange: () => {},
      gateway: GATEWAYS[2],
      cloudSignedIn: true,
      hasRelay: true,
      busy: false,
      normalizedPolicy: 'auto',
      canSelectDirect: false,
      canSelectRelay: false,
      pluginInstalled: true,
      routeNotices: [],
      actions: {},
      onChangePolicy: () => {},
      onOpenAddresses: () => {},
      onBindRelay: () => {},
      onOpenRelayAccess: () => { openedAccess += 1; },
    }),
  );
  try {
    findByTestId(pickerView.tree, 'gateway-route-opt-relay-only').props.onClick();
    assert.equal(openedAccess, 2);
  } finally {
    pickerView.unmount();
  }

  const modalDriver = createHookDriver();
  const modalView = modalDriver.mount(() =>
    React.createElement(GatewayDirectInstallModal, {
      open: true,
      presentation: 'modal',
      density: 'desktop',
      gateway: { ...GATEWAYS[2], relayInstall: { targetKey: 'url:x', gatewayId: 'relay_inst_3', updatedAtMs: 0, phase: 'done', mode: 'install_and_bind', steps: { install: 'done', restart: 'done', enroll: 'done' }, technicalLog: [] } },
      actions: {},
      admittedRelayCount: 2,
      maxRelayGateways: 2,
      onClose: () => {},
      onSwitchToManualInstall: () => {},
      onSwitchPolicy: () => {},
      onManageRelayAccess: () => { openedAccess += 1; },
    }),
  );
  try {
    findByTestId(modalView.tree, 'gateway-direct-install-manage-relay-btn').props.onClick();
    assert.equal(openedAccess, 3);
  } finally {
    modalView.unmount();
  }

  const popDriver = createHookDriver();
  const popView = popDriver.mount(() =>
    React.createElement(GatewayHealthPopover, {
      gateways: [{ gatewayId: 'relay_inst_3', name: 'Lab', status: 'offline', connected: false, routeKind: 'relay', reason: 'GATEWAY_RELAY_DISABLED' }],
      onManageGateways: () => { managedPop += 1; },
      onClose: () => { closedPop += 1; },
    }),
  );
  try {
    const btns = findAll(popView.tree, (n) => n?.props?.['data-testid'] === 'gw-health-action-relay_inst_3');
    btns[0].props.onClick();
    assert.equal(managedPop, 1);
    assert.equal(closedPop, 1);
  } finally {
    popView.unmount();
  }

  // GatewayRouteSection under-cap enable CTA + switch toggle + GatewaySettingsPanel enable-relay-btn under cap
  const underCapCalls = [];
  const underRouteDriver = createHookDriver({}, { shallowComponents: [Switch] });
  const underRouteView = underRouteDriver.mount(() =>
    React.createElement(GatewayRouteSection, {
      gateway: { ...GATEWAYS[2], endpoints: [{ id: 'e1', kind: 'lan', url: 'http://192.168.1.9:9119', enabled: true }] },
      density: 'desktop',
      cloudSignedIn: true,
      hasRelay: true,
      isEnabled: true,
      busy: false,
      directEndpoints: [{ id: 'e1', kind: 'lan', url: 'http://192.168.1.9:9119', enabled: true }],
      normalizedPolicy: 'auto',
      policyDescKey: 'settings.gatewayRoutePolicyDescAuto',
      undoDelete: null,
      normalizeUrl: (u) => u,
      admittedRelayCount: 1,
      maxRelayGateways: 2,
      onChangePolicy: () => {},
      onAddAddress: () => {},
      onEditAddress: () => {},
      onRemoveAddress: () => {},
      onUndoRemoveAddress: () => {},
      onBindRelay: () => {},
      onToggleRelayAccess: (v) => underCapCalls.push(v),
    }),
  );
  try {
    findByTestId(underRouteView.tree, 'gateway-manage-relay-access-cta').props.onClick();
    findByTestId(underRouteView.tree, 'gateway-detail-relay-access-switch').props.onCheckedChange(true);
    assert.deepEqual(underCapCalls, [true, true]);
  } finally {
    underRouteView.unmount();
  }

  // Test GatewaySettingsPanel onRelayUpdateInstanceRoutes fallback & failure toast when pausing hybrid relay-only
  const routeFallbackCalls = [];
  const toastMsgs = [];
  const panelDriver2 = createHookDriver({}, { shallowComponents: [Switch] });
  const panelView2 = panelDriver2.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      focusRequest: { anchorId: 'gateway-relay-access', seq: 9 },
      snapshot: {
        isOpen: true, section: 'gateway', theme: 'jade-white', locale: 'zh',
        fontPrefs: { sizeScale: 'medium', uiFont: 'inter', monoFont: 'jetbrains-mono' },
        activityVariant: 'dot', conversationWidth: 'wide', presenceLayout: 'stage', platform: 'win32', busy: false,
        profiles: { status: 'idle' }, mcp: { status: 'idle' }, skills: { status: 'idle' }, bots: [],
        botManagement: { status: { status: 'idle', activeBotId: '' }, roster: [], activeBotId: '', availableModels: [], isBusy: false, wizard: { open: false, draft: { mode: 'blank', name: '', displayName: '', description: '', model: '', provider: '', cloneFrom: '', cloneChannels: false, mirrorCredentials: false }, busy: false }, exitPrompt: null },
        scopedProfile: '', providerViews: { status: 'idle' }, providerFailures: [], subscriptionCatalog: { status: 'idle' },
        customEndpoints: { status: 'idle' }, endpointProfiles: {}, endpointFailures: [], providerAdminBusy: false,
        gateway: { url: '', username: '', hasStoredPassword: false, profileName: 'default', status: 'disconnected', latencyMs: 0 },
        gateways: [{ ...GATEWAYS[0], routePolicy: 'relay-only', endpoints: [{ id: 'e1', kind: 'lan', url: 'http://192.168.1.9:9119', enabled: true }] }, GATEWAYS[1], GATEWAYS[2]],
        relayAccount: { ...RELAY_ACCOUNT, maxRelayGateways: 2 },
      },
      gateway: { draft: { url: '', username: '', password: '', profileName: 'default' }, onDraftChange: () => {}, testedDraft: null, onTested: () => {} },
      actions: {
        onNotify: (m) => toastMsgs.push(m),
        onToggleGatewayEnabled: async () => {},
        onRelayUpdateGatewayAccess: async () => ({ ok: true }),
        onRelayUpdateInstanceRoutes: async (id, eps, pol) => { routeFallbackCalls.push({ id, pol }); return { ok: false, message: 'route fail' }; },
      },
    }),
  );
  try {
    findByTestId(panelView2.tree, 'gateway-relay-access-switch-inst_1').props.onCheckedChange(false);
    panelView2.rerender();
    findByTestId(panelView2.tree, 'gateway-relay-access-save-btn').props.onClick();
    await flushMicrotasks();
    panelView2.rerender();
    assert.deepEqual(routeFallbackCalls, [{ id: 'inst_1', pol: 'auto' }]);
    assert.ok(toastMsgs.includes('route fail'));
  } finally {
    panelView2.unmount();
  }

  // Test under-cap enable button on GatewaySettingsPanel row + GatewayRelayAccessSubpage isDirty guard
  const enableCalls = [];
  const panelDriver3 = createHookDriver({}, { shallowComponents: [Switch] });
  const panelView3 = panelDriver3.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: {
        isOpen: true, section: 'gateway', theme: 'jade-white', locale: 'zh',
        fontPrefs: { sizeScale: 'medium', uiFont: 'inter', monoFont: 'jetbrains-mono' },
        activityVariant: 'dot', conversationWidth: 'wide', presenceLayout: 'stage', platform: 'win32', busy: false,
        profiles: { status: 'idle' }, mcp: { status: 'idle' }, skills: { status: 'idle' }, bots: [],
        botManagement: { status: { status: 'idle', activeBotId: '' }, roster: [], activeBotId: '', availableModels: [], isBusy: false, wizard: { open: false, draft: { mode: 'blank', name: '', displayName: '', description: '', model: '', provider: '', cloneFrom: '', cloneChannels: false, mirrorCredentials: false }, busy: false }, exitPrompt: null },
        scopedProfile: '', providerViews: { status: 'idle' }, providerFailures: [], subscriptionCatalog: { status: 'idle' },
        customEndpoints: { status: 'idle' }, endpointProfiles: {}, endpointFailures: [], providerAdminBusy: false,
        gateway: { url: '', username: '', hasStoredPassword: false, profileName: 'default', status: 'disconnected', latencyMs: 0 },
        gateways: [GATEWAYS[0], GATEWAYS[2]],
        relayAccount: { ...RELAY_ACCOUNT, maxRelayGateways: 2, instances: [RELAY_ACCOUNT.instances[0], RELAY_ACCOUNT.instances[2]] },
      },
      gateway: { draft: { url: '', username: '', password: '', profileName: 'default' }, onDraftChange: () => {}, testedDraft: null, onTested: () => {} },
      actions: {
        onNotify: () => {},
        onToggleGatewayEnabled: async () => {},
        onRelayUpdateGatewayAccess: async (ids) => { enableCalls.push(ids); return { ok: true }; },
      },
    }),
  );
  try {
    findByTestId(panelView3.tree, 'gateway-enable-relay-btn-relay_inst_3').props.onClick();
    await flushMicrotasks();
    assert.deepEqual(enableCalls, [['inst_1', 'inst_3']]);
  } finally {
    panelView3.unmount();
  }
});
