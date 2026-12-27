/**
 * 左侧栏布局偏好、单栏分组左轨模型与 GroupedLeftRail 组件全面单元测试。
 *
 * 【测试维度（四大象限 + 变异杀伤）】
 *   1. Token 层（tokens/leftRailLayout）：合法值收敛、脏值回退 'dual-rail'、localStorage 读写往返与异常降级、
 *      分组折叠状态解析/畸形 JSON 恢复、applyLeftRailLayout 根节点属性写入；
 *   2. 纯视图模型（buildGroupedLeftRailModel）：三段恒定排序（BOT -> 群聊 -> 普通会话）、
 *      Default 置顶、跨 Bot 全量会话聚合、普通会话继承归属 Bot 头像（含缺失回退默认 Bot）、
 *      搜索过滤与自动展开不篡改持久化折叠态、标题零数量、普通会话大标题恒无运行动画、
 *      仅当 BOT/群聊已折叠且含运行项时返回 headerStatus、跨 Bot 归档会话投影；
 *   3. React 渲染层（LeftRail + GroupedLeftRail）：grouped 态不渲染 #flux-station-rail、
 *      渲染显眼新建会话按钮 #rail-grouped-new-chat-btn、共用单一 RailEntityRow、
 *      折叠态 0px 收拢与把手隐藏、加载骨架态、群聊行内重命名表单、搜索空态、dual-rail 向后兼容。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  LEFT_RAIL_LAYOUTS,
  DEFAULT_LEFT_RAIL_LAYOUT,
  GROUPED_RAIL_SECTIONS_STORAGE_KEY,
  DEFAULT_GROUPED_RAIL_SECTIONS,
  resolveLeftRailLayout,
  applyLeftRailLayout,
  loadGroupedRailSections,
  saveGroupedRailSections,
  buildGroupedLeftRailModel,
  DEFAULT_CONVERSATION_ORG_PREFS,
  resolveConversationOrgPrefs,
  renderLeftRailHtml,
  ReactLeftRail,
  GroupedLeftRail,
  setLocale,
} from '../dist/index.js';
import { renderContextMenuHtml as renderContextMenu } from '../dist/components-react/contextMenuStaticRender.js';
import { RailEntityRow, RowTime } from '../dist/components-react/RailEntityRow.js';

const NOW = Date.UTC(2026, 10, 3, 15, 30);

const PROFILES = [
  {
    name: 'default',
    displayName: 'Default 助理',
    isDefault: true,
    avatar: 'data:image/png;base64,default-ava',
    lastMessage: '主中枢待命中',
    lastTime: '10:00',
    timestamp: NOW - 600_000,
    activityState: 'read',
  },
  {
    name: 'arch-wang',
    displayName: '架构老王',
    avatar: 'data:image/png;base64,wang-ava',
    description: '架构审校专家',
    lastMessage: 'WAL 锁已完成',
    timestamp: NOW - 120_000,
    activityState: 'running',
  },
];

const GROUPS = [
  {
    roomId: 'room-1',
    name: '架构攻关群',
    members: ['default', 'arch-wang'],
    lastMessage: '收敛最终接口方案',
    updatedAt: NOW - 30_000,
    activityState: 'running',
  },
  {
    roomId: 'room-2',
    name: '日常评审群',
    members: ['default'],
    lastMessage: '周会同步',
    updatedAt: NOW - 900_000,
    activityState: 'read',
  },
];

const SESSIONS = [
  {
    id: 's-default',
    title: '中枢排查会话',
    preview: '查看日志堆栈',
    botName: 'default',
    timestamp: NOW - 200_000,
    activityState: 'read',
  },
  {
    id: 's-wang',
    title: '老王专项任务',
    preview: '重构状态机并发',
    botName: 'arch-wang',
    timestamp: NOW - 10_000,
    activityState: 'running',
  },
  {
    id: 's-orphan',
    title: '遗失归属会话',
    preview: '回落默认头像',
    botName: 'deleted-bot',
    timestamp: NOW - 400_000,
    activityState: 'unread',
  },
  {
    id: 's-pinned',
    title: '置顶常规会话',
    preview: '永久置顶',
    botName: 'arch-wang',
    timestamp: NOW - 800_000,
    isPinned: true,
    activityState: 'read',
  },
  {
    id: 's-archived',
    title: '历史归档会话',
    preview: '不再活跃',
    botName: 'arch-wang',
    timestamp: NOW - 900_000,
    isArchived: true,
  },
  {
    id: 's-hidden-bot-forever',
    title: 'Bot 终身主工位内部会话',
    preview: '绝对隔离',
    botName: 'default',
    timestamp: NOW - 1_000,
    hidden: true,
  },
  {
    id: 's-subagent-internal',
    title: '子代理派生工作会话',
    preview: '禁止出现在普通会话列表',
    botName: 'default',
    timestamp: NOW - 2_000,
    isSubagent: true,
    isArchived: true,
  },
];

test('leftRailLayout token：统一收敛为 grouped、分组折叠存储往返与损坏 JSON 恢复', () => {
  assert.deepEqual([...LEFT_RAIL_LAYOUTS], ['grouped']);
  assert.equal(DEFAULT_LEFT_RAIL_LAYOUT, 'grouped');
  assert.equal(resolveLeftRailLayout('grouped'), 'grouped');
  for (const bogus of [null, undefined, '', 'dual-rail', 'classic', 'mobile']) {
    assert.equal(resolveLeftRailLayout(bogus), 'grouped');
  }

  const hadStorage = 'localStorage' in globalThis;
  const prevStorage = globalThis.localStorage;
  try {
    delete globalThis.localStorage;
    assert.deepEqual(loadGroupedRailSections(), DEFAULT_GROUPED_RAIL_SECTIONS);
    assert.doesNotThrow(() => saveGroupedRailSections({ bots: false, groups: true, sessions: false }));

    const store = new Map();
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => {
        store.set(k, v);
      },
    };
    saveGroupedRailSections({ bots: false, groups: true, sessions: false });
    assert.deepEqual(loadGroupedRailSections(), { bots: false, groups: true, sessions: false });
    store.set(GROUPED_RAIL_SECTIONS_STORAGE_KEY, '{corrupt-json');
    assert.deepEqual(loadGroupedRailSections(), { bots: true, groups: true, sessions: true });
    store.set(GROUPED_RAIL_SECTIONS_STORAGE_KEY, JSON.stringify({ bots: 'nope', groups: false }));
    assert.deepEqual(loadGroupedRailSections(), { bots: true, groups: false, sessions: true });

    globalThis.localStorage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    assert.deepEqual(loadGroupedRailSections(), { bots: true, groups: true, sessions: true });
    assert.doesNotThrow(() => saveGroupedRailSections({ bots: false, groups: false, sessions: true }));
  } finally {
    if (hadStorage) globalThis.localStorage = prevStorage;
    else delete globalThis.localStorage;
  }

  const attrs = new Map();
  const root = { setAttribute: (k, v) => attrs.set(k, v) };
  assert.equal(applyLeftRailLayout('grouped', root), 'grouped');
  assert.equal(attrs.get('data-left-rail-layout'), 'grouped');
  assert.equal(applyLeftRailLayout('invalid', root), 'grouped');
  assert.equal(attrs.get('data-left-rail-layout'), 'grouped');
  assert.equal(applyLeftRailLayout('grouped', null), 'grouped');

  let attrWrites = 0;
  const memoAttrs = new Map([['data-left-rail-layout', 'grouped']]);
  const memoRoot = {
    getAttribute: (k) => memoAttrs.get(k) ?? null,
    setAttribute: (k, v) => { attrWrites += 1; memoAttrs.set(k, v); },
  };
  applyLeftRailLayout('grouped', memoRoot);
  assert.equal(attrWrites, 0, 'data-left-rail-layout 已是 grouped 时不得重复 setAttribute');
  memoAttrs.delete('data-left-rail-layout');
  applyLeftRailLayout('grouped', memoRoot);
  assert.equal(attrWrites, 1);
});

test('buildGroupedLeftRailModel：三段排序、头像继承、标题状态约束与搜索自动展开', () => {
  const model = buildGroupedLeftRailModel({
    activeSessionId: 's-wang',
    activeFocus: { type: 'session', sessionId: 's-wang' },
    profiles: PROFILES,
    groups: GROUPS,
    sessions: SESSIONS,
    profileName: 'default',
    searchQuery: '',
    isBotsGroupExpanded: true,
    isGroupsGroupExpanded: true,
    isSessionsGroupExpanded: true,
    nowMs: NOW,
  });

  // 1. Default Bot 置顶，其余按 timestamp 排序
  assert.deepEqual(
    model.botsSection.items.map((item) => item.id),
    ['default', 'arch-wang'],
  );
  assert.equal(model.botsSection.titleKey, 'rail.sectionBots');
  assert.equal(model.groupsSection.titleKey, 'rail.sectionGroups');
  assert.equal(model.sessionsSection.titleKey, 'rail.sectionSessions');

  // 2. 跨 Bot 普通会话全量聚合（置顶优先，其后时间倒序），禁止隔离掉 arch-wang 的会话
  assert.deepEqual(
    model.sessionsSection.items.map((item) => item.id),
    ['s-pinned', 's-wang', 's-default', 's-orphan'],
  );

  // 3. 普通会话强制继承归属 Bot 头像，缺失 Bot 回退默认 Bot
  const wangRow = model.sessionsSection.items.find((item) => item.id === 's-wang');
  const orphanRow = model.sessionsSection.items.find((item) => item.id === 's-orphan');
  assert.equal(wangRow?.ownerAvatarUrl, 'data:image/png;base64,wang-ava');
  assert.equal(wangRow?.isActive, true);
  assert.equal(orphanRow?.ownerBotName, 'default');
  assert.equal(orphanRow?.actionProfile, 'deleted-bot');
  assert.equal(wangRow?.actionProfile, 'arch-wang');
  assert.equal(orphanRow?.ownerAvatarUrl, 'data:image/png;base64,default-ava');

  // 4. 归档会话跨 Bot 正常投影，同时严格隔离 hidden 主工位与 isSubagent 子代理会话
  assert.deepEqual(
    model.archivedSessions.map((item) => item.id),
    ['s-archived'],
  );
  assert.equal(model.archivedSessions[0].ownerAvatarUrl, 'data:image/png;base64,wang-ava');
  assert.equal(
    model.sessionsSection.items.some((i) => i.id === 's-hidden-bot-forever' || i.id === 's-subagent-internal'),
    false,
    'hidden 与 isSubagent 会话绝不能渗入普通会话列表',
  );
  assert.equal(
    model.archivedSessions.some((i) => i.id === 's-hidden-bot-forever' || i.id === 's-subagent-internal'),
    false,
    'hidden 与 isSubagent 会话绝不能渗入归档列表',
  );

  // 5. 标题状态灯规则：展开时全部为 null；全部折叠且均有 running 项时，仅 BOT/群聊亮，普通会话恒为 null
  assert.equal(model.botsSection.headerStatus, null);
  assert.equal(model.groupsSection.headerStatus, null);
  assert.equal(model.sessionsSection.headerStatus, null);

  const collapsedModel = buildGroupedLeftRailModel({
    activeSessionId: 's-wang',
    profiles: PROFILES,
    groups: GROUPS,
    sessions: SESSIONS,
    profileName: 'default',
    searchQuery: '',
    isBotsGroupExpanded: false,
    isGroupsGroupExpanded: false,
    isSessionsGroupExpanded: false,
    nowMs: NOW,
  });
  assert.equal(collapsedModel.botsSection.headerStatus?.state, 'running');
  assert.equal(collapsedModel.groupsSection.headerStatus?.state, 'running');
  assert.equal(collapsedModel.sessionsSection.headerStatus, null, '普通会话折叠且含运行项时大标题也绝不允许显示状态动画');

  // 6. 搜索非空且有命中项时自动展开，但不篡改 isCollapsed 字段
  const searchModel = buildGroupedLeftRailModel({
    activeSessionId: 's-wang',
    profiles: PROFILES,
    groups: GROUPS,
    sessions: SESSIONS,
    profileName: 'default',
    searchQuery: '老王专项',
    isBotsGroupExpanded: false,
    isGroupsGroupExpanded: false,
    isSessionsGroupExpanded: false,
    nowMs: NOW,
  });
  assert.equal(searchModel.isSearching, true);
  assert.equal(searchModel.sessionsSection.isCollapsed, false ? false : true);
  assert.equal(searchModel.sessionsSection.effectiveExpanded, true);
  assert.equal(searchModel.groupsSection.effectiveExpanded, false);
  assert.equal(searchModel.hasAnyResult, true);

  const missModel = buildGroupedLeftRailModel({
    activeSessionId: '',
    profiles: PROFILES,
    groups: GROUPS,
    sessions: SESSIONS,
    profileName: 'default',
    searchQuery: '完全不存在',
    nowMs: NOW,
  });
  assert.equal(missModel.hasAnyResult, false);
});

test('GroupedLeftRail 渲染契约：无独立 BOT 边栏、含新建会话按钮、三段顺序无数字计数、折叠 0px', () => {
  setLocale('zh-CN');
  const html = renderLeftRailHtml({
    layout: 'grouped',
    activeSessionId: 's-wang',
    activeFocus: { type: 'session', sessionId: 's-wang' },
    sessions: SESSIONS,
    profileName: 'default',
    profiles: PROFILES,
    groups: GROUPS,
    searchQuery: '',
    collapsed: false,
    isBotsGroupExpanded: true,
    isGroupsGroupExpanded: true,
    isSessionsGroupExpanded: true,
  });

  assert.equal(html.includes('id="flux-station-rail"'), false, '分组模式必须去掉独立 BOT 微轨边栏');
  assert.ok(html.includes('data-rail-layout="grouped"'), '容器必须标记 data-rail-layout="grouped"');
  assert.equal(html.includes('id="rail-grouped-new-chat-btn"'), false, '新建会话加号已迁至顶栏左段右缘，分组左轨顶部不得重复渲染');
  const searchInputTag = /<input[^>]*id="session-search-input"[^>]*>/.exec(html)?.[0] ?? '';
  assert.ok(searchInputTag, '搜索框必须在位');
  assert.match(searchInputTag, /\bborder-transparent\b/, '搜索框静止态必须无边框');
  assert.match(searchInputTag, /\bbg-transparent\b/, '搜索框静止态必须与底色融为一体');
  assert.match(searchInputTag, /\bfocus-visible:border-border-strong\b/);
  assert.match(searchInputTag, /\bfocus-visible:ring-0\b/);
  assert.equal(/\bbg-card\b/.test(searchInputTag), false, '搜索框静止态不得带 bg-card 底色');
  assert.equal(/\bborder-border-subtle\b/.test(searchInputTag), false, '搜索框静止态不得带分割边框');
  assert.ok(html.includes('aria-controls="rail-bots-nested-list"'));
  assert.ok(html.includes('aria-controls="rail-groups-nested-list"'));
  assert.ok(html.includes('aria-controls="rail-sessions-nested-list"'));
  assert.ok(html.includes('历史归档会话'), '归档区必须渲染跨 Bot 归档条目');
  assert.equal(html.includes('Bot 终身主工位内部会话'), false, 'hidden 会话严禁渲染进分组左轨');
  assert.equal(html.includes('text-faint'), false, '分组左轨严禁使用低对比度 text-faint');

  // 三段展示顺序：BOT -> 群聊 -> 普通会话，且大标题不含数量括号；箭头位于右侧且仅悬停/聚焦显隐
  const botsAt = html.indexOf('id="rail-bots-accordion-trigger"');
  const groupsAt = html.indexOf('id="rail-groups-accordion-trigger"');
  const sessionsAt = html.indexOf('id="rail-sessions-accordion-trigger"');
  assert.ok(botsAt > 0 && groupsAt > botsAt && sessionsAt > groupsAt, '三段分组顺序必须为 BOT -> 群聊 -> 普通会话');
  assert.equal(html.includes('BOT ('), false, '分组标题不得带数量数字');
  assert.equal(html.includes('普通会话 ('), false, '普通会话标题不得带数量数字');
  for (const [triggerId, label] of [
    ['rail-bots-accordion-trigger', 'BOT'],
    ['rail-groups-accordion-trigger', '群聊'],
    ['rail-sessions-accordion-trigger', '普通会话'],
  ]) {
    const trigMatch = html.match(new RegExp(`<button[^>]*id="${triggerId}"[^>]*>[\\s\\S]*?<\\/button>`));
    assert.ok(trigMatch, `必须渲染 ${triggerId}`);
    assert.match(trigMatch[0], /data-rail-count="\d+"/);
    const titleIdx = trigMatch[0].indexOf(`>${label}<`);
    const chevronIdx = trigMatch[0].indexOf('flux-grouped-section__chevron');
    assert.ok(titleIdx > -1 && chevronIdx > titleIdx, `${triggerId} 箭头必须挪到标题右侧`);
    assert.match(trigMatch[0], /\bopacity-0\b/, `${triggerId} 展开态箭头静默时必须隐藏`);
    assert.match(trigMatch[0], /\bgroup-hover:opacity-100\b/, `${triggerId} 箭头必须在悬停时显现`);
  }
  const collapsedSectionsHtml = renderLeftRailHtml({
    layout: 'grouped',
    activeSessionId: '',
    sessions: SESSIONS,
    profileName: 'default',
    profiles: PROFILES,
    groups: GROUPS,
    searchQuery: '',
    collapsed: false,
    isBotsGroupExpanded: false,
    isGroupsGroupExpanded: false,
    isSessionsGroupExpanded: false,
  });
  for (const triggerId of ['rail-bots-accordion-trigger', 'rail-groups-accordion-trigger', 'rail-sessions-accordion-trigger']) {
    const trigMatch = collapsedSectionsHtml.match(new RegExp(`<button[^>]*id="${triggerId}"[^>]*>[\\s\\S]*?<\\/button>`));
    assert.ok(trigMatch);
    assert.match(trigMatch[0], /\bopacity-0\b/, `${triggerId} 折叠态箭头静默时也必须隐藏`);
    assert.match(trigMatch[0], /\bgroup-hover:opacity-100\b/, `${triggerId} 折叠态箭头仅悬停显现`);
  }

  // 普通会话行继承归属 Bot 头像（s-wang 行内包含 wang-ava）
  const sWangStart = html.indexOf('data-id="s-wang"');
  const sWangEnd = html.indexOf('</button>', sWangStart);
  assert.ok(html.slice(sWangStart, sWangEnd).includes('wang-ava'), '普通会话行必须继承显示所属 Bot 头像');

  // 折叠态彻底收拢为 0px，不渲染把手与内容抽屉
  const collapsedHtml = renderLeftRailHtml({
    layout: 'grouped',
    activeSessionId: 's-wang',
    sessions: SESSIONS,
    profileName: 'default',
    profiles: PROFILES,
    groups: GROUPS,
    searchQuery: '',
    collapsed: true,
  });
  assert.ok(collapsedHtml.includes('rail-collapsed'));
  assert.ok(collapsedHtml.includes('width:0px'));
  assert.equal(collapsedHtml.includes('rail-resize-handle'), false);
  assert.equal(collapsedHtml.includes('titlebar-new-chat-btn'), false);

  // 加载骨架态 & 行内重命名态 & 经典模式不回归
  const loadingHtml = renderLeftRailHtml({
    layout: 'grouped',
    activeSessionId: '',
    sessions: [],
    profileName: 'default',
    profiles: [],
    groups: [],
    searchQuery: '',
    collapsed: false,
    profilesPhase: 'loading',
    sessionsPhase: 'loading',
  });
  assert.ok(loadingHtml.includes('data-skeleton="bot"'));
  assert.ok(loadingHtml.includes('data-skeleton="session"'));

  const renamingHtml = renderLeftRailHtml({
    layout: 'grouped',
    activeSessionId: '',
    sessions: SESSIONS,
    profileName: 'default',
    profiles: PROFILES,
    groups: GROUPS,
    searchQuery: '',
    collapsed: false,
    editingGroupRoomId: 'room-1',
  });
  assert.ok(renamingHtml.includes('id="rail-group-rename-input-room-1"'));

  // 默认 showRowSubtitle=true：双行展示（48px 行高 / 36px 头像 / 显示第二行摘要 / 双条骨架）
  const dualLineDefault = renderLeftRailHtml({
    activeSessionId: 's-wang',
    activeFocus: { type: 'session', sessionId: 's-wang' },
    sessions: SESSIONS,
    profileName: 'default',
    profiles: PROFILES,
    groups: GROUPS,
    searchQuery: '',
    collapsed: false,
    gatewayCount: 2,
    showGatewayBadge: true,
  });
  assert.ok(dualLineDefault.includes('data-show-subtitle="true"'));
  assert.ok(dualLineDefault.includes('min-h-12'));
  assert.match(dualLineDefault, /width="36" height="36"|width:\s*36px;\s*height:\s*36px/);
  assert.ok(dualLineDefault.includes('主中枢待命中'), '默认双行模式 BOT 行必须渲染副标题');
  assert.ok(dualLineDefault.includes('收敛最终接口方案'), '默认双行模式群聊行必须渲染副标题');
  assert.ok(dualLineDefault.includes('查看日志堆栈'), '默认双行模式会话行必须渲染副标题');
  assert.ok(loadingHtml.includes('size-9'), '默认双行模式骨架头像必须为 36px (size-9)');
  assert.ok(loadingHtml.includes('h-4 w-1/2'), '默认双行模式骨架必须渲染第二条副标题占位条');

  // showRowSubtitle=false：舒朗单行模式（40px 行高 / 28px 头像 / 隐藏第二行摘要 / 单条骨架）
  const singleLineDisabled = renderLeftRailHtml({
    activeSessionId: 's-wang',
    activeFocus: { type: 'session', sessionId: 's-wang' },
    sessions: SESSIONS,
    profileName: 'default',
    profiles: PROFILES,
    groups: GROUPS,
    searchQuery: '',
    collapsed: false,
    showRowSubtitle: false,
  });
  assert.ok(singleLineDisabled.includes('data-show-subtitle="false"'));
  assert.ok(singleLineDisabled.includes('data-single-line="true"'));
  assert.ok(singleLineDisabled.includes('min-h-10'));
  assert.equal(singleLineDisabled.includes('min-h-12'), false, '单行模式下常规列表行不得残留 48px 高度');
  assert.match(singleLineDisabled, /width="28" height="28"|width:\s*28px;\s*height:\s*28px/, '单行模式头像必须缩小至 28px');
  assert.equal(singleLineDisabled.includes('主中枢待命中'), false, '单行模式 BOT 行不得渲染副标题');
  assert.equal(singleLineDisabled.includes('收敛最终接口方案'), false, '单行模式群聊行不得渲染副标题');
  assert.equal(singleLineDisabled.includes('查看日志堆栈'), false, '单行模式会话行不得渲染副标题');

  const singleLineLoadingHtml = renderLeftRailHtml({
    activeSessionId: '',
    sessions: [],
    profileName: 'default',
    profiles: [],
    groups: [],
    searchQuery: '',
    collapsed: false,
    profilesPhase: 'loading',
    sessionsPhase: 'loading',
    showRowSubtitle: false,
  });
  assert.ok(singleLineLoadingHtml.includes('size-7'));
  assert.equal(singleLineLoadingHtml.includes('h-4 w-1/2'), false);

  assert.equal(DEFAULT_CONVERSATION_ORG_PREFS.showRowSubtitle, true);
  assert.equal(resolveConversationOrgPrefs({ showRowSubtitle: false }).showRowSubtitle, false);
  assert.equal(resolveConversationOrgPrefs({ showRowSubtitle: 'invalid' }).showRowSubtitle, true);

  const viaLeftRailHtml = renderToStaticMarkup(
    React.createElement(ReactLeftRail, {
      groupedModel: buildGroupedLeftRailModel({
        activeSessionId: '',
        sessions: [],
        profileName: 'default',
        profiles: PROFILES,
        groups: [],
        searchQuery: '',
      }),
      collapsed: false,
      searchQuery: '',
      onSelectSession: () => {},
      onSelectBot: () => {},
      onSelectGroup: () => {},
      onOpenSessionMenu: () => {},
      onOpenBotMenu: () => {},
      onOpenGroupMenu: () => {},
      onSearchChange: () => {},
      onNewChat: () => {},
      onToggleSessions: () => {},
      onToggleGroups: () => {},
      onStartGroupRename: () => {},
      onConfirmGroupRename: () => {},
      onCancelGroupRename: () => {},
      onResizeStart: () => {},
    }),
  );
  assert.ok(viaLeftRailHtml.includes('data-rail-layout="grouped"'));
  assert.equal(viaLeftRailHtml.includes('id="flux-station-rail"'), false);

  // 错误态横幅 / 三段空态 / 搜索无果态 / 无障碍与异常时间戳守卫
  const emptyErrorHtml = renderLeftRailHtml({
    layout: 'grouped',
    activeSessionId: '',
    sessions: [],
    profileName: 'default',
    profiles: [],
    groups: [],
    searchQuery: '',
    collapsed: false,
    error: '网关握手超时',
  });
  assert.ok(emptyErrorHtml.includes('id="session-list-error"'));
  assert.ok(emptyErrorHtml.includes('网关握手超时'));
  assert.ok(emptyErrorHtml.includes('暂无可用 BOT'));
  assert.equal(emptyErrorHtml.includes('id="rail-groups-accordion-trigger"'), false, '群聊列表为空时不得渲染群聊分组');
  assert.equal(emptyErrorHtml.includes('暂无协同群聊'), false, '群聊列表为空时不得渲染空态占位');
  assert.ok(emptyErrorHtml.includes('暂时无法显示历史会话'));
  assert.equal(emptyErrorHtml.includes('text-faint'), false, '错误/空态说明文案严禁退回低对比度 text-faint');

  const noSearchHitHtml = renderLeftRailHtml({
    layout: 'grouped',
    activeSessionId: '',
    sessions: SESSIONS,
    profileName: 'default',
    profiles: PROFILES,
    groups: GROUPS,
    searchQuery: '不存在的检索关键字',
    collapsed: false,
  });
  assert.ok(noSearchHitHtml.includes('未找到匹配的会话或 BOT'));

  assert.doesNotThrow(() => {
    renderToStaticMarkup(React.createElement(RowTime, { timestamp: Number.NaN, fallback: '刚才' }));
    renderToStaticMarkup(React.createElement(RowTime, { timestamp: Number.POSITIVE_INFINITY, fallback: '未知' }));
  }, 'RowTime 对 NaN / Infinity 异常时间戳不得抛出 RangeError');

  // Dynamic locale formatting must beat stale cached Chinese strings when timestamp is valid
  const yesterdayTs = Date.now() - 24 * 60 * 60 * 1000;
  try {
    setLocale('en-US');
    const enHtml = renderToStaticMarkup(React.createElement(RowTime, { timestamp: yesterdayTs, fallback: '昨天' }));
    assert.ok(enHtml.includes('Yesterday'), `Expected Yesterday over stale fallback, got: ${enHtml}`);
    assert.ok(!enHtml.includes('昨天'), `Stale Chinese fallback must not win when timestamp is valid: ${enHtml}`);
    setLocale('ja-JP');
    const jaHtml = renderToStaticMarkup(React.createElement(RowTime, { timestamp: yesterdayTs, fallback: '昨天' }));
    assert.ok(!jaHtml.includes('昨天') && jaHtml.includes('昨日'), `Expected Japanese yesterday label, got: ${jaHtml}`);
  } finally {
    setLocale('zh-CN');
  }
});

test('桌面左轨扁平顶级组织、行内 hover 完成/恢复胶囊（Bot 免疫）与底部无计数已完成抽屉', () => {
  setLocale('zh-CN');
  const orgInput = {
    activeSessionId: 's-default',
    showRowSubtitle: true,
    sessions: [
      ...SESSIONS,
      { id: 's-proj', title: '项目自动匹配会话', preview: 'cwd test', botName: 'default', cwd: '/work/flux/sub', timestamp: NOW - 5_000, activityState: 'read' },
      { id: 's-fld', title: '自定义目录会话', preview: 'fld test', botName: 'default', timestamp: NOW - 15_000, activityState: 'read' },
      { id: 's-archived-1', title: '已收工任务', preview: 'finished', botName: 'default', isArchived: true, timestamp: NOW - 50_000 },
    ],
    profileName: 'default',
    profiles: PROFILES,
    groups: [
      { roomId: 'room-1', name: '进行中群聊', members: ['default', 'arch-wang'], updatedAt: NOW - 30_000, activityState: 'running' },
      { roomId: 'room-done', name: '已完成群聊', members: ['default', 'arch-wang'], updatedAt: NOW - 80_000, activityState: 'read' },
    ],
    projects: [{ id: 'p-flux', name: 'FluxProject', path: '/work/flux', archived: false }],
    folders: [{ id: 'fld-1', name: '重要收件箱', order: 0 }],
    assignments: { 'session:default:s-fld': 'fld-1' },
    doneRoomIds: ['room-done'],
    doneRoomsMap: { 'room-done': NOW - 70_000 },
    showDoneSection: true,
    searchQuery: '',
    collapsed: false,
    onRequestMarkDone: () => {},
    onRestoreDone: () => {},
    onToggleContainer: () => {},
  };

  const html = renderLeftRailHtml(orgInput);
  // 1. 新建会话旁边严禁渲染独立的新建文件夹按钮
  assert.equal(html.includes('new-folder-btn'), false);
  // 2. 扁平顶级结构：Bot -> Project -> Folder -> Groups -> Sessions -> Done 抽屉
  const botIdx = html.indexOf('data-profile="default"');
  const prjIdx = html.indexOf('data-container-id="prj:p-flux"');
  const fldIdx = html.indexOf('data-container-id="fld-1"');
  const doneIdx = html.indexOf('data-section="done"');
  assert.ok(botIdx !== -1 && prjIdx !== -1 && fldIdx !== -1 && doneIdx !== -1);
  assert.ok(botIdx < prjIdx && prjIdx < fldIdx && fldIdx < doneIdx);

  // 3. 普通会话与群聊渲染 sibling hover 纯图标按钮（size-6 rounded-card + Tooltip，绝不嵌套在行 button 内），Bot 主工位严格免疫
  const botButtonMatch = html.match(/<button[^>]*data-profile="default"[\s\S]*?<\/button>/);
  assert.ok(botButtonMatch);
  assert.equal(botButtonMatch[0].includes('data-row-hover-action='), false, 'Bot 行绝不可渲染完成/恢复操作钮');
  assert.match(botButtonMatch[0], /\bhover:bg-card-hover\/80\b/, '无 hoverAction 的 Bot 行保留自身 hover 底色');
  const sessionButtonBlocks = html.match(/<button[^>]*class="[^"]*session-item[^"]*"[^>]*>[\s\S]*?<\/button>/g) || [];
  assert.ok(sessionButtonBlocks.length > 0);
  assert.equal(
    sessionButtonBlocks.some((block) => block.includes('data-row-hover-action=')),
    false,
    '完成按钮必须作为兄弟 button 渲染，严禁嵌套交互元素',
  );
  const inactiveSessionBlocks = sessionButtonBlocks.filter((block) => !block.includes('active bg-card-active'));
  assert.ok(inactiveSessionBlocks.length > 0);
  assert.ok(
    inactiveSessionBlocks.every((block) => block.includes('group-hover:bg-card-hover/80')),
    '带 hover 操作钮的非选中会话行必须随外层 group 高亮，避免移入图标时整行背景闪灭',
  );
  const doneHoverBtns = html.match(/<button[^>]*data-row-hover-action="done"[^>]*>[\s\S]*?<\/button>/g) || [];
  assert.ok(doneHoverBtns.length > 0);
  for (const btnHtml of doneHoverBtns) {
    assert.match(btnHtml, /\bsize-6\b/);
    assert.match(btnHtml, /\brounded-card\b/);
    assert.match(btnHtml, /\bafter:-inset-1\b/);
    assert.match(btnHtml, /\btop-1\b/);
    assert.match(btnHtml, /\bright-2\b/);
    assert.match(btnHtml, /\bopacity-0\b/);
    assert.match(btnHtml, /\bgroup-hover:opacity-100\b/);
    assert.match(btnHtml, /\bpointer-events-none\b/);
    assert.match(btnHtml, /\bgroup-hover:pointer-events-auto\b/);
    assert.ok(btnHtml.includes('data-tooltip="标记已完成"'), '完成图标必须接入全局 Tooltip');
    assert.ok(btnHtml.includes('data-tooltip-placement="top"'));
    assert.ok(btnHtml.includes('<svg'), '完成按钮必须渲染纯 SVG 图标');
    assert.equal(btnHtml.includes('<span>'), false, '完成按钮不得渲染内联文字胶囊');
  }
  const restoreHoverBtns = html.match(/<button[^>]*data-row-hover-action="restore"[^>]*>[\s\S]*?<\/button>/g) || [];
  assert.equal(restoreHoverBtns.length, 3, '已完成区群聊（1）与会话（2）均应渲染恢复图标按钮');
  const restoreGroupBtn = restoreHoverBtns.find((btnHtml) => btnHtml.includes('已完成群聊'));
  const restoreSessionBtn = restoreHoverBtns.find((btnHtml) => btnHtml.includes('已收工任务'));
  assert.ok(restoreGroupBtn && restoreSessionBtn);
  assert.match(restoreGroupBtn, /\btop-1\b/, '双行已完成群聊恢复图标锚定在 Row 1 顶部');
  assert.match(restoreSessionBtn, /\btop-1\/2\b/, 'compact 单行已完成会话恢复图标垂直居中');
  assert.ok(restoreSessionBtn.includes('-translate-y-1/2'));
  for (const btnHtml of restoreHoverBtns) {
    assert.ok(btnHtml.includes('data-tooltip="恢复进行中"'), '恢复图标必须接入全局 Tooltip');
    assert.ok(btnHtml.includes('data-tooltip-placement="top"'));
    assert.equal(btnHtml.includes('<span>'), false, '恢复按钮不得渲染内联文字胶囊');
  }
  const addFldBtnMatch = html.match(/<button[^>]*data-testid="rail-container-add-fld-1"[^>]*>/);
  assert.ok(addFldBtnMatch);
  assert.match(addFldBtnMatch[0], /\bafter:-inset-1\b/);
  assert.match(addFldBtnMatch[0], /\brounded-card\b/);

  // 3b. 多网关双行会话的 Row 2 网关徽标不再随 hover 隐藏（top-1 size-6 图标不与其重叠）
  const multiGwHtml = renderLeftRailHtml({
    ...orgInput,
    sessions: [
      { id: 's-gw', title: '多网关双行会话', preview: 'gw preview', botName: 'default', gatewayId: 'gw-1', gatewayLabel: 'prod-gw', timestamp: NOW - 3_000, activityState: 'read' },
    ],
    gatewayCount: 2,
    showGatewayBadge: true,
  });
  const gwRowMatch = multiGwHtml.match(/<button[^>]*data-id="s-gw"[\s\S]*?<\/button>/);
  assert.ok(gwRowMatch);
  const badgeIdx = gwRowMatch[0].indexOf('data-gateway-badge="prod-gw"');
  assert.ok(badgeIdx > -1, '多网关双行会话必须渲染网关徽标');
  const badgeSliceStart = Math.max(0, badgeIdx - 80);
  assert.equal(
    gwRowMatch[0].slice(badgeSliceStart, badgeIdx).includes('group-hover:invisible'),
    false,
    'Row 2 网关徽标不与 Row 1 图标重叠，hover 时不得再隐藏',
  );

  // 4. 右键菜单：同时呈现活跃项目 (prj:) 与自定义文件夹，且允许移出当前归属（含项目归属解绑）
  const prjGroupMenuHtml = renderContextMenu({
    x: 0,
    y: 0,
    targetType: 'group',
    targetId: 'g-proj',
    targetName: '项目群聊',
    currentContainerId: 'prj:p-flux',
    projects: [{ id: 'p-flux', name: 'FluxProject' }],
    folders: [{ id: 'fld-1', name: '紧急修复' }],
  });
  assert.ok(prjGroupMenuHtml.includes('data-action="move-folder:prj:p-flux"'), '会话/群聊右键菜单必须呈现活跃项目');
  assert.ok(prjGroupMenuHtml.includes('ctx-item--active'), '当前归属项目项必须高亮勾选');
  assert.ok(prjGroupMenuHtml.includes('move-folder:__unassign__'), '项目归属项也允许移出回到默认列表');
  const fldSessionMenuHtml = renderContextMenu({
    x: 0,
    y: 0,
    targetType: 'session',
    targetId: 's-1',
    targetName: '会话',
    currentContainerId: 'fld-1',
    projects: [{ id: 'p-flux', name: 'FluxProject' }],
    folders: [{ id: 'fld-1', name: '紧急修复' }],
  });
  assert.ok(fldSessionMenuHtml.includes('move-folder:__unassign__'));
  assert.ok(fldSessionMenuHtml.includes('move-folder:prj:p-flux'));
  const botMenuHtml = renderContextMenu({
    x: 0,
    y: 0,
    targetType: 'bot',
    targetId: 'default',
    targetName: 'Default',
    projects: [{ id: 'p-flux', name: 'FluxProject' }],
    folders: [{ id: 'fld-1', name: '紧急修复' }],
  });
  assert.equal(botMenuHtml.includes('new-folder'), false, 'Bot 右键菜单严禁出现新建文件夹');
  assert.equal(botMenuHtml.includes('move-folder:'), false, 'Bot 右键菜单严禁出现移动到文件夹');

  // 4. 底部已完成区默认折叠且禁止显示数字角标；项目/文件夹/已完成区箭头位于右侧且仅 hover 显隐
  assert.match(html, /data-section="done"[^>]*data-expanded="false"/);
  assert.equal(/>已完成\s*\(\d+\)/.test(html), false, '已完成标题严禁附带计数数字');
  const fldTriggerMatch = html.match(/<button[^>]*aria-controls="rail-container-list-fld-1"[^>]*>[\s\S]*?<\/button>/);
  assert.ok(fldTriggerMatch);
  assert.ok(fldTriggerMatch[0].indexOf('>重要收件箱<') < fldTriggerMatch[0].indexOf('flux-grouped-section__chevron'));
  assert.match(fldTriggerMatch[0], /\bopacity-0\b/);
  assert.match(fldTriggerMatch[0], /\bgroup-hover:opacity-100\b/);
  const doneTriggerMatch = html.match(/<button[^>]*id="rail-done-accordion-trigger"[^>]*>[\s\S]*?<\/button>/);
  assert.ok(doneTriggerMatch);
  assert.ok(doneTriggerMatch[0].indexOf('>已完成<') < doneTriggerMatch[0].indexOf('flux-grouped-section__chevron'));
  assert.match(doneTriggerMatch[0], /\bopacity-0\b/);
  assert.match(doneTriggerMatch[0], /\bgroup-hover:opacity-100\b/);

  // 5. 搜索命中时自动展开已完成区，关闭开关则彻底隐藏
  const searchHtml = renderLeftRailHtml({ ...orgInput, searchQuery: '已收工' });
  assert.match(searchHtml, /data-section="done"[^>]*data-expanded="true"/);

  const hiddenDoneHtml = renderLeftRailHtml({ ...orgInput, showDoneSection: false });
  assert.equal(hiddenDoneHtml.includes('data-section="done"'), false);
});

test('会话、群聊与 Bot 行有活动状态时让出时间：状态独占标题行右缘，已读行仍显示时间', () => {
  setLocale('zh-CN');
  const html = renderLeftRailHtml({
    layout: 'grouped',
    activeSessionId: '',
    sessions: SESSIONS,
    profileName: 'default',
    profiles: PROFILES,
    groups: GROUPS,
    searchQuery: '',
    collapsed: false,
    isBotsGroupExpanded: true,
    isGroupsGroupExpanded: true,
    isSessionsGroupExpanded: true,
  });

  const rowOf = (marker) => {
    const start = html.indexOf(marker);
    assert.ok(start > -1, `必须渲染 ${marker} 对应的行`);
    return html.slice(start, html.indexOf('</button>', start));
  };

  const runningRow = rowOf('data-id="s-wang"');
  assert.ok(runningRow.includes('activity-pulse-indicator'), '运行中会话必须渲染执行状态');
  assert.ok(runningRow.includes('执行中'));
  assert.equal(runningRow.includes('<time'), false, '运行中会话不得再显示时间');

  const unreadRow = rowOf('data-id="s-orphan"');
  assert.ok(unreadRow.includes('activity-unread-badge'), '未读完成会话必须渲染已完成状态');
  assert.ok(unreadRow.includes('已完成'));
  assert.equal(unreadRow.includes('<time'), false, '未读完成会话不得再显示时间');

  const readRow = rowOf('data-id="s-default"');
  assert.equal(readRow.includes('flux-cloud-indicator'), false, '已读会话不得渲染活动状态');
  assert.ok(readRow.includes('<time'), '已读会话必须保留时间');

  const runningBotRow = rowOf('data-profile="arch-wang"');
  assert.ok(runningBotRow.includes('activity-pulse-indicator'), '运行中 Bot 行必须渲染状态');
  assert.equal(runningBotRow.includes('<time'), false, '运行中 Bot 行不得再显示时间');

  const readBotRow = rowOf('data-profile="default"');
  assert.ok(readBotRow.includes('<time'), '已读 Bot 行必须保留时间');

  const runningGroupRow = rowOf('data-room-id="room-1"');
  assert.ok(runningGroupRow.includes('activity-pulse-indicator'), '运行中群聊行必须渲染状态');
  assert.equal(runningGroupRow.includes('<time'), false, '运行中群聊行不得再显示时间');

  const readGroupRow = rowOf('data-room-id="room-2"');
  assert.ok(readGroupRow.includes('<time'), '已读群聊行必须保留时间');
});

test('groupedLeftRailModel 已完成行时间回退与 RailEntityRow 悬停操作图标/位置/事件拦截', () => {
  setLocale('zh-CN');
  const model = buildGroupedLeftRailModel({
    activeSessionId: '',
    profiles: PROFILES,
    groups: [],
    sessions: [
      { id: 'arch-ts', title: 'Arch TS', botName: 'default', timestamp: NOW - 60_000, time: 'raw', isArchived: true },
      { id: 'arch-str', title: 'Arch Str', botName: 'default', timestamp: 0, time: '昨天', isArchived: true },
      { id: 'arch-empty', title: 'Arch Empty', botName: 'default', timestamp: 0, time: '', isArchived: true },
    ],
    profileName: 'default',
    searchQuery: '',
    nowMs: NOW,
  });
  const byId = new Map(model.archivedSessions.map((i) => [i.id, i]));
  assert.ok(byId.get('arch-ts')?.timeText.length > 0);
  assert.equal(byId.get('arch-str')?.timeText, '昨天');
  assert.equal(byId.get('arch-empty')?.timeText, '');

  const makeHoverEl = (props) =>
    RailEntityRow({
      entityKind: 'session',
      title: 'Test',
      active: false,
      onClick: () => {},
      ...props,
    });

  let actionCalls = 0;
  let prevented = 0;
  let stopped = 0;
  const secondRowTree = makeHoverEl({
    compact: false,
    subtitle: 'Sub',
    hoverAction: { icon: 'done', label: 'Done', ariaLabel: 'Done', onAction: () => { actionCalls += 1; } },
  });
  const findBtn = (node, pred) => {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const c of node) {
        const hit = findBtn(c, pred);
        if (hit) return hit;
      }
      return null;
    }
    if (pred(node)) return node;
    return findBtn(node.props?.children, pred);
  };
  const doneBtn = findBtn(secondRowTree, (n) => n.props?.['data-row-hover-action'] === 'done');
  assert.ok(doneBtn);
  assert.ok(String(doneBtn.props.className).includes('top-1 '));
  doneBtn.props.onContextMenu({ preventDefault: () => { prevented += 1; }, stopPropagation: () => { stopped += 1; } });
  doneBtn.props.onClick({ stopPropagation: () => { stopped += 1; } });
  assert.equal(prevented, 1);
  assert.equal(stopped, 2);
  assert.equal(actionCalls, 1);

  const singleRowHtml = renderToStaticMarkup(
    React.createElement(RailEntityRow, {
      entityKind: 'session',
      title: 'Restore',
      active: false,
      compact: true,
      subtitle: 'Hidden when compact',
      hoverAction: { icon: 'restore', label: 'Restore', ariaLabel: 'Restore', onAction: () => {} },
      onClick: () => {},
    }),
  );
  assert.match(singleRowHtml, /data-row-hover-action="restore"/);
  assert.match(singleRowHtml, /top-1\/2 -translate-y-1\/2/);

  // GroupedBotRow / GroupedGroupRow / GroupedSessionRow memo compare 覆盖全部比较字段
  const groupedModel = buildGroupedLeftRailModel({
    activeSessionId: 's-wang',
    sessions: SESSIONS,
    profileName: 'default',
    profiles: PROFILES,
    groups: GROUPS,
    searchQuery: '',
    gatewayCount: 2,
    showGatewayBadge: true,
    showRowSubtitle: false,
    collapsed: { bots: false, groups: false, sessions: false },
    nowMs: NOW,
  });
  const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const prevH = internals.H;
  let railElTree;
  internals.H = {
    useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
    useRef: (init) => ({ current: init }),
    useMemo: (f) => f(),
    useEffect() {},
    useLayoutEffect() {},
    useCallback: (f) => f,
  };
  try {
    railElTree = GroupedLeftRail({
      groupedModel,
      collapsed: false,
      searchQuery: '',
      groupAvatars: PROFILES,
      activityVariant: 'surf-ribbon',
      onSearchChange: () => {},
      onToggleBots: () => {},
      onToggleGroups: () => {},
      onToggleSessions: () => {},
      onSelectBot: () => {},
      onSelectGroup: () => {},
      onSelectSession: () => {},
      onOpenBotMenu: () => {},
      onOpenGroupMenu: () => {},
      onOpenSessionMenu: () => {},
      onConfirmGroupRename: () => {},
      onCancelGroupRename: () => {},
    });
  } finally {
    internals.H = prevH;
  }
  const memoNodes = [];
  const walkMemo = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(walkMemo); return; }
    if (typeof n.type === 'object' && n.type?.$$typeof === Symbol.for('react.memo') && typeof n.type.compare === 'function') {
      memoNodes.push(n);
    }
    if (n.props?.children) walkMemo(n.props.children);
  };
  walkMemo(railElTree);
  const botEl = memoNodes.find((n) => n.props?.row?.kind === 'bot' || 'isDefault' in (n.props?.row?.profile ?? {}));
  const grpEl = memoNodes.find((n) => n.props?.row?.kind === 'group');
  const sesEl = memoNodes.find((n) => n.props?.row?.kind === 'session');
  assert.ok(botEl && grpEl && sesEl, '必须渲染 GroupedBotRow / GroupedGroupRow / GroupedSessionRow memo 节点');

  assert.equal(botEl.type.compare({ ...botEl.props }, { ...botEl.props }), true);
  assert.equal(botEl.type.compare({ ...botEl.props }, { ...botEl.props, row: { ...botEl.props.row } }), false);
  assert.equal(botEl.type.compare({ ...botEl.props }, { ...botEl.props, isMultiGateway: !botEl.props.isMultiGateway }), false);
  assert.equal(botEl.type.compare({ ...botEl.props }, { ...botEl.props, showRowSubtitle: !botEl.props.showRowSubtitle }), false);
  assert.equal(botEl.type.compare({ ...botEl.props }, { ...botEl.props, activityVariant: 'torus-mesh' }), false);

  assert.equal(grpEl.type.compare({ ...grpEl.props }, { ...grpEl.props }), true);
  assert.equal(grpEl.type.compare({ ...grpEl.props }, { ...grpEl.props, showRowSubtitle: !grpEl.props.showRowSubtitle }), false);

  assert.equal(sesEl.type.compare({ ...sesEl.props }, { ...sesEl.props }), true);
  assert.equal(sesEl.type.compare({ ...sesEl.props }, { ...sesEl.props, showRowSubtitle: !sesEl.props.showRowSubtitle }), false);
});
