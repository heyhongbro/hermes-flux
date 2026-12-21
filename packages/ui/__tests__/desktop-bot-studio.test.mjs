import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { BotManagerView } from '../dist/components-react/settings/BotManagerView.js';
import { GroupedModelSelect } from '../dist/components-react/settings/ModelPicker.js';
import { SettingsModal } from '../dist/components-react/settings/SettingsModal.js';
import { setLocale } from '../dist/i18n/index.js';
import { createHookDriver, findAll, flushMicrotasks } from './helpers/reactHookDriver.mjs';
import {
  makeLearningGraph,
  makeSettingsActions,
  makeSettingsSnapshot,
  textContent,
  withDomGlobals,
} from './helpers/mobilePageFixtures.mjs';

function makeBotDetail(id = 'bot_arch', overrides = {}) {
  return {
    id,
    displayName: id === 'bot_arch' ? '架构老王' : '审查官',
    description: '负责架构设计与端到端验证',
    model: 'anthropic/claude-sonnet-4',
    soul: '# Architect\nAlways verify.',
    isDefault: id === 'bot_arch',
    avatar: '',
    toolsets: {
      authoritative: true,
      rows: [
        { id: 'fs', name: 'fs', description: 'File system access', enabled: true },
        { id: 'terminal', name: 'terminal', description: 'Shell execution', enabled: false },
      ],
    },
    skills: {
      authoritative: true,
      rows: [
        { id: 'code-review', name: 'code-review', description: 'Review PR diffs', enabled: true },
        { id: 'ui-audit', name: 'ui-audit', description: 'Check UI tokens', enabled: false },
      ],
    },
    mcpServers: {
      authoritative: true,
      rows: [
        { id: 'github', name: 'github', description: 'GitHub MCP', enabled: true, online: true, toolCount: 14 },
        { id: 'postgres', name: 'postgres', description: 'Postgres MCP', enabled: false, online: false, toolCount: 8 },
      ],
    },
    ...overrides,
  };
}

function makeStudioSnapshot(overrides = {}) {
  const graph = makeLearningGraph({ profile: 'bot_arch' });
  const firstNodeId = graph.nodes[0]?.id ?? 'mem-1';
  return makeSettingsSnapshot({
    isOpen: true,
    section: 'agents',
    locale: 'zh',
    gateways: [
      { id: 'gw-local', name: '本地网关', url: 'http://127.0.0.1:9119', status: 'connected', enabled: true, latencyMs: 12 },
    ],
    selectedGatewayId: 'gw-local',
    learningState: {
      status: 'ready',
      profile: 'bot_arch',
      graph,
    },
    learningDetail: {
      status: 'ready',
      id: firstNodeId,
      content: '所有测试必须可被破坏变红。',
      updatedAt: '刚刚',
    },
    botManagement: {
      status: { status: 'ready', activeBotId: 'bot_arch' },
      roster: [
        {
          id: 'bot_arch',
          displayName: '架构老王',
          description: '负责架构设计与端到端验证',
          model: 'anthropic/claude-sonnet-4',
          isDefault: true,
          avatar: '',
          toolsetCount: 1,
          skillCount: 1,
          mcpCount: 1,
        },
        {
          id: 'bot_rev',
          displayName: '审查官',
          description: '代码与规范审查',
          model: 'openai/gpt-5',
          isDefault: false,
          avatar: '',
          toolsetCount: 2,
          skillCount: 1,
          mcpCount: 0,
        },
      ],
      activeBotId: 'bot_arch',
      activeDetail: makeBotDetail('bot_arch'),
      availableModels: [
        { id: 'anthropic/claude-sonnet-4', name: 'Claude Sonnet 4', provider: 'anthropic', providerName: 'Anthropic' },
        { id: 'openai/gpt-5', name: 'GPT-5', provider: 'openai', providerName: 'OpenAI' },
      ],
      activeDraft: undefined,
      wizard: {
        open: false,
        draft: {
          mode: 'blank',
          name: '',
          displayName: '',
          description: '',
          model: '',
          provider: '',
          cloneFrom: '',
          cloneChannels: false,
          mirrorCredentials: false,
        },
        busy: false,
      },
      exitPrompt: null,
      errorBanner: undefined,
      confirmPending: undefined,
      highlightBotId: undefined,
      isBusy: false,
    },
    ...overrides,
  });
}

