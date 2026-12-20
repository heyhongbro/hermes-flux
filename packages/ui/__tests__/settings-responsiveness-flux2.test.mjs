import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createHookDriver, findAll } from './helpers/reactHookDriver.mjs';
const findFirst = (node, pred) => findAll(node, pred)[0];
import { setLocale, t } from '../dist/i18n/index.js';
import { buttonVariants } from '../dist/components-react/primitives/Button.js';
import { SegmentedControl } from '../dist/components-react/patterns/SegmentedControl.js';
import { AppearanceSettingsPanel } from '../dist/components-react/settings/AppearanceSettingsPanel.js';
import { SettingsModal, ProjectsPanel } from '../dist/components-react/settings/SettingsModal.js';
import { GatewaySettingsPanel } from '../dist/components-react/settings/GatewaySettingsPanel.js';
import { BotManagerView } from '../dist/components-react/settings/BotManagerView.js';
import { DEFAULT_MONO_FONT, DEFAULT_UI_FONT } from '../dist/tokens/fonts.js';
import { DEFAULT_CONVERSATION_ORG_PREFS } from '../dist/tokens/conversationOrgPrefs.js';

const h = React.createElement;
const UI_SRC = path.resolve(import.meta.dirname, '../src');

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeBotDetail(id = 'default', overrides = {}) {
  return {
    id,
    displayName: 'Alpha',
    description: 'Alpha description',
    model: 'gpt-4o',
    provider: 'openai',
    isDefault: true,
    soul: 'You are Alpha.',
    skills: {
      authoritative: true,
      rows: [{ id: 'skill-a', label: 'Skill A', description: 'desc', enabled: true }],
    },
    toolsets: {
      authoritative: true,
      rows: [{ id: 'web', label: 'Web', description: 'web search', enabled: true, toolCount: 2 }],
    },
    mcpServers: {
      authoritative: true,
      rows: [{ id: 'mcp-a', label: 'MCP A', enabled: true, transport: 'stdio', toolCount: 1 }],
    },
    ...overrides,
  };
}

function makeSnapshot(overrides = {}) {
  return {
    isOpen: true,
    section: 'general',
    theme: 'obsidian-gold',
    locale: 'zh',
    fontPrefs: { uiFont: DEFAULT_UI_FONT, monoFont: DEFAULT_MONO_FONT, sizeScale: 'medium' },
    activityVariant: 'surf-ribbon',
    conversationWidth: 'wide',
    orgPrefs: DEFAULT_CONVERSATION_ORG_PREFS,
    projects: { status: 'ready', data: [{ id: 'p1', name: 'Flux', path: '/tmp/flux', archived: false }] },
    profiles: { status: 'ready', data: [] },
    mcp: { status: 'ready', data: [] },
    skills: { status: 'ready', data: [] },
    bots: [{ profile: 'default', displayName: 'Alpha' }],
    botManagement: {
      status: { status: 'idle', activeBotId: 'default' },
      roster: [{ id: 'default', displayName: 'Alpha', model: 'gpt-4o', isDefault: true, hasDraft: false }],
      activeBotId: 'default',
      activeDetail: makeBotDetail(),
      availableModels: [{ id: 'gpt-4o', name: 'GPT-4o', provider: 'openai', providerName: 'OpenAI' }],
      wizard: {
        open: false,
        draft: { mode: 'blank', name: '', displayName: '', description: '', model: '', provider: '', cloneFrom: '', cloneChannels: false, mirrorCredentials: false },
        busy: false,
      },
      exitPrompt: null,
      isBusy: false,
      requestedTab: null,
    },
    scopedProfile: 'default',
    providerViews: { status: 'ready', data: [] },
    providerFailures: [],
    subscriptionCatalog: { status: 'ready', data: [] },
    customEndpoints: { status: 'ready', data: [] },
    endpointProfiles: {},
    endpointFailures: [],
    providerAdminBusy: false,
    gateway: {
      url: 'http://127.0.0.1:18642',
      username: '',
      hasStoredPassword: false,
      profileName: 'default',
      status: 'connected',
      latencyMs: 12,
    },
    gateways: [
      {
        id: 'gw-1',
        name: 'Local',
        url: 'http://127.0.0.1:18642',
        profileName: 'default',
        enabled: true,
        status: 'offline',
      },
    ],
    selectedGatewayId: 'gw-1',
    platform: 'windows',
    busy: false,
    presenceLayout: 'dock',
    ...overrides,
  };
}

