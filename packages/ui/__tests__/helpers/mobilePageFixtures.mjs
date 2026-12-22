import {
  buildMobileHomeModel,
  DEFAULT_MOBILE_SECTIONS_COLLAPSED,
} from '../../dist/index.js';
import { createHookDriver } from './reactHookDriver.mjs';

const NOW_MS = Date.UTC(2026, 11, 18, 1, 0, 0);

export function textContent(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textContent).join('');
  if (typeof node === 'object') return textContent(node.props?.children);
  return '';
}

export function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export function mountWithRefs(renderFn) {
  const driver = createHookDriver({ scrollTop: 0, scrollHeight: 800, clientHeight: 400, style: {} });
  return driver.mount(renderFn);
}

export async function withDomGlobals(fn) {
  const keys = ['window', 'document', 'HTMLElement', 'HTMLFormElement', 'Element', 'Node', 'MutationObserver', 'requestAnimationFrame', 'cancelAnimationFrame'];
  const prev = Object.fromEntries(keys.map((k) => [k, globalThis[k]]));
  const noop = () => {};
  const listeners = new Map();
  const fakeNode = () => ({
    nodeType: 1,
    style: {},
    dataset: {},
    scrollTop: 0,
    setAttribute: noop,
    removeAttribute: noop,
    getAttribute: () => null,
    hasAttribute: () => false,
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
    addEventListener: (type, cb) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(cb);
    },
    removeEventListener: (type, cb) => {
      listeners.get(type)?.delete(cb);
    },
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
    addEventListener: (type, cb) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(cb);
    },
    removeEventListener: (type, cb) => {
      listeners.get(type)?.delete(cb);
    },
    dispatchEvent: (event) => {
      const set = listeners.get(event?.type);
      if (set) {
        for (const cb of Array.from(set)) cb(event);
      }
      return !event?.defaultPrevented;
    },
    getComputedStyle: () => ({}),
    requestAnimationFrame: (cb) => { cb(0); return 1; },
    cancelAnimationFrame: noop,
    ['set' + 'Timeout']: noop,
    clearTimeout: noop,
  };
  doc.defaultView = win;
  globalThis.HTMLElement = FakeEl;
  globalThis.HTMLFormElement = FakeForm;
  globalThis.Element = FakeEl;
  globalThis.Node = FakeEl;
  globalThis.MutationObserver = FakeMutationObserver;
  globalThis.requestAnimationFrame = win.requestAnimationFrame;
  globalThis.cancelAnimationFrame = win.cancelAnimationFrame;
  globalThis.document = doc;
  globalThis.window = win;
  try {
    return await fn(win);
  } finally {
    for (const k of keys) {
      if (prev[k] === undefined) delete globalThis[k];
      else globalThis[k] = prev[k];
    }
  }
}

export function makeProviderViews({ altCount = 7, includeSecondGroup = true } = {}) {
  const altModels = Array.from({ length: altCount }, (_, i) => `alt-${i + 1}`);
  const views = [
    {
      key: 'custom:fn',
      id: 'fn',
      name: 'Flux Node',
      kind: 'custom',
      availability: 'active',
      detail: 'https://fn.example.com/v1',
      models: ['alpha-1'],
      agents: [{ profile: 'default', displayName: '大总管', state: 'active', detail: 'alpha-1' }],
    },
    {
      key: 'custom:alt',
      id: 'alt',
      name: 'Alt Node',
      kind: 'custom',
      availability: 'ready',
      detail: 'https://alt.example.com/v1',
      models: altModels,
      agents: [{ profile: 'default', displayName: '大总管', state: 'ready', detail: '' }],
    },
  ];
  if (includeSecondGroup) {
    views.push({
      key: 'subscription:qwen-oauth',
      id: 'qwen-oauth',
      name: 'Qwen Subscription',
      kind: 'subscription',
      availability: 'ready',
      detail: 'deviceCode',
      models: ['qwen-max', 'qwen-plus'],
      agents: [{ profile: 'default', displayName: '大总管', state: 'ready', detail: '' }],
    });
  }
  return views;
}

