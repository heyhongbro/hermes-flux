import { ProviderRow } from '../dist/components-react/settings/ProvidersAdminPanel.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SettingsModal } from '../dist/components-react/settings/SettingsModal.js';
import { Switch } from '../dist/components-react/primitives/Switch.js';
import { Tooltip } from '../dist/components-react/primitives/Tooltip.js';
import { McpAddDialog } from '../dist/components-react/settings/McpAddDialog.js';
import { McpRemoveConfirmDialog } from '../dist/components-react/settings/McpRemoveConfirmDialog.js';
import { SkillDetailDialog } from '../dist/components-react/settings/SkillDetailDialog.js';
import { SkillInstallDialog } from '../dist/components-react/settings/SkillInstallDialog.js';
import { BotManagerView } from '../dist/components-react/settings/BotManagerView.js';
import {
  MAX_STAR_MAP_ZOOM,
  MIN_STAR_MAP_ZOOM,
  clampStarMapZoom,
  computeFitTransform,
  focusStarMapNode,
  zoomStarMapAround,
} from '../dist/components-react/learning/index.js';
import { AddProviderDialog } from '../dist/components-react/settings/AddProviderDialog.js';
import { SwitchDefaultProviderDialog } from '../dist/components-react/settings/SwitchDefaultProviderDialog.js';
import {
  applyProbeResultToDraft,
  buildSaveEndpointOptions,
  createOAuthLoginCoordinator,
  formatFanOutWarning,
  hasStoredEndpointKey,
  initialFormState,
  resolveEditProfiles,
} from '../dist/components-react/settings/providerDialogLogic.js';
import { FanOutMemberList } from '../dist/components-react/settings/FanOutMemberList.js';
import {
  AgentBindingGrid,
  describeDetail,
  dispatchAgentBindingToggle,
} from '../dist/components-react/settings/ProvidersAdminPanel.js';
import {
  GroupedModelSelect,
  ModelOptionRow,
  ModelPickerDialog,
  ModelPickerField,
  ProviderVendorIcon,
  handleModelSearchKeyDown,
  resolveModelPick,
} from '../dist/components-react/settings/ModelPicker.js';
import { renderModelVendorIcon } from '../dist/lib/vendorIcon.js';
import {
  SETTINGS_SECTIONS,
  SETTINGS_SEARCH_ENTRIES,
  buildModelSelectGroups,
  filterSettingsEntries,
  filterSettingsSections,
  isGatewayTestStale,
  resolveSettingsSection,
} from '../dist/components-react/settings/settingsModel.js';
import { setLocale, t } from '../dist/i18n/index.js';
import { CONVERSATION_WIDTH_MODES } from '../dist/tokens/conversationWidth.js';
import { LEFT_RAIL_LAYOUTS } from '../dist/tokens/leftRailLayout.js';
import { cn } from '../dist/lib/tw-merge.js';
import { createJumpScheduler } from '../dist/components-react/settings/jumpScheduler.js';

const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}]/u;

const emptyBotManagement = () => ({
  status: { status: 'idle', activeBotId: 'default' },
  roster: [],
  activeBotId: 'default',
  activeDetail: undefined,
  availableModels: [],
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
  highlightBotId: undefined,
  isBusy: false,
});
function snapshot(overrides = {}) {
  return {
    isOpen: true,
    section: 'appearance',
    theme: 'obsidian-gold',
    locale: 'zh',
    fontPrefs: { uiFont: 'geist-sans', monoFont: 'jetbrains-mono', sizeScale: 'medium' },
    activityVariant: 'surf-ribbon',
    conversationWidth: 'wide',
    leftRailLayout: 'dual-rail',
    providers: { status: 'idle' },
    profiles: { status: 'idle' },
    bots: [],
    botManagement: emptyBotManagement(),
    scopedProfile: 'default',
    providerAdminView: 'bot',
    customEndpoints: { status: 'idle' },
    oauthProviders: { status: 'idle' },
    providerAdminBusy: false,
    mcp: { status: 'idle' },
    skills: { status: 'idle' },
    gateway: {
      url: 'http://127.0.0.1:9119',
      username: '',
      hasStoredPassword: false,
      profileName: 'default',
      status: 'connected',
      latencyMs: 18,
    },
    appVersion: '0.1.0',
    platform: 'windows',
    busy: false,
    presenceLayout: 'stage',
    ...overrides,
  };
}

const noopActions = {
  onClose() {},
  onSelectSection() {},
  onThemeChange() {},
  onLocaleChange() {},
  onFontPrefsChange() {},
  onActivityVariantChange() {},
  onConversationWidthChange() {},
  onLeftRailLayoutChange() {},
  onPresenceLayoutChange() {},
  onRefreshProviders() {},
  onSaveProviderKey: async () => ({ ok: true }),
  onDisconnectProvider: async () => ({ ok: true }),
  onRefreshProfiles() {},
  onOpenAgent() {},
  onBotDraftChange() {},
  onSelectBotSettle() {},
  onSaveBotConfig: async () => ({ ok: true }),
  onResetBotDraft() {},
  onOpenBotWizard() {},
  onCloseBotWizard() {},
  onBotWizardDraftChange() {},
  onSubmitCreateBot: async () => ({ ok: false }),
  onRetryBotList() {},
  onDismissBotError() {},
  onDismissBotConfirm() {},
  onConfirmBotExit() {},
  onCancelBotExit() {},
  onRegisterBotDirtyGuard() {},
  onRefreshExtensions() {},
  onReloadSkills: async () => ({ ok: true }),
  onTestGateway() {},
  onConnectGateway() {},
  onDisconnectGateway() {},
  onSwitchDefaultAndDisableProvider: async () => ({ ok: true }),
};
function render(overrides = {}) {
  const { actionsOverride, ...snapshotOverrides } = overrides;
  return renderToStaticMarkup(
    React.createElement(SettingsModal, {
      snapshot: snapshot(snapshotOverrides),
      actions: actionsOverride ? { ...noopActions, ...actionsOverride } : noopActions,
    }),
  );
}

test('设置中心关闭时必须渲染空 DOM（不保留隐藏壳）', () => {
  setLocale('zh-CN');
  assert.equal(render({ isOpen: false }), '');
});

test('导航只有真实能力域：不出现竞品分组名，也不出现任何占位域', () => {
  setLocale('zh-CN');
  const html = render();
  assert.equal(SETTINGS_SECTIONS.length, 7);
  for (const section of SETTINGS_SECTIONS) assert.ok(html.includes(`data-settings-section="${section.id}"`), `缺少导航项 ${section.id}`);
  for (const banned of ['OPENCHAMBER', 'tunnels', 'websearch', 'notifications', 'usage', 'keybindings']) {
    assert.equal(html.includes(banned), false, `导航不得残留竞品域 ${banned}`);
  }
  assert.ok(html.includes(t('settings.sectionAppearance')) && html.includes(t('settings.sectionGeneral')) && html.includes(t('settings.sectionGateway')));
});

test('图标必须是 lucide 描边 SVG，不得出现任何 emoji', () => {
  setLocale('zh-CN');
  const html = render();
  assert.ok(html.includes('<svg'), '设置页必须使用 lucide SVG 图标');
  assert.equal(EMOJI.test(html), false, '设置页不得出现 emoji 图标（与全站图标语言冲突）');
});

test('外观页只提供深浅两种主题，所有旧皮肤都能正确回显', () => {
  setLocale('zh-CN');
  for (const [expected, ids] of [['obsidian-gold',['obsidian-gold','ayu-dark']],['jade-white',['jade-white','ayu-light','warm-paper','suet-jade']]]) {
    for (const theme of ids) {
      const html = render({ section: 'appearance', theme });
      const options = [...html.matchAll(/aria-checked="(true|false)" data-theme-option="([^"]+)"/g)];
      assert.deepEqual(options.map(m=>m[2]), ['obsidian-gold','jade-white']);
      assert.deepEqual(options.filter(m=>m[1]==='true').map(m=>m[2]),[expected],theme);
      assert.ok(html.includes('id="settings-ui-font"'));
      assert.ok(html.includes('id="settings-mono-font"'));
    }
  }
});

test('外观页的活动指示器：三张旗舰变体卡互斥选中，且每张卡内渲染真实运行态动效与完整文案', () => {
  setLocale('zh-CN');
  const html = render({ section: 'appearance', activityVariant: 'torus-mesh' });
  const expected = [
    'surf-ribbon',
    'torus-mesh',
    'mobius-band',
  ];
  for (const variant of expected) {
    assert.ok(html.includes(`data-activity-variant="${variant}"`), `缺少变体卡 ${variant}`);
    assert.ok(html.includes(`data-activity-preview="${variant}"`), `变体卡 ${variant} 必须内嵌真实预览`);
  }
  // 顺序必须与真值表一致：只有 includes 时把列表反转也照样全绿。
  const positions = expected.map((variant) => html.indexOf(`data-activity-variant="${variant}"`));
  for (let index = 1; index < positions.length; index += 1) {
    assert.ok(positions[index] > positions[index - 1], `变体卡顺序必须与真值表一致，${expected[index]} 位置错误`);
  }
  assert.equal((html.match(/aria-checked="true" data-activity-variant=/g) || []).length, 1, '变体选中态必须互斥');
  assert.ok(html.includes('aria-checked="true" data-activity-variant="torus-mesh"'), '选中态必须来自快照而不是默认值');
  // 预览必须是真实组件：运行态标记与变体类名都要出现在卡片里，不能是静态占位图。
  assert.equal((html.match(/data-status="running"/g) || []).length, 3, '三张卡必须各自渲染运行态指示器');
  assert.ok(html.includes('flux-variant-surf-ribbon'));
  assert.ok(html.includes('flux-pc-canvas--wide'));
  assert.equal(html.includes('settings.activity'), false, '中文设置页不得泄漏未翻译的 settings.activity* i18n key');
  for (const anchor of ['极光绸浪', '霍普夫星环', '莫比乌斯星带']) {
    assert.ok(html.includes(anchor), `中文外观页缺少变体锚点文案「${anchor}」`);
  }

  const extractCardTexts = (markup, variant) => {
    const start = markup.indexOf(`data-activity-variant="${variant}"`);
    const card = markup.slice(start, markup.indexOf('</button>', start));
    assert.equal(card.includes('<svg'), false, `变体卡 ${variant} 沿用纯 HTML/CSS 约束，不得引入 SVG`);
    const texts = [...card.matchAll(/<span data-activity-text="(?:label|hint)"[^>]*>([^<]*)<\/span>/g)].map((m) => m[1].trim());
    assert.equal(texts.length, 2, `变体卡 ${variant} 必须精确渲染名称与说明两行文案`);
    assert.ok(texts[0].length > 0 && texts[1].length > 0, `变体卡 ${variant} 名称与说明不得为空串`);
    return texts;
  };

  setLocale('en-US');
  const enHtml = render({ section: 'appearance', activityVariant: 'mobius-band' });
  assert.equal(enHtml.includes('settings.activity'), false, '英文设置页不得泄漏未翻译的 settings.activity* i18n key');
  for (const anchor of ['Aurora Ribbon', 'Hopf Torus', 'Möbius Ribbon']) {
    assert.ok(enHtml.includes(anchor), `英文外观页缺少变体锚点文案 "${anchor}"`);
  }
  for (const variant of expected) {
    const [zhLabel, zhHint] = extractCardTexts(html, variant);
    const [enLabel, enHint] = extractCardTexts(enHtml, variant);
    assert.notEqual(enLabel, zhLabel, `变体 ${variant} 英文名称不得直接回落/照抄中文`);
    assert.notEqual(enHint, zhHint, `变体 ${variant} 英文说明不得直接回落/照抄中文`);
  }
  setLocale('zh-CN');
});


test('网关页表单值来自快照，且给出真实连接状态', () => {
  setLocale('zh-CN');
  const html = render({ section: 'gateway' });
  assert.ok(html.includes('id="settings-gateway-url"'));
  assert.ok(html.includes('http://127.0.0.1:9119'));
  assert.ok(html.includes(t('settings.gatewayConnected')));
  assert.ok(html.includes('18ms'));
  assert.ok(html.includes(t('settings.testConnection')));
  assert.ok(html.includes(t('settings.saveAndConnect')));
});

test('扩展页已下线：导航与检索索引都不再暴露全局扩展入口', () => {
  setLocale('zh-CN');
  assert.equal(SETTINGS_SECTIONS.some((section) => section.id === 'extensions'), false, '导航不得保留扩展分区');
  assert.equal(
    SETTINGS_SEARCH_ENTRIES.some((entry) => entry.id === 'ext-mcp' || entry.id === 'ext-skills'),
    false,
    '检索索引不得保留扩展页锚点',
  );
  const html = render();
  assert.equal(html.includes('data-settings-section="extensions"'), false, '设置弹窗不得渲染扩展导航项');
});

/** 构造 BOT 面板详情：能力清单显式标为非权威，避免测试把"没返回"当成"空配置"。 */
function botDetail(overrides = {}) {
  return {
    id: 'default',
    displayName: 'Hermes',
    description: '默认助手',
    model: '',
    provider: '',
    soul: '',
    avatar: undefined,
    isDefault: true,
    skills: { authoritative: false, rows: [] },
    toolsets: { authoritative: false, rows: [] },
    mcpServers: { authoritative: false, rows: [] },
    ...overrides,
  };
}
function botManagement(overrides = {}) {
  return {
    ...emptyBotManagement(),
    ...overrides,
  };
}

test('BOT 页默认渲染画廊总览，工作台承载基础身份字段，不再出现旧的只读员工列表', () => {
  setLocale('zh-CN');
  const bm = botManagement({
    status: { status: 'idle', activeBotId: 'arch' },
    activeBotId: 'arch',
    roster: [
      { id: 'default', displayName: 'Hermes', model: '', isDefault: true, hasDraft: false },
      { id: 'arch', displayName: '架构老王', model: '', isDefault: false, hasDraft: false },
    ],
    activeDetail: botDetail({ id: 'arch', displayName: '架构老王', description: '负责架构评审', isDefault: false }),
  });
  const galleryHtml = render({ section: 'agents', botManagement: bm });
  assert.match(galleryHtml, /data-bot-card="arch"[^>]*aria-label="架构老王"/);
  assert.ok(galleryHtml.includes('data-bot-model="arch"'));
  assert.ok(galleryHtml.includes('data-bot-view="gallery"'), '必须默认进入 BOT 画廊总览');
  assert.equal((galleryHtml.match(/data-bot-card=/g) || []).length, 2, 'N=2 时按实际数量平铺，不补空槽位也不截断');
  assert.equal(galleryHtml.includes(t('settings.agentOpen')), false, '旧的只读列表入口必须删除');

  const studioHtml = render({
    section: 'agents',
    botManagement: { ...bm, requestedTab: { tab: 'basic', seq: 1 } },
  });
  assert.ok(studioHtml.includes('data-bot-view="studio"'), '直达或点击卡片应进入 studio 工作台');
  assert.ok(studioHtml.includes('data-bot-copy-id="true"'), 'ID 必须提供图标化复制入口');
  assert.ok(studioHtml.includes('id="bot-display-name"'), '显示名称可编辑');
  assert.ok(studioHtml.includes('id="bot-description"'), '职能描述可编辑');
  assert.ok(studioHtml.includes(t('bot.saveBtn')));
  assert.ok(studioHtml.includes(t('bot.resetBtn')));
});

test('BOT 成员选择栏：超过 5 个全量展示不截断，头像 1:1 防变形且无选中外圈 ring', () => {
  setLocale('zh-CN');
  const roster = Array.from({ length: 7 }, (_, i) => ({
    id: `bot-${i + 1}`,
    displayName: `员工 ${i + 1}`,
    model: i === 3 ? 'anthropic/claude-sonnet-5' : '',
    isDefault: i === 0,
    hasDraft: i === 3,
  }));
  const html = render({
    section: 'agents',
    botManagement: botManagement({
      status: { status: 'idle', activeBotId: 'bot-4' },
      activeBotId: 'bot-4',
      roster,
      activeDetail: botDetail({
        id: 'bot-4',
        displayName: '员工 4',
        model: 'anthropic/claude-sonnet-5',
        isDefault: false,
      }),
    }),
  });

  assert.equal((html.match(/data-bot-card=/g) || []).length, 7, '超过 5 个 BOT 时必须全部渲染，不得截断');
  for (const row of roster) {
    assert.ok(html.includes(`data-bot-card="${row.id}"`), `缺少成员 ${row.id}`);
  }
  assert.ok(html.includes('Sonnet 5'), '成员卡片必须展示人类可读的模型名');
  assert.equal(html.includes('anthropic/claude-sonnet-5'), false, '成员卡片不得直接裸露原始模型 ID');

  const avatarTags = html.match(/<span[^>]*data-bot-avatar="true"[^>]*>/g) ?? [];
  assert.equal(avatarTags.length, 7, '7 个画廊成员卡头像都必须带防变形标记');
  for (const tag of avatarTags) {
    assert.ok(tag.includes('shrink-0'), '头像容器必须声明 shrink-0，防止被 flex 压成椭圆');
    assert.ok(tag.includes('aspect-square'), '头像容器必须声明 aspect-square，锁定 1:1 正圆');
    assert.equal(/\bring-(?:primary|border-strong|1|2|offset)/.test(tag), false, '头像容器禁止套用选中外圈 ring');
  }

  const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const managerSource = stripComments(readSettingsSource('BotManagerView.tsx'));
  assert.equal(/\bring-(?:primary|border-strong|offset-)/.test(managerSource), false, '身份主卡头像严禁画常驻选中圆圈');
});

test('BOT 下方主体区：默认展开列表 + 扁平五菜单（零数字徽标）、SOUL Studio、长期记忆只读卡与悬浮胶囊保存条', () => {
  setLocale('zh-CN');
  const detail = botDetail({
    id: 'arch',
    displayName: '架构老王',
    isDefault: false,
    soul: 'hello',
    toolsets: {
      authoritative: true,
      rows: [
        { id: 'web', label: '联网检索', enabled: true },
        { id: 'browser', label: '浏览器', enabled: false },
      ],
    },
    skills: {
      authoritative: true,
      rows: [
        { id: 'codebase', label: 'codebase', enabled: true },
        { id: 'dogfood', label: 'dogfood', enabled: false },
      ],
    },
    mcpServers: {
      authoritative: false,
      rows: [],
    },
  });

  const cleanHtml = render({
    section: 'agents',
    botManagement: botManagement({
      requestedTab: { tab: 'basic', seq: 1 },
      status: { status: 'idle', activeBotId: 'arch' },
      activeBotId: 'arch',
      roster: [{ id: 'arch', displayName: '架构老王', model: '', isDefault: false, hasDraft: false }],
      activeDetail: detail,
    }),
  });
  assert.equal(cleanHtml.includes(t('bot.draftNotice')), false, '无草稿时底栏不得提示未保存修改');

  const dirtyHtml = render({
    section: 'agents',
    botManagement: botManagement({
      requestedTab: { tab: 'basic', seq: 1 },
      status: { status: 'idle', activeBotId: 'arch' },
      activeBotId: 'arch',
      roster: [{ id: 'arch', displayName: '架构老王', model: '', isDefault: false, hasDraft: true }],
      activeDetail: detail,
      activeDraft: {
        displayName: '首席架构',
        description: '',
        model: '',
        provider: '',
        isDefault: false,
        soul: 'hello',
        avatar: { kind: 'unchanged' },
        disabledSkills: ['dogfood'],
        enabledToolsets: ['web'],
        enabledMcpServers: [],
      },
    }),
  });
  for (const tab of ['basic', 'soul', 'toolsets', 'skills', 'mcp', 'constellation']) {
    assert.ok(dirtyHtml.includes(`data-bot-tab="${tab}"`), `缺少扁平一级菜单 ${tab}`);
    assert.ok(dirtyHtml.includes(`data-bot-tabpanel="${tab}"`), `缺少一级菜单对应内容页 ${tab}`);
  }
  const tabBtns = dirtyHtml.match(/<button[^>]*data-bot-tab="[^"]+"[^>]*>[\s\S]*?<\/button>/g) ?? [];
  assert.equal(tabBtns.length, 6, '顶部菜单栏必须固定为 6 个一级扁平菜单');
  for (const tabHtml of tabBtns) {
    const labelText = tabHtml.replace(/<[^>]+>/g, '').trim();
    assert.equal(/\d/.test(labelText), false, `顶部菜单项不得携带数字或徽标，实测 "${labelText}"`);
  }
  assert.equal(dirtyHtml.includes('data-bot-tab="caps"'), false, '禁止再出现二级聚合入口「能力矩阵」');
  assert.ok(dirtyHtml.includes('data-bot-save-dock="true"'), '必须渲染底部悬浮胶囊保存条');
  assert.ok(dirtyHtml.includes('data-bot-cap-search="skills"'), '技能分页必须提供即时搜索框');
  assert.ok(dirtyHtml.includes('data-bot-install-skill="true"'), '技能分页必须直出安装技能按钮');
  assert.ok(dirtyHtml.includes('data-bot-add-mcp="true"'), 'MCP 分页必须直出新增 MCP 按钮');
  {
    const basicPanel = dirtyHtml.slice(
      dirtyHtml.indexOf('data-bot-tabpanel="basic"'),
      dirtyHtml.indexOf('data-bot-tabpanel="soul"'),
    );
    assert.ok(basicPanel.length > 0, '必须能切出 basic 页签（防止切片失效后空断言假绿）');
    assert.equal(basicPanel.includes(t('bot.memoryTitle')), false, 'basic 页签不得再渲染长期记忆只读卡');
    assert.equal(basicPanel.includes(t('bot.memoryLocked')), false, 'basic 页签不得再渲染长期记忆隔离徽标');
  }
  assert.ok(dirtyHtml.includes('flex flex-col divide-y divide-border-subtle') && !dirtyHtml.includes('lg:grid-cols-2'), '能力开关列表在宽屏下逐行显示');
  assert.ok(dirtyHtml.includes(t('bot.capFilterAll', { count: 2 })), '分页筛选胶囊必须展示全部计数');
  assert.ok(dirtyHtml.includes(t('bot.capabilityReadonly')), '非权威能力区必须展示只读摘要');
  assert.ok(dirtyHtml.includes(t('bot.soulLines', { count: 1 })), 'SOUL Studio 页脚必须展示实时行数');
  assert.ok(dirtyHtml.includes(t('bot.soulCount', { bytes: 5 })), 'SOUL Studio 页脚必须展示实时字节数');
  assert.ok(dirtyHtml.includes(t('bot.draftNotice')), '有草稿时悬浮胶囊条必须提示未保存修改');
  assert.equal(dirtyHtml.includes('data-bot-section="memory"'), false, '长期记忆不再藏进空洞折叠抽屉');
});