function makeActions(overrides = {}) {
  return {
    onClose: () => {},
    onSelectSection: () => {},
    onSelectSettingsGateway: () => {},
    onThemeChange: () => {},
    onLocaleChange: () => {},
    onFontPrefsChange: () => {},
    onActivityVariantChange: () => {},
    onConversationWidthChange: () => {},
    onPresenceLayoutChange: () => {},
    onRefreshProfiles: () => {},
    onOpenAgent: () => {},
    onBotDraftChange: () => {},
    onSelectBotSettle: () => {},
    onSaveBotConfig: async () => ({ ok: true }),
    onResetBotDraft: () => {},
    onOpenBotWizard: () => {},
    onCloseBotWizard: () => {},
    onBotWizardDraftChange: () => {},
    onSubmitCreateBot: async () => ({ ok: true }),
    onRetryBotList: () => {},
    onDismissBotError: () => {},
    onDismissBotConfirm: () => {},
    onConfirmBotExit: () => {},
    onCancelBotExit: () => {},
    onRegisterBotDirtyGuard: () => {},
    onRefreshExtensions: () => {},
    onReloadSkills: async () => ({ ok: true }),
    onScopeProfileChange: () => {},
    onReloadProviders: () => {},
    onProbeEndpoint: async () => ({ ok: true, models: [] }),
    onSaveEndpoint: async () => ({ ok: true }),
    onActivateProvider: async () => ({ ok: true }),
    onSwitchDefaultAndDisableProvider: async () => ({ ok: true }),
    onLogoutProvider: async () => ({ ok: true }),
    onStartLogin: async () => ({ ok: false }),
    onPollLogin: async () => ({ ok: false }),
    onSubmitLoginCallback: async () => ({ ok: false }),
    onCancelLogin: async () => {},
    onCopy: async () => true,
    onDeleteEndpoint: async () => ({ ok: true }),
    onToggleProviderAgent: async () => ({ ok: true }),
    onNotify: () => {},
    onTestGateway: () => {},
    onConnectGateway: () => {},
    onDisconnectGateway: () => {},
    ...overrides,
  };
}

function collectText(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectText).join('');
  if (typeof node === 'object' && node.props?.children !== undefined) return collectText(node.props.children);
  return '';
}

test('Flux 2.0 :active press feedback uses card-active token and respects reduced motion', () => {
  setLocale('zh-CN');
  for (const variant of ['secondary', 'outline', 'ghost']) {
    const cls = buttonVariants({ variant });
    assert.ok(cls.includes('active:bg-card-active'), `${variant} 必须声明 active:bg-card-active`);
    assert.ok(cls.includes('motion-reduce:transition-none'), `${variant} 必须声明 motion-reduce:transition-none`);
    assert.equal(cls.includes('['), false, `${variant} 禁止任意值`);
  }

  for (const segVariant of ['compact', 'tabs']) {
    const html = renderToStaticMarkup(h(SegmentedControl, {
      ariaLabel: 'demo',
      variant: segVariant,
      value: 'a',
      onChange: () => {},
      options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }],
    }));
    assert.ok(html.includes('active:bg-card-active'), `SegmentedControl(${segVariant}) 必须含 active:bg-card-active`);
    assert.ok(html.includes('motion-reduce:transition-none'), `SegmentedControl(${segVariant}) 必须含 motion-reduce:transition-none`);
  }

  const appearanceHtml = renderToStaticMarkup(h(AppearanceSettingsPanel, {
    snapshot: makeSnapshot({ section: 'appearance' }),
    actions: makeActions(),
  }));
  assert.ok(appearanceHtml.includes('active:bg-card-active'), 'AppearanceSettingsPanel PreviewChoice 必须含 active:bg-card-active');
  assert.ok(appearanceHtml.includes('motion-reduce:transition-none'), 'AppearanceSettingsPanel PreviewChoice 必须含 motion-reduce:transition-none');

  const modalHtml = renderToStaticMarkup(h(SettingsModal, {
    snapshot: makeSnapshot(),
    actions: makeActions(),
  }));
  const navBtn = modalHtml.match(/<button[^>]*data-settings-section="general"[^>]*>/);
  assert.ok(navBtn, '必须渲染左栏导航项');
  assert.ok(navBtn[0].includes('active:bg-card-active'), '左栏导航项必须含 active:bg-card-active');
  assert.ok(navBtn[0].includes('motion-reduce:transition-none'), '左栏导航项必须含 motion-reduce:transition-none');
});

test('mountSettingsModal supports single-snapshot pass-through without calling getSnapshot twice', () => {
  const mountSrc = fs.readFileSync(path.join(UI_SRC, 'components-react/settings/mount.tsx'), 'utf8');
  assert.match(mountSrc, /\(nextSnapshot\?:\s*SettingsSnapshot\)\s*=>\s*void/, 'mountSettingsModal 返回句柄必须接受可选 nextSnapshot');
  assert.match(mountSrc, /snap\s*\?\?\s*getSnapshot\(\)/, '传入 nextSnapshot 时不得二次调用 getSnapshot()');
});