export function makeSettingsSnapshot(overrides = {}) {
  const views = overrides.providerViewsData ?? makeProviderViews();
  const profiles = [
    { name: 'default', displayName: '大总管', description: '统筹日常', isDefault: true, avatar: '', timestamp: NOW_MS },
    { name: 'qa-bot', displayName: 'QA Bot', description: '测试', isDefault: false, avatar: '', timestamp: NOW_MS - 1000 },
  ];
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
    presenceLayout: 'stage',
    gateways: [
      { id: 'gw-a', name: 'Alpha', url: 'http://127.0.0.1:9119', username: '', enabled: true, status: 'connected', isDefault: true, profileName: 'default' },
      { id: 'gw-b', name: 'Beta', url: 'http://127.0.0.1:9120', username: '', enabled: true, status: 'connected', isDefault: false, profileName: 'default' },
    ],
    selectedGatewayId: 'gw-a',
    gateway: { url: 'http://127.0.0.1:9119', username: '', hasStoredPassword: false, profileName: 'default', status: 'connected', latencyMs: 12 },
    projects: { status: 'ready', data: [{ id: 'proj-1', name: 'Flux Core', path: '/workspace/flux', archived: false }] },
    bots: [{ profile: 'default', displayName: '大总管' }, { profile: 'qa-bot', displayName: 'QA Bot' }],
    scopedProfile: 'default',
    profiles: { status: 'ready', data: profiles },
    providerViews: { status: 'ready', data: views },
    providerFailures: [],
    providerAdminBusy: false,
    subscriptionCatalog: { status: 'ready', data: [] },
    customEndpoints: { status: 'ready', data: [] },
    endpointProfiles: {},
    botManagement: {
      status: { status: 'editing', activeBotId: 'default' },
      activeBotId: 'default',
      roster: [
        { id: 'default', displayName: '大总管', model: 'alpha-1', avatar: '', isDefault: true, hasDraft: false },
        { id: 'qa-bot', displayName: 'QA Bot', model: 'alt-1', avatar: '', isDefault: false, hasDraft: false },
      ],
      activeDetail: {
        id: 'default',
        displayName: '大总管',
        description: '统筹日常',
        model: 'alpha-1',
        provider: 'fn',
        soul: '# Soul\nConcise',
        isDefault: true,
        avatar: '',
        toolsets: { authoritative: true, rows: [{ id: 't1', label: 'Terminal', enabled: true, description: 'shell' }] },
        skills: { authoritative: true, rows: [{ id: 'sk1', label: 'git-ops', enabled: true, description: 'git helper' }] },
        mcpServers: { authoritative: true, rows: [{ id: 'mcp1', label: 'fs', enabled: true, online: true, transport: 'stdio' }] },
      },
      availableModels: [
        { id: 'alpha-1', name: 'Alpha 1', provider: 'fn', providerName: 'Flux Node' },
        { id: 'alt-1', name: 'Alt 1', provider: 'alt', providerName: 'Alt Node' },
      ],
      isBusy: false,
      wizard: {
        open: false,
        busy: false,
        error: undefined,
        draft: { mode: 'blank', name: '', displayName: '', description: '', model: '', provider: '', cloneFrom: '', cloneChannels: true, mirrorCredentials: true },
      },
      exitPrompt: null,
      activeDraft: {
        displayName: '大总管',
        description: '统筹日常',
        model: 'alpha-1',
        provider: 'fn',
        soul: '# Soul\nConcise',
        avatar: { kind: 'unchanged' },
        disabledSkills: [],
        enabledToolsets: ['t1'],
        enabledMcpServers: ['mcp1'],
      },
    },
    busy: false,
    ...overrides,
  };
}

export function makeSettingsActions(overrides = {}) {
  return {
    onClose: () => {},
    onSelectSection: () => {},
    onLocaleChange: () => {},
    onFontPrefsChange: () => {},
    onActivityVariantChange: () => {},
    onConversationWidthChange: () => {},
    onLeftRailLayoutChange: () => {},
    onPresenceLayoutChange: () => {},
    onSelectSettingsGateway: () => {},
    onReloadProviders: () => {},
    onToggleProviderAgent: async () => ({ ok: true }),
    onSwitchDefaultAndDisableProvider: async () => ({ ok: true }),
    onProbeEndpoint: async () => ({ kind: 'ok', resolvedBaseUrl: 'https://fn.example.com/v1', models: ['alpha-1'], modelCount: 1 }),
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
    onBotDraftChange: () => {},
    onResetBotDraft: () => {},
    onSaveBotConfig: async () => ({ ok: true }),
    onSelectBotSettle: () => {},
    onOpenBotWizard: () => {},
    onCloseBotWizard: () => {},
    onBotWizardDraftChange: () => {},
    onSubmitCreateBot: async () => ({ ok: true }),
    onFetchMcpCatalog: async () => ({ ok: true, items: [] }),
    onAddMcpServer: async () => ({ ok: true }),
    onRemoveMcpServer: async () => ({ ok: true }),
    onTestMcpServer: async () => ({ ok: true, tools: [{ name: 'ping' }], prompts: 0, resources: 0, oauthNeeded: false }),
    onSearchSkillsHub: async () => ({ ok: true, data: { rows: [], page: 1, totalPages: 1, total: 0 } }),
    onInstallSkill: async () => ({ ok: true }),
    onInspectSkill: async () => ({ ok: true, data: { name: 'sk1', markdown: '# sk1\nSkill markdown' } }),
    ...overrides,
  };
}

