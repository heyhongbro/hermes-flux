import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  CreateProjectDialog,
  MobileInspectorScreen,
  MobileSettingsPage,
  ProvidersAdminPanel,
  setLocale,
  t,
} from '../dist/index.js';
import { MobileFloatingBackBar } from '../dist/components-react/mobile/MobileMenuPrimitives.js';
import { ModelPickerDialog } from '../dist/components-react/settings/ModelPicker.js';
import { FilterTabs } from '../dist/components-react/patterns/FilterTabs.js';
import { findAll, findByTestId } from './helpers/reactHookDriver.mjs';

function createReducerHookDriver({ shallowComponents = [] } = {}) {
  const slots = new Map();
  let pendingEffects = [];
  let dirty = false;
  const shallowSet = new Set(shallowComponents);

  function resolve(node, key = 'root') {
    if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') {
      return node;
    }
    if (Array.isArray(node)) {
      return node.map((item, idx) => resolve(item, `${key}[${idx}]`));
    }
    if (typeof node !== 'object') return node;

    const elType = node.type;
    if (typeof elType === 'symbol') {
      return { ...node, props: { ...node.props, children: resolve(node.props?.children, `${key}.frag`) } };
    }
    if (
      elType &&
      typeof elType === 'object' &&
      (elType.$$typeof === Symbol.for('react.context') || elType.$$typeof === Symbol.for('react.provider'))
    ) {
      const ctx = elType._context ?? elType;
      const prevVal = ctx._currentValue;
      ctx._currentValue = node.props?.value;
      try {
        return { ...node, props: { ...node.props, children: resolve(node.props?.children, `${key}.ctx`) } };
      } finally {
        ctx._currentValue = prevVal;
      }
    }
    if (shallowSet.has(elType)) {
      return node.props && 'children' in node.props
        ? { ...node, props: { ...node.props, children: resolve(node.props.children, key) } }
        : node;
    }

    const innerType =
      elType && typeof elType === 'object' && elType.$$typeof === Symbol.for('react.memo')
        ? elType.type
        : elType;
    const compFn =
      innerType && typeof innerType === 'object' && innerType.$$typeof === Symbol.for('react.forward_ref')
        ? (p) => innerType.render(p, p.ref ?? node.ref ?? null)
        : typeof innerType === 'function'
          ? innerType
          : null;

    if (compFn) {
      const compName = compFn.displayName || compFn.name || '';
      if (compName === 'Presence') {
        const ch = typeof node.props.children === 'function'
          ? node.props.children({ present: Boolean(node.props.present) })
          : node.props.present
            ? node.props.children
            : null;
        return resolve(ch, `${key}.p`);
      }
      const scopedKey = node.key != null ? `${key}#k=${String(node.key)}` : key;
      let slot = slots.get(scopedKey);
      if (!slot) {
        slot = { states: [], refs: [], memos: [], effects: [] };
        slots.set(scopedKey, slot);
      }
      let sIdx = 0;
      let rIdx = 0;
      let mIdx = 0;
      let eIdx = 0;
      const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
      const prevH = internals.H;
      const scheduleEffect = (fn, deps) => {
        const idx = eIdx++;
        if (idx >= slot.effects.length) {
          slot.effects.push({ deps, cleanup: undefined, hasRun: false });
        }
        const entry = slot.effects[idx];
        const changed =
          !entry.hasRun ||
          deps === undefined ||
          entry.deps === undefined ||
          deps.length !== entry.deps.length ||
          deps.some((d, i) => !Object.is(d, entry.deps[i]));
        if (changed) {
          pendingEffects.push(() => {
            if (typeof entry.cleanup === 'function') {
              entry.cleanup();
              entry.cleanup = undefined;
            }
            entry.deps = deps;
            entry.hasRun = true;
            const cleanup = fn();
            if (typeof cleanup === 'function') entry.cleanup = cleanup;
          });
        }
      };
      const readMemo = (factory, deps) => {
        const idx = mIdx++;
        if (idx >= slot.memos.length) {
          slot.memos.push({ value: factory(), deps });
        } else {
          const prev = slot.memos[idx];
          if (!deps || !prev.deps || deps.some((d, i) => !Object.is(d, prev.deps[i]))) {
            slot.memos[idx] = { value: factory(), deps };
          }
        }
        return slot.memos[idx].value;
      };
      internals.H = {
        useState(init) {
          const idx = sIdx++;
          if (idx >= slot.states.length) slot.states.push(typeof init === 'function' ? init() : init);
          return [
            slot.states[idx],
            (next) => {
              const prev = slot.states[idx];
              const nextVal = typeof next === 'function' ? next(prev) : next;
              slot.states[idx] = nextVal;
              if (!Object.is(prev, nextVal)) dirty = true;
            },
          ];
        },
        useReducer(reducer, initialArg, initFn) {
          const idx = sIdx++;
          if (idx >= slot.states.length) {
            slot.states.push(typeof initFn === 'function' ? initFn(initialArg) : initialArg);
          }
          return [
            slot.states[idx],
            (action) => {
              const prev = slot.states[idx];
              const nextVal = reducer(prev, action);
              slot.states[idx] = nextVal;
              if (!Object.is(prev, nextVal)) dirty = true;
            },
          ];
        },
        useRef(init) {
          const idx = rIdx++;
          if (idx >= slot.refs.length) slot.refs.push({ current: init });
          return slot.refs[idx];
        },
        useMemo: readMemo,
        useCallback(cb, deps) { return readMemo(() => cb, deps); },
        useImperativeHandle(ref, create) {
          if (typeof ref === 'function') ref(create());
          else if (ref) ref.current = create();
        },
        useTransition() { return [false, (fn) => fn()]; },
        useDeferredValue(val) { return val; },
        use(usable) { return usable?._currentValue; },
        useDebugValue() {},
        useEffect: scheduleEffect,
        useLayoutEffect: scheduleEffect,
        useInsertionEffect: scheduleEffect,
        useContext(ctx) { return ctx?._currentValue; },
        useId() { return `id-${scopedKey}`; },
        useSyncExternalStore(_sub, getSnap) { return getSnap(); },
      };
      let rendered;
      try {
        rendered = compFn(node.props);
      } finally {
        internals.H = prevH;
      }
      return resolve(rendered, `${scopedKey}>${compFn.name || 'Fn'}`);
    }

    if (node.props && 'children' in node.props) {
      return { ...node, props: { ...node.props, children: resolve(node.props.children, key) } };
    }
    return node;
  }

  return {
    mount(renderFn) {
      let tree = null;
      const rerender = () => {
        for (let pass = 0; pass < 8; pass += 1) {
          dirty = false;
          pendingEffects = [];
          tree = resolve(renderFn(), 'root');
          const current = pendingEffects;
          pendingEffects = [];
          for (const fn of current) fn();
          if (!dirty) break;
        }
        return tree;
      };
      rerender();
      return {
        get tree() { return tree; },
        rerender,
        unmount() {
          for (const slot of slots.values()) {
            for (const entry of slot.effects) {
              if (typeof entry.cleanup === 'function') entry.cleanup();
            }
          }
        },
      };
    },
  };
}