function makeStudioActions(overrides = {}) {
  return makeSettingsActions({
    onRegisterBotDirtyGuard() {},
    onSelectBotSettle() {},
    onBotDraftChange() {},
    onResetBotDraft() {},
    onDismissBotError() {},
    onDismissBotConfirm() {},
    onConfirmBotExit() {},
    onCancelBotExit() {},
    onRetryBotList() {},
    onSaveBotConfig: async () => ({ ok: true }),
    onInspectSkill: async () => ({ ok: true, data: { name: 'code-review', tags: [], markdown: '# Skill Doc\nDetails here.', isPreview: false, source: 'built-in' } }),
    onLoadLearningGraph() {},
    onLoadLearningDetail() {},
    ...overrides,
  });
}

function findByAttr(tree, attr, value) {
  return findAll(tree, (n) => (value === undefined ? n?.props?.[attr] !== undefined : n?.props?.[attr] === value));
}

test('UT-DBOT-01 & 02: Gallery default view, zero BotHeroCarousel rail, zero redundant noise, multi-gateway scope tabs', () => {
  setLocale('zh');
  return withDomGlobals(() => {
    const selectedGws = [];
    const multiGwSnap = makeStudioSnapshot({
      selectedGatewayId:'gw-local', botDirectory:[{id:'bot_arch',gatewayId:'gw-hk',displayName:'架构老王',model:'gpt-4',isDefault:true}],
      gateways: [
        { id: 'gw-local', name: '本地网关', url: 'http://127.0.0.1:9119', status: 'connected', enabled: true, latencyMs: 12 },
        { id: 'gw-hk', name: 'HK-POP 云中继', url: 'wss://hk-pop.example.com', status: 'connected', enabled: true, latencyMs: 34 },
      ],
    });
    const actions = makeStudioActions({
      onSelectSettingsGateway(id) {
        selectedGws.push(id);
      },
    });

    const driver = createHookDriver({}, { shallowComponents: [GroupedModelSelect] });
    const mounted = driver.mount(() => React.createElement(SettingsModal, { snapshot: multiGwSnap, actions }));
    let tree = mounted.tree;

    const galleries = findByAttr(tree, 'data-bot-view', 'gallery');
    assert.equal(galleries.length, 1, '打开 Bots 应默认进入 gallery 画廊视图');
    assert.equal(findByAttr(tree, 'data-bot-rail').length, 0, 'gallery 禁止渲染 BotHeroCarousel');
    assert.equal(findByAttr(tree, 'data-bot-carousel').length, 0, 'gallery 禁止渲染 BotHeroCarousel');
    assert.equal(findByAttr(tree, 'data-testid', 'settings-gateway-scope-bar').length, 0, 'SettingsModal 不得在 Bots 外层重复渲染网关条');

    const scopeBars = findByAttr(tree, 'data-bot-gateway-scope', 'true');
    assert.equal(scopeBars.length, 1, '多网关时应在 Bots 画廊内渲染网关作用域条');
    const scopeText = textContent(scopeBars[0]);
    assert.match(scopeText, /全部网关/);
    assert.match(scopeText, /本地网关/);
    assert.match(scopeText, /HK-POP 云中继/);

    const galleryText = textContent(galleries[0]);
    const noisePattern = /:\d{2,5}|\bms\b|https?:\/\/|wss?:\/\/|彼此隔离|共\s*\d+\s*个/i;
    assert.equal(noisePattern.test(galleryText), false, `画廊不得含地址/延迟/统计废话，实际文本: ${galleryText}`);

    // Gateway filters only update the visible directory
    const hkTab = findByAttr(tree, 'data-testid', 'bot-gw-tab-gw-hk')[0];
    assert.ok(hkTab);
    assert.equal(findByAttr(tree,'data-bot-card','bot_arch').length,2);
    hkTab.props.onClick();
    tree=mounted.rerender();
    assert.deepEqual(selectedGws, []);
    assert.equal(findByAttr(tree,'data-bot-card','bot_arch').length,1);
    assert.equal(findByAttr(tree,'data-bot-card','bot_arch')[0].props['data-bot-gateway'],'gw-hk');

    // Search filter & reset
    const searchInput = findByAttr(tree, 'data-bot-gallery-search', 'true')[0];
    assert.ok(searchInput);
    searchInput.props.onChange({ target: { value: 'non-existent-bot-xyz' }, currentTarget: { value: 'non-existent-bot-xyz' } });
    tree = mounted.rerender();
    assert.equal(findByAttr(tree, 'data-bot-gallery-reset', 'true').length, 1, '搜索零命中应展示重置搜索按钮');
    mounted.unmount();
  });
});