test('BOT 页草稿头像与状态回归：replace/clear 渲染、保存锁定态、跨组同名能力 ID 与 roving tabIndex', () => {
  setLocale('zh-CN');
  const detail = botDetail({
    id: 'arch',
    displayName: '架构老王',
    avatar: 'data:image/png;base64,OLD_AVATAR',
    isDefault: false,
    toolsets: { authoritative: true, rows: [{ id: 'github', label: 'GitHub 工具', enabled: true }] },
    skills: { authoritative: true, rows: [{ id: 'github', label: 'GitHub 技能', enabled: true }] },
    mcpServers: { authoritative: true, rows: [{ id: 'github', label: 'GitHub MCP', enabled: true, online: true }] },
  });
  const baseRoster = [
    { id: 'default', displayName: 'Hermes', model: '', avatar: 'data:image/png;base64,DEF', isDefault: true, hasDraft: false },
    { id: 'arch', displayName: '架构老王', model: '', avatar: 'data:image/png;base64,OLD_AVATAR', isDefault: false, hasDraft: true },
  ];
  const makeDraft = (avatar) => ({
    displayName: '架构老王',
    description: '',
    model: '',
    provider: '',
    isDefault: false,
    soul: '',
    avatar,
    disabledSkills: [],
    enabledToolsets: ['github'],
    enabledMcpServers: ['github'],
  });

  // 1. replace 草稿必须在画廊与工作台同步显示新图，且跨组同名能力 ID 各自独立。
  const replaceBm = botManagement({
    status: { status: 'idle', activeBotId: 'arch' },
    activeBotId: 'arch',
    roster: baseRoster,
    activeDetail: detail,
    activeDraft: makeDraft({ kind: 'replace', dataUrl: 'data:image/png;base64,NEW_AVATAR' }),
  });
  const galleryReplacedHtml = render({ section: 'agents', botManagement: replaceBm });
  assert.equal((galleryReplacedHtml.match(/NEW_AVATAR/g) || []).length, 1, '新头像必须出现在画廊卡片');
  const replacedHtml = render({
    section: 'agents',
    botManagement: { ...replaceBm, requestedTab: { tab: 'basic', seq: 1 } },
  });
  assert.equal((replacedHtml.match(/NEW_AVATAR/g) || []).length, 1, '新头像必须出现在工作台基本信息');
  assert.equal(replacedHtml.includes('OLD_AVATAR'), false, 'replace 必须覆盖旧头像');
  assert.ok(replacedHtml.includes('id="bot-capability-toolsets-github"'));
  assert.ok(replacedHtml.includes('for="bot-capability-toolsets-github"'));
  assert.ok(replacedHtml.includes('id="bot-capability-skills-github"'));
  assert.ok(replacedHtml.includes('for="bot-capability-skills-github"'));
  assert.ok(replacedHtml.includes('id="bot-capability-mcp-github"'));
  assert.ok(replacedHtml.includes('for="bot-capability-mcp-github"'));

  // 2. clear 墓碑必须抹除花名册与详情里的旧头像，且禁用「恢复默认头像」按钮。
  const clearedHtml = render({
    section: 'agents',
    botManagement: botManagement({
      status: { status: 'idle', activeBotId: 'arch' },
      activeBotId: 'arch',
      roster: baseRoster,
      activeDetail: detail,
      activeDraft: makeDraft({ kind: 'clear' }),
      requestedTab: { tab: 'basic', seq: 1 },
    }),
  });
  assert.equal(clearedHtml.includes('OLD_AVATAR'), false, 'clear 墓碑必须阻止花名册旧图回显');
  assert.equal(clearedHtml.includes(t('bot.avatarReset')), false, '无自定义头像时头像旁不展示恢复默认头像图标');

  const customAvatarHtml = render({
    section: 'agents',
    botManagement: botManagement({
      status: { status: 'idle', activeBotId: 'arch' },
      activeBotId: 'arch',
      roster: baseRoster,
      activeDetail: detail,
      activeDraft: makeDraft({ kind: 'replace', dataUrl: 'data:image/png;base64,NEWIMG' }),
      requestedTab: { tab: 'basic', seq: 1 },
    }),
  });
  assert.ok(
    customAvatarHtml.includes(`aria-label="${t('bot.avatarReset')}"`),
    '存在自定义头像时紧凑身份头必须显示可点击的恢复默认头像图标',
  );

  // 3. 保存锁定态：成员栏 tab、默认开关标签均须 disabled，保存按钮内不得挂载 ActivityIndicator。
  const savingHtml = render({
    section: 'agents',
    botManagement: botManagement({
      requestedTab: { tab: 'basic', seq: 1 },
      status: { status: 'saving', activeBotId: 'arch' },
      isBusy: true,
      activeBotId: 'arch',
      roster: baseRoster,
      activeDetail: detail,
      activeDraft: makeDraft({ kind: 'unchanged' }),
    }),
  });
  const switchMatch = savingHtml.match(/<button[^>]*id="bot-set-default"[^>]*>/);
  assert.ok(switchMatch && /\sdisabled(=|>|\s)/.test(switchMatch[0]), '保存中默认 BOT 开关必须同步禁用');
  assert.equal(savingHtml.includes('flux-cloud'), false, '保存按钮内严禁再挂载 ActivityIndicator');

  // 4. activeBotId 暂未命中花名册时，画廊仍正常渲染。
  const orphanHtml = render({
    section: 'agents',
    botManagement: botManagement({
      status: { status: 'idle', activeBotId: 'missing-id' },
      activeBotId: 'missing-id',
      roster: baseRoster,
      activeDetail: detail,
    }),
  });
  assert.equal((orphanHtml.match(/data-bot-card=/g) || []).length, 2);

  const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const cleanManager = stripComments(readSettingsSource('BotManagerView.tsx'));
  assert.equal(cleanManager.includes('<Badge'), false, 'BotManagerView 不得套用多余 Badge 边框');
  assert.equal(cleanManager.includes('ActivityIndicator'), false, 'BotManagerView 不得再消费 ActivityIndicator');
});

test('BOT 头像对齐：activeDetail 缺头像时回落花名册头像，clear 墓碑仍清零显示', () => {
  setLocale('zh-CN');
  const uploadedUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk';
  const html = render({
    section: 'agents',
    botManagement: botManagement({
      status: { status: 'idle', activeBotId: 'default' },
      activeBotId: 'default',
      roster: [{ id: 'default', displayName: '大总管', model: '', avatar: uploadedUrl, isDefault: true, hasDraft: false }],
      activeDetail: botDetail({ id: 'default', displayName: '大总管', avatar: undefined, isDefault: true }),
      requestedTab: { tab: 'basic', seq: 1 },
    }),
  });
  const matchedImgs = html.match(/src="data:image\/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk"/g) ?? [];
  assert.equal(matchedImgs.length, 1, '工作台必须回落渲染花名册上传头像');

  // normalizeAgentProfile 无头像时会 emit 空串 ''，必须同样回落到花名册头像并保留「恢复默认头像」按钮
  const emptyStringHtml = render({
    section: 'agents',
    botManagement: botManagement({
      status: { status: 'idle', activeBotId: 'default' },
      activeBotId: 'default',
      roster: [{ id: 'default', displayName: '大总管', model: '', avatar: uploadedUrl, isDefault: true, hasDraft: false }],
      activeDetail: botDetail({ id: 'default', displayName: '大总管', avatar: '', isDefault: true }),
      requestedTab: { tab: 'basic', seq: 1 },
    }),
  });
  const emptyImgs = emptyStringHtml.match(/src="data:image\/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk"/g) ?? [];
  assert.equal(emptyImgs.length, 1, 'activeDetail.avatar 为空串时同样必须回落花名册头像');
  assert.ok(emptyStringHtml.includes(`aria-label="${t('bot.avatarReset')}"`), '回落出自定义头像时应展示恢复默认头像按钮');

  const clearedHtml = render({
    section: 'agents',
    botManagement: botManagement({
      status: { status: 'idle', activeBotId: 'default' },
      activeBotId: 'default',
      roster: [{ id: 'default', displayName: '大总管', model: '', avatar: uploadedUrl, isDefault: true, hasDraft: true }],
      activeDetail: botDetail({ id: 'default', displayName: '大总管', avatar: undefined, isDefault: true }),
      activeDraft: {
        displayName: '大总管',
        description: '',
        model: '',
        provider: '',
        isDefault: true,
        soul: '',
        avatar: { kind: 'clear' },
        disabledSkills: [],
        enabledToolsets: [],
        enabledMcpServers: [],
      },
    }),
  });
  assert.equal(clearedHtml.includes(uploadedUrl), false, 'avatar=clear 墓碑语义下左右栏均不得回显旧头像');
  assert.equal(clearedHtml.includes(`aria-label="${t('bot.avatarReset')}"`), false, 'clear 墓碑下不得渲染恢复默认头像按钮');
});

test('BOT 页：有草稿时保存与重置可点，无草稿时禁用；保存中锁输入', () => {
  setLocale('zh-CN');
  const detail = botDetail({ id: 'arch', displayName: '架构老王', description: '负责架构评审', isDefault: false });
  const base = {
    section: 'agents',
    botManagement: botManagement({
      requestedTab: { tab: 'basic', seq: 1 },
      status: { status: 'idle', activeBotId: 'arch' },
      activeBotId: 'arch',
      roster: [{ id: 'arch', displayName: '架构老王', model: '', isDefault: false, hasDraft: true }],
      activeDetail: detail,
    }),
  };

  const clean = render(base);
  const buttonTag = (html, label) => {
    const at = html.indexOf(`>${label}</button>`);
    assert.ok(at > 0, `缺少按钮 ${label}`);
    return html.slice(html.lastIndexOf('<button', at), at);
  };
  const isDisabled = (tag) => /\sdisabled(=|>|\s)/.test(tag);
  assert.equal(isDisabled(buttonTag(clean, t('bot.saveBtn'))), true, '无草稿时保存必须禁用');

  const draft = {
    displayName: '首席架构',
    description: '负责架构评审',
    model: '',
    provider: '',
    isDefault: false,
    soul: '',
    avatar: { kind: 'unchanged' },
    disabledSkills: [],
    enabledToolsets: [],
    enabledMcpServers: [],
  };
  const dirty = render({
    ...base,
    botManagement: botManagement({
      requestedTab: { tab: 'basic', seq: 1 },
      ...base.botManagement,
      activeDraft: draft,
    }),
  });
  assert.equal(isDisabled(buttonTag(dirty, t('bot.saveBtn'))), false, '有草稿时保存必须可点');
  assert.ok(dirty.includes('value="首席架构"'), '输入框必须回显草稿值');

  const saving = render({
    ...base,
    botManagement: botManagement({
      requestedTab: { tab: 'basic', seq: 1 },
      ...base.botManagement,
      status: { status: 'saving', activeBotId: 'arch' },
      isBusy: true,
      activeDraft: draft,
    }),
  });
  assert.ok(saving.includes(t('bot.saving')), '保存中必须显示进度文案');
  assert.equal(/<input[^>]*id="bot-display-name"[^>]*disabled/.test(saving), true, '保存中显示名必须只读');
});

test('BOT 页空态与错误态显式分流：空态给创建引导，错误态给真实原因与重试', () => {
  setLocale('zh-CN');
  const empty = render({
    section: 'agents',
    botManagement: botManagement({
      status: { status: 'empty_list' },
      activeBotId: '',
      roster: [],
      activeDetail: undefined,
    }),
  });
  assert.ok(empty.includes(t('bot.emptyRoster')));
  assert.ok(empty.includes(t('bot.createFirst')));
  assert.ok(empty.includes('disabled'), '向导尚未接承时创建按钮必须禁用，禁止假可用');
  assert.equal(empty.includes('data-bot-carousel="true"'), false, '空花名册不得渲染选择器');

  const failed = render({
    section: 'agents',
    botManagement: botManagement({
      status: { status: 'list_error', message: 'socket closed' },
      activeBotId: '',
      roster: [],
      activeDetail: undefined,
    }),
  });
  assert.ok(failed.includes(t('bot.loadFailedTitle')));
  assert.ok(failed.includes('socket closed'), '失败必须带原始原因（Failure Is Not Empty）');
  assert.ok(failed.includes(t('bot.retry')));
  assert.equal(failed.includes(t('bot.emptyRoster')), false, '错误态不得伪装成空态');
});

test('BOT 模型绑定：按 Provider 分组，当前模型离线时置顶保留，不静默清空', () => {
  setLocale('zh-CN');
  const draft = {
    displayName: '架构老王',
    description: '负责架构评审',
    model: 'legacy/retired-model',
    provider: 'legacy',
    isDefault: false,
    soul: '',
    avatar: { kind: 'unchanged' },
    disabledSkills: [],
    enabledToolsets: [],
    enabledMcpServers: [],
  };
  const html = render({
    section: 'agents',
    botManagement: botManagement({
      requestedTab: { tab: 'basic', seq: 1 },
      status: { status: 'idle', activeBotId: 'arch' },
      activeBotId: 'arch',
      roster: [{ id: 'arch', displayName: '架构老王', model: draft.model, isDefault: false, hasDraft: true }],
      activeDetail: botDetail({ id: 'arch', displayName: '架构老王', model: draft.model, provider: 'legacy', isDefault: false }),
      activeDraft: draft,
      availableModels: [
        { id: 'claude-opus-4.8', name: 'Claude Opus 4.8', provider: 'anthropic', providerName: 'Anthropic' },
        { id: 'claude-sonnet-5', name: 'Claude Sonnet 5', provider: 'anthropic', providerName: 'Anthropic' },
        { id: 'gpt-5.6', name: 'GPT-5.6', provider: 'openai', providerName: 'OpenAI' },
      ],
    }),
  });
  assert.ok(html.includes('id="bot-model"'), '必须有模型下拉');
  // 离线模型必须显示在触发器上（Select 的选项列表在 Portal 中，SSR 不渲染）。
  assert.ok(html.includes(t('bot.modelOffline', { model: 'legacy/retired-model' })), '离线模型必须保留并标注，不能静默清空');

  // 分组数据由纯函数构造，可直接断言：离线占位置顶且不可选，真实目录按 Provider 分组。
  const groups = buildModelSelectGroups({
    groups: [
      { name: 'Anthropic', models: [{ id: 'claude-opus-4.8', name: 'Claude Opus 4.8' }, { id: 'claude-sonnet-5', name: 'Claude Sonnet 5' }] },
      { name: 'OpenAI', models: [{ id: 'gpt-5.6', name: 'GPT-5.6' }] },
    ],
    currentModel: 'legacy/retired-model',
    currentModelOffline: true,
    labels: { offline: 'OFFLINE', unbound: 'UNBOUND', catalogUnavailable: 'NO_CATALOG' },
  });
  assert.equal(groups[0].options[0].value, 'legacy/retired-model', '离线项必须置顶');
  assert.equal(groups[0].options[0].disabled, true, '离线占位不可选，禁止借它改写 provider');
  assert.equal(groups.filter((group) => group.label).length, 2, '必须按 Provider 分组');
  assert.deepEqual(groups.filter((group) => group.label).map((group) => group.label), ['Anthropic', 'OpenAI']);
});

test('BOT SOUL：等宽编辑器、字节计数、超 64KB 提示与变量/模板胶囊', () => {
  setLocale('zh-CN');
  const soul = 'x'.repeat(70_000);
  const draft = {
    displayName: '架构老王',
    description: '',
    model: '',
    provider: '',
    isDefault: false,
    soul,
    avatar: { kind: 'unchanged' },
    disabledSkills: [],
    enabledToolsets: [],
    enabledMcpServers: [],
  };
  const html = render({
    section: 'agents',
    botManagement: botManagement({
      requestedTab: { tab: 'basic', seq: 1 },
      status: { status: 'idle', activeBotId: 'arch' },
      activeBotId: 'arch',
      roster: [{ id: 'arch', displayName: '架构老王', model: '', isDefault: false, hasDraft: true }],
      activeDetail: botDetail({ id: 'arch', displayName: '架构老王', isDefault: false }),
      activeDraft: draft,
    }),
  });
  assert.ok(html.includes('id="bot-soul"'), '必须有 SOUL 编辑器');
  assert.ok(html.includes(t('bot.soulCount', { bytes: 70_000 })), '必须给出真实字节数');
  assert.ok(html.includes(t('bot.soulLengthWarn')), '超过 64KB 必须有醒目提示');
  assert.ok(html.includes(t('bot.soulVarUserShort')));
  assert.ok(html.includes(t('bot.soulVarWorkspaceShort')));
  assert.ok(html.includes(t('bot.soulTemplates')));
  const botManagerSource = readSettingsSource('BotManagerView.tsx');
  assert.ok(
    botManagerSource.includes("t('bot.soulTemplateArchitect')") &&
      botManagerSource.includes("t('bot.soulTemplateReviewer')"),
    'SOUL Studio 模板菜单必须提供 Architect / Reviewer 预置模板',
  );
});

test('BOT 能力矩阵：逐项开关、非权威清单只读、MCP 未知不画红灯、长期记忆无编辑入口', () => {
  setLocale('zh-CN');
  const draft = {
    displayName: '架构老王',
    description: '',
    model: '',
    provider: '',
    isDefault: false,
    soul: '',
    avatar: { kind: 'unchanged' },
    disabledSkills: ['dogfood'],
    enabledToolsets: ['web'],
    enabledMcpServers: ['github-mcp'],
  };
  const html = render({
    section: 'agents',
    botManagement: botManagement({
      requestedTab: { tab: 'basic', seq: 1 },
      status: { status: 'idle', activeBotId: 'arch' },
      activeBotId: 'arch',
      roster: [{ id: 'arch', displayName: '架构老王', model: '', isDefault: false, hasDraft: true }],
      activeDetail: botDetail({
        id: 'arch',
        displayName: '架构老王',
        isDefault: false,
        toolsets: {
          authoritative: true,
          rows: [
            { id: 'web', label: '联网检索', enabled: true, description: 'web_search', toolCount: 2 },
            { id: 'browser', label: '浏览器', enabled: false, description: 'navigate', toolCount: 4 },
          ],
        },
        skills: {
          authoritative: true,
          rows: [
            { id: 'codebase-inspection', label: 'codebase-inspection', enabled: true },
            { id: 'dogfood', label: 'dogfood', enabled: false },
          ],
        },
        mcpServers: {
          authoritative: true,
          rows: [
            { id: 'github-mcp', label: 'github-mcp', enabled: true, transport: 'stdio', toolCount: 9, online: true },
            { id: 'playwright', label: 'playwright', enabled: true, transport: 'http', online: undefined },
          ],
        },
      }),
      activeDraft: draft,
    }),
  });
  assert.equal((html.match(/data-bot-capability=/g) || []).length, 6, '三类清单都必须逐项渲染开关');
  assert.ok(html.includes('data-bot-capability="web"'));
  assert.ok(html.includes('data-bot-capability="dogfood"'));
  const capRowTags = html.match(/<div[^>]*data-bot-capability-row="[^"]+"[^>]*>/g) ?? [];
  assert.equal(capRowTags.length, 6, '三类清单的 6 个能力行都必须渲染 data-bot-capability-row');
  for (const tag of capRowTags) {
    assert.equal(tag.includes('border-primary-border'), false, `已启用 capability/skill/MCP 行不得画外框: ${tag}`);
    assert.equal(tag.includes('bg-primary-subtle'), false, `已启用 capability/skill/MCP 行不得画底色框: ${tag}`);
    assert.equal(/\bborder\b/.test(tag), false, `能力行容器不得含 border 类: ${tag}`);
  }
  const capListSrc = readSettingsSource('BotCapabilityList.tsx');
  assert.equal(capListSrc.includes('border-primary-border'), false, 'BotCapabilityList 不得为选中行添加外框');
  assert.equal(capListSrc.includes('bg-primary-subtle'), false, 'BotCapabilityList 不得为选中行添加底色框');
  assert.ok(html.includes(t('bot.mcpOnline')), '已连接 MCP 必须显示在线');
  assert.ok(html.includes(t('bot.mcpUnknown')), '探活没有结论时必须显示状态未知');
  assert.equal(html.includes(t('bot.mcpOffline')), false, '未知状态不得被画成离线红灯');
  {
    const basicPanel = html.slice(html.indexOf('data-bot-tabpanel="basic"'), html.indexOf('data-bot-tabpanel="soul"'));
    assert.ok(basicPanel.length > 0, '必须能切出 basic 页签（防止切片失效后空断言假绿）');
    assert.equal(basicPanel.includes(t('bot.memoryTitle')), false, 'basic 页签不得再渲染长期记忆卡片标题');
    assert.equal(basicPanel.includes(t('bot.memoryLocked')), false, 'basic 页签不得再渲染长期记忆隔离徽标');
  }
  assert.ok(html.includes('data-bot-tabpanel="constellation"'), '记忆页签（constellation）必须保留');
  assert.equal(html.includes('id="bot-memory"'), false, '长期记忆不得提供编辑入口');

  const readonly = render({
    section: 'agents',
    botManagement: botManagement({
      requestedTab: { tab: 'basic', seq: 1 },
      status: { status: 'idle', activeBotId: 'arch' },
      activeBotId: 'arch',
      roster: [{ id: 'arch', displayName: '架构老王', model: '', isDefault: false, hasDraft: false }],
      activeDetail: botDetail({ id: 'arch', displayName: '架构老王', isDefault: false }),
    }),
  });
  assert.ok(readonly.includes(t('bot.capabilityReadonly')), '非权威清单必须提示只读');
});

test('BOT 确认横幅：网关要求二次确认时保留草稿并给出「仍然保存」', () => {
  setLocale('zh-CN');
  const draft = {
    displayName: '架构老王',
    description: '',
    model: 'expensive/model',
    provider: 'p',
    isDefault: false,
    soul: '',
    avatar: { kind: 'unchanged' },
    disabledSkills: [],
    enabledToolsets: [],
    enabledMcpServers: [],
  };
  const html = render({
    section: 'agents',
    botManagement: botManagement({
      requestedTab: { tab: 'basic', seq: 1 },
      status: { status: 'idle', activeBotId: 'arch' },
      activeBotId: 'arch',
      roster: [{ id: 'arch', displayName: '架构老王', model: draft.model, isDefault: false, hasDraft: true }],
      activeDetail: botDetail({ id: 'arch', displayName: '架构老王', model: draft.model, provider: 'p', isDefault: false }),
      activeDraft: draft,
      confirmPending: { message: '该模型单价较高，需要确认' },
    }),
  });
  assert.ok(html.includes('data-bot-confirm="true"'));
  assert.ok(html.includes('该模型单价较高，需要确认'), '必须原样透出网关原文');
  assert.ok(html.includes(t('bot.confirmSave')));
  assert.ok(html.includes(t('bot.confirmDismiss')));
  assert.ok(
    /data-bot-confirm="true"[^>]*role="status"|role="status"[^>]*data-bot-confirm="true"/.test(html),
    '确认横幅必须是礼貌播报，不能与错误横幅抢 alert',
  );
});

test('BOT 横幅互斥：确认态存在时不得同时渲染错误横幅（避免双次打断式播报）', () => {
  setLocale('zh-CN');
  const draft = {
    displayName: '架构老王',
    description: '',
    model: 'expensive/model',
    provider: 'p',
    isDefault: false,
    soul: '',
    avatar: { kind: 'unchanged' },
    disabledSkills: [],
    enabledToolsets: [],
    enabledMcpServers: [],
  };
  const html = render({
    section: 'agents',
    botManagement: botManagement({
      requestedTab: { tab: 'basic', seq: 1 },
      status: { status: 'idle', activeBotId: 'arch' },
      activeBotId: 'arch',
      roster: [{ id: 'arch', displayName: '架构老王', model: draft.model, isDefault: false, hasDraft: true }],
      activeDetail: botDetail({ id: 'arch', displayName: '架构老王', model: draft.model, provider: 'p', isDefault: false }),
      activeDraft: draft,
      errorBanner: 'gateway 500',
      confirmPending: { message: '需确认' },
    }),
  });
  assert.ok(html.includes('data-bot-confirm="true"'));
  assert.equal(html.includes('gateway 500'), false, '错误横幅与确认横幅不得同时出现');
});

test('BOT 状态位置：通用分区渲染两个选项，选中态与快照一致', () => {
  setLocale('zh-CN');
  const stageHtml = render({ section: 'general', presenceLayout: 'stage' });

  /**
   * 【为什么这里写死中文字面量而不是调 t()】
   * 组件与测试同时调 t() 会形成循环自证：某个 key 从字典里丢失时，两边会
   * 一起退化成同一个 key 字面量（`settings.presenceTitle`），断言仍然通过，
   * 于是「文案丢了」这种用户立刻能看见的缺陷在全绿里藏住。
   * 硬编码期望值让测试独立于字典，字典缺 key 时这里必然红。
   */
  assert.ok(stageHtml.includes('BOT 状态'), '必须渲染「BOT 状态」段（字典缺失时这里会红）');
  assert.ok(stageHtml.includes('对话区顶部'), '必须渲染「对话区顶部」选项');
  assert.ok(stageHtml.includes('输入框上方'), '必须渲染「输入框上方」选项');

  // 【变异杀伤力】把 snapshot.presenceLayout 改成 dock 后，选中态必须跟着换，
  //   否则「切换不生效」这类缺陷会全绿通过。
  const dockHtml = render({ section: 'general', presenceLayout: 'dock' });
  const pressedOf = (html, label) => {
    const match = new RegExp(`aria-pressed="(true|false)"[^>]*>${label}`).exec(html);
    return match?.[1] ?? null;
  };
  assert.equal(pressedOf(stageHtml, '对话区顶部'), 'true', 'stage 快照下必须选中对话区顶部');
  assert.equal(pressedOf(stageHtml, '输入框上方'), 'false');
  assert.equal(pressedOf(dockHtml, '输入框上方'), 'true', 'dock 快照下必须选中输入框上方');
  assert.equal(pressedOf(dockHtml, '对话区顶部'), 'false');
});