export function makeWorkspaceSnapshot(overrides = {}) {
  const settingsSnapshot = makeSettingsSnapshot(overrides.settingsOverrides);
  const profiles = settingsSnapshot.profiles.data;
  const homeModel = buildMobileHomeModel({
    activeSessionId: 'sess-1',
    profiles,
    groups: [],
    sessions: [{ id: 'sess-1', title: 'Session 1', botName: 'default', preview: 'hi', isPinned: false, timestamp: NOW_MS }],
    profileName: 'default',
    searchQuery: '',
    collapsed: DEFAULT_MOBILE_SECTIONS_COLLAPSED,
    nowMs: NOW_MS,
  });
  return {
    platform: 'android',
    appVersion: '0.1.4',
    theme: 'obsidian-gold',
    appearancePref: 'dark',
    locale: 'zh',
    gatewayConnected: true,
    gatewayConnecting: false,
    homeModel,
    homeTab: 'bots',
    allProfiles: profiles,
    groupAvatars: profiles,
    activePane: 'home',
    searchOpen: false,
    searchQuery: '',
    newChatOpen: false,
    newChatStep: 'compose',
    newChatTargetKind: 'bot',
    newChatTargetBot: 'default',
    newChatGroupMembers: [],
    newChatGroupName: '',
    newChatStats: { pluginsCount: 1, mcpCount: 1, skillsCount: 1 },
    settingsOpen: false,
    settingsSubpage: null,
    botSubpage: null,
    settingsSnapshot,
    activeFocus: { type: 'session', sessionId: 'sess-1' },
    activeSessionId: 'sess-1',
    activeBotName: 'default',
    activeBotDisplayName: '大总管',
    isStreaming: false,
    messagesCount: 1,
    selectedModel: 'alpha-1',
    availableModels: ['alpha-1'],
    modelDetails: [{ id: 'alpha-1', provider: 'fn', displayName: 'Alpha 1' }],
    attachments: [],
    dockNotice: '',
    inspectorTab: 'artifacts',
    inspectorReaderOpen: false,
    inspectorReaderItem: null,
    artifacts: [],
    gitDiffs: [],
    openFiles: [],
    fileTreeState: { status: 'idle' },
    fileTreeExpandedPaths: [],
    fileTreeFilterQuery: '',
    activeFilePath: '',
    workspaceRootName: 'repo',
    memories: [],
    learningState: overrides.learningState ?? { status: 'idle' },
    learningDetail: overrides.learningDetail ?? { status: 'idle' },
    groupMembers: [],
    subagentSheet: null,
    actionSheet: null,
    sideAgentCapsules: [],
    ...overrides,
  };
}

export function makeWorkspaceActions(settingsActions, overrides = {}) {
  return {
    onSelectPane: () => {},
    onSelectHomeTab: () => {},
    onSelectBotSubpage: () => {},
    onOpenSettingsSubpage: () => {},
    onSelectBot: () => {},
    onSelectGroup: () => {},
    onSelectSession: () => {},
    onToggleSection: () => {},
    onOpenSearch: () => {},
    onCloseSearch: () => {},
    onSearchChange: () => {},
    onOpenActionSheet: () => {},
    onCloseActionSheet: () => {},
    onActionOpen: () => {},
    onActionRename: () => {},
    onActionPin: () => {},
    onActionArchive: () => {},
    onActionDelete: () => {},
    onActionDisband: () => {},
    onOpenNewChat: () => {},
    onCloseNewChat: () => {},
    onSetNewChatStep: () => {},
    onSelectNewChatBot: () => {},
    onSetNewChatGroupMembers: () => {},
    onSetNewChatGroupName: () => {},
    onSubmitNewChatMessage: () => {},
    onSendMessage: () => {},
    onInterruptTurn: () => {},
    onSelectModel: () => {},
    onOpenAttachmentPicker: () => {},
    onRemoveAttachment: () => {},
    onOpenSubagentSheet: () => {},
    onCloseSubagentSheet: () => {},
    onStageReady: () => {},
    onSelectInspectorTab: () => {},
    onOpenInspectorItem: () => {},
    onCloseInspectorReader: () => {},
    onCopyInspectorText: () => {},
    onLoadFileTree: () => {},
    onToggleFileTreeDir: () => {},
    onFilterFileTree: () => {},
    onOpenWorkspaceFile: () => {},
    onDownloadInspectorFile: () => {},
    onEnsureLearning: () => {},
    onRefreshLearning: () => {},
    onLoadLearningDetail: () => {},
    onHapticSelection: () => {},
    onOpenSettings: () => {},
    onCloseSettings: () => {},
    onSelectSettingsSubpage: () => {},
    onSetAppearancePreference: () => {},
    settingsActions,
    ...overrides,
  };
}

export function makeLearningGraph() {
  return {
    profile: 'default',
    source: 'learning-graph',
    totalSkills: 1,
    totalMemories: 1,
    totalSkillLinks: 1,
    nodes: [
      {
        id: 'skill:deploy-check',
        kind: 'skill',
        label: 'deploy-check',
        fullLabel: 'Deploy Check',
        skillName: 'deploy-check',
        category: 'ops',
        uses: 5,
        date: '2026-12-01',
        preview: 'Deploy Check preview',
        description: 'Verify deployment health',
        x: 100,
        y: 100,
        radius: 18,
      },
      {
        id: 'memory:release-window',
        kind: 'memory',
        label: 'Release Window',
        fullLabel: 'Prefer off-peak releases',
        category: 'workflow',
        uses: 2,
        preview: 'Off-peak window',
        description: 'Prefer off-peak release window',
        x: 220,
        y: 120,
        radius: 14,
      },
    ],
    edges: [{ source: 'memory:release-window', target: 'skill:deploy-check', kind: 'mention', weight: 1 }],
  };
}