test('UT-DBOT-03 & 04: Enter studio from card, minimal Bar 1 (only back button), iconized copy ID, no redundant capability summary', async () => {
  setLocale('zh');
  await withDomGlobals(async () => {
    const settled = [];
    const copied = [];
    const notified = [];
    const snap = makeStudioSnapshot();
    const actions = makeStudioActions({
      onSelectBotSettle(id) {
        settled.push(id);
      },
      onCopy: async (text) => {
        copied.push(text);
        return true;
      },
      onNotify(msg) {
        notified.push(msg);
      },
    });

    const driver = createHookDriver({}, { shallowComponents: [GroupedModelSelect] });
    const mounted = driver.mount(() => React.createElement(BotManagerView, { snapshot: snap, actions }));
    let tree = mounted.tree;

    const revCard = findByAttr(tree, 'data-bot-card', 'bot_rev')[0];
    assert.ok(revCard, '应渲染 bot_rev 卡片');
    revCard.props.onClick();
    assert.deepEqual(settled, ['bot_rev']);

    const card = findByAttr(tree, 'data-bot-card', 'bot_arch')[0];
    assert.ok(card, '应渲染 bot_arch 卡片');
    card.props.onClick();
    tree = mounted.rerender();
    const studio = findByAttr(tree, 'data-bot-view', 'studio')[0];
    assert.ok(studio, '点击卡片后应进入 studio 工作台');
    assert.equal(findByAttr(tree, 'data-bot-rail').length, 0, 'studio 亦禁止渲染 BotHeroCarousel');

    const topbar = findByAttr(studio, 'data-bot-studio-topbar', 'true')[0];
    assert.ok(topbar, '应渲染极简顶栏 Bar 1');
    assert.equal(findByAttr(topbar, 'data-bot-back', 'true').length, 1, '顶栏应包含返回上一级按钮');
    assert.equal(findAll(topbar, (n) => n?.type === 'img' || n?.props?.['data-bot-avatar'] === 'true').length, 0, '顶栏不得重复渲染头像');
    assert.equal(/已同步|bot_arch/.test(textContent(topbar)), false, '顶栏不得显示 bot_arch ID 或已同步徽章');

    findByAttr(studio,'id','bot-model')[0].props.onClick();
    const models = mounted.rerender();
    assert.equal(findByAttr(models,'data-testid','bot-model-page').length,1);
    assert.equal(findByAttr(models,'role','dialog').length,0);
    findByAttr(models,'data-testid','bot-model-cancel')[0].props.onClick();
    tree = mounted.rerender();
    const copyBtn = findByAttr(tree, 'data-bot-copy-id', 'true')[0];
    assert.ok(copyBtn, '基本信息内应提供图标化复制 Bot ID 按钮');
    assert.equal(findByAttr(studio, 'data-bot-capability-summary', 'true').length, 0, '基本信息不得渲染冗余能力概览');

    copyBtn.props.onClick();
    await flushMicrotasks();
    assert.deepEqual(copied, ['bot_arch']);
    assert.ok(notified.length > 0);
    mounted.unmount();
  });
});