const flushMicrotasks = async () => {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
  }
};

function textContent(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textContent).join('');
  if (typeof node === 'object') return textContent(node.props?.children);
  return '';
}

function makeSnapshot(overrides = {}) {
  const models = Array.from({ length: 8 }, (_, idx) => `openai/gpt-5.${idx}`);
  return {
    isOpen: true,
    section: 'providers',
    theme: 'obsidian-gold',
    locale: 'zh',
    platform: 'android',
    appVersion: '0.1.4',
    fontPrefs: { uiFont: 'system', monoFont: 'jetbrains-mono', sizeScale: 'medium' },
    activityVariant: 'surf-ribbon',
    conversationWidth: 'standard',
    leftRailLayout: 'grouped',
    gateways: [
      { id: 'gw-a', name: 'Alpha', url: 'http://127.0.0.1:9119', username: '', enabled: true, status: 'connected', isDefault: true, profileName: 'default' },
      { id: 'gw-b', name: 'Beta', url: 'http://127.0.0.1:9120', username: '', enabled: true, status: 'connected', isDefault: false, profileName: 'default' },
    ],
    selectedGatewayId: 'gw-a',
    gateway: {
      url: 'http://127.0.0.1:9119',
      username: '',
      hasStoredPassword: false,
      profileName: 'default',
      status: 'connected',
      latencyMs: 12,
    },
    projects: {
      status: 'ready',
      data: [{ id: 'proj-1', name: 'Flux Core', path: '/workspace/flux', archived: false }],
    },
    bots: [
      { profile: 'default', displayName: '大总管' },
      { profile: 'researcher', displayName: '研究员' },
    ],
    scopedProfile: 'default',
    providerViews: {
      status: 'ready',
      data: [
        {
          key: 'custom:fn',
          id: 'fn',
          name: 'Flux Node',
          kind: 'custom',
          availability: 'active',
          detail: 'https://fn.example.com/v1',
          models,
          agents: [
            { profile: 'default', displayName: '大总管', state: 'active', detail: models[0] },
            { profile: 'researcher', displayName: '研究员', state: 'ready', detail: '' },
          ],
        },
        {
          key: 'subscription:qwen-oauth',
          id: 'qwen-oauth',
          name: 'Qwen Subscription',
          kind: 'subscription',
          availability: 'ready',
          detail: 'deviceCode',
          models: ['qwen-max', 'qwen-plus'],
          agents: [
            { profile: 'default', displayName: '大总管', state: 'ready', detail: '' },
          ],
        },
      ],
    },
    customEndpoints: {
      status: 'ready',
      data: [
        {
          id: 'fn',
          name: 'Flux Node',
          baseUrl: 'https://fn.example.com/v1',
          model: models[0],
          models,
          apiMode: '',
          hasApiKey: true,
          isCurrent: true,
        },
      ],
    },
    endpointProfiles: { fn: ['default', 'researcher'] },
    subscriptionCatalog: {
      status: 'ready',
      data: [
        { id: 'mob-sub', name: 'Mobile OAuth Sub', flow: 'device_code', loggedIn: false },
        { id: 'qwen-cli', name: 'Qwen CLI', flow: 'external', loggedIn: false, cliCommand: 'hermes login qwen' },
      ],
    },
    providerFailures: [],
    providerAdminBusy: false,
    busy: false,
    ...overrides,
  };
}

