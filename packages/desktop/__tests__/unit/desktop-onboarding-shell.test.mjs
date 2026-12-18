/**
 * 桌面端全屏引导外壳挂载生命周期与样式契约单元测试
 * (packages/desktop/__tests__/unit/desktop-onboarding-shell.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createInitialState } from '../../dist/renderer/state/appState.mjs';
import { createRenderCoordinator } from '../../dist/renderer/renderCoordinator.mjs';
import { createDropdownKeybindController } from '../../dist/renderer/dropdownKeybindController.mjs';
import { createSettingsDataService } from '../../dist/renderer/services/settingsDataService.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..');

function makeMockElement(id, tagName = 'DIV') {
  const attrs = new Map();
  const children = [];
  let closestCard = null;
  const el = {
    id,
    tagName,
    nodeType: 1,
    innerHTML: '',
    children,
    isConnected: true,
    inert: false,
    dataset: {},
    style: { setProperty() {}, getPropertyValue: () => '', removeProperty() {} },
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute(k, v) {
      attrs.set(k, String(v));
    },
    getAttribute(k) {
      return attrs.get(k) ?? null;
    },
    removeAttribute(k) {
      attrs.delete(k);
    },
    appendChild(child) {
      children.push(child);
      return child;
    },
    insertAdjacentHTML() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    setClosestCard(card) {
      closestCard = card;
    },
    closest(sel) {
      if (sel === '.gateway-onboarding-card') return closestCard;
      return null;
    },
    ownerDocument: null,
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({ top: 0, left: 0, right: 1280, bottom: 800, width: 1280, height: 800 }),
  };
  return el;
}

function createFakeDom() {
  const elements = new Map();
  const docEl = makeMockElement('html', 'HTML');
  const doc = {
    nodeType: 9,
    activeElement: null,
    documentElement: docEl,
    body: makeMockElement('body', 'BODY'),
    head: makeMockElement('head', 'HEAD'),
    getElementById(id) {
      return elements.get(id) ?? null;
    },
    querySelector(sel) {
      return elements.get(sel) ?? null;
    },
    querySelectorAll: () => [],
    createElement: (tag) => makeMockElement('', tag.toUpperCase()),
    addEventListener() {},
    removeEventListener() {},
  };
  return { elements, doc, docEl };
}

function createBaseSettingsDeps(state, overrides = {}) {
  let renderCount = 0;
  return {
    getRenderCount: () => renderCount,
    deps: {
      getState: () => state,
      getGatewayClient: () => null,
      getCurrentTicket: () => null,
      getEffectiveUrl: (u) => u,
      render: () => {
        renderCount += 1;
      },
      t: (k) => k,
      describeRpcError: (e) => String(e),
      showToast: () => {},
      bootLog: { warn() {} },
      fetchModelOptions: async () => {},
      fetchProfiles: async () => {},
      testConnection: async () => ({ ok: true }),
      connect: async () => {},
      disconnect: () => {},
      getFontPreferences: () => ({ uiFont: 'system', monoFont: 'plex', scale: 'medium' }),
      setFontPreferences: () => {},
      applyFontPreferences: () => {},
      getActivityIndicatorVariant: () => 'pulse-ring',
      setActivityIndicatorVariant: () => {},
      saveActivityIndicatorVariant: () => {},
      resolveActivityIndicatorVariant: () => 'pulse-ring',
      resolveSkinId: () => 'obsidian-gold',
      writePresenceLayout: () => {},
      onPresenceLayoutChanged: () => {},
      profileAvatarCache: new Map(),
      persistAvatarCache: () => {},
      ...overrides,
    },
  };
}

test('Desktop fullscreen onboarding lifecycle: syncReactOnboarding mounts into overlay host, toggles html attribute, forwards chrome callbacks & cleans up', () => {
  const prevDoc = globalThis.document;
  const { elements, doc, docEl } = createFakeDom();
  globalThis.document = doc;
  try {
    const state = createInitialState({ platform: 'windows' });
    state.isMaximized = false;

    const card = makeMockElement('card', 'DIV');
    const titlebarHost = makeMockElement('react-titlebar-host', 'DIV');
    const bodyContainer = makeMockElement('flux-body-container', 'DIV');
    const marker = makeMockElement('react-onboarding-host', 'DIV');
    marker.setClosestCard(card);
    const overlayHost = makeMockElement('react-desktop-onboarding-host', 'DIV');
    elements.set('react-titlebar-host', titlebarHost);
    elements.set('.flux-body-container', bodyContainer);
    elements.set('react-onboarding-host', marker);
    elements.set('react-desktop-onboarding-host', overlayHost);

    const mountCalls = [];
    let updateCalls = 0;
    let unmountCalls = 0;
    let notifyCompleteCalls = 0;
    let settingsClicks = 0;
    let minClicks = 0;
    let maxClicks = 0;
    let closeClicks = 0;

    const { deps, getRenderCount } = createBaseSettingsDeps(state, {
      telemetryService: {
        init: async () => {},
        notifyOnboardingComplete: () => {
          notifyCompleteCalls += 1;
        },
        syncPromptVisibility: () => {},
        setGatewayVersion: () => {},
        getSnapshot: () => ({ enabled: false, anonInstallId: 'a', uploadUrl: '' }),
        setEnabled: async () => {},
        resetAnonId: async () => {},
        exportDiagnostics: async () => true,
        captureError: () => {},
        dispose: () => {},
      },
      mountOnboarding: (host, getSnap, actions, options) => {
        mountCalls.push({ host, getSnap, actions, options });
        return Object.assign(
          () => {
            updateCalls += 1;
          },
          {
            unmount: () => {
              unmountCalls += 1;
            },
          },
        );
      },
    });

    const svc = createSettingsDataService(deps);
    const chrome = {
      onOpenSettings: () => {
        settingsClicks += 1;
      },
      onMinimize: () => {
        minClicks += 1;
      },
      onMaximize: () => {
        maxClicks += 1;
      },
      onClose: () => {
        closeClicks += 1;
      },
    };

    // 1. Onboarding visible -> mounts on overlay host, sets data-desktop-onboarding & inert/aria-hidden
    svc.syncReactOnboarding(chrome);
    assert.equal(mountCalls.length, 1);
    assert.equal(mountCalls[0].host, overlayHost);
    assert.equal(docEl.dataset.desktopOnboarding, 'true');
    assert.equal(titlebarHost.inert, true);
    assert.equal(titlebarHost.getAttribute('aria-hidden'), 'true');
    assert.equal(bodyContainer.inert, true);
    assert.equal(bodyContainer.getAttribute('aria-hidden'), 'true');
    assert.equal(card.getAttribute('data-react-mounted'), 'true');
    assert.equal(typeof mountCalls[0].options?.getChrome, 'function');
    assert.deepEqual(mountCalls[0].options.getChrome(), {
      visible: true,
      platform: 'windows',
      isMaximized: false,
    });

    // Chrome callbacks forward cleanly
    mountCalls[0].options.onOpenSettings();
    mountCalls[0].options.onMinimize();
    mountCalls[0].options.onMaximize();
    mountCalls[0].options.onClose();
    assert.equal(settingsClicks, 1);
    assert.equal(minClicks, 1);
    assert.equal(maxClicks, 1);
    assert.equal(closeClicks, 1);

    // Window maximize update pushes fresh update without re-mounting
    state.isMaximized = true;
    svc.syncReactOnboarding(chrome);
    assert.equal(mountCalls.length, 1);
    assert.equal(updateCalls, 1);
    assert.deepEqual(mountCalls[0].options.getChrome(), {
      visible: true,
      platform: 'windows',
      isMaximized: true,
    });

    // onDismissOnboarding opens gateway settings & notifies telemetry
    mountCalls[0].options.onDismissOnboarding();
    assert.equal(notifyCompleteCalls, 1);
    assert.equal(state.isSettingsOpen, true);
    assert.equal(state.settingsSection, 'gateway');
    assert.equal(getRenderCount(), 1);

    // 2. Onboarding marker disappears (gateway connected / disabled / preserveStage) -> clears attribute, inert & hides overlay
    elements.delete('react-onboarding-host');
    svc.syncReactOnboarding(chrome);
    assert.equal(docEl.dataset.desktopOnboarding, undefined);
    assert.equal(titlebarHost.inert, false);
    assert.equal(titlebarHost.getAttribute('aria-hidden'), null);
    assert.equal(bodyContainer.inert, false);
    assert.equal(bodyContainer.getAttribute('aria-hidden'), null);
    assert.equal(updateCalls, 2);
    assert.equal(mountCalls[0].options.getChrome().visible, false);

    // Subsequent idle renders do not spam update
    svc.syncReactOnboarding(chrome);
    assert.equal(updateCalls, 2);

    // 3. Last gateway deleted -> marker returns -> visible true & attribute re-applied without duplicate root
    elements.set('react-onboarding-host', marker);
    svc.syncReactOnboarding(chrome);
    assert.equal(mountCalls.length, 1);
    assert.equal(docEl.dataset.desktopOnboarding, 'true');
    assert.equal(bodyContainer.inert, true);
    assert.equal(updateCalls, 3);
    assert.equal(mountCalls[0].options.getChrome().visible, true);

    // 4. Mobile shell takeover disconnects overlayHost -> unmounts React root & clears workspace obscuring
    overlayHost.isConnected = false;
    elements.delete('react-desktop-onboarding-host');
    elements.delete('react-onboarding-host');
    svc.syncReactOnboarding();
    assert.equal(unmountCalls, 1);
    assert.equal(docEl.dataset.desktopOnboarding, undefined);
    assert.equal(bodyContainer.inert, false);
    assert.equal(bodyContainer.getAttribute('aria-hidden'), null);

    // 5. Fallback without overlayHost mounts on marker WITHOUT hiding .flux-body-container, and syncReactOnboarding(null) unmounts cleanly
    elements.set('react-onboarding-host', marker);
    svc.syncReactOnboarding(chrome);
    assert.equal(mountCalls.length, 2);
    assert.equal(mountCalls[1].host, marker);
    assert.equal(docEl.dataset.desktopOnboarding, undefined);
    assert.equal(bodyContainer.inert, false);
    svc.syncReactOnboarding(null);
    assert.equal(unmountCalls, 2);

    // 6. Returning to desktop shell re-mounts cleanly on new overlayHost & syncReactOnboarding(null) cleans up
    const freshOverlayHost = makeMockElement('react-desktop-onboarding-host', 'DIV');
    elements.set('react-desktop-onboarding-host', freshOverlayHost);
    elements.set('react-onboarding-host', marker);
    svc.syncReactOnboarding(chrome);
    assert.equal(mountCalls.length, 3);
    assert.equal(mountCalls[2].host, freshOverlayHost);
    assert.equal(docEl.dataset.desktopOnboarding, 'true');
    assert.equal(bodyContainer.inert, true);
    svc.syncReactOnboarding(null);
    assert.equal(unmountCalls, 3);
    assert.equal(docEl.dataset.desktopOnboarding, undefined);
    assert.equal(bodyContainer.inert, false);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('RenderCoordinator mounts #react-desktop-onboarding-host before #react-settings-host and supplies chrome callbacks', () => {
  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    HTMLElement: globalThis.HTMLElement,
    getComputedStyle: globalThis.getComputedStyle,
  };
  const { elements, doc } = createFakeDom();
  const rootEl = makeMockElement('flux-app-root', 'DIV');
  elements.set('flux-app-root', rootEl);
  globalThis.document = doc;
  globalThis.window = { addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false }) };
  globalThis.HTMLElement = class {};
  globalThis.getComputedStyle = () => ({ paddingBottom: '0px', getPropertyValue: () => '' });

  try {
    const state = createInitialState({ platform: 'windows' });
    const receivedChrome = [];
    let minimized = 0;
    let maximized = 0;
    let closed = 0;

    const coordinator = createRenderCoordinator({
      rootElement: rootEl,
      getState: () => state,
      onMinimizeWindow: () => {
        minimized += 1;
      },
      onMaximizeWindow: async () => {
        maximized += 1;
      },
      onCloseWindow: () => {
        closed += 1;
      },
      getTitlebarSnapshot: () => ({
        platform: 'windows',
        isMaximized: false,
        gatewayConnected: false,
        leftRailCollapsed: false,
        inspectorCollapsed: true,
      }),
      getLeftRailSnapshot: () => ({
        collapsed: false,
        activeSessionId: '',
        sessions: [],
        profileName: 'default',
        gatewayOnline: false,
        gatewayLatencyMs: 0,
      }),
      createLeftRailActions: () => ({}),
      getPromptNavigatorSnapshot: () => ({ entries: [] }),
      createPromptNavigatorActions: () => ({}),
      rebuildPromptEntries: () => {},
      syncPromptNavigatorMeta: () => {},
      syncPromptNavigator: () => {},
      syncReactSettings: () => {},
      syncReactOnboarding: (chrome) => {
        receivedChrome.push(chrome);
      },
      ensureSettingsSectionData: () => {},
      syncAgentPresenceHost: () => {},
      syncAgentPresence: () => {},
      captureStreamAnchor: () => ({ sessionId: '', id: null, offset: 0, rawScrollTop: 0 }),
      applyStreamAnchor: () => {},
      stabilizeStreamAnchor: () => {},
      isStreamNearBottom: () => true,
      syncStreamBottomInset: () => {},
      settleInitialBottom: () => {},
      isSessionEnterPending: () => false,
      settleSessionEnter: () => {},
      bindEvents: () => {},
      syncComposerPoppers: () => {},
      isStreamingActiveForCurrentSession: () => false,
      getSessionDeliverables: () => [],
      scrollEndController: { syncHost() {}, updateVisibility() {} },
      messageWindowManager: { reset() {}, scheduleVirtualHeightSync() {} },
      modalInteractionController: {
        renderContextMenuHtml: () => '',
        renderConfirmModalHtml: () => '',
        updateModals: () => {},
      },
    });

    coordinator.render();
    const onboardHostIdx = rootEl.innerHTML.indexOf('id="react-desktop-onboarding-host"');
    const settingsHostIdx = rootEl.innerHTML.indexOf('id="react-settings-host"');
    assert.ok(onboardHostIdx > 0, 'RenderCoordinator 初始骨架必须包含 #react-desktop-onboarding-host');
    assert.ok(settingsHostIdx > onboardHostIdx, '#react-settings-host 必须位于 #react-desktop-onboarding-host 之后以保证叠层压盖');
    assert.equal(receivedChrome.length, 1);
    assert.equal(typeof receivedChrome[0]?.onOpenSettings, 'function');

    receivedChrome[0].onMinimize?.();
    receivedChrome[0].onMaximize?.();
    receivedChrome[0].onClose?.();
    assert.equal(minimized, 1);
    assert.equal(maximized, 1);
    assert.equal(closed, 1);

    receivedChrome[0].onOpenSettings();
    assert.equal(state.isSettingsOpen, true);

    coordinator.dispose();
    assert.equal(receivedChrome.at(-1), null, 'dispose() 必须向 syncReactOnboarding(null) 发送卸载清理信号');
  } finally {
    globalThis.document = prev.document;
    globalThis.window = prev.window;
    globalThis.HTMLElement = prev.HTMLElement;
    globalThis.getComputedStyle = prev.getComputedStyle;
  }
});

test('createDropdownKeybindController suppresses Cmd/Ctrl+B and Cmd/Ctrl+\\ during onboarding while preserving Cmd/Ctrl+,', () => {
  const prevDoc = globalThis.document;
  const { doc, docEl } = createFakeDom();
  globalThis.document = doc;
  try {
    const state = createInitialState({ platform: 'windows' });
    state.leftRailCollapsed = false;
    state.inspectorCollapsed = true;
    state.isSettingsOpen = false;
    let inspectorToggles = 0;
    let ensures = 0;
    let renders = 0;
    const listeners = new Map();
    const fakeWin = {
      addEventListener(type, fn) {
        listeners.set(type, fn);
      },
      removeEventListener() {},
    };
    const ctrl = createDropdownKeybindController({
      getState: () => state,
      render: () => {
        renders += 1;
      },
      onToggleInspector: () => {
        inspectorToggles += 1;
      },
      switchModel: async () => {},
      switchReasoning: async () => {},
      modalInteractionController: {
        handleGlobalEscape: () => false,
        handleGlobalEnter: () => false,
        closeContextMenuIfClickedOutside: () => {},
      },
      ensureSettingsSectionData: () => {
        ensures += 1;
      },
      requestSettingsExit: () => {},
      getLastInputDockSnapshot: () => null,
      setLastInputDockSnapshot: () => {},
    });
    ctrl.setupGlobalKeybinds(fakeWin);
    const onKeydown = listeners.get('keydown');
    assert.equal(typeof onKeydown, 'function');

    docEl.dataset.desktopOnboarding = 'true';
    let preventCount = 0;
    const mkEvt = (key, extra = {}) => ({
      key,
      ctrlKey: true,
      metaKey: false,
      defaultPrevented: false,
      preventDefault() {
        preventCount += 1;
      },
      ...extra,
    });

    onKeydown(mkEvt('b'));
    onKeydown(mkEvt('\\', { ctrlKey: false, metaKey: true }));
    assert.equal(preventCount, 2);
    assert.equal(state.leftRailCollapsed, false);
    assert.equal(inspectorToggles, 0);
    assert.equal(renders, 0);

    // Cmd/Ctrl+, still opens Settings during onboarding
    onKeydown(mkEvt(','));
    assert.equal(state.isSettingsOpen, true);
    assert.equal(ensures, 1);
    assert.equal(renders, 1);

    // After onboarding exits, workspace toggle shortcuts resume normally
    delete docEl.dataset.desktopOnboarding;
    onKeydown(mkEvt('b'));
    onKeydown(mkEvt('\\'));
    assert.equal(state.leftRailCollapsed, true);
    assert.equal(inspectorToggles, 1);
    assert.equal(renders, 2);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('Desktop fullscreen onboarding CSS contract: hides titlebar & workspace descendants, stacks below z-50, full-bleed 50/50 split & no url-combo', () => {
  const desktopCss = fs.readFileSync(
    path.join(REPO_ROOT, 'packages/desktop/src/renderer/styles.css'),
    'utf8',
  ).replace(/\/\*[\s\S]*?\*\//g, '');
  const convCss = fs.readFileSync(
    path.join(REPO_ROOT, 'packages/ui/src/styles/conversation.css'),
    'utf8',
  ).replace(/\/\*[\s\S]*?\*\//g, '');

  // Desktop CSS hides #react-titlebar-host, .flux-body-container and descendants with !important
  const hideBlockMatch = /html\[data-desktop-onboarding="true"\]\s+#react-titlebar-host,\s*html\[data-desktop-onboarding="true"\]\s+#react-titlebar-host\s+\*,\s*html\[data-desktop-onboarding="true"\]\s+\.flux-body-container,\s*html\[data-desktop-onboarding="true"\]\s+\.flux-body-container\s+\*\s*\{([^}]+)\}/.exec(desktopCss);
  assert.ok(hideBlockMatch, 'styles.css 必须强隐藏 #react-titlebar-host、.flux-body-container 及其全部后代');
  assert.match(hideBlockMatch[1], /visibility\s*:\s*hidden\s*!important/);
  assert.match(hideBlockMatch[1], /pointer-events\s*:\s*none\s*!important/);

  // conversation.css fullscreen onboarding page rule
  const pageRule = /\.hf-onboard-desktop-page\s*\{([^}]+)\}/.exec(convCss);
  assert.ok(pageRule, 'conversation.css 必须定义 .hf-onboard-desktop-page');
  assert.match(pageRule[1], /position\s*:\s*fixed/);
  assert.match(pageRule[1], /inset\s*:\s*0/);
  const zMatch = /z-index\s*:\s*(\d+)/.exec(pageRule[1]);
  assert.ok(zMatch, '.hf-onboard-desktop-page 必须显式声明数字 z-index');
  const zIndex = Number(zMatch[1]);
  assert.ok(zIndex > 0 && zIndex < 50, `引导页 z-index(${zIndex}) 必须低于 SettingsModal(50)`);

  // Desktop scroll container reserves scroll-padding-top for top drag strip
  const bodyRule = /\.hf-onboard-desktop-body\s*\{([^}]+)\}/.exec(convCss);
  assert.ok(bodyRule);
  assert.match(bodyRule[1], /scroll-padding-top\s*:/);

  // Full-bleed 50/50 split card without card box chrome
  const splitRule = /\.hf-onboard-split-card\s*\{([^}]+)\}/.exec(convCss);
  assert.ok(splitRule);
  assert.match(splitRule[1], /width\s*:\s*100%/);
  assert.match(splitRule[1], /grid-template-columns\s*:\s*minmax\(0,\s*1fr\)\s+minmax\(0,\s*1fr\)/);
  assert.match(splitRule[1], /border-radius\s*:\s*0/);
  assert.match(splitRule[1], /border\s*:\s*none/);
  assert.match(splitRule[1], /box-shadow\s*:\s*none/);

  assert.match(convCss, /\.hf-onboard-center-stage\s*\{/);
  assert.doesNotMatch(convCss, /\.hf-onboard-url-combo\b/, '旧组合框样式 .hf-onboard-url-combo 应删除');
  assert.doesNotMatch(convCss, /\.hf-onboard-url-proto\b/, '旧协议下拉样式 .hf-onboard-url-proto 应删除');
});
