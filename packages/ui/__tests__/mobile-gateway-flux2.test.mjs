/**
 * Flux Design System 2.0 — Mobile Gateway 3-Screen Spec Unit Tests
 *
 * Screen 01: 网关连接 (root MobileSettingsPage + GatewaySettingsPanel)
 * Screen 02: 网关详情 (GatewayManageSubpage mobileSheet)
 * Screen 03: 添加网关 (gateway-add-choice-page)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MobileSettingsPage, setLocale } from '../dist/index.js';
import { gatewayFeedback } from '../dist/i18n/gatewayFeedback.js';
import { GatewaySettingsPanel } from '../dist/components-react/settings/GatewaySettingsPanel.js';
import { GatewayManageSubpage } from '../dist/components-react/settings/GatewayManageSubpage.js';
import { GatewayCloudAccountCard } from '../dist/components-react/settings/GatewayCloudAccountCard.js';
import { OnboardingCloudAuthStep } from '../dist/components-react/onboarding/GatewayOnboardingCloudSteps.js';
import { Switch } from '../dist/components-react/primitives/Switch.js';
import { createHookDriver, findAll, findByTestId } from './helpers/reactHookDriver.mjs';

const flush = () => new Promise((resolve) => setImmediate(resolve));

function makeGateways() {
  return [
    {
      id: 'gw_studio',
      name: 'Studio Mac',
      url: 'https://inst-1.relay.hermes.internal',
      username: 'preview',
      hasStoredPassword: true,
      enabled: true,
      status: 'connected',
      routeKind: 'relay',
      activeRouteKind: 'relay',
      hasRelay: true,
      relayInstanceId: 'inst-1',
      latencyMs: 28,
      version: '0.24.0',
      protocolMode: 'JSON-RPC 2.0',
      endpoints: [
        { id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.10:9119', enabled: true },
      ],
      pluginUpdate: {
        installed: true,
        phase: 'up_to_date',
        currentVersion: '0.3.2',
        autoUpdateSupported: true,
      },
    },
    {
      id: 'gw_homelab',
      name: 'Home Lab',
      url: 'http://192.168.1.20:9119',
      username: '',
      hasStoredPassword: false,
      enabled: true,
      status: 'connected',
      routeKind: 'lan',
      activeRouteKind: 'lan',
      latencyMs: 6,
      version: '0.24.0',
    },
    {
      id: 'gw_dev',
      name: 'Dev Server',
      url: 'https://dev.example.com',
      enabled: false,
      status: 'disabled',
      routeKind: 'public',
    },
  ];
}

function makeSnapshot(overrides = {}) {
  return {
    isOpen: true,
    section: 'gateway',
    locale: 'zh',
    theme: 'ayu-dark',
    fontPrefs: { uiFont: 'system', codeFont: 'system', sizeScale: 'medium' },
    activityVariant: 'surf-ribbon',
    conversationWidth: 'wide',
    platform: 'ios',
    appVersion: '1.0.0',
    providerViews: { status: 'ready', data: [] },
    profiles: { status: 'ready', data: [] },
    mcp: { status: 'ready', data: [] },
    skills: { status: 'ready', data: [] },
    bots: [],
    botManagement: { view: 'list', drafts: {}, dirty: false },
    scopedProfile: '',
    providerFailures: [],
    subscriptionCatalog: { status: 'ready', data: [] },
    customEndpoints: { status: 'ready', data: [] },
    endpointProfiles: {},
    endpointFailures: [],
    providerAdminBusy: false,
    gateway: { status: 'connected', url: '', username: '', hasStoredPassword: false, latencyMs: 28 },
    gateways: makeGateways(),
    relayAccount: {
      status: 'signed_in',
      controlPlaneUrl: 'https://cloud.hermesflux.com',
      email: 'qoder@example.com',
      instances: [
        {
          instanceId: 'inst-1',
          hostname: 'studio-mac',
          displayName: 'Studio Mac',
          gwPubKeyHex: 'aa',
          activePopId: 'pop-1',
          activePopRegion: 'us-west',
          activePopHealthy: true,
          online: true,
          lastSeenMs: Date.now() - 2 * 60_000,
          deviceCount: 2,
          endpoints: [{ id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.10:9119', enabled: true }],
        },
      ],
      devices: [
        { deviceId: 'dev-1', label: 'iPhone', revokedAtMs: null, lastSeenMs: Date.now() - 2 * 60_000 },
      ],
      busy: false,
    },
    ...overrides,
  };
}

const dummyBinding = {
  draft: { url: '', username: '', password: '', profileName: 'default' },
  onDraftChange: () => {},
  testedDraft: null,
  onTested: () => {},
};

test('Screen 01 (zh-CN & en-US): mobile gateway root renders 2-row Cloud card, top-right devices icon, link add CTA, grouped list, and footer caption', () => {
  setLocale('zh-CN');
  const headerActions = [];
  const driver = createHookDriver({}, { shallowComponents: [Switch] });
  const mounted = driver.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: makeSnapshot(),
      actions: {
        onAddGateway: async () => ({ ok: true }),
        onToggleGatewayEnabled: async () => ({ ok: true }),
        onRelayRefreshInstances: async () => {},
        onRelayLogout: async () => {},
      },
      gateway: dummyBinding,
      mobileShell: {
        onNestedNavChange: () => {},
        onHeaderActionChange: (node) => headerActions.push(node),
      },
    }),
  );

  try {
    const html = renderToStaticMarkup(mounted.tree);
    // Cloud 2-row card
    assert.match(html, /data-testid="gateway-cloud-signedin-card"/);
    assert.match(html, /Hermes Flux Cloud/);
    assert.match(html, /qoder@example\.com/);
    assert.match(html, /已同步/);
    assert.match(html, /data-testid="cloud-refresh-btn"/);
    assert.match(html, /data-testid="cloud-logout-btn"/);

    // Top-right devices icon emitted via onHeaderActionChange (not duplicated inside card)
    const lastHeaderAction = headerActions.at(-1);
    assert.ok(lastHeaderAction, 'signed-in mobile root must emit header devices button');
    assert.equal(lastHeaderAction.props['data-testid'], 'gateway-open-devices-btn');
    assert.equal(lastHeaderAction.props.density, 'mobile');
    assert.equal(html.includes('gateway-open-devices-btn'), false, 'devices button moves to top bar when header host is provided');

    // Add gateway link button
    const addBtnMatch = html.match(/<button[^>]*data-testid="gateway-add-btn"[^>]*>/);
    assert.ok(addBtnMatch, 'must render gateway-add-btn');
    assert.match(addBtnMatch[0], /data-variant="outline"/);
    assert.match(addBtnMatch[0], /data-density="mobile"/);
    assert.match(addBtnMatch[0], /\bh-8\b/);
    assert.match(addBtnMatch[0], /after:-inset-y-2/);

    // Grouped gateway list + inline route/latency + footer caption
    assert.match(html, /data-testid="gateway-list-count"[^>]*>3<\/span>/);
    assert.match(html, /data-testid="gateway-active-route-gw_studio"[^>]*>云端中继<\/span>/);
    assert.match(html, /28 ms/);
    assert.match(html, /data-testid="gateway-active-route-gw_homelab"[^>]*>直连<\/span>/);
    assert.match(html, /6 ms/);
    assert.match(html, /已停用/);
    assert.match(html, /点按网关查看连接详情。关闭开关后将停止自动连接。/);

    // Full MobileSettingsPage renders top bar devices button cleanly
    const pageHtml = renderToStaticMarkup(
      React.createElement(MobileSettingsPage, {
        open: true,
        subpage: 'gateway',
        appearancePref: 'dark',
        snapshot: makeSnapshot(),
        onClose: () => {},
        onSelectSubpage: () => {},
        onSetAppearancePreference: () => {},
        settingsActions: {
          onAddGateway: async () => ({ ok: true }),
          onToggleGatewayEnabled: async () => ({ ok: true }),
        },
      }),
    );
    assert.match(pageHtml, /m-float-back-bar__title[^>]*>网关连接<\/div>/);

    // English parity
    setLocale('en-US');
    const enHtml = renderToStaticMarkup(
      React.createElement(GatewaySettingsPanel, {
        snapshot: makeSnapshot({ locale: 'en' }),
        actions: { onAddGateway: async () => ({ ok: true }) },
        gateway: dummyBinding,
        mobileShell: { onNestedNavChange: () => {}, onHeaderActionChange: () => {} },
      }),
    );
    assert.match(enHtml, /Synced/);
    assert.match(enHtml, /Cloud relay/);
    assert.match(enHtml, /Direct/);
    assert.match(enHtml, /Tap a gateway to view connection details/);
  } finally {
    mounted.unmount();
    setLocale('zh-CN');
  }
});

test('Screen 01: Mobile GatewayCloudAccountCard signed-in row opens logout impact dialog and formats relative sync times', () => {
  setLocale('zh-CN');
  const cardDriver = createHookDriver();
  const mounted = cardDriver.mount(() =>
    React.createElement(GatewayCloudAccountCard, {
      relayAccount: {
        status: 'signed_in',
        controlPlaneUrl: 'https://cloud.hermesflux.com',
        email: 'qoder@example.com',
        instances: [],
        devices: [{ deviceId: 'd1', label: 'Phone', revokedAtMs: null, lastSeenMs: Date.now() - 3 * 60 * 60_000 }],
        busy: false,
      },
      syncedGatewayCount: 3,
      onlineRelayCount: 1,
      mobileSheet: true,
      onOpenCloudLogin: () => {},
      onRefresh: async () => {},
      onOpenDevices: () => {},
      onLogout: async () => {},
    }),
  );
  try {
    const html = renderToStaticMarkup(mounted.tree);
    assert.match(html, /已同步/);
    assert.match(html, /3 小时前/);
    findByTestId(mounted.tree, 'cloud-logout-btn').props.onClick();
    mounted.rerender();
    assert.ok(findByTestId(mounted.tree, 'gateway-logout-confirm-dialog'));
  } finally {
    mounted.unmount();
  }
});

test('Screen 02: mobile GatewayManageSubpage renders hero topology, Connection & Service groups, ghost-destructive remove, rename dialog, service sheet, and plugin sheet', async () => {
  setLocale('zh-CN');
  const gw = makeGateways()[0];
  let renamed = null;
  let reprobed = 0;
  let disconnected = 0;
  let navState = null;

  const driver = createHookDriver({}, { shallowComponents: [Switch] });
  const panelMounted = driver.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: makeSnapshot(),
      actions: {
        onUpdateGateway: async (_id, draft) => {
          renamed = draft.name;
          return { ok: true };
        },
        onReprobeGatewayRoutes: async () => { reprobed += 1; },
        onDisconnectGatewayInstance: () => { disconnected += 1; },
        onCheckGatewayPluginUpdate: async () => {},
        onToggleGatewayEnabled: async () => ({ ok: true }),
      },
      gateway: dummyBinding,
      mobileShell: {
        onNestedNavChange: (nav) => { navState = nav; },
        onHeaderActionChange: () => {},
      },
    }),
  );

  try {
    findByTestId(panelMounted.tree, 'gateway-manage-btn-gw_studio').props.onClick();
    panelMounted.rerender();

    assert.equal(navState?.title, '网关详情');
    assert.ok(navState?.rightAction, 'manage screen must provide top-right rename Pencil button');
    assert.equal(navState.rightAction.props['data-testid'], 'gateway-mobile-rename-btn');

    const html = renderToStaticMarkup(panelMounted.tree);
    assert.match(html, /data-testid="gateway-manage-telemetry-gw_studio"/);
    assert.match(html, /本机/);
    assert.match(html, /网关/);
    assert.match(html, /28/);
    assert.match(html, /连接管理/);
    assert.match(html, /启用网关/);
    assert.match(html, /直连地址/);
    assert.match(html, /访问凭据/);
    assert.match(html, /preview/);
    assert.match(html, /服务信息/);
    assert.match(html, /网关服务/);
    assert.match(html, /v0\.24\.0/);
    assert.match(html, /中继插件/);
    assert.match(html, /v0\.3\.2/);
    assert.match(html, /data-settings-anchor="gateway-plugin-update"/);

    // Ghost-destructive remove button
    const removeBtn = html.match(/<button[^>]*data-testid="gateway-manage-remove-btn"[^>]*>/);
    assert.ok(removeBtn, 'must render remove button');
    assert.match(removeBtn[0], /data-variant="ghost-destructive"/);
    assert.match(html, /移除此网关/);

    // Desktop 4-col telemetry headings must NOT be in mobile hero
    assert.equal(html.includes('当前通道'), false);

    // Open rename dialog via top-right Pencil action
    navState.rightAction.props.onClick();
    panelMounted.rerender();
    assert.ok(findByTestId(panelMounted.tree, 'gateway-mobile-rename-dialog'));
    findByTestId(panelMounted.tree, 'gateway-manage-name-input').props.onChange({ target: { value: 'Studio Renamed' } });
    panelMounted.rerender();
    await findByTestId(panelMounted.tree, 'gateway-manage-name-save-btn').props.onClick();
    await flush();
    assert.equal(renamed, 'Studio Renamed');

    // Open service sheet -> reprobe & disconnect
    findByTestId(panelMounted.tree, 'gateway-mobile-service-row').props.onClick();
    panelMounted.rerender();
    assert.ok(findByTestId(panelMounted.tree, 'gateway-mobile-service-sheet'));
    findByTestId(panelMounted.tree, 'gateway-manage-reprobe-btn').props.onClick();
    await flush();
    findByTestId(panelMounted.tree, 'gateway-manage-disconnect-btn').props.onClick();
    assert.equal(reprobed, 1);
    assert.equal(disconnected, 1);

    // Close service sheet via footer close button
    findByTestId(panelMounted.tree, 'gateway-mobile-service-close-btn').props.onClick();
    panelMounted.rerender();
    assert.equal(findByTestId(panelMounted.tree, 'gateway-mobile-service-sheet'), null);

    // Open plugin sheet
    findByTestId(panelMounted.tree, 'gateway-mobile-plugin-row').props.onClick();
    panelMounted.rerender();
    assert.ok(findByTestId(panelMounted.tree, 'gateway-mobile-plugin-sheet'));
    assert.ok(findByTestId(panelMounted.tree, 'gateway-plugin-check-btn'));

    // Standalone GatewayManageSubpage (no header host) still exposes rename trigger inline
    const standalone = renderToStaticMarkup(
      React.createElement(GatewayManageSubpage, {
        gateway: gw,
        cloudSignedIn: true,
        canRemove: true,
        hideBackHeader: true,
        mobileSheet: true,
        onBack: () => {},
        onBindRelay: () => {},
        onOpenCredentials: () => {},
        onOpenRemoveConfirm: () => {},
        actions: {},
      }),
    );
    assert.match(standalone, /data-testid="gateway-mobile-rename-btn"/);

    // Post-update phase ('updated') keeps mobile inline status badge mounted for confirmation
    const updatedStandalone = renderToStaticMarkup(
      React.createElement(GatewayManageSubpage, {
        gateway: {
          ...gw,
          pluginUpdate: {
            installed: true,
            phase: 'updated',
            currentVersion: '0.1.10',
            updateAvailable: false,
            autoUpdateSupported: true,
          },
        },
        cloudSignedIn: true,
        canRemove: true,
        hideBackHeader: true,
        mobileSheet: true,
        onBack: () => {},
        onBindRelay: () => {},
        onOpenCredentials: () => {},
        onOpenRemoveConfirm: () => {},
        actions: {},
      }),
    );
    assert.match(updatedStandalone, /data-testid="gateway-plugin-status-badge"/);
    assert.match(updatedStandalone, /data-testid="gateway-plugin-check-btn"/);
  } finally {
    panelMounted.unmount();
  }
});

test('Screen 03: mobile Add Gateway choice page works both signed in and signed out with Flux 2.0 copy', () => {
  setLocale('zh-CN');
  const driver = createHookDriver({}, { shallowComponents: [Switch] });
  const signedOutMounted = driver.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: makeSnapshot({
        relayAccount: { status: 'signed_out', controlPlaneUrl: 'https://cloud.hermesflux.com', instances: [], busy: false },
      }),
      actions: { onAddGateway: async () => ({ ok: true }) },
      gateway: dummyBinding,
      mobileShell: { onNestedNavChange: () => {}, onHeaderActionChange: () => {} },
    }),
  );

  try {
    findByTestId(signedOutMounted.tree, 'gateway-add-btn').props.onClick();
    signedOutMounted.rerender();
    const html = renderToStaticMarkup(signedOutMounted.tree);
    assert.match(html, /data-testid="gateway-add-choice-page"/);
    assert.match(html, /选择连接方式/);
    assert.match(html, /将已有的 Hermes agent 接入这台设备。/);
    assert.match(html, /通过 Flux Cloud 绑定/);
    assert.match(html, /无需公网地址。通过边缘节点加速，连接全程端到端加密。/);
    assert.match(html, /直连网关/);
    assert.match(html, /已知网关地址时使用。支持局域网、Tailscale 和公网地址。/);
    assert.match(html, /同一个网关可以同时配置云端中继和直连地址。/);

    // Signed out -> tapping Cloud option navigates to cloud-auth subpage
    findByTestId(signedOutMounted.tree, 'gateway-choice-relay-btn').props.onClick();
    signedOutMounted.rerender();
    assert.ok(findByTestId(signedOutMounted.tree, 'gateway-cloud-auth-subpage'));
  } finally {
    signedOutMounted.unmount();
  }

  // English copy check
  setLocale('en-US');
  const enDriver = createHookDriver({}, { shallowComponents: [Switch] });
  const enMounted = enDriver.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: makeSnapshot({ locale: 'en' }),
      actions: { onAddGateway: async () => ({ ok: true }) },
      gateway: dummyBinding,
      mobileShell: { onNestedNavChange: () => {}, onHeaderActionChange: () => {} },
    }),
  );
  try {
    findByTestId(enMounted.tree, 'gateway-add-btn').props.onClick();
    enMounted.rerender();
    const enHtml = renderToStaticMarkup(enMounted.tree);
    assert.match(enHtml, /Connect an existing Hermes agent to this device\./);
    assert.match(enHtml, /A single gateway can configure both Cloud Relay and direct addresses\./);
  } finally {
    enMounted.unmount();
    setLocale('zh-CN');
  }
});

test('Screen 04A & 04B: mobile Cloud bind renders as full-screen push page (no modal) with single-method switch, prompt disclosure, CLI steps, standalone collapse, and discovered state', async () => {
  setLocale('zh-CN');
  let navState = null;
  let generatedCount = 0;
  let copiedTexts = [];
  let snap = makeSnapshot({
    relayAccount: {
      ...makeSnapshot().relayAccount,
      bindingCode: { preAuthKey: 'hf_pre_abcdef1234569a2f', expiresAtMs: Date.now() + 14 * 60_000, ttlSec: 900 },
    },
  });

  const driver = createHookDriver({}, { shallowComponents: [Switch] });
  const mounted = driver.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: snap,
      actions: {
        onAddGateway: async () => ({ ok: true }),
        onCopy: async (text) => { copiedTexts.push(text); return true; },
        onNotify: () => {},
        onRelayCreateBindingCode: async () => {
          generatedCount += 1;
          return { ok: true, preAuthKey: 'hf_pre_next9999', expiresAtMs: Date.now() + 900_000, ttlSec: 900 };
        },
        onRelayRefreshInstances: async () => {},
      },
      gateway: dummyBinding,
      mobileShell: {
        onNestedNavChange: (nav) => { navState = nav; },
        onHeaderActionChange: () => {},
      },
    }),
  );

  try {
    findByTestId(mounted.tree, 'gateway-add-btn').props.onClick();
    mounted.rerender();
    findByTestId(mounted.tree, 'gateway-choice-relay-btn').props.onClick();
    mounted.rerender();

    assert.ok(findByTestId(mounted.tree, 'gateway-relay-subpage'), 'must render full-screen relay subpage');
    assert.equal(findByTestId(mounted.tree, 'gateway-binding-guide'), null, 'must NOT wrap mobile Cloud bind in ModalShell dialog');
    assert.equal(navState?.title, '通过 Flux Cloud 绑定');
    assert.equal(navState?.rightAction?.props?.['data-testid'], 'gateway-mobile-regenerate-code-btn');

    // Waiting state + default Agent tab only
    const html04a = renderToStaticMarkup(mounted.tree);
    assert.match(html04a, /等待网关上线/);
    assert.match(html04a, /data-testid="cloud-binding-code-value"/);
    assert.match(html04a, /data-testid="cloud-bind-tab-agent"/);
    assert.equal(html04a.includes('data-testid="cloud-bind-tab-manual"'), false, 'Agent tab must hide CLI commands');
    assert.match(html04a, /复制 Agent 绑定指令/);

    // Copy code & expand prompt disclosure
    findByTestId(mounted.tree, 'cloud-copy-code-btn').props.onClick();
    await flush();
    assert.equal(copiedTexts.at(-1), 'hf_pre_abcdef1234569a2f');
    findByTestId(mounted.tree, 'cloud-toggle-prompt-preview-btn').props.onClick();
    mounted.rerender();
    assert.match(renderToStaticMarkup(mounted.tree), /收起指令/);
    findByTestId(mounted.tree, 'cloud-copy-agent-prompt-btn').props.onClick();
    await flush();
    assert.ok(copiedTexts.at(-1).includes('hf_pre_abcdef1234569a2f'));

    // Switch to CLI tab (04B)
    findAll(mounted.tree, (n) => n.props?.['data-segmented-value'] === 'manual')[0].props.onClick();
    mounted.rerender();
    const html04b = renderToStaticMarkup(mounted.tree);
    assert.equal(html04b.includes('data-testid="cloud-bind-tab-agent"'), false);
    assert.match(html04b, /data-testid="cloud-bind-tab-manual"/);
    assert.match(html04b, /安装中继插件/);
    assert.match(html04b, /写入绑定码并启动/);
    assert.equal(html04b.includes('data-testid="cloud-copy-serve-btn"'), false, 'standalone commands collapsed by default');

    // Toggle Windows platform
    findAll(mounted.tree, (n) => n.props?.['data-segmented-value'] === 'win')[0].props.onClick();
    mounted.rerender();
    assert.ok(findByTestId(mounted.tree, 'cloud-copy-win-btn'));
    assert.ok(findByTestId(mounted.tree, 'cloud-copy-win-up-btn'));

    // Expand standalone commands
    findByTestId(mounted.tree, 'cloud-toggle-standalone-btn').props.onClick();
    mounted.rerender();
    assert.ok(findByTestId(mounted.tree, 'cloud-copy-serve-btn'));
    assert.ok(findByTestId(mounted.tree, 'cloud-copy-browser-btn'));

    // Top-right regenerate button invokes binding code generation
    navState.rightAction.props.onClick();
    await flush();
    assert.equal(generatedCount, 1);

    // Discovered gateway banner
    snap = makeSnapshot({
      relayAccount: {
        ...snap.relayAccount,
        instances: [
          ...snap.relayAccount.instances,
          {
            instanceId: 'inst-new',
            hostname: 'mini-node',
            displayName: 'Mini Node',
            gwPubKeyHex: 'bb',
            activePopId: 'pop-2',
            activePopRegion: 'sg-1',
            activePopHealthy: true,
            online: true,
            deviceCount: 1,
          },
        ],
      },
    });
    mounted.rerender();
    const foundHtml = renderToStaticMarkup(mounted.tree);
    assert.match(foundHtml, /data-testid="onboard-discovered-banner"/);
    assert.match(foundHtml, /Mini Node/);
    assert.ok(findByTestId(mounted.tree, 'onboard-discovered-login-btn'));

    // English copy check
    setLocale('en-US');
    mounted.rerender();
    assert.match(renderToStaticMarkup(mounted.tree), /Detected Mini Node/);
    assert.match(renderToStaticMarkup(mounted.tree), /Single-use code valid for 15 minutes/);
  } finally {
    mounted.unmount();
    setLocale('zh-CN');
  }
});

test('Screens 05, 06, 07: mobile direct addresses list, add, and edit render as full-screen push pages with zero modals', async () => {
  setLocale('zh-CN');
  let navState = null;
  let updatedDraft = null;
  const gw = {
    ...makeGateways()[0],
    endpoints: [
      { id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.10:9119', label: '办公室', enabled: true },
      { id: 'ep_ts', kind: 'tailscale', url: 'https://studio.tailnet.ts.net', enabled: true },
    ],
  };

  const driver = createHookDriver({}, { shallowComponents: [Switch] });
  const mounted = driver.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: makeSnapshot({ gateways: [gw] }),
      actions: {
        onUpdateGateway: async (_id, draft) => {
          updatedDraft = draft;
          return { ok: true };
        },
        onTestGatewayInstance: async () => ({ ok: true, latency: 8 }),
      },
      gateway: dummyBinding,
      mobileShell: {
        onNestedNavChange: (nav) => { navState = nav; },
        onHeaderActionChange: () => {},
      },
    }),
  );

  try {
    findByTestId(mounted.tree, 'gateway-manage-btn-gw_studio').props.onClick();
    mounted.rerender();
    // Screen 02: Access route renders as a clean single-line row on Gateway Detail page
    const html02 = renderToStaticMarkup(mounted.tree);
    assert.match(html02, /data-testid="gateway-manage-route-policy-row"/);
    assert.match(html02, /接入路由/);
    assert.equal(html02.includes('data-testid="gateway-mobile-relay-unavail-hint"'), false, 'detail page must stay clean');

    findByTestId(mounted.tree, 'gateway-open-addresses').props.onClick();
    mounted.rerender();

    // Screen 05: Direct addresses list no longer embeds route policy switcher
    assert.equal(navState?.title, '直连地址');
    assert.equal(navState?.rightAction?.props?.['data-testid'], 'gateway-manage-add-address-btn');
    const html05 = renderToStaticMarkup(mounted.tree);
    assert.equal(html05.includes('data-testid="gateway-manage-route-policy-row"'), false, 'route policy belongs on gateway detail');
    assert.equal(html05.includes('接入路由'), false, 'direct addresses page must not duplicate route policy');
    assert.match(html05, /已配置地址/);
    assert.match(html05, /data-testid="gateway-manage-edit-addr-ep_lan"/);
    assert.match(html05, /data-testid="gateway-manage-edit-addr-ep_ts"/);
    assert.equal(html05.includes('data-testid="gateway-manage-del-addr-ep_lan"'), false, 'list rows must not crowd inline delete buttons');
    assert.equal(html05.includes('data-testid="gateway-manage-pin-addr-ep_lan"'), false, 'list rows must not crowd inline pin buttons');

    // Screen 06: Tap top-right '+' -> full-screen add address page (no modal)
    navState.rightAction.props.onClick();
    mounted.rerender();
    assert.equal(navState?.title, '添加直连地址');
    assert.ok(findByTestId(mounted.tree, 'gateway-address-subpage'));
    assert.equal(findByTestId(mounted.tree, 'gateway-add-address-dialog'), null, 'must NOT render ModalShell dialog on mobile');
    const html06 = renderToStaticMarkup(mounted.tree);
    assert.match(html06, /线路类型/);
    assert.match(html06, /连接信息/);
    assert.match(html06, /保存并验证地址/);

    // Quick scheme pill fills scheme
    findByTestId(mounted.tree, 'gateway-addr-scheme-https').props.onClick();
    mounted.rerender();
    assert.equal(findByTestId(mounted.tree, 'gateway-add-addr-url-input').props.value, 'https://');

    // Pop back to 05
    navState.onBack();
    mounted.rerender();
    assert.equal(findByTestId(mounted.tree, 'gateway-address-subpage'), null);

    // Screen 07: Tap ep_ts row -> full-screen edit address page with pin switch + remove ghost-destructive button
    findByTestId(mounted.tree, 'gateway-manage-edit-addr-ep_ts').props.onClick();
    mounted.rerender();
    assert.equal(navState?.title, '编辑直连地址');
    assert.ok(findByTestId(mounted.tree, 'gateway-address-subpage'));
    const html07 = renderToStaticMarkup(mounted.tree);
    assert.match(html07, /设为首选线路/);
    assert.match(html07, /移除此地址/);
    const delBtnMatch = html07.match(/<button[^>]*data-testid="gateway-manage-del-addr-ep_ts"[^>]*>/);
    assert.ok(delBtnMatch);
    assert.match(delBtnMatch[0], /data-variant="ghost-destructive"/);

    // Toggle pin switch and save
    findByTestId(mounted.tree, 'gateway-manage-pin-addr-ep_ts').props.onCheckedChange(true);
    mounted.rerender();
    await findByTestId(mounted.tree, 'gateway-address-subpage').props.onSubmit({ preventDefault: () => {} });
    await flush();
    mounted.rerender();
    assert.equal(updatedDraft?.routePolicy, 'pinned:ep_ts');

    // Re-open edit and remove address -> pops back to 05 with undo banner
    findByTestId(mounted.tree, 'gateway-manage-edit-addr-ep_ts').props.onClick();
    mounted.rerender();
    await findByTestId(mounted.tree, 'gateway-manage-del-addr-ep_ts').props.onClick();
    await flush();
    mounted.rerender();
    assert.equal(findByTestId(mounted.tree, 'gateway-address-subpage'), null);
    assert.ok(findByTestId(mounted.tree, 'gateway-manage-undo-banner'));
  } finally {
    mounted.unmount();
    setLocale('zh-CN');
  }
});

test('mobile gateway detail route policy (Scheme 2): clean row + bottom picker sheet with emphasized warnings, 2-step guide, and accurate hasRelay', async () => {
  setLocale('zh-CN');
  let updatedDraft = null;
  const directGw = {
    id: 'gw_direct_only',
    name: 'Local Box',
    url: 'http://192.168.1.20:9119',
    username: 'admin',
    hasStoredPassword: true,
    enabled: true,
    status: 'connected',
    routeKind: 'lan',
    activeRouteKind: 'lan',
    hasRelay: false,
    endpoints: [{ id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.20:9119', enabled: true }],
  };

  // Case 1: Signed out, no relay plugin
  let snap1 = makeSnapshot({ gateways: [directGw], relayAccount: { status: 'signed_out' } });
  const driver1 = createHookDriver({}, { shallowComponents: [Switch, OnboardingCloudAuthStep] });
  const mounted1 = driver1.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: snap1,
      actions: {
        onUpdateGateway: async (_id, draft) => {
          updatedDraft = draft;
          return { ok: true };
        },
      },
      gateway: dummyBinding,
      mobileShell: { onNestedNavChange: () => {}, onHeaderActionChange: () => {} },
    }),
  );
  try {
    findByTestId(mounted1.tree, 'gateway-manage-btn-gw_direct_only').props.onClick();
    mounted1.rerender();
    // Detail page MUST stay clean: no "未登录云账号..." inline clutter
    const detailHtml = renderToStaticMarkup(mounted1.tree);
    assert.match(detailHtml, /data-testid="gateway-manage-route-policy-row"/);
    assert.match(detailHtml, /接入路由/);
    assert.equal(detailHtml.includes('未登录云账号'), false, 'detail page must NOT display signed-out warning text');
    assert.equal(detailHtml.includes('gateway-mobile-relay-unavail-hint'), false);

    // Open route picker bottom sheet
    findByTestId(mounted1.tree, 'gateway-manage-route-policy-row').props.onClick();
    mounted1.rerender();
    const pickerHtml = renderToStaticMarkup(mounted1.tree);
    assert.match(pickerHtml, /data-testid="gateway-mobile-route-picker-sheet"/);
    assert.match(pickerHtml, /云端中继/);
    // Normal description always shown + unified Design 2.0 top notice bar (non-bold)
    assert.match(pickerHtml, /data-testid="gateway-mobile-route-notices"/);
    assert.match(pickerHtml, /强制全部流量通过端到端加密的 Cloud 中继隧道传输/);
    assert.match(pickerHtml, /data-testid="gateway-mobile-relay-unavail-hint"[^>]*font-normal[^>]*text-secondary-foreground/);
    assert.equal(pickerHtml.includes('text-warning'), false, 'top notice must follow calm Design 2.0 palette without warning yellow');
    assert.match(pickerHtml, /未登录云账号且网关未安装中继插件，暂不可选云端中继/);

    const relayOpt = findByTestId(mounted1.tree, 'gateway-route-opt-relay-only');
    assert.equal(relayOpt.props['aria-pressed'], false);
    assert.equal(relayOpt.props['data-option-disabled'], 'true');
    relayOpt.props.onClick();
    mounted1.rerender();
    assert.equal(updatedDraft, null, 'must not update routePolicy when relay is unavailable');

    // In-place transition to 2-step guide sheet
    const guideHtml = renderToStaticMarkup(mounted1.tree);
    assert.match(guideHtml, /data-testid="gateway-mobile-relay-guide-sheet"/);
    assert.equal(guideHtml.includes('data-testid="gateway-relay-guide-install-cmd"'), false);
    assert.match(guideHtml, /完成第 1 步登录后，将自动进入插件安装与绑定向导/);

    // Back button returns to picker sheet
    findByTestId(mounted1.tree, 'gateway-relay-guide-back-btn').props.onClick();
    mounted1.rerender();
    assert.match(renderToStaticMarkup(mounted1.tree), /data-testid="gateway-mobile-route-picker-sheet"/);

    // Re-enter guide & click login -> cloud-auth -> onAuthenticated returns to gateway manage subpage
    findByTestId(mounted1.tree, 'gateway-route-opt-relay-only').props.onClick();
    mounted1.rerender();
    findByTestId(mounted1.tree, 'gateway-relay-guide-login-btn').props.onClick();
    mounted1.rerender();
    assert.ok(findByTestId(mounted1.tree, 'gateway-cloud-auth-subpage'));
    const authStep = findAll(mounted1.tree, (n) => typeof n.props?.onAuthenticated === 'function')[0];
    assert.ok(authStep);
    snap1 = makeSnapshot({ gateways: [directGw], relayAccount: { status: 'signed_in', email: 'u@example.com' } });
    authStep.props.onAuthenticated();
    mounted1.rerender();
    assert.ok(findByTestId(mounted1.tree, 'gateway-manage-subpage-gw_direct_only'));
  } finally {
    mounted1.unmount();
  }

  // Case 1b: Plugin sheet login CTA when signed out & unbound
  const driver1b = createHookDriver({}, { shallowComponents: [Switch, OnboardingCloudAuthStep] });
  const mounted1b = driver1b.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: makeSnapshot({ gateways: [directGw], relayAccount: { status: 'signed_out' } }),
      actions: {},
      gateway: dummyBinding,
      mobileShell: { onNestedNavChange: () => {}, onHeaderActionChange: () => {} },
    }),
  );
  try {
    findByTestId(mounted1b.tree, 'gateway-manage-btn-gw_direct_only').props.onClick();
    mounted1b.rerender();
    findByTestId(mounted1b.tree, 'gateway-mobile-plugin-row').props.onClick();
    mounted1b.rerender();
    findByTestId(mounted1b.tree, 'gateway-plugin-sheet-login-btn').props.onClick();
    mounted1b.rerender();
    assert.ok(findByTestId(mounted1b.tree, 'gateway-cloud-auth-subpage'));
  } finally {
    mounted1b.unmount();
  }

  // Case 2: Signed in, cloud-synced direct-only instance (hasRelay: false, gwPubKeyHex: '') MUST NOT be misclassified as relay-enabled
  const syncedDirectGw = {
    ...directGw,
    installId: 'inst_sync_direct_1',
    relayInstanceId: 'cloud_direct_1',
    hasRelay: false,
  };
  const syncedDirectSnap = makeSnapshot({
    gateways: [syncedDirectGw],
    relayAccount: {
      status: 'signed_in',
      email: 'u@example.com',
      instances: [
        {
          instanceId: 'cloud_direct_1',
          installId: 'inst_sync_direct_1',
          hostname: 'local-box',
          gwPubKeyHex: '',
          hasRelay: false,
          endpoints: [{ id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.20:9119', enabled: true }],
          routePolicy: 'auto',
          activePopId: null,
          activePopRegion: null,
          activePopHealthy: false,
          online: false,
          deviceCount: 0,
        },
      ],
    },
  });
  const driver2 = createHookDriver({}, { shallowComponents: [Switch] });
  const mounted2 = driver2.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: syncedDirectSnap,
      actions: {},
      gateway: dummyBinding,
      mobileShell: { onNestedNavChange: () => {}, onHeaderActionChange: () => {} },
    }),
  );
  try {
    findByTestId(mounted2.tree, 'gateway-manage-btn-gw_direct_only').props.onClick();
    mounted2.rerender();
    findByTestId(mounted2.tree, 'gateway-manage-route-policy-row').props.onClick();
    mounted2.rerender();
    const pickerHtml2 = renderToStaticMarkup(mounted2.tree);
    assert.match(pickerHtml2, /强制全部流量通过端到端加密的 Cloud 中继隧道传输/);
    assert.match(pickerHtml2, /该网关尚未安装中继插件，暂不可选云端中继/);
    findByTestId(mounted2.tree, 'gateway-route-opt-relay-only').props.onClick();
    mounted2.rerender();
    const html2 = renderToStaticMarkup(mounted2.tree);
    assert.match(html2, /已完成/);
    assert.equal(html2.includes('data-testid="gateway-relay-guide-install-cmd"'), false);
    assert.match(html2, /安装插件/);
    setLocale('en-US');
    assert.equal(
      gatewayFeedback('No eligible route candidates for current route policy'),
      'No available address for the current access route. Switch route mode or add a direct address.',
    );
    setLocale('zh-CN');
    assert.equal(
      gatewayFeedback('No eligible route candidates for current route policy'),
      '当前接入路由下无可用地址，请切换接入路由或添加直连地址',
    );
    findByTestId(mounted2.tree, 'gateway-relay-guide-bind-btn').props.onClick();
    mounted2.rerender();
    assert.ok(findByTestId(mounted2.tree, 'gateway-mobile-direct-install-sheet'));
    assert.ok(findByTestId(mounted2.tree, 'cloud-bind-section'));
    assert.equal(findByTestId(mounted2.tree, 'gateway-relay-subpage'), null);
    findByTestId(mounted2.tree, 'gateway-manual-done').props.onClick();
    mounted2.rerender();
    assert.ok(findByTestId(mounted2.tree, 'gateway-manage-route-policy-row'));
  } finally {
    mounted2.unmount();
  }

  // Case 3: Signed in, plugin installed but not bound to current account
  const unboundInstalledGw = {
    ...directGw,
    pluginUpdate: { installed: true, phase: 'up_to_date', currentVersion: '0.3.2', autoUpdateSupported: true },
  };
  const driver3 = createHookDriver({}, { shallowComponents: [Switch] });
  const mounted3 = driver3.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: makeSnapshot({ gateways: [unboundInstalledGw] }),
      actions: {},
      gateway: dummyBinding,
      mobileShell: { onNestedNavChange: () => {}, onHeaderActionChange: () => {} },
    }),
  );
  try {
    findByTestId(mounted3.tree, 'gateway-manage-btn-gw_direct_only').props.onClick();
    mounted3.rerender();
    findByTestId(mounted3.tree, 'gateway-manage-route-policy-row').props.onClick();
    mounted3.rerender();
    const pickerHtml3 = renderToStaticMarkup(mounted3.tree);
    assert.match(pickerHtml3, /强制全部流量通过端到端加密的 Cloud 中继隧道传输/);
    assert.match(pickerHtml3, /已检测到中继插件，但尚未绑定到当前云账号/);
    findByTestId(mounted3.tree, 'gateway-route-opt-relay-only').props.onClick();
    mounted3.rerender();
    const html3 = renderToStaticMarkup(mounted3.tree);
    assert.equal(html3.includes('data-testid="gateway-relay-guide-install-cmd"'), false);
    assert.match(html3, /去绑定此网关/);
  } finally {
    mounted3.unmount();
  }

  // Case 4: Hybrid gateway with pinned direct endpoint shows emphasized pin warning & clears pin on switch
  const hybridGw = { ...makeGateways()[0], routePolicy: 'pinned:ep_lan' };
  const relayOnlyGw = {
    ...makeGateways()[0],
    id: 'gw_relay_only',
    relayInstanceId: 'inst-2',
    url: 'https://inst-2.relay.hermes.internal',
    endpoints: [],
  };
  const driver4 = createHookDriver({}, { shallowComponents: [Switch] });
  const mounted4 = driver4.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: makeSnapshot({ gateways: [hybridGw, relayOnlyGw] }),
      actions: {
        onUpdateGateway: async (_id, draft) => {
          updatedDraft = draft;
          return { ok: true };
        },
      },
      gateway: dummyBinding,
      mobileShell: { onNestedNavChange: () => {}, onHeaderActionChange: () => {} },
    }),
  );
  try {
    findByTestId(mounted4.tree, 'gateway-manage-btn-gw_studio').props.onClick();
    mounted4.rerender();
    assert.match(renderToStaticMarkup(mounted4.tree), /已首选/);
    findByTestId(mounted4.tree, 'gateway-manage-route-policy-row').props.onClick();
    mounted4.rerender();
    assert.match(renderToStaticMarkup(mounted4.tree), /data-testid="gateway-mobile-pinned-override-hint"/);
    assert.match(renderToStaticMarkup(mounted4.tree), /当前已首选指定直连地址，切换路由模式将取消首选/);
    findByTestId(mounted4.tree, 'gateway-route-opt-relay-only').props.onClick();
    await flush();
    assert.equal(updatedDraft?.routePolicy, 'relay-only');

    setLocale('en-US');
    mounted4.rerender();
    assert.match(renderToStaticMarkup(mounted4.tree), /Access route/);
    setLocale('zh-CN');
  } finally {
    mounted4.unmount();
  }

  // Case 5: Pure cloud relay gateway (0 direct endpoints) locks direct-only with normal copy + warning below & opens addresses
  let navState5 = null;
  const driver5 = createHookDriver({}, { shallowComponents: [Switch] });
  const mounted5 = driver5.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: makeSnapshot({ gateways: [relayOnlyGw] }),
      actions: {},
      gateway: dummyBinding,
      mobileShell: {
        onNestedNavChange: (nav) => { navState5 = nav; },
        onHeaderActionChange: () => {},
      },
    }),
  );
  try {
    findByTestId(mounted5.tree, 'gateway-manage-btn-gw_relay_only').props.onClick();
    mounted5.rerender();
    findByTestId(mounted5.tree, 'gateway-manage-route-policy-row').props.onClick();
    mounted5.rerender();
    const pickerHtml5 = renderToStaticMarkup(mounted5.tree);
    assert.match(pickerHtml5, /仅尝试局域网 \/ Tailscale \/ 公网直连/);
    assert.match(pickerHtml5, /data-testid="gateway-mobile-direct-unavail-hint"/);
    const directOpt = findByTestId(mounted5.tree, 'gateway-route-opt-direct-only');
    assert.equal(directOpt.props['aria-pressed'], false);
    assert.equal(directOpt.props['data-option-disabled'], 'true');
    directOpt.props.onClick();
    mounted5.rerender();
    assert.equal(navState5?.title, '直连地址');
  } finally {
    mounted5.unmount();
    setLocale('zh-CN');
  }

  // Case 6: Signed in + stale hasRelay: true + confirmed-missing plugin locks relay-only and opens direct install sheet
  const staleRelayMissingGw = {
    ...directGw,
    hasRelay: true,
    relayOnline: false,
    pluginUpdate: { installed: false, nativeManageSupported: true, phase: 'up_to_date', checkedAtMs: 1_000 },
  };
  const driver6 = createHookDriver({}, { shallowComponents: [Switch] });
  const mounted6 = driver6.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: makeSnapshot({ gateways: [staleRelayMissingGw] }),
      actions: { onStartDirectRelayInstall: async () => {} },
      gateway: dummyBinding,
      mobileShell: { onNestedNavChange: () => {}, onHeaderActionChange: () => {} },
    }),
  );
  try {
    findByTestId(mounted6.tree, 'gateway-manage-btn-gw_direct_only').props.onClick();
    mounted6.rerender();
    findByTestId(mounted6.tree, 'gateway-manage-route-policy-row').props.onClick();
    mounted6.rerender();
    const pickerHtml6 = renderToStaticMarkup(mounted6.tree);
    assert.match(pickerHtml6, /data-testid="gateway-mobile-relay-unavail-hint"/);
    assert.match(pickerHtml6, /该网关尚未安装中继插件/);
    const relayOpt6 = findByTestId(mounted6.tree, 'gateway-route-opt-relay-only');
    assert.equal(relayOpt6.props['data-option-disabled'], 'true');
    relayOpt6.props.onClick();
    mounted6.rerender();
    assert.ok(findByTestId(mounted6.tree, 'gateway-mobile-direct-install-sheet'));
  } finally {
    mounted6.unmount();
    setLocale('zh-CN');
  }
});