function makeActions(overrides = {}) {
  return {
    onClose: () => {},
    onSelectSection: () => {},
    onLocaleChange: () => {},
    onFontPrefsChange: () => {},
    onActivityVariantChange: () => {},
    onSelectSettingsGateway: () => {},
    onReloadProviders: () => {},
    onToggleProviderAgent: async () => ({ ok: true }),
    onSwitchDefaultAndDisableProvider: async () => ({ ok: true }),
    onProbeEndpoint: async () => ({ kind: 'ok', resolvedBaseUrl: 'https://fn.example.com/v1', models: ['gpt-5.4'], modelCount: 1 }),
    onSaveEndpoint: async () => ({ ok: true }),
    onDeleteEndpoint: async () => ({ ok: true }),
    onStartLogin: async () => ({ ok: true }),
    onPollLogin: async () => ({ status: 'pending' }),
    onCancelLogin: async () => {},
    onLogoutProvider: async () => ({ ok: true }),
    onCopy: async () => true,
    onNotify: () => {},
    onRefreshProjects: () => {},
    onCreateProject: async () => ({ ok: true }),
    onBrowseProjectDirectory: async () => ({
      ok: true,
      currentPath: '/workspace',
      rootPath: '/workspace',
      lockedRoot: '/workspace',
      defaultCwd: '/workspace',
      source: 'workspace',
      canCreate: true,
      canRename: true,
      entries: [{ name: 'alpha', path: '/workspace/alpha', isDirectory: true }],
    }),
    ...overrides,
  };
}

