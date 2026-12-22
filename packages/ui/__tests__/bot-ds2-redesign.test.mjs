import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BotManagerView,
  MobileBotHubScreen,
  MobileBotSubpagePanel,
  SettingsModal,
  setLocale,
  t,
} from '../dist/index.js';
import { BotAvatarDeck } from '../dist/components-react/patterns/BotAvatarDeck.js';
import { BotAvatarPickerPanel } from '../dist/components-react/settings/BotAvatarPickerPanel.js';
import { BotDiscardDialog } from '../dist/components-react/settings/BotDiscardDialog.js';
import { createHookDriver, findAll, findByTestId, flushMicrotasks } from './helpers/reactHookDriver.mjs';
import {
  makeLearningGraph,
  makeSettingsActions,
  makeSettingsSnapshot,
  textContent,
  withDomGlobals,
} from './helpers/mobilePageFixtures.mjs';

function makeMultiGwBotSnapshot(overrides = {}) {
  const graph = makeLearningGraph({ profile: 'pixel' });
  const base = makeSettingsSnapshot({
    isOpen: true,
    section: 'agents',
    locale: 'zh',
    selectedGatewayId: 'gw-studio',
    gateways: [
      { id: 'gw-studio', name: 'Studio', url: 'http://127.0.0.1:9119', status: 'connected', enabled: true, latencyMs: 12 },
      { id: 'gw-home', name: 'Home', url: 'http://127.0.0.1:9120', status: 'connected', enabled: true, latencyMs: 18 },
      { id: 'gw-lab', name: 'Lab', url: 'http://127.0.0.1:9121', status: 'offline', enabled: true, latencyMs: 0 },
    ],
    botDirectory: [
      { id: 'pixel', gatewayId: 'gw-studio', displayName: 'Pixel', description: '负责界面设计', model: 'claude-sonnet-4-5', isDefault: true, hasDraft: false },
      { id: 'mori', gatewayId: 'gw-studio', displayName: 'Mori', description: '整理知识库', model: 'gemini-3-pro', isDefault: false, hasDraft: false },
      { id: 'pixel', gatewayId: 'gw-home', displayName: 'Pixel', description: '处理照片', model: 'anthropic/claude-sonnet-4.5', isDefault: false, hasDraft: true },
      { id: 'atlas', gatewayId: 'gw-lab', displayName: 'Atlas Research', description: '分析实验记录', model: 'gpt-5.2', isDefault: false, hasDraft: false },
    ],
    learningState: {
      status: 'ready',
      profile: 'pixel',
      graph,
    },
    learningDetail: {
      status: 'ready',
      id: graph.nodes[0].id,
      content: '设计系统组件必须统一复用。',
      updatedAt: '2026-12-20',
    },
    botManagement: {
      status: { status: 'idle', activeBotId: 'pixel' },
      roster: [
        { id: 'pixel', displayName: 'Pixel', description: '负责界面设计', model: 'claude-sonnet-4-5', isDefault: true, hasDraft: false },
        { id: 'mori', displayName: 'Mori', description: '整理知识库', model: 'gemini-3-pro', isDefault: false, hasDraft: false },
      ],
      activeBotId: 'pixel',
      activeDetail: {
        id: 'pixel',
        displayName: 'Pixel',
        description: '负责界面设计',
        model: 'claude-sonnet-4-5',
        provider: 'anthropic',
        soul: '负责界面设计、交互原型和视觉走查',
        isDefault: true,
        avatar: '',
        toolsets: {
          authoritative: true,
          rows: [
            { id: 'terminal', label: '终端', description: '在网关中执行命令', enabled: true, toolCount: 4 },
            { id: 'browser', label: '浏览器', description: '打开网页交互', enabled: false, toolCount: 8 },
          ],
        },
        skills: {
          authoritative: true,
          rows: [
            { id: 'design-review', label: 'design-review', description: '检查界面层级', enabled: true },
            { id: 'accessibility', label: 'accessibility', description: '无障碍审查', enabled: false },
          ],
        },
        mcpServers: {
          authoritative: true,
          rows: [
            { id: 'figma', label: 'Figma', description: '读取设计稿', enabled: true, online: true, transport: 'http', toolCount: 3 },
            { id: 'github', label: 'GitHub', description: '仓库检索', enabled: false, online: false, transport: 'stdio', toolCount: 5 },
          ],
        },
      },
      availableModels: [
        { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', provider: 'anthropic', providerName: 'Anthropic' },
        { id: 'gpt-5.2', name: 'GPT-5.2', provider: 'openai', providerName: 'OpenAI' },
        { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', provider: 'openrouter', providerName: 'OpenRouter' },
      ],
      activeDraft: undefined,
      isBusy: false,
      wizard: {
        open: false,
        draft: {
          mode: 'blank', name: '', displayName: '', description: '', model: '', provider: '',
          cloneFrom: '', cloneChannels: false, mirrorCredentials: false,
        },
        busy: false,
      },
      exitPrompt: null,
      errorBanner: undefined,
      confirmPending: undefined,
    },
  });
  return { ...base, ...overrides };
}

test('DS2-BOT-RED-01: Desktop opens directly on active BOT workbench with Switch BOT popover, New BOT, 6 DS2 Tabs, and capability detail subpages', () => withDomGlobals(() => {
  setLocale('zh-CN');
  const snap = makeMultiGwBotSnapshot();
  const actions = makeSettingsActions();
  const driver = createHookDriver({});
  const mounted = driver.mount(() => React.createElement(SettingsModal, { snapshot: snap, actions }));
  try {
    let tree = mounted.tree;
    // Desktop opens directly on BOT detail (no gallery-first landing)
    assert.equal(findAll(tree, (n) => n?.props?.['data-bot-view'] === 'gallery').length, 0);
    const switchBtn = findByTestId(tree, 'bot-switch-trigger');
    assert.ok(switchBtn, 'Desktop profile header must render Switch BOT trigger');
    const newBtn = findByTestId(tree, 'bot-create');
    assert.ok(newBtn, 'Desktop profile header must render New BOT button');

    // Open Switch BOT popover -> shows BotRosterList with gateway scope & composite-keyed items
    switchBtn.props.onClick();
    tree = mounted.rerender();
    const popover = findAll(tree, (n) => n?.props?.['data-bot-switcher-popover'] === 'true')[0];
    assert.ok(popover, 'Clicking Switch BOT must open controlled switcher popover');
    assert.ok(textContent(popover).includes('Studio'));
    assert.ok(textContent(popover).includes('Home'));
    assert.ok(textContent(popover).includes('Lab'));

    // 6 DS2 Tabs present
    const tabs = findAll(tree, (n) => typeof n?.props?.['data-bot-tab'] === 'string');
    assert.equal(tabs.length, 6);

    // Click Tools tab -> click a toolset row -> opens Toolset detail subpage
    const toolsTab = findAll(tree, (n) => n?.props?.['data-bot-tab'] === 'toolsets')[0];
    assert.ok(toolsTab);
    toolsTab.props.onClick();
    tree = mounted.rerender();
    const entryBtn = findAll(tree, (n) => n?.props?.['data-entry'] === 'terminal')[0];
    assert.ok(entryBtn, 'Toolsets row must be inspectable via data-entry');
    entryBtn.props.onClick();
    tree = mounted.rerender();
    assert.ok(findAll(tree, (n) => n?.props?.['data-bot-subpage'] === 'toolsets').length === 1);
  } finally {
    mounted.unmount();
  }
}));

test('DS2-BOT-RED-02: Mobile BOT Home renders swipeable BotAvatarDeck Hero, 2 preference groups, All BOTs button, and no permanent Open Chat footer', () => withDomGlobals(() => {
  setLocale('zh-CN');
  const snap = makeMultiGwBotSnapshot();
  const actions = makeSettingsActions();
  const html = renderToStaticMarkup(
    React.createElement(MobileBotHubScreen, {
      allProfiles: [
        { name: 'pixel', displayName: 'Pixel', gatewayId: 'gw-studio', description: '负责界面设计', isDefault: true },
        { name: 'mori', displayName: 'Mori', gatewayId: 'gw-studio', description: '整理知识库' },
      ],
      activeBotName: 'pixel',
      gatewayConnected: true,
      connectionPhase: 'connected',
      settingsSnapshot: snap,
      modelDetails: [],
      onSelectBotSubpage: () => {},
      onOpenBotChat: () => {},
      onOpenSettingsGateway: () => {},
      onOpenBotAutomation: () => {},
      botCronCount: 2,
      settingsActions: actions,
    }),
  );
  assert.ok(html.includes('data-testid="mobile-bot-avatar-deck"'), 'Mobile BOT home must render swipeable BotAvatarDeck');
  assert.ok(html.includes('data-testid="mobile-bot-list-trigger"'), 'Mobile header must include All BOTs list trigger');
  assert.ok(html.includes('data-testid="mobile-bot-row-identity"'));
  assert.ok(html.includes('data-testid="mobile-bot-row-model"'));
  assert.ok(html.includes('data-testid="mobile-bot-row-soul"'));
  assert.ok(html.includes('data-testid="mobile-bot-row-toolsets"'));
  assert.ok(html.includes('data-testid="mobile-bot-row-skills"'));
  assert.ok(html.includes('data-testid="mobile-bot-row-mcp"'));
  assert.ok(html.includes('data-testid="mobile-bot-row-memory"'));
  assert.ok(html.includes('data-testid="mobile-bot-row-automation"'));
  assert.equal(html.includes('data-testid="mobile-bot-open-chat"'), false, 'Mobile BOT home must match Flux-DS2-BOT.html without permanent Open Chat footer');
}));

test('DS2-BOT-RED-03: Mobile capability detail retains dirty save bar and supports MCP inline remove confirmation', () => withDomGlobals(() => {
  setLocale('zh-CN');
  const snap = makeMultiGwBotSnapshot();
  snap.botManagement.activeDraft = {
    displayName: 'Pixel',
    description: '负责界面设计',
    model: 'claude-sonnet-4-5',
    provider: 'anthropic',
    soul: '负责界面设计、交互原型和视觉走查',
    isDefault: true,
    avatar: { kind: 'unchanged' },
    disabledSkills: [],
    enabledToolsets: ['terminal'],
    enabledMcpServers: [],
  };
  const actions = makeSettingsActions({
    onRemoveMcpServer: async () => ({ ok: true }),
    onTestMcpServer: async () => ({ ok: true, tools: [{ name: 'get_metadata', description: 'Read page' }], prompts: 0, resources: 0, oauthNeeded: false }),
  });
  const driver = createHookDriver({});
  const mounted = driver.mount(() =>
    React.createElement(MobileBotSubpagePanel, {
      subpage: 'mcp',
      settingsSnapshot: snap,
      settingsActions: actions,
      onBack: () => {},
      onOpenBotChat: () => {},
      onOpenProviders: () => {},
    }),
  );
  try {
    let tree = mounted.tree;
    const figmaBtn = findAll(tree, (n) => n?.props?.['data-entry'] === 'figma')[0];
    assert.ok(figmaBtn, 'MCP list item must expose data-entry="figma"');
    figmaBtn.props.onClick();
    tree = mounted.rerender();
    assert.ok(findByTestId(tree, 'mobile-bot-save-bar'), 'Dirty save bar must remain visible inside MCP detail subpage');
    const removeBtn = findAll(tree, (n) => n?.props?.['data-remove'] === 'true')[0];
    assert.ok(removeBtn, 'MCP detail must expose data-remove button');
    assert.equal(removeBtn.props.disabled, true, 'Remove MCP button must be disabled while draft is dirty');
  } finally {
    mounted.unmount();
  }
}));

test('DS2-BOT-04: BotAvatarDeck supports keyboard arrows, pointer swipe left/right, side orb tap, and 2-BOT wrap', () => withDomGlobals(() => {
  setLocale('zh-CN');
  const selected = [];
  const items = [
    { key: 'gw-studio\0pixel', id: 'pixel', gatewayId: 'gw-studio', gatewayName: 'Studio', name: 'Pixel', description: '负责界面设计', isDefault: true, hasDraft: false },
    { key: 'gw-studio\0mori', id: 'mori', gatewayId: 'gw-studio', gatewayName: 'Studio', name: 'Mori', description: '整理知识库', isDefault: false, hasDraft: true },
  ];
  let activeKey = items[0].key;
  const driver = createHookDriver({});
  const mounted = driver.mount(() =>
    React.createElement(BotAvatarDeck, {
      items,
      activeKey,
      onSelect: (item) => {
        selected.push(item.key);
        activeKey = item.key;
      },
      onOpenAvatar: () => selected.push('open-avatar'),
    }),
  );
  try {
    let tree = mounted.tree;
    const getRail = (tTree) => findAll(tTree, (n) => n.props?.['data-gesture-ignore'] === 'pan-x')[0];
    assert.ok(getRail(tree));
    // Keyboard ArrowRight advances to next BOT, ArrowLeft wraps back
    getRail(tree).props.onKeyDown({ key: 'ArrowRight', preventDefault() {} });
    assert.equal(selected.at(-1), 'gw-studio\0mori');
    tree = mounted.rerender();
    getRail(tree).props.onKeyDown({ key: 'ArrowLeft', preventDefault() {} });
    assert.equal(selected.at(-1), 'gw-studio\0pixel');
    tree = mounted.rerender();

    // Pointer swipe left selects next BOT
    const railSwipe = getRail(tree);
    railSwipe.props.onPointerDown({ type: 'pointerdown', isPrimary: true, button: 0, pointerId: 1, clientX: 220, clientY: 100, target: null, currentTarget: { setPointerCapture() {}, releasePointerCapture() {} } });
    railSwipe.props.onPointerMove({ type: 'pointermove', isPrimary: true, pointerId: 1, clientX: 120, clientY: 102 });
    railSwipe.props.onPointerUp({ type: 'pointerup', isPrimary: true, pointerId: 1, clientX: 120, clientY: 102, currentTarget: { releasePointerCapture() {} } });
    assert.equal(selected.at(-1), 'gw-studio\0mori');
    tree = mounted.rerender();

    // Pointer cancel cleans up safely
    const railCancel = getRail(tree);
    railCancel.props.onPointerDown({ type: 'pointerdown', isPrimary: true, button: 0, pointerId: 2, clientX: 100, clientY: 100, target: null, currentTarget: { setPointerCapture() {}, releasePointerCapture() {} } });
    railCancel.props.onPointerCancel({ type: 'pointercancel', isPrimary: true, pointerId: 2, clientX: 100, clientY: 100, currentTarget: { releasePointerCapture() {} } });

    // Click side orb switches BOT; pagination dots reflect current orb
    const sideBtn = findAll(tree, (n) => n.type === 'button' && n.props?.['data-bot-orb'] === 'pixel')[0];
    assert.ok(sideBtn);
    sideBtn.props.onClick({ detail: 1 });
    assert.equal(selected.at(-1), 'gw-studio\0pixel');
    tree = mounted.rerender();
    const dots = findAll(tree, (n) => n.type === 'i' && typeof n.props?.['data-current'] === 'string');
    assert.equal(dots.length, 2);
    assert.equal(dots[0].props['data-current'], 'true');
    assert.ok(textContent(tree).includes('Pixel'));
    assert.ok(textContent(tree).includes('Studio'));
  } finally {
    mounted.unmount();
  }
}));

test('DS2-BOT-05: Desktop dirty guard (Keep draft / Discard / Cancel), offline gateway recovery, avatar picker, and model picker', async () => {
  await withDomGlobals(async () => {
    setLocale('zh-CN');
    const calls = [];
    const baseSnap = makeMultiGwBotSnapshot();
    const dirtyDraft = {
      displayName: 'Pixel Edited',
      description: '负责界面设计',
      model: 'claude-sonnet-4-5',
      provider: 'anthropic',
      soul: '负责界面设计、交互原型和视觉走查',
      isDefault: true,
      avatar: { kind: 'unchanged' },
      disabledSkills: [],
      enabledToolsets: ['terminal'],
      enabledMcpServers: ['figma'],
    };
    let snap = {
      ...baseSnap,
      botManagement: { ...baseSnap.botManagement, activeDraft: dirtyDraft },
    };
    const actions = makeSettingsActions({
      onSelectBotSettle: (id, gwId, opts) => calls.push(['select', id, gwId, Boolean(opts?.keepDraft)]),
      onResetBotDraft: (id) => calls.push(['reset', id]),
      onOpenBotWizard: () => calls.push(['wizard']),
      onBotDraftChange: (id, patch) => calls.push(['draft', id, Object.keys(patch).sort().join(',')]),
      onConnectGatewayInstance: (gwId) => calls.push(['connect', gwId]),
    });
    const driver = createHookDriver({});
    const mounted = driver.mount(() => React.createElement(BotManagerView, { snapshot: snap, actions }));
    try {
      let tree = mounted.tree;
      // Open Switch BOT popover and pick another BOT while dirty -> opens BotDiscardDialog
      findByTestId(tree, 'bot-switch-trigger').props.onClick();
      tree = mounted.rerender();
      const moriItem = findAll(tree, (n) => n.props?.['data-bot-card'] === 'mori' && typeof n.props?.onClick === 'function')[0];
      assert.ok(moriItem);
      moriItem.props.onClick();
      tree = mounted.rerender();
      const stayBtn = findAll(tree, (n) => n.props?.['data-bot-exit-choice'] === 'stay')[0];
      assert.ok(stayBtn, 'Dirty BOT switch must open BotDiscardDialog');

      // Cancel closes dialog without switching
      stayBtn.props.onClick();
      tree = mounted.rerender();
      assert.equal(findAll(tree, (n) => n.props?.['data-bot-exit-choice'] === 'stay').length, 0);
      assert.equal(calls.length, 0);

      // Re-open and choose Keep draft -> calls onSelectBotSettle with keepDraft: true
      findByTestId(tree, 'bot-switch-trigger').props.onClick();
      tree = mounted.rerender();
      findAll(tree, (n) => n.props?.['data-bot-card'] === 'mori' && typeof n.props?.onClick === 'function')[0].props.onClick();
      tree = mounted.rerender();
      findAll(tree, (n) => n.props?.['data-bot-exit-choice'] === 'keep')[0].props.onClick();
      tree = mounted.rerender();
      assert.deepEqual(calls.at(-1), ['select', 'mori', 'gw-studio', true]);

      // Click New BOT while dirty -> choose Discard -> resets draft and opens wizard
      findByTestId(tree, 'bot-create').props.onClick();
      tree = mounted.rerender();
      findAll(tree, (n) => n.props?.['data-bot-exit-choice'] === 'discard')[0].props.onClick();
      tree = mounted.rerender();
      assert.ok(calls.some((c) => c[0] === 'reset' && c[1] === 'pixel'));
      assert.ok(calls.some((c) => c[0] === 'wizard'));

      // Open Avatar subpage -> select preset
      const avatarBtn = findByTestId(tree, 'bot-avatar-trigger');
      assert.ok(avatarBtn);
      avatarBtn.props.onClick();
      tree = mounted.rerender();
      assert.ok(findAll(tree, (n) => n.props?.['data-bot-subpage'] === 'avatar')[0]);
      const presetBtn = findAll(tree, (n) => n.type === 'button' && typeof n.props?.['data-avatar-preset'] === 'string')[0];
      assert.ok(presetBtn);
      await presetBtn.props.onClick();
      await flushMicrotasks();

      // Open Model subpage -> search -> select another provider/model -> apply
      findAll(tree, (n) => n.props?.['data-bot-subpage-back'] === 'true')[0]?.props.onClick();
      tree = mounted.rerender();
      const modelRow = findAll(tree, (n) => n.props?.id === 'bot-model')[0];
      assert.ok(modelRow);
      modelRow.props.onClick();
      tree = mounted.rerender();
      assert.ok(findAll(tree, (n) => n.props?.['data-bot-subpage'] === 'models')[0]);
      const searchInput = findByTestId(tree, 'bot-model-search');
      searchInput.props.onChange({ target: { value: 'GPT' } });
      tree = mounted.rerender();
      const gptOption = findAll(tree, (n) => n.props?.['data-model-option'] === 'gpt-5.2')[0];
      assert.ok(gptOption);
      gptOption.props.onClick();
      tree = mounted.rerender();
      const applyBtn = findByTestId(tree, 'bot-model-apply');
      applyBtn.props.onClick();
      tree = mounted.rerender();
      assert.ok(calls.some((c) => c[0] === 'draft' && c[2].includes('model')));

      // Offline gateway state renders EmptyState with Reconnect button
      snap = {
        ...baseSnap,
        selectedGatewayId: 'gw-lab',
        gateway: { id: 'gw-lab', name: 'Lab', url: 'http://127.0.0.1:9121', status: 'offline', enabled: true, latencyMs: 0 },
        botManagement: { ...baseSnap.botManagement, activeBotId: 'atlas', activeDetail: undefined, activeDraft: undefined },
      };
      tree = mounted.rerender();
      const reconnectBtn = findAll(tree, (n) => n.type === 'button' && textContent(n) === t('bot.reconnectBtn'))[0];
      assert.ok(reconnectBtn, 'Offline gateway BOT page must show Reconnect action');
      reconnectBtn.props.onClick();
      assert.ok(calls.some((c) => c[0] === 'connect' && c[1] === 'gw-lab'));
    } finally {
      mounted.unmount();
    }
  });
});

test('DS2-BOT-06: Capability workbench covers MCP test (ok/oauth/error), inline remove confirm, and Memory -> Related Skill cross-navigation', async () => {
  await withDomGlobals(async () => {
    setLocale('zh-CN');
    const removed = [];
    const testQueue = [
      { ok: true, tools: [{ name: 'read_file', description: 'Read file' }], prompts: 1, resources: 0, oauthNeeded: false },
      { ok: false, tools: [], prompts: 0, resources: 0, oauthNeeded: true },
      { ok: false, tools: [], prompts: 0, resources: 0, oauthNeeded: false, error: 'Connection refused' },
    ];
    const snap = makeMultiGwBotSnapshot();
    const graph = snap.learningState.graph;
    // Add a skill node in Memory graph linking to existing BOT skill 'design-review'
    graph.nodes.push({
      id: 'skill:design-review',
      kind: 'skill',
      label: 'design-review',
      summary: 'Follow Flux DS 2.0',
      category: 'skill',
    });
    const actions = makeSettingsActions({
      onTestMcpServer: async () => testQueue.shift(),
      onRemoveMcpServer: async (_botId, name) => {
        removed.push(name);
        return { ok: true };
      },
      onInspectSkill: async (name) => ({ ok: true, name, content: `# ${name}\n\nDetails` }),
    });

    // 1. Mobile MCP subpage: open detail -> run 3 test outcomes -> inline remove confirm -> confirm remove
    const mcpDriver = createHookDriver({});
    const mcpMounted = mcpDriver.mount(() =>
      React.createElement(MobileBotSubpagePanel, {
        subpage: 'mcp',
        settingsSnapshot: snap,
        settingsActions: actions,
        onBack: () => {},
        onOpenBotChat: () => {},
        onOpenProviders: () => {},
      }),
    );
    try {
      let tree = mcpMounted.tree;
      findAll(tree, (n) => n.props?.['data-entry'] === 'figma')[0].props.onClick();
      tree = mcpMounted.rerender();

      for (const expectedText of ['read_file', t('bot.mcpTestOauthDesc'), 'Connection refused']) {
        const testBtn = findAll(tree, (n) => n.props?.['data-mcp-test'] === 'figma')[0];
        assert.ok(testBtn);
        await testBtn.props.onClick();
        await flushMicrotasks();
        tree = mcpMounted.rerender();
        assert.ok(textContent(tree).includes(expectedText), `Expected MCP test result to include "${expectedText}"`);
      }

      // Click Remove -> enters inline confirmation subpage -> confirm remove
      findAll(tree, (n) => n.props?.['data-remove'] === 'true')[0].props.onClick();
      tree = mcpMounted.rerender();
      assert.ok(findAll(tree, (n) => n.props?.['data-mcp-remove-dialog'] === 'true')[0]);
      const confirmRemoveBtn = findAll(tree, (n) => n.props?.['data-mcp-remove-confirm'] === 'true')[0];
      assert.ok(confirmRemoveBtn);
      await confirmRemoveBtn.props.onClick();
      await flushMicrotasks();
      assert.deepEqual(removed, ['figma']);
    } finally {
      mcpMounted.unmount();
    }

    // 2. Mobile Memory subpage: open memory skill node -> click open related skill -> opens crossSkillDetail -> Back returns to memory detail
    const memDriver = createHookDriver({});
    const memMounted = memDriver.mount(() =>
      React.createElement(MobileBotSubpagePanel, {
        subpage: 'memory',
        settingsSnapshot: snap,
        settingsActions: actions,
        onBack: () => {},
        onOpenBotChat: () => {},
        onOpenProviders: () => {},
      }),
    );
    try {
      let tree = memMounted.tree;
      const memRow = findAll(tree, (n) => n.props?.['data-entry'] === 'skill:design-review')[0];
      assert.ok(memRow);
      memRow.props.onClick();
      tree = memMounted.rerender();
      const relatedBtn = findByTestId(tree, 'memory-open-skill-btn');
      assert.ok(relatedBtn, 'Memory skill node detail must link to related skill');
      relatedBtn.props.onClick();
      tree = memMounted.rerender();
      await flushMicrotasks();
      tree = memMounted.rerender();
      assert.ok(findAll(tree, (n) => n.props?.['data-bot-subpage'] === 'skills')[0], 'Cross-navigated view must render Skill detail');
      findByTestId(tree, 'mobile-bot-subpage-back').props.onClick();
      tree = memMounted.rerender();
      assert.ok(findAll(tree, (n) => n.props?.['data-bot-subpage'] === 'memory')[0], 'Back from related skill must return to Memory detail');
    } finally {
      memMounted.unmount();
    }
  });
});

test('DS2-BOT-07: MobileBotHubScreen All BOTs view, search/gateway filter, and dirty guard on BOT switch & New BOT', () => withDomGlobals(() => {
  setLocale('zh-CN');
  const events = [];
  const snap = makeMultiGwBotSnapshot();
  snap.botManagement.activeDraft = {
    displayName: 'Pixel Draft',
    description: '负责界面设计',
    model: 'claude-sonnet-4-5',
    provider: 'anthropic',
    soul: '负责界面设计、交互原型和视觉走查',
    isDefault: true,
    avatar: { kind: 'unchanged' },
    disabledSkills: [],
    enabledToolsets: ['terminal'],
    enabledMcpServers: ['figma'],
  };
  const actions = makeSettingsActions({
    onSelectBotSettle: (id, gwId, opts) => events.push(['select', id, gwId, Boolean(opts?.keepDraft)]),
    onResetBotDraft: (id) => events.push(['reset', id]),
    onOpenBotWizard: () => events.push(['wizard']),
  });
  const driver = createHookDriver({});
  const mounted = driver.mount(() =>
    React.createElement(MobileBotHubScreen, {
      allProfiles: [
        { name: 'pixel', displayName: 'Pixel', gatewayId: 'gw-studio', description: '负责界面设计', isDefault: true },
        { name: 'mori', displayName: 'Mori', gatewayId: 'gw-studio', description: '整理知识库' },
      ],
      activeBotName: 'pixel',
      gatewayConnected: true,
      connectionPhase: 'connected',
      settingsSnapshot: snap,
      modelDetails: [],
      onSelectBotSubpage: (sp) => events.push(['subpage', sp]),
      onOpenBotChat: () => {},
      onOpenSettingsGateway: () => {},
      onOpenBotAutomation: () => {},
      botCronCount: 2,
      settingsActions: actions,
    }),
  );
  try {
    let tree = mounted.tree;
    // Open All BOTs screen -> search -> clear -> pick mori -> triggers dirty dialog
    findByTestId(tree, 'mobile-bot-list-trigger').props.onClick();
    tree = mounted.rerender();
    assert.ok(findByTestId(tree, 'mobile-bot-all-screen'));
    const search = findAll(tree, (n) => n.props?.['data-bot-gallery-search'] === 'true')[0];
    assert.ok(search);
    search.props.onChange({ target: { value: 'nonexistent-xyz' } });
    tree = mounted.rerender();
    assert.ok(textContent(tree).includes(t('bot.galleryEmptySearch')));
    const clearBtn = findAll(tree, (n) => n.props?.['data-bot-gallery-reset'] === 'true')[0];
    clearBtn.props.onClick();
    tree = mounted.rerender();
    findAll(tree, (n) => n.props?.['data-bot-card'] === 'mori' && typeof n.props?.onClick === 'function')[0].props.onClick();
    tree = mounted.rerender();
    assert.ok(findAll(tree, (n) => n.props?.['data-bot-exit-choice'] === 'keep')[0]);
    findAll(tree, (n) => n.props?.['data-bot-exit-choice'] === 'keep')[0].props.onClick();
    tree = mounted.rerender();
    assert.deepEqual(events.at(-1), ['select', 'mori', 'gw-studio', true]);

    // Click New BOT while dirty -> Discard -> resets draft and opens wizard
    findByTestId(tree, 'mobile-bot-create-trigger').props.onClick();
    tree = mounted.rerender();
    findAll(tree, (n) => n.props?.['data-bot-exit-choice'] === 'discard')[0].props.onClick();
    tree = mounted.rerender();
    assert.ok(events.some((e) => e[0] === 'reset' && e[1] === 'pixel'));
    assert.ok(events.some((e) => e[0] === 'wizard'));
  } finally {
    mounted.unmount();
  }
}));

test('DS2-BOT-08: BotAvatarPickerPanel upload & reset and BotDiscardDialog null when closed', async () => {
  await withDomGlobals(async () => {
    setLocale('zh-CN');
    assert.equal(
      renderToStaticMarkup(
        React.createElement(BotDiscardDialog, {
          open: false,
          density: 'desktop',
          onKeepDraft: () => {},
          onDiscard: () => {},
          onStay: () => {},
        }),
      ),
      '',
    );
    const changes = [];
    const driver = createHookDriver({});
    const mounted = driver.mount(() =>
      React.createElement(BotAvatarPickerPanel, {
        density: 'desktop',
        botId: 'pixel',
        botName: 'Pixel',
        currentAvatar: 'data:image/png;base64,AAAA',
        canReset: true,
        cropAvatarFn: async () => 'data:image/webp;base64,BBBB',
        onSelectAvatarDataUrl: (url) => changes.push(['select', url]),
        onResetAvatar: () => changes.push(['reset']),
      }),
    );
    try {
      const tree = mounted.tree;
      const fileInput = findByTestId(tree, 'bot-avatar-file-input');
      assert.ok(fileInput);
      const fakeFile = { name: 'face.png', size: 1024, type: 'image/png' };
      await fileInput.props.onChange({ target: { files: [fakeFile], value: 'face.png' } });
      await flushMicrotasks();
      assert.deepEqual(changes.at(-1), ['select', 'data:image/webp;base64,BBBB']);
      const resetBtn = findByTestId(tree, 'bot-avatar-reset-btn');
      assert.ok(resetBtn);
      resetBtn.props.onClick();
      assert.deepEqual(changes.at(-1), ['reset']);
    } finally {
      mounted.unmount();
    }
  });
});

test('DS2-BOT-09: Desktop header integrates inline pencil rename, default switch, copy ID; Basic Info deduplicates; SOUL is non-resizable full-height', () => withDomGlobals(() => {
  setLocale('zh-CN');
  const draftPatches = [];
  let snap = makeMultiGwBotSnapshot();
  const actions = makeSettingsActions({
    onBotDraftChange: (_id, patch) => {
      draftPatches.push(patch);
      const prev = snap.botManagement.activeDraft ?? {
        displayName: snap.botManagement.activeDetail.displayName,
        description: snap.botManagement.activeDetail.description,
        model: snap.botManagement.activeDetail.model,
        provider: snap.botManagement.activeDetail.provider,
        soul: snap.botManagement.activeDetail.soul,
        isDefault: snap.botManagement.activeDetail.isDefault,
        avatar: { kind: 'unchanged' },
        disabledSkills: [],
        enabledToolsets: ['terminal'],
        enabledMcpServers: ['figma'],
      };
      snap = {
        ...snap,
        botManagement: { ...snap.botManagement, activeDraft: { ...prev, ...patch } },
      };
    },
  });
  const driver = createHookDriver({});
  const mounted = driver.mount(() => React.createElement(BotManagerView, { snapshot: snap, actions }));
  try {
    let tree = mounted.tree;
    // Basic Info on Desktop contains ONLY description + model (no duplicate name/default/id/gateway)
    const basicForm = findByTestId(tree, 'bot-basic-info-form');
    assert.ok(basicForm);
    assert.equal(findAll(basicForm, (n) => n.props?.id === 'bot-display-name').length, 0);
    assert.equal(findAll(basicForm, (n) => n.props?.id === 'bot-set-default').length, 0);
    assert.equal(findAll(basicForm, (n) => n.props?.['data-bot-copy-id'] === 'true').length, 0);

    // Header has pencil edit button, default switch, and copy ID button
    const header = findByTestId(tree, 'bot-profile-header');
    assert.ok(findByTestId(header, 'bot-name-edit-btn'));
    assert.ok(findAll(header, (n) => n.props?.id === 'bot-set-default')[0]);
    assert.ok(findAll(header, (n) => n.props?.['data-bot-copy-id'] === 'true')[0]);

    // Click pencil -> inline input appears -> type -> Escape restores previous name and closes
    findByTestId(tree, 'bot-name-edit-btn').props.onClick();
    tree = mounted.rerender();
    const inlineInput = findAll(tree, (n) => n.type === 'input' && n.props?.id === 'bot-display-name')[0];
    assert.ok(inlineInput);
    inlineInput.props.onChange({ target: { value: 'Temp Name' } });
    tree = mounted.rerender();
    findAll(tree, (n) => n.type === 'input' && n.props?.id === 'bot-display-name')[0].props.onKeyDown({
      key: 'Escape',
      preventDefault() {},
      stopPropagation() {},
    });
    tree = mounted.rerender();
    assert.equal(draftPatches.at(-1).displayName, 'Pixel');
    assert.equal(findAll(tree, (n) => n.type === 'input' && n.props?.id === 'bot-display-name').length, 0);

    // Click pencil again -> type new name -> Enter commits and closes editor
    findByTestId(tree, 'bot-name-edit-btn').props.onClick();
    tree = mounted.rerender();
    findAll(tree, (n) => n.type === 'input' && n.props?.id === 'bot-display-name')[0].props.onChange({
      target: { value: 'Pixel Pro' },
    });
    tree = mounted.rerender();
    findAll(tree, (n) => n.type === 'input' && n.props?.id === 'bot-display-name')[0].props.onKeyDown({
      key: 'Enter',
      preventDefault() {},
    });
    tree = mounted.rerender();
    assert.equal(draftPatches.at(-1).displayName, 'Pixel Pro');
    assert.equal(findAll(tree, (n) => n.type === 'input' && n.props?.id === 'bot-display-name').length, 0);

    // SOUL editor is non-resizable and full-height flex fill
    const soulTextarea = findAll(tree, (n) => n.type === 'textarea' && n.props?.id === 'bot-soul')[0];
    assert.ok(soulTextarea);
    assert.ok(String(soulTextarea.props.className).includes('resize-none'));
    assert.equal(String(soulTextarea.props.className).includes('resize-y'), false);
  } finally {
    mounted.unmount();
  }
}));