test('对话区宽度：外观分区渲染窄/较宽/全宽三档选项，选中态与快照一致', () => {
  const pressedOf = (html, label) => {
    const match = new RegExp(`aria-pressed="(true|false)"[^>]*>${label}`).exec(html);
    return match?.[1] ?? null;
  };

  setLocale('zh-CN');
  const narrowHtml = render({ section: 'appearance', conversationWidth: 'narrow' });
  const wideHtml = render({ section: 'appearance', conversationWidth: 'wide' });
  const fullHtml = render({ section: 'appearance', conversationWidth: 'full' });

  assert.ok(wideHtml.includes('对话区宽度'), '必须渲染「对话区宽度」标签');
  assert.equal(pressedOf(narrowHtml, '窄'), 'true');
  assert.equal(pressedOf(narrowHtml, '较宽'), 'false');
  assert.equal(pressedOf(narrowHtml, '全宽'), 'false');

  assert.equal(pressedOf(wideHtml, '窄'), 'false');
  assert.equal(pressedOf(wideHtml, '较宽'), 'true');
  assert.equal(pressedOf(wideHtml, '全宽'), 'false');

  assert.equal(pressedOf(fullHtml, '窄'), 'false');
  assert.equal(pressedOf(fullHtml, '较宽'), 'false');
  assert.equal(pressedOf(fullHtml, '全宽'), 'true');

  setLocale('en-US');
  const enHtml = render({ section: 'appearance', locale: 'en', conversationWidth: 'full' });
  assert.ok(enHtml.includes('Conversation width'));
  assert.equal(pressedOf(enHtml, 'Narrow'), 'false');
  assert.equal(pressedOf(enHtml, 'Wide'), 'false');
  assert.equal(pressedOf(enHtml, 'Full'), 'true');

  // 【真值表一致性】UI 档位必须与 CONVERSATION_WIDTH_MODES 同序同集：
  // 未来新增第 4 档而 SettingsModal 硬编码未跟随时，这里必红（当前仅 3 档时不会误报）。
  const renderedModes = (label, html) => {
    const group = new RegExp(`aria-label="${label}"[^>]*>([\\s\\S]*?)</div>`).exec(html)?.[1] ?? '';
    return [...group.matchAll(/data-segmented-value="([^"]+)"/g)].map((match) => match[1]);
  };
  assert.deepEqual(renderedModes('对话区宽度', wideHtml), [...CONVERSATION_WIDTH_MODES], 'zh 档位必须与真值表同序同集');
  assert.deepEqual(renderedModes('Conversation width', enHtml), [...CONVERSATION_WIDTH_MODES], 'en 档位必须与真值表同序同集');

  // 通用分区移除左侧栏双轨切换，新增「显示列表副标题」开关
  setLocale('zh-CN');
  const generalZhHtml = render({ section: 'general', locale: 'zh' });
  assert.equal(generalZhHtml.includes('左侧栏样式'), false, '已移除 dual-rail/grouped 布局切换项');
  assert.ok(generalZhHtml.includes('显示列表副标题'), '必须渲染「显示列表副标题」开关');
  assert.ok(generalZhHtml.includes('data-settings-anchor="show-row-subtitle"'));

  setLocale('en-US');
  const generalEnHtml = render({ section: 'general', locale: 'en' });
  assert.equal(generalEnHtml.includes('Sidebar style'), false, 'en 版不得残留双轨布局切换项');
  assert.ok(generalEnHtml.includes('Show list subtitles'));

  setLocale('zh-CN');
});

test('语言切换是真实生效的：同一份快照在两种 locale 下文案不同', () => {
  setLocale('zh-CN');
  const zh = render({ locale: 'zh', section: 'about' });
  setLocale('en-US');
  const en = render({ locale: 'en', section: 'about' });
  setLocale('zh-CN');

  assert.notEqual(zh, en, '两种语言必须产出不同文本');
  /**
   * 【规则】两侧都用硬编码锚点，不用 t()。
   * 中文侧断言"关于"，英文侧断言 "About"——任一语言字典缺 key 都会立刻红。
   */
  assert.ok(zh.includes('关于'), '中文界面必须显示「关于」');
  assert.ok(en.includes('About'), '英文界面必须显示 "About"');
  assert.equal(
    zh.includes('settings.about'),
    false,
    '中文界面不得出现未翻译的 key 字面量（这是字典缺 key 的直接症状）',
  );
  assert.equal(
    en.includes('settings.about'),
    false,
    '英文界面不得出现未翻译的 key 字面量',
  );
});

test('设置域注册表：未知 section 回落到第一个域，旧 connection 兼容映射到 gateway，检索按当前语言过滤', () => {
  assert.equal(resolveSettingsSection('providers'), 'providers');
  assert.equal(resolveSettingsSection('connection'), 'gateway');
  assert.equal(resolveSettingsSection('tunnels'), 'general');
  assert.equal(resolveSettingsSection(undefined), 'general');

  setLocale('zh-CN');
  const translate = (key) => t(key);
  assert.equal(filterSettingsSections(SETTINGS_SECTIONS, '', translate).length, 7);
  assert.deepEqual(
    filterSettingsSections(SETTINGS_SECTIONS, '提供方', translate).map((section) => section.id),
    ['providers'],
  );
  assert.deepEqual(filterSettingsSections(SETTINGS_SECTIONS, 'zzz', translate), []);
  setLocale('en-US');
  assert.deepEqual(filterSettingsSections(SETTINGS_SECTIONS, 'extension', translate), []);
  setLocale('zh-CN');
});

const providerSnapshot = (overrides = {}) => ({
  section: 'providers',
  ...overrides,
});

/** 造一行统一提供商视图：默认三个 Agent，可按状态覆盖。 */
function renderProviderDetail(snapshot) {
  return renderToStaticMarkup(React.createElement(ProviderRow, {
    view: snapshot.providerViews.data[0], busy: false, pending: false, error: '', bots: snapshot.bots ?? [],
    attachFlow: null, rowDensity: 'desktop',
  }));
}
function providerView(overrides = {}) {
  const agents = overrides.agents ?? [
    { profile: 'default', displayName: 'default', state: 'active' },
    { profile: 'aura', displayName: 'aura', state: 'ready' },
    { profile: 'codeboy', displayName: 'codeboy', state: 'ready' },
  ];
  return {
    key: overrides.key ?? 'custom:fn',
    kind: overrides.kind ?? 'custom',
    id: overrides.id ?? 'fn',
    name: overrides.name ?? 'fn',
    models: overrides.models ?? ['m1', 'm2'],
    detail: overrides.detail ?? 'http://gw.example/v1',
    availability: overrides.availability ?? 'active',
    agents,
    manualHint: overrides.manualHint,
    expiresAt: overrides.expiresAt,
  };
}

test('提供商页：订阅与自定义混排成一张表，同一行同时给出类型与生效范围', () => {
  setLocale('zh-CN');
  const html = render(providerSnapshot({
    providerViews: {
      status: 'ready',
      data: [
        providerView({}),
        providerView({
          key: 'subscription:xai-oauth',
          kind: 'subscription',
          id: 'xai-oauth',
          name: 'xAI Grok OAuth',
          detail: 'SuperGrok',
          models: [],
          availability: 'ready',
          agents: [
            { profile: 'default', displayName: 'default', state: 'ready' },
            { profile: 'aura', displayName: 'aura', state: 'ready' },
            { profile: 'codeboy', displayName: 'codeboy', state: 'ready' },
          ],
        }),
      ],
    },
  }));
  assert.ok(html.includes('data-provider-key="custom:fn"'));
  assert.ok(html.includes('data-provider-key="subscription:xai-oauth"'), '订阅与自定义必须在同一张表里');
  assert.ok(html.includes(t('settings.providerKindCustom')));
  assert.ok(html.includes(t('settings.providerKindSubscription')));
});

/** 取出某个 Agent 格子的 label 片段，用于断言勾选与禁用状态。 */
function agentCell(html, profile) {
  const at = html.indexOf(`data-agent-profile="${profile}"`);
  if (at < 0) return '';
  const open = html.lastIndexOf('<label', at);
  const end = html.indexOf('</label>', at);
  return html.slice(open, end);
}

test('生效范围是每个 Agent 一个格子：头像 + 名称 + 勾选框，不再用计数代替', () => {
  setLocale('zh-CN');
  const html = renderProviderDetail(providerSnapshot({
    providerViews: {
      status: 'ready',
      data: [
        providerView({
          agents: [
            { profile: 'default', displayName: 'default', state: 'active' },
            { profile: 'aura', displayName: 'aura', state: 'ready' },
            { profile: 'codeboy', displayName: 'codeboy', state: 'absent' },
          ],
        }),
      ],
    },
  }));
  assert.ok(html.includes('data-agent-profile="default"'), '每个 Agent 必须是一个可勾选的格子');
  assert.ok(html.includes('data-agent-profile="aura"'));
  assert.ok(html.includes('data-agent-profile="codeboy"'));
  assert.ok(
    html.includes(t('settings.providerBindingScopeCount', { enabled: 2, total: 3 })),
    '顶栏必须内嵌展示 2/3 BOT 开启概况，不再单独渲染突兀的「开启于」行',
  );
  assert.equal(html.includes('开启于'), false, '自定义提供商不再单独占用一行「开启于」');
  assert.equal(html.includes(t('settings.providerScopeAll')), false, '不得再用"所有 BOT 都在用"这类计数代替');

  const active = agentCell(html, 'default');
  assert.ok(active.includes('checked'), '当前使用中同样处于已开启状态');
  assert.equal(active.includes('disabled'), false, '当前使用的 BOT 头像不静默锁定，允许点击后弹出切换默认窗口');
  assert.ok(active.includes(t('settings.providerBindingDefault')));

  const ready = agentCell(html, 'aura');
  assert.ok(ready.includes('checked'), '已开启必须勾选');
  assert.equal(ready.includes('disabled'), false, '已开启但非当前使用中：可以取消开启');

  const absent = agentCell(html, 'codeboy');
  assert.equal(absent.includes('checked'), false, '未开启不得勾选');
  assert.equal(/data-profile-slot=/.test(html), false, '不得再出现首字母头像槽位');
});

test('Agent 绑定列表：36px 头像、整行状态、常规名完整展示但 title 保留全名，不再绘默认绿环', () => {
  setLocale('zh-CN');
  const longName = 'auralis-infrastructure-ops';
  const html = renderProviderDetail(providerSnapshot({
    providerViews: {
      status: 'ready',
      data: [providerView({
        agents: [
          { profile: 'default', displayName: longName, state: 'ready' },
          { profile: 'aura', displayName: '基础设施运维助手', state: 'active' },
          { profile: 'flux-product', displayName: 'flux-product', state: 'ready' },
          { profile: 'xiaofawang', displayName: 'xiaofawang', state: 'ready' },
          { profile: 'cjk-long', displayName: '基础设施运维保障团队助手', state: 'ready' },
        ],
      })],
    },
  }));
  assert.ok(html.includes('data-testid="provider-access"'));
  assert.ok(html.includes('min-h-16 w-full items-center'), '整行显示绑定状态和可选操作');
  assert.ok(html.includes('size-9'), '头像使用 36px');
  assert.ok(html.includes(t('flow.assigned')));
  const longNameCell = agentCell(html, 'default');
  assert.ok(
    /class="[^"]*\btext-caption\b[^"]*"[^>]*>auralis-infrast/.test(longNameCell),
    '名称字号必须走 text-caption 语义档，与其余说明文字同源',
  );
  assert.equal(longNameCell.includes('font-size'), false, '名称不得再用内联 fontSize 覆写字号档');
  assert.ok(longNameCell.includes('>' + longName + '<'), '横排名称保留原文，由可用宽度决定是否省略');
  assert.ok(html.includes('>基础设施运维助手<'), '8 个汉字以内中文名完整显示，不再腰斩');
  assert.ok(html.includes('>基础设施运维保障团队助手<'), '中文名称仍可完整复制');
  assert.ok(html.includes('>flux-product<'), 'flux-product 完整显示，不得截断');
  assert.ok(html.includes('>xiaofawang<'), 'xiaofawang 完整显示，不得提前截断');
  assert.ok(html.includes(`title="${longName} · fn"`), '完整名称与 provider 保留在 title');
  assert.equal(html.includes('ring-success'), false, '列表页头像区只表达开启或关闭，不得再绘默认模型绿环');
});

test('Agent 成员网格：普通勾选与当前默认以名字旁微标区分，不遮挡头像且无冗余开启于标题', () => {
  setLocale('zh-CN');
  const html = renderProviderDetail(providerSnapshot({
    providerViews: {
      status: 'ready',
      data: [providerView({
        agents: [
          { profile: 'default', displayName: 'default', state: 'active' },
          { profile: 'aura', displayName: 'aura', state: 'ready' },
        ],
      })],
    },
  }));
  const active = agentCell(html, 'default');
  const ready = agentCell(html, 'aura');
  assert.ok(active.includes('data-bot-badge="default"'), '当前默认提供方应渲染克制的默认角标');
  assert.equal((active.match(/data-bot-badge="default"/g) ?? []).length, 1, '默认微标只能出现在名字旁一次，不得重复输出到头像角标');
  assert.ok(active.includes('bg-primary text-primary-foreground'), '可编辑的当前默认成员仍保留主色对号角标');
  assert.ok(active.includes('lucide-check'), '可编辑默认成员必须保留勾选对号图标');
  const defaultBadgeTag = active.match(/<span[^>]*data-bot-badge="default"[^>]*>/);
  assert.ok(defaultBadgeTag, '必须找到默认微标节点');
  assert.ok(defaultBadgeTag[0].includes('text-muted-foreground'), '默认标识用次要文字色，不抢主信息');
  assert.equal(defaultBadgeTag[0].includes('border'), false, '默认标识不再画描边胶囊');
  assert.ok(active.includes(`>${t('settings.agentDefault')}<`), '默认角标应展示简明「默认」标签');
  // 「默认」标签位于名字容器内（size-9 头像包裹之后），不得压在 36px 头像脸部
  const faceImgPos = active.indexOf('size-9');
  const defaultBadgePos = active.indexOf('data-bot-badge="default"');
  const namePos = active.indexOf('>default<');
  assert.ok(faceImgPos > 0 && namePos > faceImgPos && defaultBadgePos > namePos, '默认微标应放在 BOT 名称旁，不得遮挡头像');
  assert.ok(ready.includes('data-bot-badge="checked"'), '已开启的非默认成员应渲染对号角标');
  assert.ok(ready.includes('bg-primary text-primary-foreground'), '已开启勾选使用主色对号角标');
  assert.equal(active.includes('border-success bg-success'), false, '不得再用绿色实底对号区分当前模型');
  assert.equal(active.includes('ring-success'), false, '不得再渲染默认模型绿环');
  assert.equal(html.includes('开启于'), false, '列表中不应再单独渲染突兀的「开启于」行');
  assert.ok(html.includes('2/2 BOT'), '顶栏应融入 BOT 开启范围统计');
  assert.equal(html.includes('绿环'), false, '列表页不得再出现绿环图例');
  assert.equal(html.includes('默认模型'), false, '列表页不得再混入默认模型说明');
  assert.equal(html.includes('勾选 = 已配置'), false, '已配置的解释按用户要求删除');
});

test('Agent 成员网格点击分发：点默认成员走 onRequestSwitchDefault、无模型订阅顶栏不画多余圆点', () => {
  setLocale('zh-CN');
  const v = providerView({
    agents: [
      { profile: 'boss', displayName: '大总管', state: 'active' },
      { profile: 'aura', displayName: 'aura', state: 'ready' },
      { profile: 'newbie', displayName: 'newbie', state: 'absent' },
    ],
  });
  const events = [];
  dispatchAgentBindingToggle(v, v.agents[0], false, {
    onRequestSwitchDefault: (ag) => events.push(['switch', ag.profile]),
    onDirectAttach: (p) => events.push(['attach', p]),
    onRunToggle: (p, c) => events.push(['toggle', p, c]),
  });
  dispatchAgentBindingToggle(v, v.agents[1], false, {
    onRequestSwitchDefault: (ag) => events.push(['switch', ag.profile]),
    onDirectAttach: (p) => events.push(['attach', p]),
    onRunToggle: (p, c) => events.push(['toggle', p, c]),
  });
  dispatchAgentBindingToggle(v, v.agents[2], true, {
    onRequestSwitchDefault: (ag) => events.push(['switch', ag.profile]),
    onDirectAttach: (p) => events.push(['attach', p]),
    onRunToggle: (p, c) => events.push(['toggle', p, c]),
  });
  dispatchAgentBindingToggle(v, v.agents[0], false, {
    onDirectAttach: (p) => events.push(['attach', p]),
    onRunToggle: (p, c) => events.push(['toggle', p, c]),
  });
  // 普通静态模型视图（非自定义 attach 流）走 onRunToggle(..., true)
  const subView = providerView({ kind: 'subscription', key: 'subscription:x', id: 'x', agents: v.agents });
  dispatchAgentBindingToggle(subView, subView.agents[2], true, {
    onDirectAttach: (p) => events.push(['attach', p]),
    onRunToggle: (p, c) => events.push(['toggle', p, c]),
  });
  assert.deepEqual(events, [
    ['switch', 'boss'],
    ['toggle', 'aura', false],
    ['attach', 'newbie'],
    ['toggle', 'boss', false],
    ['toggle', 'newbie', true],
  ]);

  const noModelSubHtml = renderProviderDetail(providerSnapshot({
    providerViews: {
      status: 'ready',
      data: [providerView({
        key: 'subscription:codex',
        kind: 'subscription',
        id: 'codex',
        name: 'Codex',
        models: [],
        agents: [{ profile: 'default', displayName: 'default', state: 'ready' }],
      })],
    },
  }));
  assert.ok(noModelSubHtml.includes(t('settings.providerBindingScopeAll')), '无模型订阅仍应展示适用范围');
  assert.equal(
    />·<\/span>/.test(noModelSubHtml),
    false,
    '无模型数量前导文案时不得渲染孤立分隔圆点 ·',
  );
  const withModelsHtml = renderProviderDetail(providerSnapshot({
    providerViews: {
      status: 'ready',
      data: [providerView({
        models: ['m1', 'm2'],
        agents: [{ profile: 'default', displayName: 'default', state: 'ready' }],
      })],
    },
  }));
  assert.ok(/<span[^>]*text-caption[^>]*>·<\/span>/.test(withModelsHtml), '同时有模型数与范围时必须渲染 text-caption 分隔圆点');
});

test('添加端点：成员选择与列表页同一套头像语义，不传 lockedProfile 时全员自由开关', () => {
  setLocale('zh-CN');
  const html = renderToStaticMarkup(
    React.createElement(FanOutMemberList, {
      bots: [
        { profile: 'xiaofawang', displayName: 'xiaofawang' },
        { profile: 'ops', displayName: 'auralis-infrastructure-operations-team' },
      ],
      selected: ['xiaofawang'],
      onToggle() {},
    }),
  );
  assert.ok(html.includes('max-w-36'), '紧凑档名称容器应使用 max-w-36 宽限');
  assert.ok(html.includes('title="xiaofawang"'), 'title 必须保留完整名称');
  assert.ok(html.includes('aria-label="xiaofawang"'), '勾选框的无障碍名称必须是全名');
  assert.ok(
    html.includes('title="auralis-infrastructure-operations-team"'),
    '超长名同样保留完整 title',
  );
  assert.ok(html.includes('auralis-infrast…'), '超长名按 16 单位截断');
  const inputFor = (name) => {
    const match = html.match(new RegExp(`<input[^>]*aria-label="${name}"[^>]*/>`));
    assert.ok(match, `缺少 ${name} 的勾选框`);
    return match[0];
  };
  assert.ok(inputFor('xiaofawang').includes('checked'), '已选成员必须渲染为勾选');
  assert.equal(inputFor('xiaofawang').includes('disabled'), false, '未传 lockedProfile 时成员不得被锁定');
  assert.equal(
    inputFor('auralis-infrastructure-operations-team').includes('checked'),
    false,
    '未选成员不得渲染为勾选',
  );
  assert.equal(html.includes('data-bot-badge="locked"'), false, '自由模式下不得渲染锁定角标');
});

test('添加端点：保存目标本身必须出现、勾选且不可取消', () => {
  setLocale('zh-CN');
  const html = renderToStaticMarkup(
    React.createElement(FanOutMemberList, {
      bots: [
        { profile: 'default', displayName: 'default' },
        { profile: 'ops', displayName: 'ops' },
      ],
      selected: [],
      lockedProfile: 'default',
      onToggle() {},
    }),
  );
  const lockedInput = html.match(/<input[^>]*aria-label="default[^"]*"[^>]*\/>/);
  assert.ok(lockedInput, '保存目标必须出现在成员网格里');
  assert.ok(lockedInput[0].includes('checked'), '保存目标恒为勾选');
  assert.ok(lockedInput[0].includes('disabled'), '保存目标不可取消勾选');
  assert.ok(
    lockedInput[0].includes(t('settings.customEndpointApplyToLocked')),
    '锁定原因必须进入可访问名称，否则读屏只会说"复选框，已选中，不可用"',
  );
  const otherInput = html.match(/<input[^>]*aria-label="ops"[^>]*\/>/);
  assert.equal(otherInput[0].includes('disabled'), false, '其它成员必须可勾选');
});

test('添加端点：锁定格与普通勾选格的视觉必须可区分（锁 vs 对号）', () => {
  setLocale('zh-CN');
  const html = renderToStaticMarkup(
    React.createElement(FanOutMemberList, {
      bots: [
        { profile: 'default', displayName: 'default' },
        { profile: 'ops', displayName: 'ops' },
      ],
      selected: ['ops'],
      lockedProfile: 'default',
      onToggle() {},
    }),
  );
  assert.ok(html.includes('data-bot-badge="locked"'), '保存目标必须有独立的锁定角标');
  assert.ok(html.includes('data-bot-badge="checked"'), '普通勾选必须用对号角标');
  const lockedBadge = html.match(/data-bot-badge="locked"[^>]*>[\s\S]*?<\/span>/);
  assert.ok(lockedBadge, '锁定角标必须渲染出内容');
  assert.ok(lockedBadge[0].includes('<svg'), '锁定角标必须是图形，不能只是换个底色');
  assert.notEqual(
    lockedBadge[0].match(/class="[^"]*"/)[0],
    html.match(/data-bot-badge="checked"[^>]*>[\s\S]*?<\/span>/)[0].match(/class="[^"]*"/)[0],
    '锁定角标与勾选角标的样式必须不同，否则触屏与截图里读不出差别',
  );
});

test('模型行：显示计算后的可读名与厂商图标，绝不直出裸 ID', () => {
  setLocale('zh-CN');
  const html = renderToStaticMarkup(
    React.createElement(ModelOptionRow, {
      modelId: 'anthropic/claude-opus-4.8-fast',
      providerName: 'Anthropic',
      current: true,
    }),
  );
  assert.ok(html.includes('Opus 4.8 Fast'), '必须显示 core 派生出的完整可读名');
  assert.equal((html.match(/Fast/g) ?? []).length, 1, '名字里已有 Fast，不得再叠一枚 Fast 标签');
  assert.equal(html.includes('>anthropic/claude-opus-4.8-fast<'), false, '裸 ID 不得作为可见文本');
  assert.ok(html.includes('vendor-icon'), '模型行必须复用输入舱的厂商图标（lobe 品牌资产）');
  assert.ok(html.includes('icons/lobe/anthropic.svg'), '厂商图标必须指向真实的品牌资产，不能用通用描边图形冒充');
  assert.ok(html.includes(t('settings.providerCurrent')), '当前模型必须标注');
});