test('MobileInspectorScreen 移除顶部最右侧返回按钮并让分段 Tab 栏占满全宽', () => {
  setLocale('zh-CN');
  const driver = createReducerHookDriver({ shallowComponents: [FilterTabs] });
  let backCalled = 0;
  const view = driver.mount(() =>
    React.createElement(MobileInspectorScreen, {
      activeFocus: { type: 'session', sessionId: 's-1' },
      activeTab: 'artifacts',
      readerOpen: false,
      readerItem: null,
      artifacts: [],
      gitDiffs: [],
      openFiles: [],
      fileTreeState: { status: 'idle' },
      fileTreeExpandedPaths: [],
      fileTreeFilterQuery: '',
      activeFilePath: '',
      memories: [],
      learningState: { status: 'idle' },
      learningDetail: { status: 'idle' },
      groupMembers: [],
      onSelectTab: () => {},
      onOpenItem: () => {},
      onCloseReader: () => {},
      onCopyText: () => {},
      onBackToStage: () => { backCalled += 1; },
      onLoadFileTree: () => {},
      onToggleFileTreeDir: () => {},
      onFilterFileTree: () => {},
      onOpenWorkspaceFile: () => {},
      onDownloadInspectorFile: () => {},
      onRefreshLearning: () => {},
      onLoadLearningDetail: () => {},
    }),
  );

  assert.equal(findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-inspector-back-stage').length, 0);
  const filterTabs = findAll(view.tree, (n) => n.type === FilterTabs)[0];
  assert.ok(filterTabs, '必须渲染 FilterTabs');
  assert.equal(filterTabs.props.trailing, undefined, 'FilterTabs 不得再传入右侧返回按钮');
  assert.ok(filterTabs.props.className.includes('w-full'), 'FilterTabs 必须包含 w-full 占满全部宽度');
  assert.equal(backCalled, 0);
  view.unmount();

  const html = renderToStaticMarkup(
    React.createElement(MobileInspectorScreen, {
      activeFocus: { type: 'session', sessionId: 's-1' },
      activeTab: 'artifacts',
      readerOpen: false,
      readerItem: null,
      artifacts: [],
      gitDiffs: [],
      openFiles: [],
      fileTreeState: { status: 'idle' },
      fileTreeExpandedPaths: [],
      fileTreeFilterQuery: '',
      activeFilePath: '',
      memories: [],
      learningState: { status: 'idle' },
      learningDetail: { status: 'idle' },
      groupMembers: [],
      onSelectTab: () => {},
      onOpenItem: () => {},
      onCloseReader: () => {},
      onCopyText: () => {},
      onBackToStage: () => {},
      onLoadFileTree: () => {},
      onToggleFileTreeDir: () => {},
      onFilterFileTree: () => {},
      onOpenWorkspaceFile: () => {},
      onDownloadInspectorFile: () => {},
      onRefreshLearning: () => {},
      onLoadLearningDetail: () => {},
    }),
  );
  assert.equal(html.includes('mobile-inspector-back-stage'), false);
  assert.match(html, /role="tablist"[^>]*grid-cols-4[^>]*w-full/);
  assert.match(html, /role="tab"[^>]*h-9[^>]*flex-1/);
});

test('MobileSettingsPage 项目管理 -> 新建项目改为全屏新页面（无弹窗、接管返回、提交期间防误退、切页重置）', async () => {
  setLocale('zh-CN');
  const driver = createReducerHookDriver();
  const nestedBackCalls = [];
  let createOutcome = { ok: false, message: 'Duplicate path' };
  let deferredCreate = null;
  let open = true;
  let subpage = 'projects';

  const view = driver.mount(() =>
    React.createElement(MobileSettingsPage, {
      open,
      subpage,
      appearancePref: 'dark',
      snapshot: makeSnapshot(),
      onClose: () => {},
      onSelectSubpage: (next) => { subpage = next; },
      onSetAppearancePreference: () => {},
      onNestedBackStateChange: (handler) => { nestedBackCalls.push(handler); },
      settingsActions: makeActions({
        onCreateProject: async () => {
          if (deferredCreate) return deferredCreate.promise;
          return createOutcome;
        },
      }),
    }),
  );
  await flushMicrotasks();
  view.rerender();

  assert.ok(findByTestId(view.tree, 'settings-gateway-scope-bar'), '列表页应展示网关作用域栏');
  assert.equal(findByTestId(view.tree, 'create-project-dialog'), null);

  findByTestId(view.tree, 'mobile-projects-open-create-btn').props.onClick();
  view.rerender();
  await flushMicrotasks();
  view.rerender();

  const createPage = findByTestId(view.tree, 'create-project-dialog');
  assert.ok(createPage, '点击新建项目后必须渲染全屏页面');
  assert.equal(createPage.props['data-presentation'], 'page');
  assert.equal(findByTestId(view.tree, 'settings-gateway-scope-bar'), null, '进入新建项目页后应隐藏网关作用域栏');
  assert.equal(findByTestId(view.tree, 'mobile-settings-projects'), null, '项目列表应被替换为全屏新建页面');

  const scrollBox = findAll(view.tree, (n) => n.props?.className === 'm-settings-page__scroll')[0];
  assert.equal(findAll(scrollBox, (n) => n.props?.role === 'dialog').length, 0, '全屏新页面内不得出现 role=dialog 弹窗');

  const headerTitle = findAll(view.tree, (n) => n.props?.className === 'm-float-back-bar__title')[0];
  assert.equal(textContent(headerTitle), t('settings.projectsCreateTitle'));
  assert.equal(typeof nestedBackCalls[nestedBackCalls.length - 1], 'function', '进入新建项目页必须注册 nestedBack');

  // 选中目录并触发失败提示
  findAll(view.tree, (n) => n.props?.['data-dir-select'] === '/workspace/alpha')[0].props.onClick();
  view.rerender();
  findByTestId(view.tree, 'create-project-dialog').props.onSubmit({ preventDefault() {} });
  await flushMicrotasks();
  view.rerender();
  const alertBox = findAll(view.tree, (n) => n.props?.role === 'alert')[0];
  assert.ok(textContent(alertBox).includes('Duplicate path'));
  assert.ok(findByTestId(view.tree, 'create-project-dialog'), '失败后应停留在新建项目页面');

  // 提交中阻断顶部返回按钮，提交成功后自动退回列表
  let resolveCreate;
  deferredCreate = { promise: new Promise((r) => { resolveCreate = r; }) };
  findByTestId(view.tree, 'create-project-dialog').props.onSubmit({ preventDefault() {} });
  view.rerender();
  findByTestId(view.tree, 'mobile-settings-back').props.onClick();
  view.rerender();
  assert.ok(findByTestId(view.tree, 'create-project-dialog'), '提交进行中点击返回不得关闭页面');

  resolveCreate({ ok: true });
  await flushMicrotasks();
  deferredCreate = null;
  view.rerender();
  assert.equal(findByTestId(view.tree, 'create-project-dialog'), null, '创建成功后应退回项目列表');
  assert.ok(findByTestId(view.tree, 'settings-gateway-scope-bar'), '返回项目列表后应恢复网关作用域栏');
  assert.equal(nestedBackCalls[nestedBackCalls.length - 1], null, '返回列表后应清空 nestedBack');

  // 物理返回回调退出新建项目页
  findByTestId(view.tree, 'mobile-projects-open-create-btn').props.onClick();
  view.rerender();
  await flushMicrotasks();
  view.rerender();
  const activeBack = nestedBackCalls[nestedBackCalls.length - 1];
  assert.equal(typeof activeBack, 'function');
  activeBack();
  view.rerender();
  assert.equal(findByTestId(view.tree, 'create-project-dialog'), null);

  // 关闭设置页时重置 createProjectOpen 状态
  findByTestId(view.tree, 'mobile-projects-open-create-btn').props.onClick();
  view.rerender();
  assert.ok(findByTestId(view.tree, 'create-project-dialog'));
  open = false;
  view.rerender();
  open = true;
  view.rerender();
  assert.equal(findByTestId(view.tree, 'create-project-dialog'), null);
  view.unmount();
});

async function withDomGlobals(fn) {
  const keys = ['document', 'window', 'HTMLElement', 'HTMLFormElement', 'Element', 'Node', 'MutationObserver'];
  const prev = Object.fromEntries(keys.map((k) => [k, globalThis[k]]));
  const noop = () => {};
  const fakeNode = () => ({
    nodeType: 1,
    style: {},
    setAttribute: noop,
    removeAttribute: noop,
    appendChild: noop,
    insertBefore: noop,
    removeChild: noop,
    insertAdjacentElement: noop,
    insertAdjacentHTML: noop,
    remove: noop,
    addEventListener: noop,
    removeEventListener: noop,
    dispatchEvent: () => true,
    contains: () => false,
    focus: noop,
    blur: noop,
    scrollIntoView: noop,
    getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
  });
  class FakeEl {}
  class FakeForm extends FakeEl {}
  class FakeMutationObserver {
    observe() {}
    disconnect() {}
    takeRecords() { return []; }
  }
  const root = fakeNode();
  const head = fakeNode();
  const body = fakeNode();
  const doc = {
    nodeType: 9,
    activeElement: root,
    body,
    documentElement: root,
    head,
    addEventListener: noop,
    removeEventListener: noop,
    createElement: () => {
      const el = fakeNode();
      el.ownerDocument = doc;
      return el;
    },
    createTextNode: () => ({ nodeType: 3 }),
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    contains: () => true,
  };
  root.ownerDocument = doc;
  head.ownerDocument = doc;
  body.ownerDocument = doc;
  const win = {
    document: doc,
    addEventListener: noop,
    removeEventListener: noop,
    getComputedStyle: () => ({}),
    ['set' + 'Timeout']: noop,
    clearTimeout: noop,
  };
  doc.defaultView = win;
  globalThis.HTMLElement = FakeEl;
  globalThis.HTMLFormElement = FakeForm;
  globalThis.Element = FakeEl;
  globalThis.Node = FakeEl;
  globalThis.MutationObserver = FakeMutationObserver;
  globalThis.document = doc;
  globalThis.window = win;
  try {
    return await fn();
  } finally {
    for (const k of keys) {
      if (prev[k] === undefined) delete globalThis[k];
      else globalThis[k] = prev[k];
    }
  }
}

test('MobileSettingsPage 模型与提供商 -> 添加/编辑/查看模型全部改为全屏新页面且桌面端使用同一流程', () => withDomGlobals(async () => {
  setLocale('zh-CN');
  const driver = createReducerHookDriver();
  const nestedBackCalls = [];
  const savedPayloads = [];
  const view = driver.mount(() =>
    React.createElement(MobileSettingsPage, {
      open: true,
      subpage: 'providers',
      appearancePref: 'dark',
      snapshot: makeSnapshot(),
      onClose: () => {},
      onSelectSubpage: () => {},
      onSetAppearancePreference: () => {},
      onNestedBackStateChange: (handler) => { nestedBackCalls.push(handler); },
      settingsActions: makeActions({
        onSaveEndpoint: async (draft, opts) => {
          savedPayloads.push({ draft, opts });
          return { ok: true };
        },
      }),
    }),
  );
  await flushMicrotasks();
  view.rerender();

  const scopeBar = findByTestId(view.tree, 'settings-gateway-scope-bar');
  assert.ok(scopeBar);
  const centerBar = findAll(view.tree, (n) => n.props?.className === 'm-float-back-bar__center')[0];
  assert.ok(centerBar && findByTestId(centerBar, 'settings-gateway-scope-bar'), '多网关切换器应位于单行顶栏居中');
  const rightBar = findAll(view.tree, (n) => n.props?.className === 'm-float-back-bar__right')[0];
  assert.ok(rightBar && findByTestId(rightBar, 'provider-search-open') && findByTestId(rightBar, 'provider-add-btn'), '搜索与添加按钮应并排位于顶栏右侧');
  assert.equal(findByTestId(view.tree, 'directory-models'), null, '移动端不应渲染独立模型 Tab');
  assert.equal(findByTestId(view.tree, 'provider-search-input'), null);
  findByTestId(view.tree, 'provider-search-open').props.onClick();
  view.rerender();
  findByTestId(view.tree, 'provider-search-input').props.onChange({ target: { value: 'no-match' } });
  view.rerender();
  assert.equal(findByTestId(view.tree, 'provider-manage-fn'), null);
  findByTestId(view.tree, 'provider-search-cancel').props.onClick();
  view.rerender();
  const viewModelsBtn = findByTestId(view.tree, 'provider-manage-fn');
  assert.equal(viewModelsBtn.props['aria-haspopup'], undefined, '移动端查看模型按钮不得声明 aria-haspopup=dialog');

  // 1. 添加提供商 -> 全屏页面
  const addProvider = findByTestId(view.tree, 'provider-add-btn');
  assert.equal(addProvider.props['data-density'], 'mobile');
  assert.equal(addProvider.props['data-variant'], 'ghost');
  assert.match(addProvider.props.className, /\bmin-h-11\b/);
  assert.match(addProvider.props.className, /\bmin-w-11\b/);
  addProvider.props.onClick();
  view.rerender();
  const addPage = findByTestId(view.tree, 'provider-add-dialog');
  assert.ok(addPage, '点击添加提供商应进入全屏页面');
  assert.equal(addPage.props['data-presentation'], 'page');
  assert.equal(findByTestId(view.tree, 'settings-gateway-scope-bar'), null, '添加提供商全屏页应隐藏网关作用域栏');
  const scrollBox = findAll(view.tree, (n) => n.props?.className === 'm-settings-page__scroll')[0];
  assert.equal(findAll(scrollBox, (n) => n.props?.role === 'dialog').length, 0);
  assert.equal(
    textContent(findAll(view.tree, (n) => n.props?.className === 'm-float-back-bar__title')[0]),
    t('settings.addTitle'),
  );
  assert.equal(typeof nestedBackCalls[nestedBackCalls.length - 1], 'function');

  // 切到自定义端点并切换密钥显隐（使用 hf-onboard-pass-eye 样式避免移动端错位）
  findByTestId(view.tree, 'provider-tab-custom').props.onClick();
  view.rerender();
  const eyeBtn = findByTestId(view.tree, 'provider-toggle-key-btn');
  assert.ok(eyeBtn.props.className.includes('hf-onboard-pass-eye'));
  assert.equal(findAll(view.tree, (n) => n.props?.id === 'provider-endpoint-key')[0].props.type, 'password');
  eyeBtn.props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.id === 'provider-endpoint-key')[0].props.type, 'text');

  // 点击顶部返回键退回提供商列表
  findByTestId(view.tree, 'mobile-settings-back').props.onClick();
  view.rerender();
  assert.ok(findByTestId(view.tree, 'provider-tab-custom'));
  findByTestId(view.tree, 'mobile-settings-back').props.onClick();
  view.rerender();
  assert.equal(findByTestId(view.tree, 'provider-add-dialog'), null);
  assert.ok(findByTestId(view.tree, 'settings-gateway-scope-bar'));
  assert.equal(nestedBackCalls[nestedBackCalls.length - 1], null);

  // 2. 编辑提供商 -> 全屏页面
  findByTestId(view.tree, 'provider-manage-fn').props.onClick();
  view.rerender();
  findByTestId(view.tree, 'provider-row-edit-fn').props.onClick();
  view.rerender();
  const editPage = findByTestId(view.tree, 'provider-add-dialog');
  assert.ok(editPage);
  assert.equal(editPage.props['data-presentation'], 'page');
  assert.equal(findByTestId(view.tree, 'provider-tab-subscription'), null, '编辑态不显示新增 Tab');
  assert.equal(
    textContent(findAll(view.tree, (n) => n.props?.className === 'm-float-back-bar__title')[0]),
    t('settings.editTitle'),
  );
  assert.ok(textContent(editPage).includes(t('settings.customEndpointMembersHint', { count: 2 })));
  findByTestId(view.tree, 'provider-next-model').props.onClick();
  view.rerender();
  findByTestId(view.tree, 'provider-save-btn').props.onClick();
  await flushMicrotasks();
  view.rerender();
  assert.equal(savedPayloads.length, 1);
  assert.equal(findByTestId(view.tree, 'provider-add-dialog'), null, '保存编辑后应返回提供方详情');
  assert.ok(findByTestId(view.tree, 'provider-row-models-fn'));

  // 3. 查看模型 -> 全屏页面 + 搜索过滤 + 系统返回退回列表
  findByTestId(view.tree, 'provider-row-models-fn').props.onClick();
  view.rerender();
  const modelsPage = findByTestId(view.tree, 'provider-models-page');
  assert.ok(modelsPage, '点击查看模型应进入全屏页面');
  assert.equal(modelsPage.props['data-presentation'], 'page');
  assert.equal(findByTestId(view.tree, 'settings-gateway-scope-bar'), null);
  const modelsScrollBox = findAll(view.tree, (n) => n.props?.className === 'm-settings-page__scroll')[0];
  assert.equal(findAll(modelsScrollBox, (n) => n.props?.role === 'dialog').length, 0);
  assert.equal(
    textContent(findAll(view.tree, (n) => n.props?.className === 'm-float-back-bar__title')[0]),
    'Flux Node',
  );
  assert.equal(findAll(modelsPage, (n) => Boolean(n.props?.['data-model-id'])).length, 8);

  findByTestId(view.tree,'provider-search-open').props.onClick();
  view.rerender();
  const searchInput = findByTestId(view.tree,'provider-search-input');
  searchInput.props.onChange({ target: { value: 'gpt-5.3' } });
  view.rerender();
  assert.equal(findAll(findByTestId(view.tree, 'provider-models-page'), (n) => Boolean(n.props?.['data-model-id'])).length, 1);

  searchInput.props.onChange({ target: { value: 'no-such-model' } });
  view.rerender();
  assert.ok(textContent(findByTestId(view.tree, 'provider-models-page')).includes(t('settings.providerModelSearchEmpty')));

  // 系统返回先收起搜索，再返回提供方详情。
  nestedBackCalls.at(-1)();
  view.rerender();
  assert.ok(findByTestId(view.tree, 'provider-models-page'));
  assert.equal(findByTestId(view.tree,'provider-search-input'),null);
  const modelsBack = nestedBackCalls[nestedBackCalls.length - 1];
  assert.equal(typeof modelsBack, 'function');
  modelsBack();
  view.rerender();
  assert.equal(findByTestId(view.tree, 'provider-models-page'), null);
  nestedBackCalls.at(-1)();
  view.rerender();
  assert.ok(findByTestId(view.tree, 'settings-gateway-scope-bar'));
  view.unmount();

  // 4. ModelPickerDialog page 模式交互分支（confirmRequired / error / empty）
  let pickOutcome = { ok: false, confirmRequired: true, message: 'High price warning' };
  const pickedLog = [];
  let closeCount = 0;
  let pickerModels = ['openai/gpt-5.4', 'openai/gpt-5.4-mini'];
  const pickerDriver = createReducerHookDriver();
  const pickerView = pickerDriver.mount(() =>
    React.createElement(ModelPickerDialog, {
      open: true,
      presentation: 'page',
      onClose: () => { closeCount += 1; },
      title: 'OpenAI',
      subtitle: 'Select model',
      providerName: 'OpenAI',
      models: pickerModels,
      currentModel: 'openai/gpt-5.4-mini',
      onPick: async (model, confirmExpensive) => {
        pickedLog.push([model, confirmExpensive]);
        return pickOutcome;
      },
    }),
  );
  findAll(pickerView.tree, (n) => n.props?.['data-model-id'] === 'openai/gpt-5.4')[0].props.onClick();
  pickerView.rerender();
  assert.deepEqual(pickedLog, []);
  findByTestId(pickerView.tree, 'provider-confirm-model').props.onClick();
  await flushMicrotasks();
  pickerView.rerender();
  assert.ok(textContent(pickerView.tree).includes('High price warning'));
  const useAnywayBtn = findAll(pickerView.tree, (n) => n.type === 'button' && textContent(n).includes(t('settings.providerUseAnyway')))[0];
  assert.ok(useAnywayBtn);

  pickOutcome = { ok: false, message: 'Upstream rejected' };
  useAnywayBtn.props.onClick();
  await flushMicrotasks();
  pickerView.rerender();
  assert.ok(textContent(pickerView.tree).includes('Upstream rejected'));

  pickOutcome = { ok: true };
  findByTestId(pickerView.tree, 'provider-confirm-model').props.onClick();
  await flushMicrotasks();
  pickerView.rerender();
  assert.equal(closeCount, 1);
  assert.deepEqual(pickedLog[1], ['openai/gpt-5.4', true]);

  pickerModels = [];
  pickerView.rerender();
  assert.ok(textContent(pickerView.tree).includes(t('settings.providerNoModels')));
  pickerView.unmount();

  // 5. 桌面端保持 Dialog 弹窗不变
  const desktopProvidersHtml = renderToStaticMarkup(
    React.createElement(ProvidersAdminPanel, {
      snapshot: makeSnapshot(),
      actions: makeActions(),
    }),
  );
  assert.ok(desktopProvidersHtml.includes('data-testid="provider-manage-fn"'));

  const desktopCreateHtml = renderToStaticMarkup(
    React.createElement(CreateProjectDialog, {
      open: true,
      variant: 'desktop',
      isConnected: true,
      onClose: () => {},
      onCreateProject: async () => ({ ok: true }),
    }),
  );
  assert.ok(desktopCreateHtml.includes('role="dialog"'));
}));

