/**
 * Settings Button Design System Consistency Tests
 * (packages/ui/__tests__/settings-button-system.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLocale, t } from '../dist/i18n/index.js';
import {
  GatewaySettingsPanel,
  ProvidersAdminPanel,
  AddProviderDialog,
  CreateProjectDialog,
  ProjectDirectoryPicker,
  McpAddDialog,
  SkillInstallDialog,
  BotManagerView,
} from '../dist/components-react/settings/index.js';
import { ProjectsPanel } from '../dist/components-react/settings/SettingsModal.js';
import { ModelPickerDialog } from '../dist/components-react/settings/ModelPicker.js';

function createHookDriver() {
  const slots = new Map();
  let cursor = 0;
  let currentMount = null;

  function resolve(node) {
    if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') {
      return node;
    }
    if (Array.isArray(node)) return node.map(resolve);
    if (typeof node !== 'object') return node;
    const tpe = node.type;
    if (typeof tpe === 'symbol') {
      return { ...node, props: { ...node.props, children: resolve(node.props?.children) } };
    }
    if (tpe && typeof tpe === 'object' && (tpe.$$typeof === Symbol.for('react.context') || tpe.$$typeof === Symbol.for('react.provider'))) {
      const ctx = tpe._context ?? tpe;
      const prev = ctx._currentValue;
      ctx._currentValue = node.props?.value;
      try {
        return { ...node, props: { ...node.props, children: resolve(node.props?.children) } };
      } finally {
        ctx._currentValue = prev;
      }
    }
    const fn = tpe && typeof tpe === 'object' && tpe.$$typeof === Symbol.for('react.memo') ? tpe.type : tpe;
    if (typeof fn === 'function') {
      return resolve(fn(node.props ?? {}));
    }
    if (tpe && typeof tpe === 'object' && tpe.$$typeof === Symbol.for('react.forward_ref')) {
      return resolve(tpe.render(node.props ?? {}, null));
    }
    if (node.props && 'children' in node.props) {
      return { ...node, props: { ...node.props, children: resolve(node.props.children) } };
    }
    return node;
  }

  function findAll(node, pred, acc = []) {
    if (!node || typeof node !== 'object') return acc;
    if (Array.isArray(node)) {
      for (const item of node) findAll(item, pred, acc);
      return acc;
    }
    if (pred(node)) acc.push(node);
    if (node.props?.children) findAll(node.props.children, pred, acc);
    return acc;
  }

  const hooks = {
    useState(init) {
      const idx = cursor++;
      if (!slots.has(idx)) slots.set(idx, typeof init === 'function' ? init() : init);
      const setState = (val) => {
        const next = typeof val === 'function' ? val(slots.get(idx)) : val;
        slots.set(idx, next);
      };
      return [slots.get(idx), setState];
    },
    useRef(init) {
      const idx = cursor++;
      if (!slots.has(idx)) slots.set(idx, { current: init });
      return slots.get(idx);
    },
    useEffect() {},
    useLayoutEffect() {},
    useMemo(fn) {
      return fn();
    },
    useCallback(fn) {
      return fn;
    },
    useContext(ctx) {
      return ctx?._currentValue;
    },
    useId() {
      return ':r0:';
    },
  };

  function mount(renderFn) {
    const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
    const prev = internals.H;
    currentMount = { tree: null };
    const rerender = () => {
      cursor = 0;
      internals.H = hooks;
      try {
        currentMount.tree = resolve(renderFn());
      } finally {
        internals.H = prev;
      }
      return currentMount.tree;
    };
    rerender();
    return { get tree() { return currentMount.tree; }, rerender, findAll: (pred) => findAll(currentMount.tree, pred) };
  }

  return { mount };
}

function makeSnapshot(extra = {}) {
  return {
    open: true,
    section: 'general',
    busy: false,
    platform: 'win32',
    appVersion: '0.1.0',
    language: 'zh-CN',
    skin: 'obsidian-dark',
    fontScale: 'md',
    gateway: { status: 'connected', url: 'https://gw.example.com', username: 'u', hasStoredPassword: true, profileName: 'default', latencyMs: 12 },
    gateways: [
      { id: 'gw-1', name: 'Primary', url: 'https://gw.example.com', username: 'u', profileName: 'default', enabled: true, status: 'connected', isDefault: true, latencyMs: 12 },
    ],
    projects: { status: 'ready', data: [] },
    providers: { status: 'ready', data: [] },
    providerViews: { status: 'ready', data: [] },
    models: { status: 'ready', data: [] },
    customEndpoints: { status: 'ready', data: [] },
    providerFailures: [],
    endpointProfiles: [],
    bots: [{ profile: 'default', displayName: '大总管' }],
    botManagement: {
      status: 'ready',
      activeBotId: 'default',
      availableModels: ['deepseek-chat'],
      roster: [{ id: 'default', name: '大总管', isDefault: true, model: 'deepseek-chat' }],
      activeDetail: {
        id: 'default',
        name: '大总管',
        toolsets: { authoritative: true, rows: [] },
        skills: { authoritative: true, rows: [{ id: 'sk1', label: 'Skill 1', enabled: true }] },
        mcpServers: { authoritative: true, rows: [{ id: 'm1', label: 'MCP 1', enabled: true }] },
      },
      activeDraft: {
        id: 'default',
        displayName: '大总管',
        model: 'deepseek-chat',
        avatar: { kind: 'unchanged' },
        disabledSkills: [],
        enabledToolsets: [],
        enabledMcpServers: ['m1'],
        soul: '',
      },
      dirty: true,
      saving: false,
    },
    ...extra,
  };
}

const noopActions = {
  onClose() {},
  onSelectSection() {},
  onLanguageChange() {},
  onSkinChange() {},
  onFontScaleChange() {},
  onTestGateway() {},
  onConnectGateway() {},
  onDisconnectGateway() {},
  onCopy: async () => {},
  onNotify() {},
  onRefreshProjects() {},
  onCreateProject: async () => ({ ok: true }),
  onSelectBotSettle() {},
  onBotDraftChange() {},
  onResetBotDraft() {},
  onSaveBot: async () => ({ ok: true }),
  onInstallSkill: async () => ({ ok: true }),
  onAddMcpServer: async () => ({ ok: true }),
};

function matchButton(html, testId) {
  const escaped = testId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = html.match(new RegExp(`<button[^>]*data-testid="${escaped}"[^>]*>`, 'i'));
  return m ? m[0] : '';
}

test('GatewaySettingsPanel: primary add CTA, ghost form cancel, and xs inline remove confirm', () => {
  setLocale('zh-CN');
  const gateway = { draft: { url: '', username: '', password: '', profileName: 'default' }, onDraftChange() {}, testedDraft: null, onTested() {} };
  const actions = { ...noopActions, onAddGateway: async () => ({ ok: true }), onRemoveGateway: async () => ({ ok: true }) };

  const html = renderToStaticMarkup(
    React.createElement(GatewaySettingsPanel, { snapshot: makeSnapshot(), actions, gateway }),
  );
  const addBtn = matchButton(html, 'gateway-add-btn');
  assert.ok(addBtn.includes('data-variant="outline"'), '添加网关按钮应为克制轮廓态 outline');
  assert.ok(addBtn.includes('h-7'), '添加网关按钮应为紧凑 xs (h-7)');

  const driver = createHookDriver();
  const mounted = driver.mount(() =>
    React.createElement(GatewaySettingsPanel, { snapshot: makeSnapshot(), actions, gateway }),
  );
  mounted.findAll((n) => n.props?.['data-testid'] === 'gateway-add-btn')[0].props.onClick();
  mounted.rerender();
  const cancelBtn = mounted.findAll((n) => n.props?.['data-testid'] === 'gateway-form-cancel')[0];
  assert.equal(cancelBtn.props['data-variant'], 'ghost', '网关编辑表单取消按钮应为 ghost');
  assert.ok(String(cancelBtn.props.className).includes('h-8'), '网关编辑表单取消按钮应为 sm (h-8)');
  cancelBtn.props.onClick();
  mounted.rerender();

  mounted.findAll((n) => n.props?.['data-testid'] === 'gateway-remove-btn-gw-1')[0].props.onClick();
  mounted.rerender();
  const confirmBar = mounted.findAll((n) => n.props?.['data-testid'] === 'gateway-remove-confirm-gw-1')[0];
  const barBtns = [];
  (function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node.type === 'button') barBtns.push(node);
    if (node.props?.children) walk(node.props.children);
  })(confirmBar);
  assert.equal(barBtns.length, 2);
  assert.equal(barBtns[0].props['data-variant'], 'ghost');
  assert.ok(String(barBtns[0].props.className).includes('h-7'));
  assert.equal(barBtns[1].props['data-variant'], 'destructive');
  assert.ok(String(barBtns[1].props.className).includes('h-7'));
});

test('ProvidersAdminPanel & ProjectsPanel: unified primary header CTA and clean ghost row buttons', () => {
  setLocale('zh-CN');
  const providersHtml = renderToStaticMarkup(
    React.createElement(ProvidersAdminPanel, { snapshot: makeSnapshot({ section: 'providers' }), actions: noopActions }),
  );
  const addProviderMatch = providersHtml.match(new RegExp(`<button[^>]*>[\\s\\S]*?${t('settings.providerAdd')}</button>`));
  assert.ok(addProviderMatch?.[0].includes('data-variant="outline"'), '添加提供商按钮应为克制轮廓态 outline');
  assert.ok(addProviderMatch?.[0].includes('h-7'), '添加提供商按钮应为紧凑 xs (h-7)');
  assert.equal(providersHtml.includes('font-normal tracking-normal'), false, '提供商行内 ghost 按钮不应重复写 font-normal tracking-normal');

  const projectsHtml = renderToStaticMarkup(
    React.createElement(ProjectsPanel, { snapshot: makeSnapshot({ section: 'projects' }), actions: noopActions }),
  );
  const createProjectBtn = matchButton(projectsHtml, 'settings-project-open-create-btn');
  assert.ok(createProjectBtn.includes('data-variant="outline"'), '新建项目按钮应为克制轮廓态 outline');
  assert.ok(createProjectBtn.includes('h-7'), '新建项目按钮应为紧凑 xs (h-7)');
  const refreshMatch = projectsHtml.match(new RegExp(`<button[^>]*>[\\s\\S]*?${t('settings.refresh')}</button>`));
  assert.ok(refreshMatch?.[0].includes('data-variant="outline"'), '项目刷新按钮应为 outline');
  assert.ok(refreshMatch?.[0].includes('h-7'), '项目刷新按钮应为紧凑 xs (h-7)');
});

test('CreateProjectDialog & ProjectDirectoryPicker: icon-xs close, ghost cancel, icon-sm refresh', () => {
  setLocale('zh-CN');
  const createHtml = renderToStaticMarkup(
    React.createElement(CreateProjectDialog, {
      open: true,
      variant: 'desktop',
      isConnected: true,
      onClose() {},
      onCreateProject: async () => ({ ok: true }),
    }),
  );
  const closeMatch = createHtml.match(new RegExp(`<button[^>]*aria-label="${t('settings.close')}"[^>]*>`));
  assert.ok(closeMatch?.[0].includes('data-variant="ghost"'));
  assert.ok(closeMatch?.[0].includes('size-7'), '弹窗右上角关闭 X 应统一为 icon-xs (size-7)');

  const cancelMatch = createHtml.match(new RegExp(`<button[^>]*>${t('common.cancel')}</button>`));
  assert.ok(cancelMatch?.[0].includes('data-variant="ghost"'), 'CreateProjectDialog 取消按钮应为 ghost');
  assert.ok(cancelMatch?.[0].includes('h-8'));

  const submitBtn = matchButton(createHtml, 'settings-project-add-btn');
  assert.ok(submitBtn.includes('data-variant="default"'));
  assert.ok(submitBtn.includes('h-8'));

  const pickerHtml = renderToStaticMarkup(
    React.createElement(ProjectDirectoryPicker, {
      variant: 'desktop',
      value: '',
      isConnected: true,
      onBrowse: async () => ({ ok: true, rootPath: '/opt', entries: [] }),
      onSelectPath() {},
    }),
  );
  const refreshBtn = matchButton(pickerHtml, 'dir-picker-refresh');
  assert.ok(refreshBtn.includes('data-variant="outline"'));
  assert.ok(refreshBtn.includes('size-8'), '桌面端目录树刷新图标按钮应为 icon-sm (size-8)');
});

test('Settings dialogs (AddProvider, McpAdd, SkillInstall, ModelPicker): outline probe & ghost footers', () => {
  setLocale('zh-CN');
  const addProviderHtml = renderToStaticMarkup(
    React.createElement(AddProviderDialog, {
      open: true,
      onClose() {},
      bots: [{ profile: 'default', displayName: '大总管' }],
      defaultProfile: 'default',
      snapshot: makeSnapshot({ section: 'providers' }),
      actions: noopActions,
      editing: { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', models: ['deepseek-chat'], apiMode: '', hasApiKey: true, isCurrent: true },
      editingProfiles: ['default'],
    }),
  );
  const probeMatch = addProviderHtml.match(new RegExp(`<button[^>]*>${t('settings.customEndpointTest')}</button>`));
  assert.ok(probeMatch?.[0].includes('data-variant="outline"'), '连通性测试按钮应为 outline 而非 secondary');
  const providerCancel = addProviderHtml.match(new RegExp(`<button[^>]*>${t('settings.cancel')}</button>`));
  assert.ok(providerCancel?.[0].includes('data-variant="ghost"'));

  const mcpHtml = renderToStaticMarkup(
    React.createElement(McpAddDialog, {
      open: true,
      targetProfile: 'default',
      targetLabel: '大总管',
      installedNames: new Set(),
      onClose() {},
      onNotify() {},
    }),
  );
  const mcpCancel = mcpHtml.match(new RegExp(`<button[^>]*>${t('settings.cancel')}</button>`));
  assert.ok(mcpCancel?.[0].includes('data-variant="ghost"'), 'McpAddDialog 取消按钮应为 ghost');

  const skillHtml = renderToStaticMarkup(
    React.createElement(SkillInstallDialog, {
      open: true,
      targetProfile: 'default',
      installedNames: new Set(),
      onClose() {},
      onNotify() {},
    }),
  );
  const skillClose = skillHtml.match(new RegExp(`<button[^>]*>${t('settings.close')}</button>`));
  assert.ok(skillClose?.[0].includes('data-variant="ghost"'), 'SkillInstallDialog 关闭按钮应为 ghost');

  const modelHtml = renderToStaticMarkup(
    React.createElement(ModelPickerDialog, {
      open: true,
      onClose() {},
      title: 'DeepSeek',
      subtitle: 'Models',
      providerName: 'DeepSeek',
      models: ['deepseek-chat'],
    }),
  );
  const modelClose = modelHtml.match(new RegExp(`<button[^>]*>${t('settings.close')}</button>`));
  assert.ok(modelClose?.[0].includes('data-variant="ghost"'), 'ModelPickerDialog 关闭按钮应为 ghost');
});

test('BotManagerView: sm primary install/add CTAs and sm save dock buttons', () => {
  setLocale('zh-CN');
  const botHtml = renderToStaticMarkup(
    React.createElement(BotManagerView, { snapshot: makeSnapshot({ section: 'agents' }), actions: noopActions }),
  );
  const skillBtn = botHtml.match(/<button[^>]*data-bot-install-skill="true"[^>]*>/i)?.[0] ?? '';
  assert.ok(skillBtn.includes('data-variant="default"'), '安装技能按钮应为 default');
  assert.ok(skillBtn.includes('h-8'), '安装技能按钮应为 sm (h-8)');

  const mcpBtn = botHtml.match(/<button[^>]*data-bot-add-mcp="true"[^>]*>/i)?.[0] ?? '';
  assert.ok(mcpBtn.includes('data-variant="default"'), '添加 MCP 按钮应为 default');
  assert.ok(mcpBtn.includes('h-8'), '添加 MCP 按钮应为 sm (h-8)');

  const dockIdx = botHtml.indexOf('data-bot-save-dock="true"');
  assert.ok(dockIdx >= 0);
  const dockSlice = botHtml.slice(dockIdx, dockIdx + 2500);
  const resetMatch = dockSlice.match(new RegExp(`<button[^>]*>${t('bot.resetBtn')}</button>`));
  const saveMatch = dockSlice.match(new RegExp(`<button[^>]*>${t('bot.saveBtn')}</button>`));
  assert.ok(resetMatch?.[0].includes('data-variant="ghost"') && resetMatch?.[0].includes('h-8'));
  assert.ok(saveMatch?.[0].includes('data-variant="default"') && saveMatch?.[0].includes('h-8'));
});