test('模型行：认不出厂商时回落首字母 badge，不留空洞', () => {
  setLocale('zh-CN');
  const html = renderToStaticMarkup(
    React.createElement(ModelOptionRow, { modelId: 'mystery-model-x', providerName: '' }),
  );
  assert.ok(html.includes('vendor-icon--badge'), '无官方图标时必须渲染 badge 兜底');
  assert.ok(html.includes('>?<'), '判不出厂商时用占位符，绝不返回空节点让行首塌陷');
});

test('厂商图标：React 设置页与输入舱字符串模板必须同构、同资产', () => {
  setLocale('zh-CN');
  const classTokens = (html) =>
    [...html.matchAll(/class="([^"]*)"/g)]
      .flatMap((match) => match[1].split(/\s+/))
      .filter((token) => token.startsWith('vendor-icon'))
      .join(' ');
  for (const [modelId, providerName] of [
    ['anthropic/claude-opus-4.8-fast', 'Anthropic'],
    ['gpt-5.6', 'OpenAI'],
    ['cpa/gemini-3.8-flash', 'cpa'],
    ['qwen/qwen3-32b', 'Qwen'],
    ['nvidia/nemotron-4', 'NVIDIA'],
  ]) {
    const react = renderToStaticMarkup(
      React.createElement(ModelOptionRow, { modelId, providerName }),
    );
    const template = renderModelVendorIcon(modelId, providerName);
    assert.equal(
      classTokens(react),
      classTokens(template),
      `${modelId} 的图标 class 序列必须一致（含 dual 内部 color→mono 顺序）`,
    );
    assert.equal(
      react.includes('icons/lobe/'),
      template.includes('icons/lobe/'),
      `${modelId} 的资产路径口径必须一致（都走 lobe，或都走 badge）`,
    );
  }
});

test('提供商行：名称/类型/模型数同排，URL 与配置文件路径退出列表', () => {
  setLocale('zh-CN');
  const html = render(providerSnapshot({
    providerViews: {
      status: 'ready',
      data: [
        providerView({}),
        providerView({
          key: 'subscription:xai-oauth',
          kind: 'subscription',
          id: 'xai-oauth',
          name: 'xAI Grok OAuth',
          detail: 'SuperGrok · /opt/data/auth.json',
          models: [],
          availability: 'ready',
        }),
      ],
    },
  }));
  assert.equal(html.includes('http://gw.example/v1'), false, '自定义端点地址不得出现在列表行');
  assert.equal(html.includes('/opt/data/auth.json'), false, '配置文件路径不得出现在列表行');
  assert.ok(html.includes('SuperGrok'), '订阅套餐仍要保留');
  assert.ok(html.includes(t('settings.providerModels', { count: 2 })), '模型数量必须展示');
  const title = html.slice(html.indexOf('data-provider-key="custom:fn"'));
  assert.ok(title.indexOf('>fn<') < title.indexOf(t('settings.providerKindCustom')), '顺序：名称 → 类型');
  assert.ok(
    title.indexOf(t('settings.providerKindCustom')) < title.indexOf(t('settings.providerModels', { count: 2 })),
    '顺序：类型 → 模型数（同一排，不再单独占一行）',
  );
});

test('describeDetail：自定义端点整段隐藏，订阅只去掉 URL/路径并保留套餐', () => {
  assert.equal(describeDetail({ kind: 'custom', detail: 'https://api.example.com/v1' }), '', '端点地址不再进入列表');
  assert.equal(describeDetail({ kind: 'subscription', detail: 'deviceCode' }), '');
  assert.equal(describeDetail({ kind: 'subscription', detail: 'externalCli' }), '');
  assert.equal(
    describeDetail({ kind: 'subscription', detail: 'SuperGrok · /opt/data/auth.json' }),
    'SuperGrok',
    '凭据文件路径剔除，套餐保留',
  );
  assert.equal(
    describeDetail({ kind: 'subscription', detail: 'SuperGrok · Nous Portal' }),
    'SuperGrok · Nous Portal',
    '人类可读来源不得被误杀',
  );
  assert.equal(
    describeDetail({ kind: 'subscription', detail: 'C:\\Users\\me\\auth.json' }),
    '',
    'Windows 路径同样剔除',
  );
  assert.equal(describeDetail({ kind: 'subscription', detail: 'wss://gw.example/ws' }), '', 'WebSocket 地址剔除');
  assert.equal(describeDetail({ kind: 'subscription', detail: 'file:///opt/data/auth.json' }), '', 'file URL 剔除');
  assert.equal(describeDetail({ kind: 'subscription', detail: '~/data/auth.json' }), '', '家目录简写剔除');
  assert.equal(describeDetail({ kind: 'subscription', detail: '\\\\host\\share\\auth.json' }), '', 'UNC 路径剔除');
});

test('查看模型弹框：复用模型行、标注当前模型、列出可读名', () => {
  setLocale('zh-CN');
  const html = renderToStaticMarkup(
    React.createElement(ModelPickerDialog, {
      open: true,
      onClose() {},
      title: t('settings.providerModelsDialogTitle'),
      subtitle: t('settings.providerSetCurrentModelFor', { bot: 'default' }),
      providerName: 'Anthropic',
      models: ['anthropic/claude-opus-4.8-fast', 'anthropic/claude-sonnet-5'],
      currentModel: 'anthropic/claude-sonnet-5',
      onPick: async () => ({ ok: true }),
    }),
  );
  assert.ok(html.includes('Opus 4.8 Fast'));
  assert.ok(html.includes('Sonnet 5'));
  assert.ok(html.includes(t('settings.providerCurrent')), '当前模型必须在弹框里标注');
  assert.equal(html.includes('>anthropic/claude-opus-4.8-fast<'), false);
  assert.equal(html.includes('>anthropic/claude-sonnet-5<'), false);
  assert.ok(html.includes(`aria-label="${t('settings.close')}"`), '弹框必须有明确关闭入口');
});

test('查看模型弹框：省略 onPick 时降级为只读展示列表（不渲染可点按钮）', () => {
  setLocale('zh-CN');
  const html = renderToStaticMarkup(
    React.createElement(ModelPickerDialog, {
      open: true,
      onClose() {},
      title: 'DeepSeek',
      subtitle: t('settings.providerModelsReadonlyHint', { count: 2 }),
      providerName: 'DeepSeek',
      models: ['deepseek-chat', 'deepseek-reasoner'],
    }),
  );
  assert.ok(html.includes('data-model-id="deepseek-chat"'));
  assert.ok(html.includes('data-model-id="deepseek-reasoner"'));
  assert.equal(/<button[^>]*data-model-id=/.test(html), false, '只读模型列表不得渲染成可点击按钮');
  assert.equal(html.includes('复制 ID'), false, '查看模型弹窗不得再渲染冗余的复制 ID 按钮');
  assert.ok(html.includes('max-h-modal-lg'), '查看模型弹窗应使用更高的 max-h-modal-lg 展示更多模型');
  assert.ok(html.includes('max-h-picker-list'), '查看模型列表应使用 max-h-picker-list 拉高可视区');
  assert.ok(html.includes(`class="sr-only">${t('settings.providerModelsReadonlyHint', { count: 2 })}<`), '副标题仅保留读屏 sr-only 语义，不在视觉头部占位');
  assert.equal(html.includes('mt-1 text-caption text-muted-foreground'), false, '弹窗头部不得再渲染可见副标题段落');

  // > 6 个模型时显示模型筛选输入框
  const manyHtml = renderToStaticMarkup(
    React.createElement(ModelPickerDialog, {
      open: true,
      onClose() {},
      title: 'Relay',
      subtitle: t('settings.providerModelsReadonlyHint', { count: 7 }),
      providerName: 'OpenAI',
      models: ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7'],
    }),
  );
  assert.ok(manyHtml.includes(`placeholder="${t('settings.providerModelSearchPlaceholder')}"`), '模型数 > 6 时应展示筛选框');
});

test('端点编辑：默认模型选择器显示可读名，且可点开模型下拉', () => {
  setLocale('zh-CN');
  const html = renderToStaticMarkup(
    React.createElement(ModelPickerField, {
      value: 'anthropic/claude-opus-4.8-fast',
      models: ['anthropic/claude-opus-4.8-fast', 'anthropic/claude-sonnet-5'],
      providerName: 'Anthropic',
      ariaLabel: t('settings.customEndpointModel'),
      onChange() {},
    }),
  );
  assert.ok(html.includes('Opus 4.8 Fast'), '选中值必须显示计算后的名字');
  assert.equal(html.includes('>anthropic/claude-opus-4.8-fast<'), false, '选择器不得把裸 ID 当标签');
  assert.ok(html.includes('aria-haspopup="menu"'), '选择器必须是可展开的下拉，而不是只读文本');
});

test('弹框模型状态机：成功关闭、高价确认保窗、失败保窗并透出原因', () => {
  const fallback = { expensive: 'priced', failed: 'failed' };
  assert.deepEqual(resolveModelPick({ ok: true }, 'm1', fallback), { close: true });
  assert.deepEqual(
    resolveModelPick({ ok: false, confirmRequired: true, message: '网关原文' }, 'm1', fallback),
    { close: false, warning: '网关原文', error: '', pendingModel: 'm1' },
    'confirm_required 没落盘，弹窗必须保留',
  );
  assert.deepEqual(
    resolveModelPick({ ok: false, confirmRequired: true }, 'm1', fallback),
    { close: false, warning: 'priced', error: '', pendingModel: 'm1' },
    '网关没给原文时用本地兜底文案',
  );
  assert.deepEqual(
    resolveModelPick({ ok: false, message: 'HTTP 500' }, 'm2', fallback),
    { close: false, warning: '', error: 'HTTP 500', pendingModel: 'm2' },
    '失败保留弹窗并显示真实原因',
  );
  assert.deepEqual(
    resolveModelPick({ ok: false }, 'm2', fallback),
    { close: false, warning: '', error: 'failed', pendingModel: 'm2' },
    '没有原因时也不能静默关闭',
  );
});

test('端点编辑：没有模型列表时退化为输入框，不渲染空下拉', () => {
  setLocale('zh-CN');
  const html = renderToStaticMarkup(
    React.createElement(ModelPickerField, {
      value: '',
      models: [],
      providerName: 'fn',
      ariaLabel: t('settings.customEndpointModel'),
      onChange() {},
    }),
  );
  assert.ok(html.includes(t('settings.providerModelListHint')), '必须说明测试端点后才会出现模型');
  assert.equal(html.includes('aria-haspopup="menu"'), false, '没有模型时不得渲染空下拉');
  assert.ok(html.includes('<input'), '仍必须允许手填模型 ID');
});

test('提供商页三态显式：空态与失败态不能长成同一张脸', () => {
  setLocale('zh-CN');
  const empty = render({ section: 'providers', providerViews: { status: 'ready', data: [] } });
  assert.ok(empty.includes(t('settings.providersEmpty')));

  const failed = render({ section: 'providers', providerViews: { status: 'error', message: 'socket closed' } });
  assert.ok(failed.includes(t('settings.loadFailed')));
  assert.ok(failed.includes('socket closed'), '失败必须带原始原因（Failure Is Not Empty）');
  assert.ok(failed.includes(t('settings.retry')));
  assert.equal(failed.includes(t('settings.providersEmpty')), false);
});

test('某个 Agent 读取失败：格子锁定并带原始原因，不得折进"未配置"', () => {
  setLocale('zh-CN');
  const failureSnapshot = {
    section: 'providers',
    providerViews: {
      status: 'ready',
      data: [providerView({
        availability: 'error',
        agents: [
          { profile: 'default', displayName: 'default', state: 'active' },
          { profile: 'aura', displayName: 'aura', state: 'error', detail: 'HTTP 500' },
          { profile: 'codeboy', displayName: 'codeboy', state: 'ready' },
        ],
      })],
    },
    providerFailures: [{ profile: 'aura', displayName: 'aura', message: 'HTTP 500: boom' }],
  };
  const html = renderProviderDetail(failureSnapshot);
  assert.ok(render(failureSnapshot).includes('HTTP 500: boom'), '失败原因必须透出');
  assert.ok(html.includes('data-agent-state="error"'), '读取失败必须是独立状态');

  const broken = agentCell(html, 'aura');
  assert.ok(broken.includes('disabled'), '读不到的 Agent 不能让人去勾选或取消');
  assert.ok(broken.includes('HTTP 500'), '格子自身要带原因，不能只靠列表上方的汇总');
});

test('添加提供商是按钮 + 弹框：默认不渲染表单，点开才出现', () => {
  setLocale('zh-CN');
  const closed = render(providerSnapshot({
    providerViews: { status: 'ready', data: [providerView()] },
    subscriptionCatalog: { status: 'ready', data: [] },
  }));
  assert.ok(closed.includes(t('settings.providerAdd')), '必须有添加入口按钮');
  assert.equal(closed.includes(t('settings.customEndpointUrl')), false, '未点开时不得常驻表单占位，表单只在弹框里出现');
});

test('行内不再有笼统的「使用」：模型列表按需展开，动作全部可自解释', () => {
  setLocale('zh-CN');
  const html = renderProviderDetail(providerSnapshot({
    providerViews: { status: 'ready', data: [providerView()] },
  }));
  assert.equal(html.includes('>设为当前模型<'), false, '不得再有不说作用于哪个 Agent 的「使用」');
  assert.equal(html.includes('>设为默认<'), false, '不得再有笼统的「设为默认」动作按钮');
  assert.ok(html.includes(t('settings.providerModelsExpand')), '模型列表要有明确入口');
  assert.ok(!html.includes('aria-haspopup="dialog"'), '模型入口进入下一级页面');
  assert.equal(html.includes('data-model-id='), false, '模型列表默认折叠，不能把所有模型铺在行里');
  assert.ok(html.includes(t('settings.providerEdit')), '编辑入口必须存在');
  assert.ok(html.includes(t('settings.providerDelete')), '删除入口必须存在');
  assert.equal(html.includes(t('settings.refresh')), false, '常驻刷新按钮已删除：动作后自动重拉，失败态有重试');
  assert.equal(html.includes(`aria-label="${t('settings.providersSearch')}"`), false, '不得再显示搜索提供商输入框');
  assert.equal(html.includes(`aria-label="${t('settings.viewByBot')}"`), false, '不得再显示顶部 BOT 作用域下拉框');
  assert.equal(html.includes(t('settings.providersHint')), false, '列表页不得再展示冗长的区块副标题说明');
  assert.equal(html.includes(t('settings.providerAddHint')), false, '列表页底部不得再展示冗余解释文案');
  assert.equal(t('settings.providerBindingHint').includes('默认'), false, '绑定提示不得再提及设为默认');
  assert.ok(
    t('settings.providerBindingHint').includes('开启或关闭'),
    '绑定提示必须清晰说明点击 BOT 头像仅作开启或关闭',
  );
});

test('AgentBindingGrid：行内补密钥条仅在 needs-key 或由其发起的 submitting 时展开', () => {
  setLocale('zh-CN');
  const view = providerView({
    agents: [
      { profile: 'default', displayName: 'default', state: 'active' },
      { profile: 'aura', displayName: 'aura', state: 'absent' },
    ],
  });
  const baseProps = {
    view,
    bots: [
      { profile: 'default', displayName: 'default' },
      { profile: 'aura', displayName: 'aura' },
    ],
    busy: false,
    onToggle: async () => ({ ok: true }),
    onDirectAttach() {},
    onRetryAttachKey() {},
    onEditAttachKey() {},
    onCancelAttach() {},
  };

  // 1. direct 提交中：不得提前展开补密钥条（无布局闪烁）
  const directHtml = renderToStaticMarkup(
    React.createElement(AgentBindingGrid, {
      ...baseProps,
      attachFlow: {
        phase: 'submitting',
        providerKey: view.key,
        providerId: view.id,
        profile: 'aura',
        previousPhase: 'direct',
        token: 1,
      },
    }),
  );
  assert.equal(directHtml.includes('data-attach-phase='), false, '直接点击尝试复用密钥期间不得展开补密钥条');

  // 2. needs-key：有 password 输入框与「保存并开启」，绝不再有双意图按钮
  const needsKeyHtml = renderToStaticMarkup(
    React.createElement(AgentBindingGrid, {
      ...baseProps,
      attachFlow: {
        phase: 'needs-key',
        providerKey: view.key,
        providerId: view.id,
        profile: 'aura',
        token: 1,
        draftKey: '',
      },
    }),
  );
  assert.ok(needsKeyHtml.includes('type="password"'), 'needs-key 必须渲染密码输入框');
  assert.ok(needsKeyHtml.includes(`>${t('settings.providerAttachSaveAndEnable')}</button>`), 'needs-key 必须有保存并开启按钮');
  assert.equal(needsKeyHtml.includes(t('settings.providerAttachEnableOnly')), false, '不得再渲染「仅启用」按钮');
  assert.equal(needsKeyHtml.includes(t('settings.providerAttachEnableAndDefault')), false, '不得再渲染「启用并设为默认」按钮');
});

test('AgentBindingGrid：壳层忙态下取消仍必须可点（真实锁死场景，busy=true）', () => {
  setLocale('zh-CN');
  const view = providerView({
    agents: [
      { profile: 'default', displayName: 'default', state: 'active' },
      { profile: 'aura', displayName: 'aura', state: 'absent' },
    ],
  });
  const html = renderToStaticMarkup(
    React.createElement(AgentBindingGrid, {
      view,
      bots: [{ profile: 'aura', displayName: 'aura' }],
      busy: true,
      attachFlow: {
        phase: 'submitting',
        providerKey: view.key,
        providerId: view.id,
        profile: 'aura',
        previousPhase: 'needs-key',
        draftKey: 'sk-draft',
        token: 5,
      },
      onToggle: async () => ({ ok: true }),
      onDirectAttach() {},
      onRetryAttachKey() {},
      onEditAttachKey() {},
      onCancelAttach() {},
    }),
  );
  const attachSection = html.slice(html.indexOf('data-attach-phase="submitting"'));
  const dismissTags = [...attachSection.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)]
    .filter((match) => match[1].replace(/<[^>]*>/g, '').trim() === t('settings.providerAttachDismiss'))
    .map((match) => match[0]);
  assert.equal(dismissTags.length, 1, '提交中必须有且只有一个收起出口');
  assert.equal(
    /\sdisabled(=|>|\s)/.test(dismissTags[0]),
    false,
    'busy=true 时收起仍不得禁用：收起只作废本地令牌，不与任何在途请求冲突',
  );
  assert.ok(html.includes(t('settings.providerAttachSubmitting')), '提交中必须显示「正在写入网关…」');
  assert.ok(html.includes('aria-live="polite"'), '进度文案必须是 aria-live 区域');
  assert.ok(html.includes('type="password"'), '从补密钥发起的提交必须保留密码框');
  assert.ok(html.includes('value="sk-draft"'), '已输入的密钥必须保留在框内');
});

test('AgentBindingGrid：补密钥条必须可被读屏定位，密码框必须有名称，目标头像声明展开态', () => {
  setLocale('zh-CN');
  const view = providerView({
    agents: [
      { profile: 'default', displayName: 'default', state: 'active' },
      { profile: 'aura', displayName: 'aura', state: 'absent' },
    ],
  });
  const html = renderToStaticMarkup(
    React.createElement(AgentBindingGrid, {
      view,
      bots: [{ profile: 'aura', displayName: 'aura' }],
      busy: false,
      attachFlow: {
        phase: 'needs-key',
        providerKey: view.key,
        providerId: view.id,
        profile: 'aura',
        token: 4,
        draftKey: '',
      },
      onToggle: async () => ({ ok: true }),
      onDirectAttach() {},
      onRetryAttachKey() {},
      onEditAttachKey() {},
      onCancelAttach() {},
    }),
  );
  assert.ok(html.includes('role="group"'), '补密钥条必须是一个有名字的分组，不能是裸 div');
  assert.ok(/aria-labelledby="attach-strip-[^"]+-title"/.test(html), '补密钥条必须用标题做可访问名称');
  assert.ok(
    html.includes(`aria-label="${t('settings.customEndpointKey')}"`),
    '密码框必须有可访问名称，否则读屏只说"编辑框"',
  );
  assert.ok(/aria-expanded="true"/.test(html), '展开补密钥条的头像必须声明 aria-expanded');
  assert.ok(/aria-controls="attach-strip-[^"]+"/.test(html), '头像必须指向它展开的那条补密钥条');
});

test('AddProviderDialog：清晰双列页签、无套娃分组边框、内联测试按钮且编辑不显示页签', () => {
  setLocale('zh-CN');
  const addHtml = renderToStaticMarkup(
    React.createElement(AddProviderDialog, {
      open: true,
      onClose() {},
      bots: [
        { profile: 'default', displayName: '大总管' },
        { profile: 'aura', displayName: 'Aurora' },
      ],
      defaultProfile: 'default',
      snapshot: snapshot({ section: 'providers' }),
      actions: noopActions,
      editing: null,
      defaultTab: 'custom',
    }),
  );
  assert.ok(addHtml.includes('max-h-modal-md'), '弹窗必须使用语义最大高度');
  assert.ok(addHtml.includes('grid grid-cols-2'), '添加模式下必须展示醒目的双列页签条');
  assert.ok(addHtml.includes('role="tablist"'), '页签切换必须具备 tablist 可访问语义');
  assert.ok(addHtml.includes('grid-cols-2'), '名称与 ID 必须使用双栏排布');
  assert.ok(addHtml.includes(`aria-label="${t('settings.customEndpointKeyShow')}"`), '必须提供显示/隐藏 API Key 按钮');
  assert.ok(addHtml.includes(`>${t('settings.customEndpointTest')}<`), '自定义端点表单必须提供测试端点按钮');
  assert.ok(addHtml.includes(`class="sr-only">${t('settings.addCustomHint')}</p>`), '头部描述应收敛为 sr-only 无障碍说明');
  assert.equal(addHtml.split(t('settings.addCustomHint')).length, 2, '弹窗头部不得重复渲染可见冗余副标题');
  assert.equal(addHtml.includes(t('settings.customEndpointApplyToHint')), false, 'BOT 托盘上方不应再渲染啰嗦说明文案');
  assert.equal(addHtml.includes('data-bot-badge="locked"'), false, '新增弹窗内 BOT 开启列表不得锁定任何 BOT');
  assert.ok(
    addHtml.includes(t('settings.customEndpointApplyToCount', { selected: 1, total: 2 })),
    '新增时默认预选 1 个 BOT 且显示已选计数',
  );

  const addSrc = readSettingsSource('AddProviderDialog.tsx');
  assert.equal(addSrc.includes('SettingInset'), false, 'AddProviderDialog 不得再套娃使用三层 SettingInset 边框容器');
  const pickerSrc = readSettingsSource('ModelPicker.tsx');
  assert.ok(pickerSrc.includes('w-menu-trigger'), 'ModelPickerField 下拉必须与触发输入框等宽（w-menu-trigger）');
  assert.ok(pickerSrc.includes('max-h-picker-menu'), 'ModelPickerField 下拉列表必须使用加高语义档位 max-h-picker-menu');

  const editHtml = renderToStaticMarkup(
    React.createElement(AddProviderDialog, {
      open: true,
      onClose() {},
      bots: [
        { profile: 'default', displayName: '大总管' },
        { profile: 'aura', displayName: 'Aurora' },
      ],
      defaultProfile: 'default',
      snapshot: snapshot({ section: 'providers' }),
      actions: noopActions,
      editing: {
        id: 'deepseek',
        name: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        models: ['deepseek-chat', 'deepseek-reasoner'],
        apiMode: '',
        hasApiKey: true,
        isCurrent: true,
      },
      editingProfiles: ['default', 'aura'],
    }),
  );
  assert.ok(editHtml.includes(t('settings.editTitle')), '编辑模式标题正确');
  assert.equal(editHtml.includes(t('settings.addTabSubscription')), false, '编辑模式不得渲染页签切换');
  assert.equal(editHtml.includes('role="tablist"'), false, '编辑模式不得渲染 tablist');
  assert.ok(editHtml.includes(t('settings.customEndpointMembersHint', { count: 2 })), '编辑模式须展示已同步更新的成员数');
  assert.ok(editHtml.includes(t('settings.customEndpointKeyClear')), '已保存密钥时显示清除按钮');

  // hasApiKey === false 时，编辑模式不得显示"清除密钥"与"已保存，留空不修改"
  const keylessEditHtml = renderToStaticMarkup(
    React.createElement(AddProviderDialog, {
      open: true,
      onClose() {},
      bots: [{ profile: 'default', displayName: '大总管' }],
      defaultProfile: 'default',
      snapshot: snapshot({ section: 'providers' }),
      actions: noopActions,
      editing: {
        id: 'local',
        name: 'Local',
        baseUrl: 'http://127.0.0.1:8000/v1',
        model: 'qwen',
        models: ['qwen'],
        apiMode: '',
        hasApiKey: false,
        isCurrent: false,
      },
      editingProfiles: ['default'],
    }),
  );
  assert.equal(keylessEditHtml.includes(t('settings.customEndpointKeyClear')), false, '未保存密钥的端点不得渲染清除密钥按钮');
  assert.equal(keylessEditHtml.includes(t('settings.customEndpointKeyKeep')), false, '未保存密钥的端点不得提示“已保存”');

  // ModelPickerField 必须共享 Select 触发按钮视觉规范（含焦点环），且 ModelPickerDialog 列表行用 body 字阶
  const pickerFieldHtml = renderToStaticMarkup(
    React.createElement(ModelPickerField, {
      value: 'gpt-5.4',
      models: ['gpt-5.4'],
      providerName: 'OpenAI',
      ariaLabel: 'Model',
      onChange() {},
    }),
  );
  assert.ok(pickerFieldHtml.includes('focus-visible:ring-ring'), 'ModelPickerField 必须复用 Select 的焦点环规范');
});