test('MobileFloatingBackBar restores pointer-events: auto inside pointer-events: none floating header and uses mobile Button primitive', () => {
  const cssPath = path.resolve(import.meta.dirname, '../src/styles/mobile-shell.css');
  const css = fs.readFileSync(cssPath, 'utf8');

  const headerRule = css.match(/\.m-float-topbar,\s*\.m-float-back-bar\s*\{([^}]+)\}/);
  assert.ok(headerRule, 'expected .m-float-back-bar CSS rule');
  assert.match(headerRule[1], /pointer-events:\s*none/, '.m-float-back-bar must keep pointer-events: none so scrolled content underneath remains clickable');

  const backBtnRule = css.match(/(?:^|\n)\.m-float-back-btn\s*\{([^}]+)\}/);
  assert.ok(backBtnRule, 'expected .m-float-back-btn CSS rule');
  assert.match(backBtnRule[1], /pointer-events:\s*auto/);
  assert.match(backBtnRule[1], /flex-shrink:\s*0/);

  const backBtnDisabledRule = css.match(/(?:^|\n)\.m-float-back-btn:disabled\s*\{([^}]+)\}/);
  assert.ok(backBtnDisabledRule, 'expected .m-float-back-btn:disabled CSS rule');
  assert.match(backBtnDisabledRule[1], /pointer-events:\s*none/);

  let backCalls = 0;
  const driver = createReducerHookDriver();
  let backDisabled = false;
  const view = driver.mount(() =>
    React.createElement(MobileFloatingBackBar, {
      title: 'Test',
      backAriaLabel: 'Back',
      backTestId: 'test-float-back',
      backDisabled,
      onBack: () => {
        backCalls += 1;
      },
    }),
  );

  const enabledBtn = findByTestId(view.tree, 'test-float-back');
  assert.ok(enabledBtn);
  assert.equal(enabledBtn.props['data-density'], 'mobile');
  assert.equal(enabledBtn.props.disabled, false);
  const enabledCls = String(enabledBtn.props.className ?? '');
  assert.ok(enabledCls.includes('m-float-back-btn'), enabledCls);
  assert.ok(enabledCls.includes('pointer-events-auto'), enabledCls);
  assert.ok(enabledCls.includes('min-h-11'), enabledCls);
  enabledBtn.props.onClick();
  assert.equal(backCalls, 1);

  backDisabled = true;
  view.rerender();
  const disabledBtn = findByTestId(view.tree, 'test-float-back');
  assert.ok(disabledBtn);
  assert.equal(disabledBtn.props.disabled, true);
  disabledBtn.props.onClick();
  assert.equal(backCalls, 1);
  view.unmount();
});