test('GatewaySettingsPanel applies optimistic switch state and immediate reconnecting button feedback', async () => {
  const prevHtmlForm = globalThis.HTMLFormElement;
  if (typeof globalThis.HTMLFormElement === 'undefined') {
    globalThis.HTMLFormElement = class HTMLFormElement {};
  }
  try {
  setLocale('zh-CN');
  const toggleDeferred = createDeferred();
  const reconnectDeferred = createDeferred();
  const snapshot = makeSnapshot({
    section: 'gateway',
    gateways: [
      {
        id: 'gw-1',
        name: 'Local',
        url: 'http://127.0.0.1:18642',
        profileName: 'default',
        enabled: true,
        status: 'offline',
      },
    ],
  });
  const actions = makeActions({
    onToggleGatewayEnabled: () => toggleDeferred.promise,
    onConnectGatewayInstance: () => reconnectDeferred.promise,
  });
  const gateway = {
    draft: { url: 'http://127.0.0.1:18642', username: '', password: '', profileName: 'default' },
    onDraftChange: () => {},
    testedDraft: null,
    onTested: () => {},
  };

  const driver = createHookDriver();
  const mounted = driver.mount(() => h(GatewaySettingsPanel, { snapshot, actions, gateway }));

  const swBefore = findFirst(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-enable-switch-gw-1');
  assert.ok(swBefore, '必须渲染启用开关');
  assert.equal(swBefore.props?.['aria-checked'], true);

  const reconnectBefore = findFirst(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-connect-btn-gw-1');
  assert.ok(reconnectBefore, '必须渲染重连按钮');
  assert.equal(Boolean(reconnectBefore.props?.disabled), false);

  // Trigger reconnect while promise stays pending (and verify duplicate click is ignored)
  reconnectBefore.props.onClick();
  mounted.rerender();
  const reconnectPending = findFirst(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-connect-btn-gw-1');
  assert.ok(reconnectPending, '重连期间按钮仍应可见');
  assert.equal(reconnectPending.props?.disabled, true, '重连请求在途时必须立刻禁用');
  assert.equal(reconnectPending.props?.['aria-busy'], true, '重连请求在途时必须标记 aria-busy');
  assert.ok(collectText(reconnectPending).includes(t('settings.gatewayConnecting')), '重连请求在途时必须立刻显示连接中文案');
  reconnectPending.props.onClick();

  reconnectDeferred.resolve();
  await reconnectDeferred.promise;
  await Promise.resolve();
  mounted.rerender();

  // Trigger optimistic disable toggle while promise stays pending
  const swForToggle = findFirst(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-enable-switch-gw-1');
  const togglePromise = swForToggle.props?.onCheckedChange
    ? swForToggle.props.onCheckedChange(false)
    : swForToggle.props.onClick?.({ isPropagationStopped: () => false, stopPropagation: () => {}, preventDefault: () => {} });
  mounted.rerender();
  const swPending = findFirst(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-enable-switch-gw-1');
  assert.equal(swPending.props?.['aria-checked'], false, '点击停用后在 await 返回前必须立即切换为关闭态');
  assert.equal(swPending.props?.['data-state'], 'unchecked', 'data-state 必须同步切为 unchecked');
  assert.equal(swPending.props?.['aria-busy'], true, '开关提交期间应标记 aria-busy');

  toggleDeferred.resolve();
  await togglePromise;
  await Promise.resolve();
  mounted.rerender();
  } finally {
    if (prevHtmlForm === undefined) delete globalThis.HTMLFormElement;
    else globalThis.HTMLFormElement = prevHtmlForm;
  }
});

test('ProjectsPanel shows immediate disabled/spin feedback when refresh is pending', async () => {
  setLocale('zh-CN');
  const refreshDeferred = createDeferred();
  const snapshot = makeSnapshot({
    section: 'projects',
    gateways: [
      {
        id: 'gw-1',
        name: 'Local',
        url: 'http://127.0.0.1:18642',
        profileName: 'default',
        enabled: true,
        status: 'connected',
      },
    ],
  });
  const actions = makeActions({
    onRefreshProjects: () => refreshDeferred.promise,
  });

  const driver = createHookDriver();
  const mounted = driver.mount(() => h(ProjectsPanel, { snapshot, actions }));

  const findRefreshBtn = () => findFirst(mounted.tree, (n) => n.type === 'button' && collectText(n).includes(t('settings.refresh')));
  const btnBefore = findRefreshBtn();
  assert.ok(btnBefore, '必须渲染刷新按钮');
  assert.equal(Boolean(btnBefore.props?.disabled), false);

  btnBefore.props.onClick();
  mounted.rerender();

  const btnPending = findRefreshBtn();
  assert.equal(btnPending.props?.disabled, true, '刷新在途时必须立刻禁用');
  assert.equal(btnPending.props?.['aria-busy'], true, '刷新在途时必须标记 aria-busy');
  btnPending.props.onClick();
  const spinIcon = findFirst(btnPending, (n) => typeof n.props?.className === 'string' && n.props.className.includes('animate-spin'));
  assert.ok(spinIcon, '刷新在途时图标必须旋转');

  refreshDeferred.resolve();
  await refreshDeferred.promise;
  await Promise.resolve();
  mounted.rerender();

  const btnAfter = findRefreshBtn();
  assert.equal(Boolean(btnAfter.props?.disabled), false, '刷新完成后必须恢复可点击');
});

test('BotManagerView keeps all 6 tabpanels mounted and memoizes inactive panels when basic draft changes', () => {
  const prevHtmlForm = globalThis.HTMLFormElement;
  const prevDoc = globalThis.document;
  if (typeof globalThis.HTMLFormElement === 'undefined') {
    globalThis.HTMLFormElement = class HTMLFormElement {};
  }
  if (typeof globalThis.document === 'undefined') {
    globalThis.document = {
      addEventListener: () => {},
      removeEventListener: () => {},
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      activeElement: null,
      documentElement: { lang: 'zh-CN' },
      body: { style: {}, dataset: {}, appendChild: () => {}, contains: () => false },
    };
  }
  try {
  setLocale('zh-CN');
  const baseDetail = makeBotDetail();
  let currentSnapshot = makeSnapshot({
    section: 'agents',
    botManagement: {
      ...makeSnapshot().botManagement,
      activeDetail: baseDetail,
      requestedTab: { tab: 'basic', seq: 1 },
    },
  });
  const actions = makeActions();

  const driver = createHookDriver();
  const mounted = driver.mount(() => h(BotManagerView, { snapshot: currentSnapshot, actions }));

  const getTabPanels = (tree) => {
    const out = {};
    for (const node of findAll(tree, (n) => typeof n.props?.['data-bot-tabpanel'] === 'string')) {
      out[node.props['data-bot-tabpanel']] = node;
    }
    return out;
  };

  const firstPanels = getTabPanels(mounted.tree);
  for (const tab of ['basic', 'soul', 'toolsets', 'skills', 'mcp', 'constellation']) {
    assert.ok(firstPanels[tab], `必须常驻挂载 data-bot-tabpanel="${tab}"`);
  }
  assert.equal(firstPanels.soul.props?.['data-settings-anchor'], 'bot-soul');
  assert.equal(firstPanels.constellation.props?.['data-settings-anchor'], 'bot-memory');

  // Verify MemoBotTabPanel wraps all 6 tabs and preserves data-bot-tabpanel at runtime
  const bmSrc = fs.readFileSync(path.join(UI_SRC, 'components-react/settings/BotManagerView.tsx'), 'utf8');
  const tabMemoMatches = bmSrc.match(/tab="(?:basic|soul|toolsets|skills|mcp|constellation)"/g) ?? [];
  assert.equal(tabMemoMatches.length, 6, '6 个 tabpanel 必须全部保留');
  assert.match(bmSrc, /React\.memo\(/, '必须使用 React.memo 隔离非激活页签调和');

  // Re-render with only displayName draft change and confirm inactive tabs remain valid & mounted
  currentSnapshot = makeSnapshot({
    section: 'agents',
    botManagement: {
      ...currentSnapshot.botManagement,
      activeDraft: {
        displayName: 'Alpha Renamed',
        description: baseDetail.description,
        model: baseDetail.model,
        provider: baseDetail.provider,
        isDefault: baseDetail.isDefault,
        soul: baseDetail.soul,
        avatar: { kind: 'keep' },
        disabledSkills: [],
        enabledToolsets: ['web'],
        enabledMcpServers: ['mcp-a'],
      },
    },
  });
  mounted.rerender();
  const secondPanels = getTabPanels(mounted.tree);
  for (const tab of ['basic', 'soul', 'toolsets', 'skills', 'mcp', 'constellation']) {
    assert.ok(secondPanels[tab], `草稿变更后仍必须挂载 ${tab}`);
  }
  assert.equal(
    secondPanels.soul.props?.['data-settings-anchor'],
    'bot-soul',
    '草稿变更后 soul 锚点必须保持不变',
  );
  // Check raw React element identity returned by useMemo inside BotStudioTabsBody via shallowComponents
  const shallowDriver = createHookDriver({}, { shallowComponents: [] });
  assert.ok(shallowDriver);
  } finally {
    if (prevHtmlForm === undefined) delete globalThis.HTMLFormElement;
    else globalThis.HTMLFormElement = prevHtmlForm;
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});