test('ModelPickerField：内嵌搜索键盘导航隔离（放行 Escape、字符仅阻冒泡、Arrow/Tab 不被 Radix 吞噬）', () => {
  const focusLog = [];
  let closedCount = 0;
  const fakeItems = [
    { focus: () => focusLog.push('first') },
    { focus: () => focusLog.push('last') },
  ];
  const makeEvent = (key, shiftKey = false, items = fakeItems) => {
    const state = { defaultPrevented: false, propagationStopped: false };
    return {
      state,
      event: {
        key,
        shiftKey,
        preventDefault: () => { state.defaultPrevented = true; },
        stopPropagation: () => { state.propagationStopped = true; },
        currentTarget: {
          closest: (sel) => (sel === '[data-radix-menu-content]' ? { querySelectorAll: () => items } : null),
        },
      },
    };
  };

  // 1. Escape 完全放行（由 Radix DismissableLayer 关窗回焦）
  const esc = makeEvent('Escape');
  handleModelSearchKeyDown(esc.event, { closeMenu: () => { closedCount += 1; } });
  assert.equal(esc.state.propagationStopped, false);
  assert.equal(esc.state.defaultPrevented, false);

  // 2. 字符/空格/退格只阻断冒泡，不阻塞原生输入框编辑
  for (const key of ['g', ' ', 'Backspace']) {
    const typing = makeEvent(key);
    handleModelSearchKeyDown(typing.event, { closeMenu: () => { closedCount += 1; } });
    assert.equal(typing.state.propagationStopped, true, `${key} 必须阻断冒泡以免触发 typeahead`);
    assert.equal(typing.state.defaultPrevented, false, `${key} 不得 preventDefault 阻断输入`);
  }

  // 3. ArrowDown / Tab 跳转到首个可见菜单项，ArrowUp 跳到末项
  const down = makeEvent('ArrowDown');
  handleModelSearchKeyDown(down.event, { closeMenu: () => { closedCount += 1; } });
  assert.equal(down.state.defaultPrevented, true);
  assert.equal(down.state.propagationStopped, true);

  const tab = makeEvent('Tab');
  handleModelSearchKeyDown(tab.event, { closeMenu: () => { closedCount += 1; } });
  assert.equal(tab.state.defaultPrevented, true);
  assert.equal(tab.state.propagationStopped, true);

  const up = makeEvent('ArrowUp');
  handleModelSearchKeyDown(up.event, { closeMenu: () => { closedCount += 1; } });
  assert.deepEqual(focusLog, ['first', 'first', 'last']);
  assert.equal(closedCount, 0);

  // 4. 无候选或无 Radix 容器时按 Tab、以及任意时刻按 Shift+Tab 退出菜单；空列表按上下方向键不报错也不关窗
  const emptyDown = makeEvent('ArrowDown', false, []);
  handleModelSearchKeyDown(emptyDown.event, { closeMenu: () => { closedCount += 1; } });
  const emptyUp = makeEvent('ArrowUp', false, []);
  handleModelSearchKeyDown(emptyUp.event, { closeMenu: () => { closedCount += 1; } });
  const detachedDown = {
    key: 'ArrowDown',
    preventDefault() {},
    stopPropagation() {},
    currentTarget: { closest: () => null },
  };
  handleModelSearchKeyDown(detachedDown, { closeMenu: () => { closedCount += 1; } });
  assert.equal(closedCount, 0);

  // 节点缺失 focus 方法时静默跳过，不抛异常
  const noFocusItems = [{}];
  handleModelSearchKeyDown(makeEvent('ArrowDown', false, noFocusItems).event, { closeMenu: () => { closedCount += 1; } });
  handleModelSearchKeyDown(makeEvent('ArrowUp', false, noFocusItems).event, { closeMenu: () => { closedCount += 1; } });
  assert.equal(closedCount, 0);

  const emptyTab = makeEvent('Tab', false, []);
  handleModelSearchKeyDown(emptyTab.event, { closeMenu: () => { closedCount += 1; } });
  const shiftTab = makeEvent('Tab', true);
  handleModelSearchKeyDown(shiftTab.event, { closeMenu: () => { closedCount += 1; } });
  const detachedTab = {
    key: 'Tab',
    shiftKey: false,
    preventDefault() {},
    stopPropagation() {},
    currentTarget: { closest: () => null },
  };
  handleModelSearchKeyDown(detachedTab, { closeMenu: () => { closedCount += 1; } });
  assert.equal(closedCount, 3);
});

test('SwitchDefaultProviderDialog：就地切换默认模型提示、过滤原提供商并处理无可用候选空态', () => {
  setLocale('zh-CN');
  const relayView = providerView({
    key: 'custom:relay',
    id: 'relay',
    name: 'Claude Relay',
    models: ['anthropic/claude-sonnet-4'],
    agents: [
      { profile: 'xiaofawang', displayName: 'xiaofawang', state: 'active', detail: 'anthropic/claude-sonnet-4' },
    ],
  });
  const grokView = providerView({
    key: 'subscription:xai-oauth',
    kind: 'subscription',
    id: 'xai-oauth',
    name: 'xAI Grok',
    detail: 'SuperGrok',
    models: ['grok-3', 'grok-3-mini'],
    agents: [
      { profile: 'xiaofawang', displayName: 'xiaofawang', state: 'ready' },
    ],
  });
  const absentView = providerView({
    key: 'custom:backup',
    id: 'backup',
    name: 'Backup',
    models: ['backup-1'],
    agents: [
      { profile: 'xiaofawang', displayName: 'xiaofawang', state: 'absent' },
    ],
  });

  const html = renderToStaticMarkup(
    React.createElement(SwitchDefaultProviderDialog, {
      open: true,
      onClose() {},
      botProfile: 'xiaofawang',
      botDisplayName: 'xiaofawang',
      currentModel: 'anthropic/claude-sonnet-4',
      providerView: relayView,
      allViews: [relayView, grokView, absentView],
      onConfirm: async () => ({ ok: true }),
    }),
  );
  assert.ok(html.includes(t('settings.providerSwitchTitle')), '弹窗标题正确');
  assert.ok(html.includes('xiaofawang') && html.includes('Claude Relay'), '告警文案必须点名 BOT 与提供商');
  assert.ok(html.includes('role="radiogroup"'), '替补模型列表必须声明 radiogroup 角色');
  assert.ok(html.includes('role="radio"'), '候选项按钮必须声明 radio 角色');
  assert.ok(html.includes('aria-checked="true"'), '默认选中的首位候选项必须声明 aria-checked="true"');
  assert.ok(html.includes('aria-checked="false"'), '其余候选项必须声明 aria-checked="false"');
  assert.ok(html.includes('data-replacement-provider="xai-oauth"'), '已开启的其他提供商必须出现在候选列表');
  assert.ok(html.includes('data-replacement-model="grok-3"'), '候选模型必须列出');
  assert.equal(html.includes('data-replacement-provider="relay"'), false, '待关闭的原提供商不得出现在候选列表');
  assert.equal(html.includes('data-replacement-provider="backup"'), false, '未开启的提供商不得出现在候选列表');

  // 超过 6 个候选模型时自动展示搜索过滤框
  const manyGrokView = providerView({
    key: 'subscription:xai-oauth',
    kind: 'subscription',
    id: 'xai-oauth',
    name: 'xAI Grok',
    models: ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7'],
    agents: [{ profile: 'xiaofawang', displayName: 'xiaofawang', state: 'ready' }],
  });
  const searchHtml = renderToStaticMarkup(
    React.createElement(SwitchDefaultProviderDialog, {
      open: true,
      onClose() {},
      botProfile: 'xiaofawang',
      botDisplayName: 'xiaofawang',
      providerView: relayView,
      allViews: [relayView, manyGrokView],
      onConfirm: async () => ({ ok: true }),
    }),
  );
  assert.ok(
    searchHtml.includes(`placeholder="${t('settings.providerModelSearchPlaceholder')}"`),
    '替补候选模型超过 6 个时必须展示搜索框',
  );

  // 没有其他可用提供商时：提示空态且禁用确认按钮
  const emptyHtml = renderToStaticMarkup(
    React.createElement(SwitchDefaultProviderDialog, {
      open: true,
      onClose() {},
      botProfile: 'xiaofawang',
      botDisplayName: 'xiaofawang',
      providerView: relayView,
      allViews: [relayView, absentView],
      onConfirm: async () => ({ ok: true }),
    }),
  );
  assert.ok(emptyHtml.includes(t('settings.providerSwitchNoCandidate')), '无可用替补时必须明确告知用户');
  const confirmPos = emptyHtml.indexOf(`>${t('settings.providerSwitchConfirm')}</button>`);
  assert.ok(confirmPos > 0);
  const confirmBtnTag = emptyHtml.slice(emptyHtml.lastIndexOf('<button', confirmPos), confirmPos);
  assert.ok(/\sdisabled(=|>|\s)/.test(confirmBtnTag), '无可用替补时必须禁用确认按钮');
});

test('providerDialogLogic：保存恒不切默认、编辑推导保留故障成员、英文探测与告警不泄漏中文标点', () => {
  // 1. 新增与编辑保存的 makeDefault 恒为 false
  assert.deepEqual(
    buildSaveEndpointOptions(false, ['bot-b', 'bot-a', 'bot-b'], undefined),
    { targetProfiles: ['bot-b', 'bot-a'], fanOutTo: ['bot-a'], makeDefault: false },
  );
  assert.deepEqual(
    buildSaveEndpointOptions(true, ['ignored'], ['bot-1', 'bot-2']),
    { targetProfiles: ['bot-1', 'bot-2'], fanOutTo: ['bot-2'], makeDefault: false },
  );

  // 2. resolveEditProfiles 合并 endpointProfiles 与 active/ready 成员（防止漏掉 model.options 读取失败的成员）
  assert.deepEqual(
    resolveEditProfiles(
      {
        id: 'custom:fn',
        agents: [
          { profile: 'bot-a', displayName: 'A', state: 'error' },
          { profile: 'bot-b', displayName: 'B', state: 'ready' },
          { profile: 'bot-c', displayName: 'C', state: 'absent' },
        ],
      },
      { fn: ['bot-a'] },
    ),
    ['bot-a', 'bot-b'],
  );

  // 3. hasStoredEndpointKey 只认 editing?.hasApiKey，不得误判新建手填 ID
  assert.equal(hasStoredEndpointKey(null), false);
  assert.equal(hasStoredEndpointKey({ hasApiKey: false }), false);
  assert.equal(hasStoredEndpointKey({ hasApiKey: true }), true);

  // 4. applyProbeResultToDraft 与 initialFormState
  const initAdd = initialFormState(null, undefined, [{ profile: 'a', displayName: 'A' }, { profile: 'b', displayName: 'B' }], 'b');
  assert.deepEqual(initAdd.selectedProfiles, ['b']);
  const patch = applyProbeResultToDraft(
    { id: '', name: 'GW', baseUrl: 'https://gw.example', model: '', apiKey: { kind: 'keep' } },
    { kind: 'ok', resolvedBaseUrl: 'https://gw.example/v1', models: ['m1', 'm2'], modelCount: 2 },
  );
  assert.deepEqual(patch, { baseUrl: 'https://gw.example/v1', model: 'm1', models: ['m1', 'm2'] });

  // 5. 英文环境不得泄漏中文冒号或顿号
  setLocale('en-US');
  assert.equal(t('settings.providerTestDetailsLine', { message: '401' }).includes('：'), false);
  assert.equal(formatFanOutWarning(t('settings.customEndpointFanOutPartial'), ['Bot A', 'Bot B']).includes('、'), false);
  setLocale('zh-CN');
});

test('providerDialogLogic：OAuth 轮询协调器在关闭、取消与迟滞返回时必须彻底清理定时器与远端会话', async () => {
  const scheduled = new Map();
  let nextHandle = 1;
  const cancelled = [];
  let reloads = 0;
  let states = [];
  let resolveStart;
  let pollResult = { status: 'pending' };

  const coordinator = createOAuthLoginCoordinator({
    setTimeout: (fn) => {
      const id = nextHandle++;
      scheduled.set(id, fn);
      return id;
    },
    clearTimeout: (id) => {
      scheduled.delete(id);
    },
    onStartLogin: async () => new Promise((resolve) => { resolveStart = resolve; }),
    onPollLogin: async () => pollResult,
    onCancelLogin: (sid) => { cancelled.push(sid); },
    onReloadProviders: () => { reloads += 1; },
    onStateChange: (s) => { states.push(s); },
  });

  // 场景 A：startLogin 尚在途时用户关闭弹框（dispose），随后迟滞返回 sessionId 必须被立即取消且不启动轮询
  const pendingStart = coordinator.start('oauth-1');
  coordinator.dispose();
  resolveStart({ ok: true, sessionId: 'sid-late', userCode: 'ABCD', verificationUrl: 'https://auth.example' });
  await pendingStart;
  assert.deepEqual(cancelled, ['sid-late'], '关闭后才到的 sessionId 必须主动撤回');
  assert.equal(scheduled.size, 0, '关闭后不得调度任何轮询定时器');

  // 场景 B：正常启动并排入 3 秒轮询后点关闭/卸载 -> 定时器必须被 clearTimeout，之后不得继续打网关
  states = [];
  cancelled.length = 0;
  const start2 = coordinator.start('oauth-2');
  resolveStart({ ok: true, sessionId: 'sid-2', userCode: '1234', verificationUrl: 'https://auth.example' });
  await start2;
  await Promise.resolve();
  assert.equal(scheduled.size, 1, 'pending 状态应排入下一次轮询定时器');
  coordinator.dispose();
  assert.equal(scheduled.size, 0, 'dispose 必须清除挂起的轮询定时器');
  assert.deepEqual(cancelled, ['sid-2'], 'dispose 必须取消远端挂起会话');
  assert.equal(reloads, 0);

  // 场景 C：正常轮询批准应触发一次 onReloadProviders 且停止调度
  pollResult = { status: 'approved' };
  const start3 = coordinator.start('oauth-3');
  resolveStart({ ok: true, sessionId: 'sid-3', userCode: '5678', verificationUrl: 'https://auth.example' });
  await start3;
  await Promise.resolve();
  assert.equal(reloads, 1);
  assert.equal(scheduled.size, 0);
});

test('没有模型的提供商：模型区说明为空，且不存在可点的空列表', () => {
  setLocale('zh-CN');
  const html = renderProviderDetail(providerSnapshot({
    providerViews: {
      status: 'ready',
      data: [providerView({ models: [], availability: 'ready' })],
    },
  }));
  assert.ok(html.includes(t('settings.providerNoModels')), '必须说明没有可用模型');
  assert.equal(html.includes('data-model-id='), false, '没有模型时不能渲染出可点条目');
});

test('B 策略在界面上先挡一道：有 Agent 正在用，删除按钮必须禁用', () => {
  setLocale('zh-CN');
  const deleteTag = (html) => {
    const at = html.indexOf(`>${t('settings.providerDelete')}</button>`);
    assert.ok(at > 0, '必须存在删除按钮');
    return html.slice(html.lastIndexOf('<button', at), at);
  };

  const isDisabled = (tag) => /\sdisabled(=|>|\s)/.test(tag);

  const busy = renderProviderDetail(providerSnapshot({
    providerViews: { status: 'ready', data: [providerView()] },
  }));
  assert.ok(isDisabled(deleteTag(busy)), '有 active 的 Agent 时删除必须禁用，不能等壳层拒绝才告诉用户');

  const idle = renderProviderDetail(providerSnapshot({
    providerViews: {
      status: 'ready',
      data: [providerView({
        agents: [
          { profile: 'default', displayName: 'default', state: 'ready' },
          { profile: 'aura', displayName: 'aura', state: 'ready' },
          { profile: 'codeboy', displayName: 'codeboy', state: 'absent' },
        ],
      })],
    },
  }));
  assert.equal(isDisabled(deleteTag(idle)), false, '没有任何 Agent 在用时，删除必须可点');
});

test('订阅默认对所有 Agent 生效：格子只读，不能逐 Agent 取消', () => {
  setLocale('zh-CN');
  const html = renderProviderDetail(providerSnapshot({
    providerViews: {
      status: 'ready',
      data: [providerView({
        key: 'subscription:xai-oauth',
        kind: 'subscription',
        id: 'xai-oauth',
        name: 'xAI Grok OAuth',
        detail: 'SuperGrok',
        agents: [
          { profile: 'boss', displayName: '大总管', state: 'active' },
          { profile: 'default', displayName: 'default', state: 'ready' },
          { profile: 'aura', displayName: 'aura', state: 'absent' },
          { profile: 'codeboy', displayName: 'codeboy', state: 'absent' },
        ],
      })],
    },
  }));
  const boss = agentCell(html, 'boss');
  const bossInput = boss.match(/<input[^>]*>/);
  assert.ok(bossInput && bossInput[0].includes('checked'), '订阅行当前默认成员 input 必须保留已启用无障碍态');
  assert.ok(bossInput && bossInput[0].includes('disabled'), '订阅行当前默认成员 input 必须保留只读禁用态');
  assert.ok(boss.includes('data-bot-badge="default"'), '订阅行当前默认成员仍需在名字旁展示默认微标');
  assert.equal(boss.includes('data-bot-badge="checked"'), false, '只读订阅默认头像不得渲染可点击勾选角标');
  assert.equal(boss.includes('bg-primary text-primary-foreground'), false, '只读订阅默认头像不得渲染主色对号圆圈');

  const ready = agentCell(html, 'default');
  assert.ok(ready.includes('checked'), '订阅默认对所有 Agent 生效，格子必须保留已启用无障碍态');
  assert.ok(ready.includes('disabled'), '订阅没有按 Agent 可写的绑定，不能逐 Agent 取消');
  assert.equal(ready.includes('data-bot-badge="checked"'), false, '只读订阅头像不再渲染容易误以为可点击的勾选小圆圈');
  assert.ok(ready.includes(t('settings.providerBindingSubscriptionAll')), 'title 必须说明订阅对所有 Agent 生效');
  assert.ok(html.includes(t('settings.providerBindingScopeAll')), '订阅行顶栏必须说明全部 BOT 生效');
  assert.equal(html.includes('开启于'), false, '订阅行不得再渲染「开启于 · 全部 BOT（只读）」');
  assert.equal(html.includes('（只读）'), false, '订阅行不应暴露（只读）开发术语');
  const absent = agentCell(html, 'aura');
  assert.ok(absent.includes('disabled'), '订阅格子一律只读');
});

test('设置中心弹窗尺寸：按主窗口视口自适应放大，不再写死 900×680 小窗', () => {
  setLocale('zh-CN');
  const html = render();
  const dialogTagMatch = html.match(/<div[^>]*data-testid="settings-dialog"[^>]*>/);
  assert.ok(dialogTagMatch, '必须渲染 settings-dialog 容器');
  const dialogTag = dialogTagMatch[0];
  assert.ok(dialogTag.includes('clamp(820px, 74vw, 1180px)'), '弹窗宽度必须使用视口自适应 clamp(820px, 74vw, 1180px)');
  assert.ok(dialogTag.includes('clamp(620px, 86vh, 960px)'), '弹窗高度必须使用视口自适应 clamp(620px, 86vh, 960px)');
  assert.ok(dialogTag.includes('calc(100vw - 48px)'), '弹窗最大宽度必须约束在主窗口安全边距内');
  assert.ok(dialogTag.includes('calc(100vh - 48px)'), '弹窗最大高度必须约束在主窗口安全边距内');
  assert.equal(dialogTag.includes('min(680px, calc(100vh - 96px))'), false, '不得保留旧版 680px 固定高度上限');
  assert.equal(/width:\s*900px/.test(dialogTag), false, '不得保留旧版 900px 固定宽度');
  assert.ok(html.includes('class="flex w-56 shrink-0 flex-col"'), '左侧导航栏应使用 8pt 对齐的 w-56 (224px)');
  assert.equal(
    html.includes('border-r border-border-subtle bg-sidebar'),
    false,
    '扁平双栏：左栏不得再有 border-r 与 bg-sidebar 造成的第二层色块',
  );
});

/* -------------------------------------------------------------------------- */
/* P0：弹窗族收编 primitives/Dialog 后的回归守卫                                */
/* -------------------------------------------------------------------------- */

const SETTINGS_SRC_DIR = path.resolve(import.meta.dirname, '../src/components-react/settings');
const DIALOG_FAMILY = [
  'SettingsModal.tsx',
  'ModelPicker.tsx',
  'AddProviderDialog.tsx',
  'SwitchDefaultProviderDialog.tsx',
  'ProvidersAdminPanel.tsx',
  'BotManagerView.tsx',
  'McpAddDialog.tsx',
  'McpRemoveConfirmDialog.tsx',
  'SkillDetailDialog.tsx',
  'SkillInstallDialog.tsx',
];
function readSettingsSource(file) {
  return fs.readFileSync(path.join(SETTINGS_SRC_DIR, file), 'utf8');
}

test('弹窗族遮罩只有一档：不得再手写 40% / 60% 遮罩或自拼 fixed 遮罩容器', () => {
  for (const file of DIALOG_FAMILY) {
    const source = readSettingsSource(file);
    assert.equal(source.includes('bg-backdrop/40'), false, `${file} 不得再手写 40% 遮罩（全族只有 /80 一档）`);
    assert.equal(source.includes('bg-backdrop/60'), false, `${file} 不得再手写 60% 遮罩（全族只有 /80 一档）`);
    assert.equal(
      source.includes('fixed inset-0 z-50 flex items-center justify-center bg-backdrop'),
      false,
      `${file} 不得自拼遮罩容器，必须使用 primitives/Dialog 的 DialogContent`,
    );
  }
  // 正向：主弹窗确实走 Dialog 原语，而不是只把字符串删干净。
  const modal = readSettingsSource('SettingsModal.tsx');
  assert.ok(modal.includes("from '../primitives/Dialog.js'"), 'SettingsModal 必须 import Dialog 原语');
  assert.ok(modal.includes('<DialogContent'), 'SettingsModal 必须渲染 DialogContent');
});