test('mobile project refresh and create are matching compact outline actions with extended hit targets', () => {
  for (const locale of ['zh-CN', 'en-US']) {
    setLocale(locale);
    const html = renderToStaticMarkup(React.createElement(MobileSettingsPage, {
      open: true, subpage: 'projects', appearancePref: 'light',
      snapshot: makeSnapshot(), settingsActions: makeActions(),
      onClose() {}, onSelectSubpage() {}, onSetAppearancePreference() {},
    }));
    const buttons = html.match(/<button\b[^>]*>.*?<\/button>/gs);
    for (const label of [t('mobile.settings.refreshBtn'), t('settings.projectsCreateTitle')]) {
      const button = buttons.find(item => item.includes('>' + label + '<'));
      assert.ok(button, label);
      assert.match(button, /data-variant="outline"/);
      assert.match(button, /\bh-8\b/);
      assert.match(button, /text-aux/);
      assert.match(button, /data-density="mobile"/);
      assert.match(button, /after:-inset-y-2/);
    }
  }
  setLocale('zh-CN');
});

test('mobile providers DS 2.0 uses standalone cards, single-row top bar, L2 permissions-first order, and single-gateway title', () => withDomGlobals(async () => {
  setLocale('zh-CN');
  const driver = createReducerHookDriver();
  const view = driver.mount(() =>
    React.createElement(MobileSettingsPage, {
      open: true,
      subpage: 'providers',
      appearancePref: 'light',
      snapshot: makeSnapshot(),
      onClose: () => {},
      onSelectSubpage: () => {},
      onSetAppearancePreference: () => {},
      settingsActions: makeActions(),
    }),
  );
  await flushMicrotasks();
  view.rerender();

  assert.equal(findByTestId(view.tree, 'mobile-provider-heading'), null);
  assert.equal(findByTestId(view.tree, 'directory-models'), null);
  assert.equal(findByTestId(view.tree, 'directory-providers'), null);

  const card = findByTestId(view.tree, 'provider-manage-fn');
  assert.ok(card);
  assert.equal(card.props.className, 'provider-card');
  assert.equal(card.props['data-density'], 'mobile');

  const centerBar = findAll(view.tree, (n) => n.props?.className === 'm-float-back-bar__center')[0];
  assert.ok(centerBar && findByTestId(centerBar, 'settings-gateway-scope-bar'));

  card.props.onClick();
  view.rerender();
  const detailRightBar = findAll(view.tree, (n) => n.props?.className === 'm-float-back-bar__right')[0];
  assert.ok(detailRightBar && findByTestId(detailRightBar, 'provider-row-edit-fn'));
  const scrollBox = findAll(view.tree, (n) => n.props?.className === 'm-settings-page__scroll')[0];
  const ids = findAll(scrollBox, (n) => Boolean(n.props?.['data-testid'])).map((n) => n.props['data-testid']);
  const accessIdx = ids.indexOf('provider-access');
  const modelsIdx = ids.indexOf('provider-row-models-fn');
  assert.ok(accessIdx >= 0 && modelsIdx >= 0 && accessIdx < modelsIdx, `BOT 访问权限应在可用模型之前 (access=${accessIdx}, models=${modelsIdx})`);
  const delBtn = findByTestId(view.tree, 'provider-row-delete-fn');
  assert.ok(delBtn);
  assert.match(String(delBtn.props.className), /\bw-full\b/);
  assert.match(String(delBtn.props.className), /\bmin-h-11\b/);
  view.unmount();

  const singleHtml = renderToStaticMarkup(
    React.createElement(MobileSettingsPage, {
      open: true,
      subpage: 'providers',
      appearancePref: 'light',
      snapshot: makeSnapshot({
        gateways: [{ id: 'gw-1', name: '本地 Mac', url: 'http://127.0.0.1:8765', enabled: true, status: 'connected' }],
        selectedGatewayId: 'gw-1',
      }),
      onClose: () => {},
      onSelectSubpage: () => {},
      onSetAppearancePreference: () => {},
      settingsActions: makeActions(),
    }),
  );
  assert.equal(singleHtml.includes('settings-gateway-scope-bar'), false);
  assert.ok(singleHtml.includes(`class="m-float-back-bar__title">${t('settings.sectionProviders')}</div>`));
  assert.equal(singleHtml.includes('directory-models'), false);
  assert.ok(singleHtml.includes('class="provider-card"'));
}));