test('UT-DBOT-06 & 07: Skill sub-page (no modal) & Memory single-column Star/List + read-only sub-page (no edit/delete)', () => {
  setLocale('zh');
  return withDomGlobals(() => {
    const snap = makeStudioSnapshot();
    const actions = makeStudioActions({
      onInspectSkill: async () => ({ ok: true, data: { name: 'code-review', tags: [], markdown: '# Skill Doc\nDetails here.', isPreview: false, source: 'built-in' } }),
    });

    const driver = createHookDriver({}, { shallowComponents: [GroupedModelSelect] });
    const mounted = driver.mount(() => React.createElement(SettingsModal, { snapshot: snap, actions }));
    let tree = mounted.tree;

    // Enter studio
    findByAttr(tree, 'data-bot-card', 'bot_arch')[0].props.onClick();
    tree = mounted.rerender();

    const dialogCountBefore = findAll(tree, (n) => n?.props?.role === 'dialog' || n?.props?.['aria-modal'] === 'true' || n?.props?.['aria-modal'] === true).length;

    // Skills tab -> click skill -> subpage (no new dialog)
    findByAttr(tree, 'data-bot-tab', 'soul')[0].props.onClick();
    tree = mounted.rerender();
    findByAttr(tree, 'data-testid', 'bot-soul-preview')[0].props.onClick();
    tree = mounted.rerender();
    assert.ok(findByAttr(tree, 'data-testid', 'bot-soul-rendered')[0]);
    findByAttr(tree, 'data-bot-tab', 'skills')[0].props.onClick();
    tree = mounted.rerender();
    const skillRow = findByAttr(tree, 'data-bot-capability-row', 'code-review')[0];
    const inspectBtn = findAll(skillRow, (n) => n?.type === 'button')[0];
    inspectBtn.props.onClick();
    tree = mounted.rerender();

    assert.equal(
      findAll(tree, (n) => n?.props?.role === 'dialog' || n?.props?.['aria-modal'] === 'true' || n?.props?.['aria-modal'] === true).length,
      dialogCountBefore,
      '打开技能详情不得弹出新模态框',
    );
    const skillSubpage = findByAttr(tree, 'data-bot-subpage', 'skill')[0];
    assert.ok(skillSubpage, '应进入技能二级详情页');

    // Back to skills
    findByAttr(skillSubpage, 'data-bot-subpage-back', 'true')[0].props.onClick();
    tree = mounted.rerender();
    assert.equal(findByAttr(tree, 'data-bot-subpage', 'skill').length, 0);

    // Memory tab: renamed to 记忆, single column, Star/List toggle, read-only detail sub-page
    const memTab = findByAttr(tree, 'data-bot-tab', 'constellation')[0];
    assert.match(textContent(memTab), /记忆/);
    memTab.props.onClick();
    tree = mounted.rerender();

    assert.equal(findByAttr(tree, 'data-memory-inspector', 'true').length, 0, '记忆页禁止左右分栏检视器');
    const starBtn = findByAttr(tree, 'data-memory-view', 'star')[0];
    const listBtn = findByAttr(tree, 'data-memory-view', 'list')[0];
    assert.ok(starBtn && listBtn, '记忆页应提供星图/列表切换按钮');

    listBtn.props.onClick();
    tree = mounted.rerender();

    const memRow = findByAttr(tree, 'data-memory-list-row')[0];
    assert.ok(memRow, '列表模式应渲染记忆条目行');
    memRow.props.onClick();
    tree = mounted.rerender();

    assert.equal(
      findAll(tree, (n) => n?.props?.role === 'dialog' || n?.props?.['aria-modal'] === 'true' || n?.props?.['aria-modal'] === true).length,
      dialogCountBefore,
      '打开记忆详情不得弹出新模态框',
    );
    const memSubpage = findByAttr(tree, 'data-bot-subpage', 'memory')[0];
    assert.ok(memSubpage, '应进入记忆只读二级详情页');
    assert.equal(
      findAll(memSubpage, (n) => n?.type === 'textarea' || n?.type === 'Textarea' || n?.props?.contentEditable === true || n?.props?.contentEditable === 'true').length,
      0,
      '记忆详情页严禁渲染任何编辑输入框',
    );
    const memButtons = findAll(memSubpage, (n) => n?.type === 'button' || n?.props?.role === 'button').map((b) => textContent(b));
    for (const txt of memButtons) {
      assert.equal(/编辑|保存|删除|\bedit\b|\bsave\b|\bdelete\b/i.test(txt), false, `记忆详情页禁止出现编辑/删除按钮: ${txt}`);
    }
    mounted.unmount();
  });
});

test('wizard shows the gateway change guard and blocks writes until the target is settled', () => withDomGlobals(() => {
  const snapshot = makeStudioSnapshot();
  snapshot.botManagement.wizard.open = true;
  snapshot.botManagement.wizard.draft.name = 'agent';
  snapshot.botManagement.exitPrompt = {target:{kind:'gateway',gatewayId:'gw-b'}};
  const actions = makeStudioActions();
  const driver = createHookDriver({});
  const mounted = driver.mount(() => React.createElement(BotManagerView,{snapshot,actions}));
  try {
    assert.ok(findByAttr(mounted.tree,'role','dialog').length);
    assert.equal(findByAttr(mounted.tree,'data-testid','mobile-bot-wizard-submit')[0].props.disabled,true);
  } finally { mounted.unmount(); }
}));