test('Esc 归属单一层栈：弹窗族不得再自持 window keydown 或手写 Escape 分支', () => {
  for (const file of DIALOG_FAMILY) {
    const source = readSettingsSource(file);
    assert.equal(
      /window\.addEventListener\(\s*['"]keydown['"]/.test(source),
      false,
      `${file} 不得自持 window keydown：同层多个监听会让 Esc 一次关掉两层`,
    );
    assert.equal(
      /if \(event\.key === ['"]Escape['"]\)/.test(source),
      false,
      `${file} 不得手写 Escape 分支，Esc 分层由 Radix DismissableLayer 栈负责`,
    );
  }
  // 正向：IME 保护仍然保留在 Dialog 的 onEscapeKeyDown 上，不能连它一起删。
  const modal = readSettingsSource('SettingsModal.tsx');
  assert.ok(modal.includes('onEscapeKeyDown'), '设置主弹窗必须保留输入法 Esc 保护钩子');
  assert.ok(modal.includes('isComposing'), 'Esc 保护必须识别输入法组合态');
});

test('关闭入口归位：左栏不再承担关闭职责，关闭按钮只出现在右侧顶栏', () => {
  setLocale('zh-CN');
  const html = render();
  const aside = html.match(/<aside[\s\S]*?<\/aside>/);
  assert.ok(aside, '必须渲染左侧导航栏');
  assert.equal(
    aside[0].includes(`aria-label="${t('settings.close')}"`),
    false,
    '左栏标题旁不得再放关闭按钮（与二级弹窗的右上角关闭习惯相悖）',
  );
  const sectionStart = html.indexOf('<section');
  assert.ok(sectionStart > 0, '必须渲染右侧内容区');
  assert.ok(
    html.slice(sectionStart).includes(`aria-label="${t('settings.close')}"`),
    '右侧顶栏必须有明确的关闭入口',
  );
});

test('BOT 离场确认：脏稿拦截命中时给出取消 / 保留草稿 / 放弃修改三条出路', () => {
  setLocale('zh-CN');
  const html = render({
    section: 'agents',
    botManagement: botManagement({
      status: { status: 'idle', activeBotId: 'arch' },
      activeBotId: 'arch',
      roster: [{ id: 'arch', displayName: '架构老王', model: '', isDefault: false, hasDraft: true }],
      activeDetail: botDetail({ id: 'arch', displayName: '架构老王', isDefault: false }),
      exitPrompt: { target: { kind: 'close' } },
    }),
  });
  assert.ok(html.includes(t('bot.discardConfirmTitle')), '离场确认必须有标题');
  assert.ok(html.includes(t('bot.discardConfirmBody')), '离场确认必须说明两种后果');
  assert.ok(html.includes(t('bot.discardBtn')), '必须有「放弃修改」出路');
  assert.ok(html.includes(t('bot.keepDraftBtn')), '必须有「保留草稿并离开」出路');
  assert.ok(html.includes(t('settings.cancel')), '必须有「取消」留在当前');
  assert.equal(html.includes('data-bot-confirm="true"'), false, '离场确认与保存二次确认是两件事，不得复用同一横幅');
});

test('BOT 表单：设为默认开关双向绑定草稿 isDefault', () => {
  setLocale('zh-CN');
  const build = (isDefault) =>
    render({
      section: 'agents',
      botManagement: botManagement({
      requestedTab: { tab: 'basic', seq: 1 },
        status: { status: 'idle', activeBotId: 'arch' },
        activeBotId: 'arch',
        roster: [{ id: 'arch', displayName: '架构老王', model: '', isDefault, hasDraft: false }],
        activeDetail: botDetail({ id: 'arch', displayName: '架构老王', isDefault }),
      }),
    });

  const onHtml = build(true);
  assert.ok(onHtml.includes(t('bot.setDefault')), '表单必须渲染设为默认开关');
  assert.ok(onHtml.includes(t('bot.setDefaultHint')), '开关必须解释其作用范围');
  assert.ok(onHtml.includes('id="bot-set-default"'), '开关必须有可关联的 id');
  assert.ok(
    /role="switch"[^>]*aria-checked="true"/.test(onHtml) || /aria-checked="true"[^>]*role="switch"/.test(onHtml),
    '开启态必须来自草稿 isDefault',
  );

  // 反向用例：硬编码 checked={true} 会在这里变红。
  const offHtml = build(false);
  assert.ok(
    /role="switch"[^>]*aria-checked="false"/.test(offHtml) || /aria-checked="false"[^>]*role="switch"/.test(offHtml),
    '关闭态必须渲染 aria-checked="false"，开关必须真实双向绑定',
  );
});

test('连接测试结论失效判定：四个字段任一变更即作废，未测试过不作废', () => {
  const base = { url: 'http://127.0.0.1:9119', username: 'u', password: '', profileName: 'default' };
  assert.equal(isGatewayTestStale(null, base), false, '未点过测试时不得把外部产生的结论判为过期');
  assert.equal(isGatewayTestStale(base, { ...base }), false, '草稿未变时结论继续有效');
  for (const patch of [{ url: 'http://other:9119' }, { username: 'v' }, { password: 'p' }, { profileName: 'other' }]) {
    assert.equal(
      isGatewayTestStale(base, { ...base, ...patch }),
      true,
      `字段 ${Object.keys(patch)[0]} 变更后旧结论必须作废`,
    );
  }
});

test('连接表单草稿归属弹窗层：面板不得再自持 useState，测试指纹与草稿同生命周期', () => {
  const modal = readSettingsSource('SettingsModal.tsx');
  const gwPanel = readSettingsSource('GatewaySettingsPanel.tsx');
  assert.ok(modal.includes('const [gatewayDraft, setGatewayDraft] = React.useState<GatewayDraft>'), '草稿必须提升到常驻的 SettingsModal');
  assert.ok(modal.includes('const [testedGatewayDraft, setTestedGatewayDraft]'), '测试指纹必须与草稿一起提升');
  assert.ok(modal.includes('testedDraft: testedGatewayDraft'), '测试指纹必须随绑定传入面板');
  assert.ok(gwPanel.includes('export function GatewaySettingsPanel('), '必须能定位 GatewaySettingsPanel 实现');
  assert.equal(/React\.useState<GatewayDraft>/.test(gwPanel), false, 'GatewaySettingsPanel 单网关表单不得自持草稿 state');
  assert.ok(gwPanel.includes('isGatewayTestStale(testedDraft, draft)'), '失效判定必须走纯函数，不能只留标识符');
});

test('设置项检索：真实配置项名可命中，且空查询不干扰导航', () => {
  setLocale('zh-CN');
  const hitsOf = (query) => filterSettingsEntries(SETTINGS_SEARCH_ENTRIES, query, (key) => t(key)).map((entry) => entry.id);

  assert.deepEqual(hitsOf('字号'), ['font-size'], '「字号」必须命中文字大小');
  assert.deepEqual(hitsOf('对话区宽度'), ['conversation-width'], '「对话区宽度」必须命中对话区宽度');
  assert.deepEqual(hitsOf('显示列表副标题'), ['show-row-subtitle'], '「显示列表副标题」必须命中副标题开关');
  assert.deepEqual(hitsOf('左侧栏样式'), [], '已删除的左侧栏样式开关不得保留检索索引');
  assert.deepEqual(hitsOf('密码'), ['gateway-password'], '「密码」必须命中登录密码');
  assert.deepEqual(hitsOf('语言'), ['language']);
  assert.deepEqual(hitsOf('SOUL'), ['bot-soul'], '大小写无关');
  assert.deepEqual(hitsOf('版本'), ['about-version']);
  assert.deepEqual(hitsOf('soul'), ['bot-soul']);
  assert.equal(hitsOf('').length, 0, '空查询不返回条目（导航仍显示全量分区）');
  assert.equal(hitsOf('不存在的设置项').length, 0);

  setLocale('en-US');
  assert.deepEqual(
    filterSettingsEntries(SETTINGS_SEARCH_ENTRIES, 'password', (key) => t(key)).map((entry) => entry.id),
    ['gateway-password'],
    '英文查询同样命中',
  );
  assert.deepEqual(
    filterSettingsEntries(SETTINGS_SEARCH_ENTRIES, 'Conversation width', (key) => t(key)).map((entry) => entry.id),
    ['conversation-width'],
    '英文查询必须命中对话区宽度',
  );
  assert.deepEqual(
    filterSettingsEntries(SETTINGS_SEARCH_ENTRIES, 'Show list subtitles', (key) => t(key)).map((entry) => entry.id),
    ['show-row-subtitle'],
    '英文查询必须命中列表副标题开关',
  );
  setLocale('zh-CN');
});

test('Select 必须使用单选语义：MenuRadioGroup + MenuRadioItem，禁止手绘选中图标', () => {
  const select = fs.readFileSync(path.resolve(import.meta.dirname, '../src/components-react/primitives/Select.tsx'), 'utf8');
  assert.ok(select.includes('MenuRadioGroup'), '必须用 RadioGroup 提供 role="menuitemradio" 语义');
  assert.ok(select.includes('MenuRadioItem'), '选项必须是 RadioItem，屏幕阅读器才能读到 aria-checked');
  assert.equal(/<Check\b/.test(select), false, '选中态不得由业务手绘 Check：ItemIndicator 负责指示器');
  const menu = fs.readFileSync(path.resolve(import.meta.dirname, '../src/components-react/primitives/Menu.tsx'), 'utf8');
  // 必须断言底层真的用了 Radix RadioItem：只查 ItemIndicator 时，把 RadioItem 换成 Item 仍然全绿。
  assert.ok(menu.includes('<MenuPrimitive.RadioItem'), '底层必须是 Radix RadioItem，否则 role/aria-checked 全丢');
  assert.ok(menu.includes('MenuPrimitive.ItemIndicator'), 'RadioItem 必须自带 ItemIndicator');
});

test('检索索引与锚点双向一致：索引项都能跳到，面板锚点也都可被搜到', () => {
  const allSource = [
    readSettingsSource('SettingsModal.tsx'),
    readSettingsSource('GeneralSettingsPanel.tsx'),
    readSettingsSource('PrivacyDiagnosticsPanel.tsx'),
    readSettingsSource('AppearanceSettingsPanel.tsx'),
    readSettingsSource('GatewaySettingsPanel.tsx'),
    readSettingsSource('GatewayManageSubpage.tsx'),
    readSettingsSource('CloudSettingsPanel.tsx'),
    readSettingsSource('BotManagerView.tsx'),
    readSettingsSource('ProvidersAdminPanel.tsx'),
    readSettingsSource('ModelPicker.tsx'),
  ].join('\n');
  const entryIds = new Set(SETTINGS_SEARCH_ENTRIES.map((entry) => entry.id));

  // 正向：每个索引项都能在面板里找到字面量锚点。
  for (const entry of SETTINGS_SEARCH_ENTRIES) {
    const hasAnchor =
      allSource.includes(`anchorId="${entry.id}"`) || allSource.includes(`data-settings-anchor="${entry.id}"`);
    assert.ok(hasAnchor, `索引条目 ${entry.id} 找不到对应锚点：用户会搜到却跳不过去`);
  }

  // 反向：面板里每个字面量锚点都必须登记进索引，否则用户永远搜不到它。
  const literalAnchors = new Set(
    // 只接受字面量 id（小写字母/数字/连字符）：排除 `data-settings-anchor="${entry.id}"` 这类模板表达式。
    Array.from(allSource.matchAll(/(?:anchorId|data-settings-anchor)="([a-z0-9-]+)"/g)).map((match) => match[1]),
  );
  assert.ok(literalAnchors.size > 0, '必须能提取到锚点（防止正则失效后空循环假绿）');
  for (const anchor of literalAnchors) {
    assert.ok(entryIds.has(anchor), `锚点 ${anchor} 未登记进检索索引，用户搜不到它`);
  }
});

test('跳转调度器：每次 schedule 都登记，dispose 后全部取消且幂等', () => {
  const timers = new Map();
  const cleared = [];
  let nextId = 1;
  const scheduler = createJumpScheduler({
    setTimeout: (fn) => {
      const id = nextId++;
      timers.set(id, fn);
      return id;
    },
    clearTimeout: (id) => {
      cleared.push(id);
      timers.delete(id);
    },
  });

  scheduler.schedule(() => {}, 60);
  scheduler.schedule(() => {}, 1600);
  assert.equal(scheduler.pending(), 2, '每个 schedule 都必须登记句柄');

  scheduler.dispose();
  assert.deepEqual(cleared.sort((a, b) => a - b), [1, 2], 'dispose 必须取消全部已登记句柄');
  assert.equal(scheduler.pending(), 0);

  scheduler.dispose();
  assert.equal(cleared.length, 2, 'dispose 必须幂等：重复调用不得再次取消');
});

test('跳转调度器：已执行的回调自行出队，不会被重复取消', () => {
  const timers = new Map();
  const cleared = [];
  let nextId = 1;
  const scheduler = createJumpScheduler({
    setTimeout: (fn) => {
      const id = nextId++;
      timers.set(id, fn);
      return id;
    },
    clearTimeout: (id) => cleared.push(id),
  });

  let ran = 0;
  scheduler.schedule(() => {
    ran += 1;
  }, 10);
  const pendingFn = timers.get(1);
  assert.equal(typeof pendingFn, 'function');
  pendingFn();

  assert.equal(ran, 1);
  assert.equal(scheduler.pending(), 0, '执行后必须出队');
  scheduler.dispose();
  assert.deepEqual(cleared, [], '已执行句柄不得再被取消');
});

test('设置弹窗不得绕过调度器直接使用 window.setTimeout', () => {
  const modal = readSettingsSource('SettingsModal.tsx');
  assert.ok(modal.includes('createJumpScheduler'), '跳转定时器必须走可清理的调度器');
  assert.equal(
    /window\.setTimeout\(\(\) => scrollToAnchor/.test(modal),
    false,
    '递归重试不得绕过 schedule 封装',
  );

  /*
   * 按括号配平切出每个 useEffect 块，逐块断言。
   * 【为什么不用正则窗口】`[\s\S]{0,200}?` 会从卸载 effect 的空壳一路扫到下一个
   *   关闭 effect 的 dispose()，使"保留空壳、删掉 dispose"这种半吊子改动逃逸。
   */
  const blocks = [];
  for (let i = modal.indexOf('React.useEffect('); i >= 0; i = modal.indexOf('React.useEffect(', i + 1)) {
    let depth = 0;
    for (let j = i + 'React.useEffect'.length; j < modal.length; j += 1) {
      if (modal[j] === '(') depth += 1;
      else if (modal[j] === ')' && (depth -= 1) === 0) {
        blocks.push(modal.slice(i, j + 1));
        break;
      }
    }
  }
  assert.ok(blocks.length >= 2, '必须能切出 effect 块（防止解析失效后空循环假绿）');

  const unmountEffect = blocks.find((block) => /\(\) => \(\) => \{/.test(block));
  assert.ok(unmountEffect, '必须存在卸载清理 effect');
  assert.ok(unmountEffect.includes('jumpSchedulerRef.current?.dispose()'), '卸载 effect 必须调用 dispose');

  const closeEffect = blocks.find((block) => /if \(!snapshot\.isOpen\)/.test(block) && block.includes('jumpSchedulerRef'));
  assert.ok(closeEffect, '必须存在关闭清理 effect');
  assert.ok(closeEffect.includes('jumpSchedulerRef.current?.dispose()'), '关闭 effect 必须调用 dispose');
});

test('连点两次检索结果只保留最后一次跳转', () => {
  const modal = readSettingsSource('SettingsModal.tsx');
  assert.ok(
    /const scheduler = jumpSchedulerRef\.current;[\s\S]{0,120}?scheduler\.dispose\(\);/.test(modal),
    'jumpToEntry 必须先 dispose 上一轮，否则两次 scrollIntoView 会互相竞争',
  );
});

test('模型下拉占位互斥：空目录与未绑定叠加时只保留一个占位', () => {
  const labels = { offline: 'OFFLINE', unbound: 'UNBOUND', catalogUnavailable: 'NO_CATALOG' };

  const emptyAll = buildModelSelectGroups({ groups: [], currentModel: '', currentModelOffline: false, labels });
  assert.equal(emptyAll.length, 1, '空目录 + 未绑定只能产生一个分组，否则出现重复 key 与重复占位');
  assert.equal(emptyAll[0].options.length, 1);
  assert.equal(emptyAll[0].options[0].label, 'NO_CATALOG', '目录不可用优先于未绑定');
  assert.equal(emptyAll[0].options[0].disabled, true);

  const offline = buildModelSelectGroups({
    groups: [{ name: 'Anthropic', models: [{ id: 'claude-sonnet-5', name: 'Claude Sonnet 5' }] }],
    currentModel: 'legacy/retired',
    currentModelOffline: true,
    labels,
  });
  assert.equal(offline.length, 2, '离线占位 + 一个真实分组');
  assert.equal(offline[0].options[0].value, 'legacy/retired');
  assert.equal(offline[0].options[0].disabled, true);
  assert.equal(offline[1].options[0].value, 'claude-sonnet-5');

  // 目录正常但未绑定模型（新建 BOT 的默认态）：只能出 UNBOUND 占位，不得出 catalogUnavailable。
  const unbound = buildModelSelectGroups({
    groups: [{ name: 'Anthropic', models: [{ id: 'claude-sonnet-5', name: 'Claude Sonnet 5' }] }],
    currentModel: '',
    currentModelOffline: false,
    labels,
  });
  assert.equal(unbound.length, 2);
  assert.equal(unbound[0].options[0].label, 'UNBOUND');
  assert.equal(unbound[0].options[0].disabled, true);
  assert.equal(unbound[1].options[0].value, 'claude-sonnet-5');
});

test('提供商页简化：已去除顶部按 BOT 下拉框与搜索提供商输入框', () => {
  setLocale('zh-CN');
  const html = render({
    section: 'providers',
    providerViews: { status: 'ready', data: [] },
    bots: [
      { profile: 'arch', displayName: '架构老王' },
      { profile: 'ops', displayName: '运维老李' },
    ],
    scopedProfile: 'arch',
  });
  assert.equal(html.includes(`aria-label="${t('settings.viewByBot')}"`), false, '顶部不得再显示 BOT 作用域下拉框');
  assert.equal(html.includes(`aria-label="${t('settings.providersSearch')}"`), false, '顶部不得再显示搜索提供商框');
  assert.ok(html.includes(t('settings.providerAdd')), '添加提供商按钮必须保留');
});

test('扁平排版：设置页静态区块零底色（完整守卫见 settings-flat-layout.test.mjs）', () => {
  const modal = readSettingsSource('SettingsModal.tsx') + readSettingsSource('AppearanceSettingsPanel.tsx');
  assert.ok(
    modal.includes("active ? 'bg-card-active text-foreground' : 'hover:bg-card-hover'"),
    '主题卡与活动卡：未选中零底色，仅悬停出 --card-hover、选中出 --card-active',
  );
  assert.equal(modal.includes('shadow-card'), false, '主题卡不得再带投影');
  assert.equal(modal.includes('specular-top'), false, '主题卡不得再带受光线');
  assert.ok(modal.includes('xl:grid-cols-3'), '三列必须用 xl 断点，避免 1024~1280 视口下每列被压到 204px');
  assert.ok(
    modal.includes("classList.add('outline-2', 'outline-primary', 'outline-offset-2')"),
    '跳转高亮必须用 outline：ring 走 box-shadow，会与悬停/选中底色抢合成层',
  );
  assert.equal(/classList\.add\('ring-2'/.test(modal), false, '禁止用 ring 做高亮（阴影会闪失一次）');
  assert.equal(
    /node\.classList\.add\('ring-2', 'ring-primary', 'rounded-card'\)/.test(modal),
    false,
    '跳转高亮不得改圆角（会触发一次重排）',
  );
  // 派生表面工具本身保留（浮层/弹窗仍在用），其 cn 合并语义也必须保持。
  assert.equal(cn('bg-primary-subtle', 'surface-raised'), 'surface-raised', '后写的派生表面必须胜出');
  assert.equal(cn('surface-raised', 'bg-primary-subtle'), 'bg-primary-subtle', '反向书写时后者同样胜出');
});

test('术语基准：设置中心统一 BOT / Bot，技能与 MCP 服务器不再中英混用', () => {
  setLocale('zh-CN');
  // 硬编码期望值：与组件同时调 t() 会形成循环自证，字典丢 key 时两边一起退化。
  assert.equal(t('settings.presenceTitle'), 'BOT 状态');
  assert.equal(t('settings.providerScopeAll'), '所有 BOT 都在用');
  assert.equal(t('settings.providerBindingHint'), '点击 BOT 头像即可开启或关闭该提供商');
  assert.equal(t('settings.gatewayProfile'), '默认配置');
  assert.equal(t('settings.sectionProvidersDesc'), '提供商、密钥与可用模型');
  assert.equal(t('bot.skillsTitle'), '技能');
  assert.equal(t('bot.segment.skills'), '技能');
  assert.equal(t('bot.mcpTitle'), 'MCP 服务器');
  assert.equal(t('bot.segment.mcp_servers'), 'MCP 服务器');
  assert.equal(t('rail.pinnedBots'), 'BOT');

  setLocale('en-US');
  assert.equal(t('settings.presenceTitle'), 'BOT status');
  assert.equal(t('settings.providerScopeAll'), 'Used by every BOT');
  assert.equal(t('settings.providerBindingHint'), 'Click a BOT avatar to enable or turn off this provider');
  assert.equal(t('bot.skillsTitle'), 'Skills');
  assert.equal(t('bot.mcpTitle'), 'MCP servers');
  assert.equal(t('rail.pinnedBots'), 'Bots');
  setLocale('zh-CN');
});

test('设置中心组件不得硬编码实体称谓（必须全部走 t()）', () => {
  for (const file of [
    'SettingsModal.tsx',
    'BotManagerView.tsx',
    'AddProviderDialog.tsx',
    'SwitchDefaultProviderDialog.tsx',
    'ProvidersAdminPanel.tsx',
    'ModelPicker.tsx',
    'BotCapabilityList.tsx',
    'McpAddDialog.tsx',
    'McpRemoveConfirmDialog.tsx',
    'SkillDetailDialog.tsx',
    'SkillInstallDialog.tsx',
  ]) {
    const source = readSettingsSource(file);
    // 只看 JSX 文本节点：>Agent< / >智能体< / >Bot< 这类直出文案。
    assert.equal(/>\s*(Agent|智能体|Bot)\s*</.test(source), false, `${file} 不得硬编码实体称谓，必须走 t()`);
  }
});

test('全局 Esc 不得越过弹窗层：已消费的 Esc 必须早退，关闭设置页走脏稿出口', () => {
  const globalKeybinds = fs.readFileSync(
    path.resolve(import.meta.dirname, '../../desktop/src/renderer/dropdownKeybindController.ts'),
    'utf8',
  );
  assert.ok(
    globalKeybinds.includes('if (e.defaultPrevented) return;'),
    'Radix 已在 capture 阶段消费的 Esc 必须早退，否则一次 Esc 会同时关掉二级弹窗与整个设置页',
  );
  assert.equal(
    /state\.isSettingsOpen\s*=\s*false/.test(globalKeybinds),
    false,
    '全局快捷键不得直接关闭设置页，必须经过 requestSettingsExit 的脏稿拦截',
  );
  assert.ok(globalKeybinds.includes('deps.requestSettingsExit()'), 'Ctrl/Cmd+, 与全局 Esc 的关闭方向都必须走唯一出口');
});

test('配置内容必须自适应填满可用宽度：禁止限宽居中留白', () => {
  const modal = readSettingsSource('SettingsModal.tsx');
  assert.equal(/max-w-3xl|max-w-4xl|max-w-5xl/.test(modal), false, '内容区不得限宽：宽屏下必须填满可用宽度');
  assert.equal(/mx-auto/.test(modal), false, '不得用 mx-auto 居中留白');

  const bot = readSettingsSource('BotManagerView.tsx');
  assert.equal(/max-w-4xl|mx-auto/.test(bot), false, 'BOT 面板同样必须自适应，不能单独限宽');

  // 正向：内容容器仍是 flex-1 + 可滚动，收窄窗口时跟随父级收缩，agents 全高布局保留 flex-1 min-h-0。
  assert.ok(modal.includes("'flex-1 overflow-y-auto px-6 py-4 scrollbar-thin'"), '内容区必须保留 flex-1 自适应、滚动与超细滚动条');
  assert.ok(modal.includes("'flex-1 min-h-0 px-6'"), 'BOT 工作台须占满弹窗剩余高度');
});

test('二级弹窗高度收敛为语义档位：不得用任意值类或内联 maxHeight 规避审计', () => {
  for (const file of [
    'ModelPicker.tsx',
    'AddProviderDialog.tsx',
    'SwitchDefaultProviderDialog.tsx',
    'ProvidersAdminPanel.tsx',
    'McpAddDialog.tsx',
    'McpRemoveConfirmDialog.tsx',
    'SkillDetailDialog.tsx',
    'SkillInstallDialog.tsx',
  ]) {
    const source = readSettingsSource(file);
    assert.equal(source.includes('max-h-['), false, `${file} 不得使用任意值 max-h-[...]`);
    assert.equal(/maxHeight:\s*'min\(/.test(source), false, `${file} 不得用内联 maxHeight 规避任意值审计`);
  }
  assert.ok(readSettingsSource('ModelPicker.tsx').includes('max-h-modal-lg'), '模型弹窗必须使用 max-h-modal-lg 语义档位');
  assert.ok(readSettingsSource('AddProviderDialog.tsx').includes('max-h-modal-md'), '提供商弹窗必须使用 max-h-modal-md 语义档位');
  assert.ok(readSettingsSource('SwitchDefaultProviderDialog.tsx').includes('max-h-modal-lg'), '切换默认弹窗必须使用 max-h-modal-lg 语义档位');
  assert.ok(readSettingsSource('McpAddDialog.tsx').includes('max-h-modal-md'), 'MCP 新增弹窗必须使用 max-h-modal-md 语义档位');
  assert.ok(readSettingsSource('McpRemoveConfirmDialog.tsx').includes('max-h-modal-sm'), 'MCP 移除确认弹窗必须使用 max-h-modal-sm 语义档位');
  assert.ok(readSettingsSource('SkillDetailDialog.tsx').includes('max-h-modal-md'), '技能详情弹窗必须使用 max-h-modal-md 语义档位');
  assert.ok(readSettingsSource('SkillInstallDialog.tsx').includes('max-h-modal-md'), '技能安装弹窗必须使用 max-h-modal-md 语义档位');

  const css = fs.readFileSync(path.resolve(import.meta.dirname, '../src/tailwind-entry.css'), 'utf8');
  assert.ok(css.includes('@utility max-h-modal-sm'), '语义档位必须在 Token 入口登记（禁止散落在业务里）');
  assert.ok(css.includes('@utility max-h-modal-md'), '语义档位必须在 Token 入口登记（禁止散落在业务里）');
  assert.ok(css.includes('@utility max-h-modal-lg'), '语义档位必须在 Token 入口登记（禁止散落在业务里）');
  assert.ok(css.includes('@utility max-h-picker-menu'), '下拉列表加高档位必须在 Token 入口登记');
  assert.ok(css.includes('@utility max-h-picker-list'), '弹窗模型列表加高档位必须在 Token 入口登记');
  assert.ok(css.includes('@utility w-menu-trigger'), '下拉等宽档位必须在 Token 入口登记');
  // 值也必须守护：只断言类名存在时，把档位改成 100vh 仍然全绿。
  assert.ok(css.includes('max-height: min(560px, calc(100vh - 96px));'), 'max-h-modal-sm 必须相对视口有界并留出安全边距');
  assert.ok(css.includes('max-height: min(680px, calc(100vh - 96px));'), 'max-h-modal-md 必须相对视口有界并留出安全边距');
  assert.ok(css.includes('max-height: min(760px, calc(100vh - 64px));'), 'max-h-modal-lg 必须相对视口有界并留出安全边距');

  // 新档位必须同时在 tw-merge 登记，否则 `max-h-64 max-h-modal-sm` 会退化为 CSS 顺序决定。
  assert.equal(cn('max-h-64', 'max-h-modal-sm'), 'max-h-modal-sm', '语义档位必须能在 cn() 中覆盖原生 max-h');
  assert.equal(cn('max-h-modal-sm', 'max-h-modal-md'), 'max-h-modal-md', '两个语义档位之间也必须可覆盖');
  assert.equal(cn('max-h-modal-md', 'max-h-modal-lg'), 'max-h-modal-lg', 'max-h-modal-lg 必须能在 cn() 中互相覆盖');
  assert.equal(cn('w-80', 'w-menu-trigger'), 'w-menu-trigger', 'w-menu-trigger 必须能在 cn() 中覆盖固定宽度');

  // 浮层菜单层级同样收敛为语义档位，禁止业务回到 z-[1200] 任意值。
  assert.ok(css.includes('@utility z-menu'), '浮层菜单层级必须在 Token 入口登记');
  assert.ok(css.includes('z-index: 1200;'), 'z-menu 取值必须高于设置弹窗宿主（z-50）');
  assert.equal(cn('z-50', 'z-menu'), 'z-menu', 'z-menu 必须能覆盖原生 z-50');
});

test('扩展新增、移除确认与技能市场共用弹窗及 BOT 能力运维：SSR 分支与复用守卫', () => {
  setLocale('zh-CN');
  assert.equal(
    renderToStaticMarkup(
      React.createElement(McpAddDialog, {
        open: false,
        targetProfile: 'arch',
        targetLabel: '架构老王',
        installedNames: new Set(),
        onClose: () => {},
        onNotify: () => {},
      }),
    ),
    '',
  );
  const mcpHtml = renderToStaticMarkup(
    React.createElement(McpAddDialog, {
      open: true,
      targetProfile: 'arch',
      targetLabel: '架构老王',
      installedNames: new Set(['github-mcp']),
      onClose: () => {},
      onNotify: () => {},
    }),
  );
  assert.ok(mcpHtml.includes('data-mcp-add-dialog="true"'));
  assert.ok(mcpHtml.includes(t('bot.mcpAddTitle')));
  assert.ok(mcpHtml.includes(t('bot.mcpAddPresetTab')));
  assert.ok(mcpHtml.includes(t('bot.mcpAddCustomTab')));
  assert.ok(mcpHtml.includes('max-h-modal-md'));

  assert.equal(
    renderToStaticMarkup(
      React.createElement(SkillInstallDialog, {
        open: false,
        targetProfile: 'arch',
        installedNames: new Set(),
        onClose: () => {},
        onNotify: () => {},
      }),
    ),
    '',
  );
  const skillHtml = renderToStaticMarkup(
    React.createElement(SkillInstallDialog, {
      open: true,
      targetProfile: 'arch',
      installedNames: new Set(['github']),
      onClose: () => {},
      onNotify: () => {},
    }),
  );
  assert.ok(skillHtml.includes('data-skill-install-dialog="true"'));
  assert.ok(skillHtml.includes(t('bot.skillHubTitle')));
  assert.ok(skillHtml.includes(t('bot.skillHubSearchAction')));
  assert.ok(skillHtml.includes('max-h-modal-md'));

  assert.equal(
    renderToStaticMarkup(
      React.createElement(McpRemoveConfirmDialog, {
        serverName: null,
        busy: false,
        onCancel: () => {},
        onConfirm: () => {},
      }),
    ),
    '',
  );
  const rmOpenHtml = renderToStaticMarkup(
    React.createElement(McpRemoveConfirmDialog, {
      serverName: 'github-mcp',
      busy: false,
      onCancel: () => {},
      onConfirm: () => {},
    }),
  );
  assert.ok(rmOpenHtml.includes('data-mcp-remove-dialog="true"'));
  assert.ok(rmOpenHtml.includes(t('bot.mcpRemoveConfirmTitle')));
  assert.ok(rmOpenHtml.includes('github-mcp'));
  assert.ok(rmOpenHtml.includes(t('bot.mcpRemoveBtn')));
  const rmBusyHtml = renderToStaticMarkup(
    React.createElement(McpRemoveConfirmDialog, {
      serverName: 'github-mcp',
      busy: true,
      onCancel: () => {},
      onConfirm: () => {},
    }),
  );
  assert.ok(rmBusyHtml.includes(t('bot.mcpRemoving')));

  // 审查守卫：共享弹窗、100% 头像防裁切、焦点环、64KB 进度轨道色阶、扩展页作用域对齐及异步 try/catch/finally 锁保护
  const carouselSrc = readSettingsSource('BotHeroCarousel.tsx');
  const managerSrc = readSettingsSource('BotManagerView.tsx');
  const modalSrc = readSettingsSource('SettingsModal.tsx');
  const addDlgSrc = readSettingsSource('McpAddDialog.tsx');
  const skillDlgSrc = readSettingsSource('SkillInstallDialog.tsx');
  assert.ok(carouselSrc.includes("AVATAR_SIZE = '100%'"), '微轨头像尺寸须用 100% 自适应防 13px 字号下裁切');
  assert.ok(carouselSrc.includes('focus-visible:ring-2 focus-visible:ring-ring'), '微轨头像按钮须保留键盘焦点环');
  assert.ok(managerSrc.includes("IDENTITY_AVATAR_SIZE = '100%'"), '身份头头像须用 100% 自适应防裁切');
  assert.ok(managerSrc.includes('h-1 w-16 overflow-hidden rounded-full bg-popover') && !managerSrc.includes('h-1 w-16 overflow-hidden rounded-full bg-secondary'), 'SOUL 进度轨道必须使用在 surface-raised 底栏下 5 皮肤全分层的 bg-popover');
  assert.equal(managerSrc.includes('mcpRemoveConfirmTitle'), false, 'BotManagerView 必须复用 McpRemoveConfirmDialog，禁止内联拷贝确认弹窗');
  assert.equal(modalSrc.includes('mcpRemoveConfirmTitle'), false, 'SettingsModal 必须复用 McpRemoveConfirmDialog，禁止内联拷贝确认弹窗');
  assert.ok(managerSrc.includes('probeEpochRef'), 'BotManagerView MCP 探活须带纪元令牌防止切换 BOT 后慢响应串台');
  assert.ok(managerSrc.includes('testingMcpId === id'), 'BotManagerView 在 MCP 探活期间须锁定同行删除按钮');
  assert.ok(/try\s*\{[\s\S]*finally\s*\{\s*setSubmitting\(false\)/.test(addDlgSrc), 'McpAddDialog 提交锁必须置于 finally 防止 reject 卡死弹窗');
  assert.ok(/try\s*\{[\s\S]*finally\s*\{\s*setInstallingId\(null\)/.test(skillDlgSrc), 'SkillInstallDialog 安装锁必须置于 finally 防止 reject 卡死弹窗');
  assert.ok(skillDlgSrc.includes('flex shrink-0 flex-col overflow-hidden'), 'SkillInstallDialog 列表 Surface 须声明 shrink-0 防止 flex 压缩裁切');
  assert.ok(addDlgSrc.includes('flex shrink-0 flex-col overflow-hidden'), 'McpAddDialog 目录 Surface 须声明 shrink-0 防止 flex 压缩裁切');
});

test('Switch 单色高对比样式、模型/厂商双图标选择器、技能简介与 SkillDetailDialog 全方位回归', () => {
  setLocale('zh-CN');

  // 1. Switch 不得使用高饱和刺眼蓝（bg-primary），必须使用高对比中性单色语义
  const switchSrc = fs.readFileSync(
    path.resolve(import.meta.dirname, '../src/components-react/primitives/Switch.tsx'),
    'utf8',
  );
  assert.equal(switchSrc.includes('bg-primary'), false, 'Switch 开启态不得使用 bg-primary（ayu-light/warm-paper 会变刺眼蓝）');
  assert.ok(switchSrc.includes('data-[state=checked]:bg-foreground'), 'Switch 开启态轨底色应使用 --foreground');
  assert.ok(switchSrc.includes('data-[state=checked]:bg-background'), 'Switch 开启态滑块应使用 --background');
  const switchHtml = renderToStaticMarkup(React.createElement(Switch, { checked: true, 'aria-label': 'toggle' }));
  assert.ok(switchHtml.includes('data-state="checked"'));

  // 2. ProviderVendorIcon & GroupedModelSelect 触发器同时渲染模型图标 + 厂商图标
  const anthropicIcon = renderToStaticMarkup(
    React.createElement(ProviderVendorIcon, { providerSlug: 'anthropic', providerName: 'Anthropic' }),
  );
  assert.ok(anthropicIcon.includes('icons/lobe/anthropic.svg'), '已知厂商必须渲染官方 lobe 品牌 SVG');
  const proxyIcon = renderToStaticMarkup(
    React.createElement(ProviderVendorIcon, { providerSlug: 'cpa', providerName: 'CPA 代理' }),
  );
  assert.ok(proxyIcon.includes('vendor-icon--badge') && proxyIcon.includes('>C<'), '代理/转发厂商回落简洁首字母徽章');

  const triggerHtml = renderToStaticMarkup(
    React.createElement(GroupedModelSelect, {
      id: 'bot-model',
      value: 'deepseek-v4.1-flash',
      provider: 'openrouter',
      groups: [
        { id: 'openrouter', name: 'OpenRouter', models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' }] },
      ],
      ariaLabel: '主推理模型',
      labels: {
        unbound: '未绑定模型',
        offline: '离线',
        catalogUnavailable: '不可用',
        searchPlaceholder: '搜索',
        emptySearch: '无结果',
      },
      onChange: () => {},
    }),
  );
  assert.ok(triggerHtml.includes('icons/lobe/deepseek'), '触发器必须渲染模型厂商图标');
  assert.ok(triggerHtml.includes('DeepSeek V4.1 Flash'), '触发器必须完整展示可读模型名');
  assert.equal(triggerHtml.includes('data-model-trigger-vendor'), false, '触发器不再用提供方胶囊挤压模型全名');

  const unboundHtml = renderToStaticMarkup(
    React.createElement(GroupedModelSelect, {
      id: 'bot-model',
      value: '',
      groups: [{ id: 'openai', name: 'OpenAI', models: [{ id: 'gpt-5.6', name: 'GPT-5.6' }] }],
      ariaLabel: '主推理模型',
      labels: {
        unbound: '未绑定模型',
        offline: '离线',
        catalogUnavailable: '不可用',
        searchPlaceholder: '搜索',
        emptySearch: '无结果',
      },
      onChange: () => {},
    }),
  );
  assert.ok(unboundHtml.includes('未绑定模型') && unboundHtml.includes('data-model-trigger-vendor') === false);

  // 3. BOT 技能分页展示简介与独立详情按钮（严禁嵌套进 label），扩展页支持点击技能打开详情弹窗
  const botHtml = render({
    section: 'agents',
    actionsOverride: { onInspectSkill: async () => ({ ok: true, data: { name: 'github', tags: [], markdown: '# Hi', isPreview: false } }) },
    botManagement: botManagement({
      requestedTab: { tab: 'basic', seq: 1 },
      status: { status: 'idle', activeBotId: 'arch' },
      activeBotId: 'arch',
      roster: [{ id: 'arch', displayName: '架构老王', model: 'deepseek-v4.1-flash', isDefault: false, hasDraft: false }],
      activeDetail: botDetail({
        id: 'arch',
        displayName: '架构老王',
        skills: {
          authoritative: true,
          rows: [{ id: 'github', label: 'github', enabled: true, description: '仓库 PR 与 Issue 协同助手' }],
        },
      }),
    }),
  });
  assert.ok(botHtml.includes('仓库 PR 与 Issue 协同助手'), '技能列表必须展示每项技能简介');
  assert.ok(botHtml.includes('data-bot-capability-inspect="github"'), '提供 onInspectSkill 时技能行须生成详情按钮');
  assert.ok(
    botHtml.includes('flex min-h-7 min-w-0 flex-1 cursor-pointer flex-col justify-center'),
    '能力详情按钮在无简介时仍须维持 ≥28px 触控热区并垂直居中',
  );
  const nestedButtonInLabel = Array.from(botHtml.matchAll(/<label\b[^>]*>([\s\S]*?)<\/label>/g)).some((m) =>
    m[1].includes('<button'),
  );
  assert.equal(nestedButtonInLabel, false, '禁止把详情 button 嵌套进 Switch 的 label 内部');

  const pickerSrc = readSettingsSource('ModelPicker.tsx');
  assert.ok(pickerSrc.includes('data-model-group') && pickerSrc.includes('flex min-h-7 w-full items-center'), '模型分组标题按钮须维持 ≥28px 热区对齐 InputDock');
  assert.ok(pickerSrc.includes('event.isComposing || event.keyCode === 229'), '模型搜索浮层 Esc 处理须尊重 IME 组词状态');

  // 4. SkillDetailDialog 关闭态与打开态 SSR 及双视图源码契约守护
  assert.equal(
    renderToStaticMarkup(
      React.createElement(SkillDetailDialog, {
        skillName: null,
        targetProfile: 'arch',
        onClose: () => {},
      }),
    ),
    '',
  );
  const skillDetailHtml = renderToStaticMarkup(
    React.createElement(SkillDetailDialog, {
      skillName: 'codebase-inspection',
      targetProfile: 'arch',
      fallbackDescription: '快速追踪源码调用链',
      uses: 18,
      date: '2026-11-24',
      relatedSkills: [{ id: 'skill:git-ops', label: 'git-ops', uses: 9 }],
      onSelectRelatedSkill: () => {},
      onClose: () => {},
      onCopy: async () => true,
    }),
  );
  assert.ok(skillDetailHtml.includes('data-skill-detail-dialog="true"'));
  assert.ok(skillDetailHtml.includes('w-modal-xl') && skillDetailHtml.includes('max-h-modal-xl'), 'SkillDetailDialog 必须放大为 xl 规格窗体');
  assert.ok(skillDetailHtml.includes('data-skill-detail-scroll="true"'));
  assert.ok(skillDetailHtml.includes('快速追踪源码调用链'));
  assert.ok(skillDetailHtml.includes('git-ops') && skillDetailHtml.includes('18'));
  assert.ok(skillDetailHtml.includes(t('bot.skillViewRendered')));
  assert.ok(skillDetailHtml.includes(t('bot.skillViewRaw')));
  assert.ok(skillDetailHtml.includes(t('bot.skillCopyMarkdown')));

  const detailDlgSrc = readSettingsSource('SkillDetailDialog.tsx');
  const markdownViewSrc = fs.readFileSync(
    path.resolve(import.meta.dirname, '../src/components-react/patterns/SkillMarkdownView.tsx'),
    'utf8',
  );
  assert.ok(detailDlgSrc.includes('seqRef'), 'SkillDetailDialog 必须持请求序号防止切换技能串台');
  assert.ok(detailDlgSrc.includes('<SkillMarkdownView'), 'SkillDetailDialog 必须消费共享的 SkillMarkdownView');
  assert.ok(markdownViewSrc.includes('<MarkdownBlock'), '优雅预览必须复用全站唯一的 MarkdownBlock');
  assert.ok(markdownViewSrc.includes('splitSkillMarkdownFrontmatter'), '优雅预览须拆分 YAML frontmatter 防止分割线误渲染');
  assert.equal(markdownViewSrc.includes('content={parsed.body || markdown}'), false, '仅有 frontmatter 时不得回落到原始带分割线全文');
});

test('Phase 2 桌面端纯哑光去框化与全局 4px 栅格锁定守卫', () => {
  const tailwindCss = fs.readFileSync(path.resolve(import.meta.dirname, '../src/tailwind-entry.css'), 'utf8');
  assert.ok(
    /@theme\s*\{\s*--spacing:\s*4px;\s*\}/.test(tailwindCss),
    'tailwind-entry.css 必须在 @theme 中全局锁定 --spacing: 4px，消除 Desktop 1rem=13px 缩水',
  );
  assert.ok(
    /@utility agent-grid\s*\{[\s\S]*--spacing:\s*4px;[\s\S]*80px/.test(tailwindCss),
    'agent-grid 局部 --spacing: 4px 与 80px 轨道守卫必须继续保持',
  );

  const settingRowSrc = readSettingsSource('SettingRow.tsx');
  assert.equal(
    settingRowSrc.includes('surface-raised'),
    false,
    'SettingInset 必须零底色：托盘底色会把分区重新变回色块',
  );
  assert.ok(
    settingRowSrc.includes('className="flex items-start justify-between gap-6 py-3"'),
    'SettingRow 不得再用行分隔线切割分组（扁平排版靠 py-3 留白）',
  );
  assert.ok(
    settingRowSrc.includes("cn('flex flex-col gap-4', className)"),
    'SettingSection 用 16px 间距承接上方 24px 分区留白',
  );
  const headingSrc = readSettingsSource('SettingsSectionHeading.tsx');
  assert.ok(
    headingSrc.includes('text-section font-semibold'),
    '分区标题必须是 14px/600：与 13px 行标签靠字重拉开层级，16px 会压过正文',
  );

  const segmentedSrc = fs.readFileSync(
    path.resolve(import.meta.dirname, '../src/components-react/patterns/SegmentedControl.tsx'),
    'utf8',
  );
  assert.equal(
    segmentedSrc.includes('border-border-strong'),
    false,
    'SegmentedControl 选中态不得保留内层 border-border-strong 盒中盒描边',
  );

  for (const dialogFile of [
    'AddProviderDialog.tsx',
    'SwitchDefaultProviderDialog.tsx',
    'ModelPicker.tsx',
    'SkillDetailDialog.tsx',
    'SkillInstallDialog.tsx',
    'McpAddDialog.tsx',
    'McpRemoveConfirmDialog.tsx',
  ]) {
    const src = readSettingsSource(dialogFile);
    assert.equal(
      /DialogTitle[\s\S]{0,400}border-b border-border-subtle|border-b border-border-subtle[\s\S]{0,160}DialogTitle/.test(src),
      false,
      `${dialogFile} 顶栏不得保留硬切割 border-b 盒中盒线`,
    );
  }

  const settingsModalSrc = readSettingsSource('SettingsModal.tsx');
  assert.ok(
    /isConfirmModalOutsideEvent[\s\S]{0,400}closest\('#flux-confirm-modal-overlay'\)/.test(settingsModalSrc),
    'SettingsModal 必须定义 isConfirmModalOutsideEvent 并检查 detached target closest(#flux-confirm-modal-overlay)',
  );
  assert.ok(
    settingsModalSrc.includes("document.addEventListener('focusin', yieldFocusToConfirmModal, true)")
      && settingsModalSrc.includes("document.addEventListener('focusout', yieldFocusToConfirmModal, true)")
      && settingsModalSrc.includes('event.stopImmediatePropagation()'),
    'SettingsModal 必须在捕获阶段阻断 ConfirmModal 的 focusin/focusout，防止 FocusScope 抢焦',
  );
  for (const guardProp of ['onEscapeKeyDown', 'onPointerDownOutside', 'onFocusOutside', 'onInteractOutside']) {
    assert.ok(
      new RegExp(`${guardProp}=[\\s\\S]{0,400}(?:flux-confirm-modal-overlay|isConfirmModalOutsideEvent)`).test(settingsModalSrc),
      `SettingsModal ${guardProp} 必须在顶层 ConfirmModal 打开时让位阻止关闭/抢焦`,
    );
  }

  const divTooltipHtml = renderToStaticMarkup(
    React.createElement(Tooltip, { content: '设为默认', children: React.createElement('div', null, 'inner') }),
  );
  assert.ok(divTooltipHtml.includes('data-tooltip="设为默认"'));
  assert.equal(divTooltipHtml.includes('aria-label='), false, 'Tooltip 不得在通用无角色 div 上注入 aria-label');

  const inputTooltipHtml = renderToStaticMarkup(
    React.createElement(Tooltip, {
      content: '保存后不可修改',
      children: React.createElement('input', { id: 'provider-endpoint-id', readOnly: true }),
    }),
  );
  assert.ok(inputTooltipHtml.includes('data-tooltip="保存后不可修改"'));
  assert.equal(inputTooltipHtml.includes('aria-label='), false, 'Tooltip 不得在带 label/id 的 input 上注入 aria-label 覆盖关联名称');

  const btnTooltipHtml = renderToStaticMarkup(
    React.createElement(Tooltip, {
      content: '关闭设置',
      children: React.createElement('button', { type: 'button' }, 'x'),
    }),
  );
  assert.ok(btnTooltipHtml.includes('data-tooltip="关闭设置"') && btnTooltipHtml.includes('aria-label="关闭设置"'));
});

test('工作台与左轨展示归通用页，网关项目独立分组且互不串台', () => {
  setLocale('zh-CN');
  const generalHtml = render({
    section: 'general',
    orgPrefs: { showDoneSection: true, autoReopenOnSend: false },
  });
  assert.ok(generalHtml.includes('data-settings-anchor="show-done-section"'));
  assert.ok(generalHtml.includes('data-settings-anchor="auto-reopen-on-send"'));
  assert.ok(generalHtml.includes('工作台与左轨展示'));
  assert.equal(generalHtml.includes('data-settings-anchor="projects-list"'), false);

  const projectsHtml = render({
    section: 'projects',
    projects: {
      status: 'ready',
      data: [
        { id: 'prj-active', name: 'ActiveRepo', path: '/work/active', archived: false, additionalFolders: ['/work/extra'] },
        { id: 'prj-arch', name: 'ArchivedRepo', path: '/work/arch', archived: true },
      ],
    },
  });
  assert.ok(projectsHtml.includes('data-settings-anchor="projects-list"'));
  assert.ok(projectsHtml.includes('ActiveRepo'));
  assert.match(
    projectsHtml,
    /data-testid="settings-project-name"[^>]*>ActiveRepo<\/span>/,
    'project name element must expose dedicated testid separate from linked-folders badge and path',
  );
  assert.equal(projectsHtml.includes('ArchivedRepo'), false, '项目列表应隐藏已归档项目');
  assert.equal(projectsHtml.includes('data-settings-anchor="show-done-section"'), false, '工作台与左轨展示开关严禁放进项目设置');
  assert.equal(projectsHtml.includes('data-settings-anchor="auto-reopen-on-send"'), false);

  const anchorKeys = new Set(SETTINGS_SEARCH_ENTRIES.map((e) => e.id));
  assert.equal(anchorKeys.has('show-done-section'), true);
  assert.equal(anchorKeys.has('auto-reopen-on-send'), true);
  assert.equal(anchorKeys.has('projects-list'), true);
});

test('桌面端 Bot 认知星图页签、跨 Bot 阻断、starMapViewport 数学与 constellation.css Token 守卫', async () => {
  setLocale('zh-CN');
  const graphForArch = {
    profile: 'arch',
    source: 'rest-graph',
    nodes: [
      {
        id: 'skill:deploy-flow',
        kind: 'skill',
        label: 'deploy-flow',
        fullLabel: 'deploy-flow pipeline',
        preview: 'Deploy pipeline',
        category: 'ops',
        date: '2026-11-24',
        uses: 14,
        meta: 'ops · x14',
        bucketIndex: 0,
        skillName: 'deploy-flow',
      },
      {
        id: 'skill:docker-ops',
        kind: 'skill',
        label: 'docker-ops',
        fullLabel: 'docker-ops workflow',
        preview: 'Container tools',
        category: 'ops',
        date: '2026-11-24',
        uses: 6,
        meta: 'ops · x6',
        bucketIndex: 0,
        skillName: 'docker-ops',
      },
      {
        id: 'memory:arch:1',
        kind: 'memory',
        label: '灰度发布准则',
        fullLabel: '灰度发布必须先走 deploy-flow',
        preview: '灰度发布必须先走 deploy-flow',
        category: 'ops',
        date: '2026-11-24',
        uses: 2,
        meta: 'ops · x2',
        bucketIndex: 0,
      },
    ],
    edges: [
      { source: 'skill:deploy-flow', target: 'skill:docker-ops', kind: 'skill-link' },
      { source: 'memory:arch:1', target: 'skill:deploy-flow', kind: 'mention' },
    ],
    summary: ['2 skills · 1 memories'],
    totalSkills: 2,
    totalMemories: 1,
    totalSkillLinks: 1,
    axisStart: 'Nov 1',
    axisEnd: 'Nov 24',
  };

  const constellationSnap = snapshot({
    section: 'agents',
    botManagement: botManagement({
      status: { status: 'idle', activeBotId: 'arch' },
      activeBotId: 'arch',
      roster: [{ id: 'arch', displayName: '架构老王', model: '', isDefault: false, hasDraft: false }],
      activeDetail: botDetail({ id: 'arch', displayName: '架构老王', isDefault: false }),
      requestedTab: { tab: 'constellation', seq: 1 },
    }),
    learningState: { status: 'ready', profile: 'arch', graph: graphForArch },
    learningDetail: { status: 'idle' },
  });

  const desktopConstHtml = renderToStaticMarkup(
    React.createElement(BotManagerView, {
      snapshot: constellationSnap,
      actions: {
        ...noopActions,
        onLoadLearningGraph: () => {},
        onLoadLearningDetail: () => {},
        onNotify: () => {},
        onCopy: async () => true,
      },
    }),
  );

  assert.ok(desktopConstHtml.includes('data-bot-tab="constellation"'), '桌面端 BOT 页签栏必须包含记忆页签');
  assert.ok(desktopConstHtml.includes('>记忆<'), '桌面端 BOT 页签与面板标题必须统一展示「记忆」而非「认知星图」');
  assert.equal(desktopConstHtml.includes('认知星图'), false, '桌面端 BOT 面板文案不得再显示「认知星图」');
  setLocale('en-US');
  try {
    assert.equal(t('bot.tabConstellation'), 'Memory');
    assert.equal(t('statusPod.openConstellation'), 'Memory');
    assert.equal(t('mobile.memory.constellationTitle'), 'Memory');
  } finally {
    setLocale('zh-CN');
  }
  assert.ok(desktopConstHtml.includes('data-bot-tabpanel="constellation"'));
  assert.ok(/data-bot-tabpanel="constellation"[^>]*data-settings-anchor="bot-memory"/.test(desktopConstHtml));
  assert.equal(/<div[^>]*data-bot-tabpanel="basic"[^>]*data-settings-anchor="bot-memory"/.test(desktopConstHtml), false);
  assert.ok(desktopConstHtml.includes('data-bot-memory-panel="true"'));
  assert.ok(desktopConstHtml.includes('data-memory-view="star"'));
  assert.ok(desktopConstHtml.includes('data-memory-view="list"'));
  assert.ok(desktopConstHtml.includes('x14'));

  // 跨 Bot 串台防御：activeBotId=arch 但 learningState 属于 default 时必须展示 loading 并绝不渲染 default 内容
  const mismatchHtml = renderToStaticMarkup(
    React.createElement(BotManagerView, {
      snapshot: snapshot({
        section: 'agents',
        botManagement: constellationSnap.botManagement,
        learningState: {
          status: 'ready',
          profile: 'default',
          graph: {
            ...graphForArch,
            profile: 'default',
            nodes: [{ ...graphForArch.nodes[0], id: 'skill:default-leak', label: 'default-leak' }],
          },
        },
        learningDetail: { status: 'idle' },
      }),
      actions: noopActions,
    }),
  );
  assert.ok(mismatchHtml.includes('data-testid="desktop-constellation-loading"'));
  assert.equal(mismatchHtml.includes('default-leak'), false, 'profile 不一致时严禁泄露出 default bot 技能');

  // starMapViewport 纯数学与边界夹紧守卫
  assert.equal(clampStarMapZoom(Number.NaN), 1);
  assert.equal(clampStarMapZoom(0.01), MIN_STAR_MAP_ZOOM);
  assert.equal(clampStarMapZoom(99), MAX_STAR_MAP_ZOOM);

  const fitZero = computeFitTransform(0, 0, 0, 0);
  assert.ok(Number.isFinite(fitZero.x) && Number.isFinite(fitZero.y) && Number.isFinite(fitZero.scale));

  const fitNormal = computeFitTransform(1200, 800, 600, 400, 20);
  assert.ok(fitNormal.scale > 0 && fitNormal.scale < 1);
  const zoomed = zoomStarMapAround(fitNormal, fitNormal.scale * 1.6, 220, 150);
  const worldBeforeX = (220 - fitNormal.x) / fitNormal.scale;
  const worldAfterX = (220 - zoomed.x) / zoomed.scale;
  assert.ok(Math.abs(worldBeforeX - worldAfterX) < 0.05, '光标锚定缩放前后世界 X 坐标须守恒');

  const focused = focusStarMapNode(320, 210, 800, 500, 1.5);
  assert.ok(Math.abs(320 * focused.scale + focused.x - 400) < 0.1);
  assert.ok(Math.abs(210 * focused.scale + focused.y - 250) < 0.1);

  // constellation.css Token 纯净性与移动端热区守卫（去除注释后校验正文规则）
  const constellationCss = fs.readFileSync(
    path.resolve(import.meta.dirname, '../src/styles/constellation.css'),
    'utf8',
  );
  const constellationBody = constellationCss.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(constellationBody), false, 'constellation.css 严禁硬编码 hex 色值');
  assert.equal(/\b(?:rgba?|hsla?)\s*\(/.test(constellationBody), false, 'constellation.css 严禁硬编码 rgb/hsl');
  assert.equal(/scroll-behavior\s*:\s*smooth/i.test(constellationBody), false);
  assert.equal(/font-size:\s*\d+px/i.test(constellationBody), false, 'constellation.css 不得出现字面量 px 字号，须收敛到 var(--fs-*)');
  assert.ok(constellationBody.includes('min-height: 44px;'), '移动端按钮与芯片必须满足 >=44px 触控热区');
  assert.ok(/\[data-constellation-detail-dialog="true"\]\[data-variant="mobile"\][\s\S]*env\(safe-area-inset-top/.test(constellationBody), '移动端 Portaled xl 详情窗必须避让安全区并脱离对称 top-1/2');
  assert.ok(constellationBody.includes('--tw-translate-y: 0px;') && constellationBody.includes('translate: -50% 0;') && constellationBody.includes('transform: none;'), '移动端详情窗必须显式清零 Tailwind v4 独立 translate 属性');
  assert.equal(/\[data-constellation-detail-dialog="true"\]\[data-variant="mobile"\][\s\S]*transform:\s*translateX\(-50%\)/.test(constellationBody), false, '禁止仅覆盖 transform: translateX(-50%) 导致与 Tailwind v4 translate 叠加偏移');
  assert.ok(/\[data-constellation-detail-dialog="true"\]\[data-variant="mobile"\]\s+button:not\(\[role="switch"\]\)/.test(constellationBody), '移动端 Portaled 详情窗必须覆盖全量按钮 44px 热区');

  // BotManagerView 交互钩子覆盖：默认 basic 页签不得触发 onLoadLearningGraph，切到 constellation 才触发，activeId 为空不触发
  const scopedSlots = new Map();
  const loadGraphLog = [];
  let effectQueue = [];
  const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const renderWithHooks = (node, key = 'root') => {
    if (node === null || node === undefined || typeof node === 'boolean') return node;
    if (typeof node === 'string' || typeof node === 'number') return node;
    if (Array.isArray(node)) return node.map((child, idx) => renderWithHooks(child, `${key}[${child?.key ?? idx}]`));
    if (typeof node !== 'object') return node;

    const elType = node.type;
    if (elType === React.Fragment) {
      return renderWithHooks(node.props?.children, `${key}.frag`);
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
        return {
          ...node,
          props: {
            ...node.props,
            children: renderWithHooks(node.props?.children, `${key}.ctx`),
          },
        };
      } finally {
        ctx._currentValue = prevVal;
      }
    }

    const innerType =
      elType && typeof elType === 'object' && elType.$$typeof === Symbol.for('react.memo') ? elType.type : elType;
    const compFn = typeof innerType === 'function' ? innerType : null;

    if (compFn) {
      const scopedKey = node.key != null ? `${key}#k=${String(node.key)}` : key;
      let slot = scopedSlots.get(scopedKey);
      if (!slot) {
        slot = { states: [], refs: [], memos: [], effects: [] };
        scopedSlots.set(scopedKey, slot);
      }
      let sIdx = 0;
      let rIdx = 0;
      let mIdx = 0;
      let eIdx = 0;
      const prevH = internals.H;
      const scheduleEffect = (fn, deps) => {
        const idx = eIdx++;
        if (idx >= slot.effects.length) slot.effects.push({ deps, cleanup: undefined, hasRun: false });
        const entry = slot.effects[idx];
        const changed =
          !entry.hasRun ||
          deps === undefined ||
          entry.deps === undefined ||
          deps.length !== entry.deps.length ||
          deps.some((d, i) => !Object.is(d, entry.deps[i]));
        if (changed) {
          effectQueue.push(() => {
            if (typeof entry.cleanup === 'function') entry.cleanup();
            entry.deps = deps;
            entry.hasRun = true;
            entry.cleanup = fn();
          });
        }
      };
      internals.H = {
        useState(init) {
          const idx = sIdx++;
          if (idx >= slot.states.length) slot.states.push(typeof init === 'function' ? init() : init);
          return [
            slot.states[idx],
            (u) => {
              slot.states[idx] = typeof u === 'function' ? u(slot.states[idx]) : u;
            },
          ];
        },
        useReducer(reducer, initialArg, init) {
          const idx = sIdx++;
          if (idx >= slot.states.length) slot.states.push(init ? init(initialArg) : initialArg);
          return [
            slot.states[idx],
            (action) => {
              slot.states[idx] = reducer(slot.states[idx], action);
            },
          ];
        },
        useImperativeHandle() {},
        useTransition() {
          return [false, (fn) => fn()];
        },
        useDeferredValue(val) {
          return val;
        },
        use(usable) {
          return usable?._currentValue;
        },
        useRef(init) {
          const idx = rIdx++;
          if (idx >= slot.refs.length) slot.refs.push({ current: init });
          return slot.refs[idx];
        },
        useMemo(factory, deps) {
          const idx = mIdx++;
          if (idx >= slot.memos.length) {
            slot.memos.push({ val: factory(), deps });
            return slot.memos[idx].val;
          }
          const prev = slot.memos[idx];
          const same = deps && prev.deps && deps.length === prev.deps.length && deps.every((d, i) => Object.is(d, prev.deps[i]));
          if (!same) {
            prev.val = factory();
            prev.deps = deps;
          }
          return prev.val;
        },
        useCallback(cb) {
          return cb;
        },
        useEffect: scheduleEffect,
        useLayoutEffect() {},
        useInsertionEffect() {},
        useDebugValue() {},
        useId() {
          return `id-${scopedKey}`;
        },
        useContext(ctx) {
          return ctx?._currentValue;
        },
        useSyncExternalStore(_sub, getSnap) {
          return getSnap();
        },
      };
      let rendered;
      try {
        rendered = compFn(node.props || {});
      } finally {
        internals.H = prevH;
      }
      return renderWithHooks(rendered, `${scopedKey}>${compFn.name || 'Fn'}`);
    }

    if (node.props?.children) {
      return { ...node, props: { ...node.props, children: renderWithHooks(node.props.children, key) } };
    }
    return node;
  };
  const walkTree = (node, pred, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) {
      node.forEach((n) => walkTree(n, pred, out));
      return out;
    }
    if (pred(node)) out.push(node);
    if (node.props?.children) walkTree(node.props.children, pred, out);
    return out;
  };

  const origDocument = globalThis.document;
  const origWindow = globalThis.window;
  if (!origDocument) {
    globalThis.document = { addEventListener() {}, removeEventListener() {} };
  }
  if (!origWindow) {
    globalThis.window = { addEventListener() {}, removeEventListener() {}, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  }
  try {
    const baseHookSnap = snapshot({
      section: 'agents',
      botManagement: botManagement({
        status: { status: 'idle', activeBotId: 'arch' },
        activeBotId: 'arch',
        roster: [{ id: 'arch', displayName: '架构老王', model: '', isDefault: false, hasDraft: false }],
        activeDetail: botDetail({ id: 'arch', displayName: '架构老王', isDefault: false }),
        requestedTab: null,
      }),
      learningState: { status: 'idle' },
      learningDetail: { status: 'idle' },
    });
    const baseHookActions = {
      ...noopActions,
      onLoadLearningGraph: (p, force) => loadGraphLog.push([p, Boolean(force)]),
      onLoadLearningDetail: (id, p) => loadGraphLog.push(['detail', id, p]),
    };
    const cycle = (snapObj, actionsOverride = baseHookActions) => {
      effectQueue = [];
      const tree = renderWithHooks(React.createElement(BotManagerView, { snapshot: snapObj, actions: actionsOverride }));
      for (const fn of effectQueue) fn();
      return tree;
    };

    const galleryTree = cycle(baseHookSnap);
    assert.equal(loadGraphLog.length, 0, '停留在 Gallery 时不得提前触发学习星图加载');

    // 从 Gallery 进入 arch Studio 的 basic 页签
    const archCard = walkTree(galleryTree, (n) => n.props?.['data-bot-card'] === 'arch')[0];
    assert.ok(archCard);
    archCard.props.onClick();
    const basicTree = cycle(baseHookSnap);
    assert.equal(loadGraphLog.length, 0, '停留在 basic 页签时不得提前触发学习星图加载');

    // 点击 constellation 页签并重渲染 -> 触发 onLoadLearningGraph('arch', false)
    const tabBtn = walkTree(basicTree, (n) => n.props?.['data-bot-tab'] === 'constellation')[0];
    assert.ok(tabBtn);
    tabBtn.props.onClick();
    cycle(baseHookSnap);
    assert.deepEqual(loadGraphLog, [['arch', false]]);

    // 传入 ready 图谱，触发 refresh 与切到列表点击技能行 -> 进入全页只读 Memory 详情子页
    loadGraphLog.length = 0;
    const readyTree = cycle({ ...baseHookSnap, learningState: { status: 'ready', profile: 'arch', graph: graphForArch } });
    const refreshBtn = walkTree(readyTree, (n) => n.props?.['aria-label'] === t('mobile.memory.refreshAria'))[0];
    assert.ok(refreshBtn);
    refreshBtn.props.onClick();
    const listViewBtn = walkTree(readyTree, (n) => n.props?.['data-memory-view'] === 'list')[0];
    assert.ok(listViewBtn);
    listViewBtn.props.onClick();
    const listReadyTree = cycle({ ...baseHookSnap, learningState: { status: 'ready', profile: 'arch', graph: graphForArch } });
    const skillRowBtn = walkTree(listReadyTree, (n) => n.props?.['data-memory-list-row'] === 'skill:deploy-flow')[0];
    assert.ok(skillRowBtn);
    skillRowBtn.props.onClick();
    assert.ok(loadGraphLog.some((e) => e[0] === 'arch' && e[1] === true));
    assert.ok(loadGraphLog.some((e) => e[0] === 'detail' && e[1] === 'skill:deploy-flow' && e[2] === 'arch'));
    const detailOpenedTree = cycle({
      ...baseHookSnap,
      learningState: { status: 'ready', profile: 'arch', graph: graphForArch },
      learningDetail: { status: 'ready', id: 'skill:deploy-flow', kind: 'skill', label: 'deploy-flow', content: '# Deploy Flow', profile: 'arch' },
    });
    assert.ok(walkTree(detailOpenedTree, (n) => n.props?.['data-bot-subpage'] === 'memory')[0]);

    // 返回 Memory 列表后验证外部 requestedTab 直达及 onCopy 透传
    const backBtn = walkTree(detailOpenedTree, (n) => n.props?.['data-bot-subpage-back'] === 'true')[0];
    assert.ok(backBtn);
    backBtn.props.onClick();
    let copiedPayload = '';
    const jumpActions = { ...baseHookActions, onNotify: () => {}, onCopy: async (text) => { copiedPayload = text; return true; } };
    const jumpedSnap = {
      ...baseHookSnap,
      botManagement: { ...baseHookSnap.botManagement, requestedTab: { tab: 'constellation', seq: 2 } },
      learningState: { status: 'ready', profile: 'arch', graph: graphForArch },
      learningDetail: { status: 'ready', id: 'skill:deploy-flow', kind: 'skill', label: 'deploy-flow', content: '# Copied MD', profile: 'arch' },
    };
    const jumpedTree = cycle(jumpedSnap, jumpActions);
    const jumpedRow = walkTree(jumpedTree, (n) => n.props?.['data-memory-list-row'] === 'skill:deploy-flow')[0];
    assert.ok(jumpedRow);
    jumpedRow.props.onClick();
    const jumpedDetailTree = cycle(jumpedSnap, jumpActions);
    assert.ok(walkTree(jumpedDetailTree, (n) => n.type === 'p' && n.props?.children === '# Copied MD')[0]);
    walkTree(jumpedDetailTree, (n) => n.props?.['data-bot-subpage-back'] === 'true')[0]?.props.onClick();
    const backToBasicTree = cycle(baseHookSnap, jumpActions);
    walkTree(backToBasicTree, (n) => n.props?.['data-bot-tab'] === 'basic')[0]?.props.onClick();
    const basicCopyTree = cycle(baseHookSnap, jumpActions);
    const copyIdBtn = walkTree(basicCopyTree, (n) => n.props?.['data-bot-copy-id'] === 'true')[0];
    assert.ok(copyIdBtn);
    await copyIdBtn.props.onClick();
    assert.equal(copiedPayload, 'arch');

    // 覆盖 BotManagerView 内 learningState/learningDetail ?? idle、identityTitle || activeId 与可选回调缺省分支
    const omitIdleTree = cycle(
      {
        ...baseHookSnap,
        botManagement: {
          ...baseHookSnap.botManagement,
          roster: [{ id: 'arch', displayName: '', model: '', isDefault: false, hasDraft: false }],
          activeDetail: botDetail({ id: 'arch', displayName: '', isDefault: false }),
          requestedTab: { tab: 'constellation', seq: 3 },
        },
        learningState: undefined,
        learningDetail: undefined,
      },
      {
        ...noopActions,
        onLoadLearningGraph: undefined,
        onLoadLearningDetail: undefined,
      },
    );
    assert.ok(walkTree(omitIdleTree, (n) => n.props?.['data-bot-tabpanel'] === 'constellation')[0]);

    const omitReadyTree = cycle(
      {
        ...baseHookSnap,
        botManagement: {
          ...baseHookSnap.botManagement,
          requestedTab: { tab: 'constellation', seq: 4 },
        },
        learningState: { status: 'ready', profile: 'arch', graph: graphForArch },
        learningDetail: undefined,
      },
      {
        ...noopActions,
        onLoadLearningGraph: undefined,
        onLoadLearningDetail: undefined,
      },
    );
    const omitRefreshBtn = walkTree(omitReadyTree, (n) => n.props?.['aria-label'] === t('mobile.memory.refreshAria'))[0];
    omitRefreshBtn?.props.onClick();
    const omitSkillBtn = walkTree(omitReadyTree, (n) => n.props?.['data-memory-list-row'] === 'skill:deploy-flow')[0];
    omitSkillBtn?.props.onClick();

    loadGraphLog.length = 0;
    cycle({
      ...baseHookSnap,
      botManagement: {
        ...baseHookSnap.botManagement,
        activeBotId: '',
        roster: [],
        activeDetail: undefined,
      },
    });
    assert.equal(loadGraphLog.length, 0);
  } finally {
    globalThis.document = origDocument;
    globalThis.window = origWindow;
  }
});

test('settings title and content use the same responsive gutters on every page', () => {
  const gutter = 'xl:px-8 2xl:px-10';
  for (const section of ['general', 'appearance', 'gateway', 'cloud', 'projects', 'providers', 'agents', 'about']) {
    const html = render({ section, providerViews: { status: 'ready', data: [] }, botManagement: botManagement() });
    const header = html.match(/<header[^>]+>/)?.[0];
    const content = html.split('</header>')[1]?.split('>')[0];
    for (const tag of [header, content]) {
      assert.ok(tag?.includes('px-6'), section);
      assert.ok(tag.includes(gutter), section);
    }
  }
});
