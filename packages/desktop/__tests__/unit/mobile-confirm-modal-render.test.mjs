import test from 'node:test';
import assert from 'node:assert/strict';

import { createRenderCoordinator } from '../../dist/renderer/renderCoordinator.mjs';

test('RenderCoordinator invokes modalInteractionController.updateModals on mobile shell render', () => {
  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    raf: globalThis.requestAnimationFrame,
    gcs: globalThis.getComputedStyle,
    htmlElement: globalThis.HTMLElement,
  };

  function makeMockEl(id) {
    const el = {
      id,
      _html: '',
      children: [],
      dataset: {},
      style: { setProperty() {}, getPropertyValue: () => '', removeProperty() {} },
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      setAttribute() {},
      getAttribute: () => null,
      getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }),
      querySelector(sel) {
        if (sel === '#react-mobile-root-host') {
          return this.children.find((c) => c.id === 'react-mobile-root-host') ?? null;
        }
        return null;
      },
      querySelectorAll: () => [],
      insertAdjacentHTML() {},
      set innerHTML(val) {
        this._html = String(val);
        this.children = this._html.includes('react-mobile-root-host')
          ? [makeMockEl('react-mobile-root-host')]
          : [];
      },
      get innerHTML() {
        return this._html;
      },
    };
    return el;
  }

  const rootEl = makeMockEl('flux-app-root');
  const modalCalls = [];
  let mobileShellRendered = 0;

  globalThis.document = {
    activeElement: null,
    getElementById: (id) => (id === 'flux-app-root' ? rootEl : null),
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => makeMockEl(tag),
    addEventListener() {},
    removeEventListener() {},
    documentElement: makeMockEl('html'),
    body: makeMockEl('body'),
    head: makeMockEl('head'),
  };
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  globalThis.requestAnimationFrame = (cb) => {
    cb();
    return 1;
  };
  globalThis.getComputedStyle = () => ({ paddingBottom: '0px', getPropertyValue: () => '' });
  globalThis.HTMLElement = saved.htmlElement ?? class HTMLElement {};

  try {
    const state = {
      platform: 'android',
      activeSessionId: 's-mob',
      activeFocus: { type: 'session', sessionId: 's-mob' },
      messages: [],
      gatewayConnected: true,
      gatewayConnecting: false,
      hasOlderMessages: false,
      isLoadingOlder: false,
      messagesPhase: 'ready',
      profileName: 'default',
      lang: 'en',
      artifacts: [],
      attachments: [],
      availableModels: [],
      collapsedProviders: [],
      favoriteModels: [],
      gitDiffs: [],
      memories: [],
      mentionItems: [],
      modelCatalog: {},
      modelDetails: [],
      openFiles: [],
      queuedMessages: [],
      recentModels: [],
      sideAgentCapsules: [],
      slashItems: [],
      browserFrame: null,
      rollbackArmed: null,
      testStatus: null,
      activeFilePath: '',
      activeInspectorTab: 'files',
      approvalMode: 'smart',
      currentProvider: 'auto',
      dockNotice: '',
      fileSearchOpen: false,
      fileSearchQuery: '',
      fileShowLineNumbers: false,
      fileViewMode: 'preview',
      fileWordWrap: false,
      inspectorCollapsed: true,
      inspectorFullscreen: false,
      isMaximized: false,
      isSettingsOpen: false,
      leftRailCollapsed: false,
      mentionPopperOpen: false,
      modelMenuOpen: false,
      modelSearchQuery: '',
      selectedModel: 'auto',
      reasoningLevel: 'medium',
      settingsSection: 'providers',
      conversationWidth: 'wide',
      leftRailLayout: 'dual-rail',
      slashPopperOpen: false,
      theme: 'obsidian-gold',
      username: '',
      gatewayUrl: 'http://localhost',
      modelCatalogHash: '',
    };

    const coordinator = createRenderCoordinator({
      getState: () => state,
      hasMobileBridge: () => true,
      messageWindowManager: {
        ensureMessageWindow: () => {},
        getMessageWindowStart: () => 0,
        getMessageWindowEnd: () => 0,
        computeContentOffsetPx: () => 0,
        computeVirtualHeightPx: () => 0,
        scheduleVirtualHeightSync: () => {},
        markProgrammaticScroll: () => {},
      },
      modalInteractionController: {
        renderTaskModalHtml: () => '',
        renderContextMenuHtml: () => '',
        renderConfirmModalHtml: () => '',
        updateModals: (target) => {
          modalCalls.push(target);
        },
      },
      isStreamingActiveForCurrentSession: () => false,
      resolveSessionKnownFiles: () => [],
      getTitlebarSnapshot: () => ({ title: 'Flux' }),
      getLeftRailSnapshot: () => ({ items: [] }),
      createLeftRailActions: () => ({}),
      getPromptNavigatorSnapshot: () => ({ entries: [] }),
      createPromptNavigatorActions: () => ({}),
      rebuildPromptEntries: () => {},
      syncPromptNavigatorMeta: () => {},
      syncPromptNavigator: () => {},
      syncReactSettings: () => {},
      ensureSettingsSectionData: () => {},
      syncAgentPresenceHost: () => {},
      syncAgentPresence: () => {},
      captureStreamAnchor: () => ({ id: 'm-1', offset: 0 }),
      applyStreamAnchor: () => {},
      stabilizeStreamAnchor: () => {},
      isStreamNearBottom: () => true,
      syncStreamBottomInset: () => {},
      settleInitialBottom: () => {},
      isSessionEnterPending: () => false,
      settleSessionEnter: () => {},
      bindEvents: () => {},
      syncComposerPoppers: () => {},
    });

    coordinator.setMobileShellCoordinator({
      renderMobileShell() {
        mobileShellRendered += 1;
      },
      buildSnapshot: () => ({}),
      getActions: () => ({}),
      openSubagentDetail() {},
      getActivePane: () => 'home',
      dispose() {},
    });

    coordinator.render();
    assert.equal(mobileShellRendered, 1);
    assert.equal(modalCalls.length, 1);
    assert.equal(modalCalls[0], rootEl);
    coordinator.dispose();
  } finally {
    globalThis.document = saved.document;
    globalThis.window = saved.window;
    globalThis.requestAnimationFrame = saved.raf;
    globalThis.getComputedStyle = saved.gcs;
    globalThis.HTMLElement = saved.htmlElement;
  }
});
