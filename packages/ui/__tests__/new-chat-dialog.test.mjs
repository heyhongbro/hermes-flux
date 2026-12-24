/**
 * 新建会话弹窗纯模型与 React 渲染契约测试（NewChatDialog + newChatModel）。
 *
 * 【测试覆盖】
 *   1. resolveDefaultBotName / resolveInitialGroupMembers / toggleGroupMember / buildAutoGroupTitle 边界、大小写去重；
 *   2. buildNewChatSubmitPayload：单聊省略标题/首句构造、群聊 <2 成员拦截、>=2 成员构包；
 *   3. NewChatDialog SSR 渲染：关闭态返回空、第一步直选 Agent 即生效（无标题框/输入框/确认按钮）+ 底部「发起多智能体群聊」入口、
 *      第二步多选成员 + 返回钮 + 确认创建、断线状态离线提示、无 profile 时回落默认助手、英文文案切换。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BotSelector,
  NewChatDialog,
  buildAutoGroupTitle,
  createNewChatSubmitGate,
  resolveDefaultBotName,
  resolveInitialGroupMembers,
  resolveValidProjectId,
  shouldSubmitNewChatComposerKey,
  sortNewChatProfiles,
  stabilizeNewChatProfileOrder,
  syncDialogSelectionOnProfiles,
  toggleGroupMember,
  buildNewChatSubmitPayload,
  setLocale,
} from '../dist/index.js';
import { Button } from '../dist/components-react/primitives/Button.js';
import { Tooltip } from '../dist/components-react/primitives/Tooltip.js';
import { CollageAvatar } from '../dist/components-react/RailEntityRow.js';

function expandNewChatTree(node) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(expandNewChatTree);
  let curr = node;
  while (
    curr &&
    typeof curr === 'object' &&
    (curr.type === BotSelector ||
      curr.type === Button ||
      curr.type === Tooltip ||
      curr.type?.name === 'BotMiniAvatar')
  ) {
    curr = curr.type(curr.props);
  }
  if (curr && typeof curr === 'object' && curr.props?.children) {
    return { ...curr, props: { ...curr.props, children: expandNewChatTree(curr.props.children) } };
  }
  return curr;
}

const PROFILES = [
  { name: 'default', displayName: 'Default 助理', description: '全能中枢', isDefault: true },
  { name: 'arch-wang', displayName: '架构老王', description: '分布式架构专家', isDefault: false },
  { name: 'qa-li', displayName: '测试小李', description: '质量守门员', isDefault: false },
];

const NOOP_ACTIONS = {
  onClose: () => {},
  onModeChange: () => {},
  onSubmit: () => {},
};

test('桌面新建会话在第 5 位 Agent 时扩宽，单聊和群聊保持相同布局与顺序', () => {
  for (const initialMode of ['solo', 'group']) {
    for (const count of [4, 5, 10]) {
      const profiles = Array.from({ length: count }, (_, i) => ({ name: 'agent-' + i }));
      const html = renderToStaticMarkup(React.createElement(NewChatDialog, {
        snapshot: { isOpen: true, initialMode, profiles, projects: [], gatewayConnected: true },
        actions: NOOP_ACTIONS,
      }));
      const dialog = html.match(/role="dialog"[^>]+/)[0];
      assert.match(dialog, count < 5 ? /max-w-flow/ : /max-w-180/);
      assert.equal(html.includes('md:grid-cols-2'), count >= 5);
      assert.deepEqual(Array.from(html.matchAll(/data-new-chat-(?:member|bot)="([^"]+)"/g), match => match[1]),
        profiles.map(profile => profile.name));
    }
  }
});

test('newChatModel 纯函数：默认 BOT、初始群成员、勾选去重、自动群名生成与提交载荷构造', () => {
  assert.equal(resolveDefaultBotName(PROFILES, 'ARCH-WANG'), 'arch-wang');
  assert.equal(resolveDefaultBotName(PROFILES, 'nonexistent'), 'default');
  assert.equal(resolveDefaultBotName([{ name: 'only', displayName: 'Only' }], ''), 'only');
  assert.equal(resolveDefaultBotName([], 'fallback'), 'fallback');
  assert.equal(resolveDefaultBotName([], ''), 'default');

  assert.deepEqual(resolveInitialGroupMembers(PROFILES, 'qa-li'), ['qa-li', 'default']);
  assert.deepEqual(resolveInitialGroupMembers([{ name: 'solo', displayName: 'Solo' }], ''), ['solo']);
  assert.deepEqual(resolveInitialGroupMembers([], ''), []);

  assert.deepEqual(toggleGroupMember(['default'], 'arch-wang'), ['default', 'arch-wang']);
  assert.deepEqual(toggleGroupMember(['default', 'arch-wang'], 'ARCH-WANG'), ['default']);
  assert.deepEqual(toggleGroupMember(['default'], '   '), ['default']);

  assert.equal(buildAutoGroupTitle([], PROFILES, '新研讨群聊'), '新研讨群聊');
  assert.equal(buildAutoGroupTitle(['   '], PROFILES, '新研讨群聊'), '新研讨群聊');
  assert.equal(buildAutoGroupTitle(['default', 'ARCH-WANG'], PROFILES, '新研讨群聊'), 'Default 助理 · 架构老王');
  assert.equal(
    buildAutoGroupTitle(['default', 'arch-wang', 'qa-li'], PROFILES, '新研讨群聊'),
    'Default 助理 · 架构老王 · 测试小李',
  );
  assert.equal(
    buildAutoGroupTitle(['default', 'arch-wang', 'qa-li', 'ops-zhao', 'Default'], PROFILES, '新研讨群聊'),
    'Default 助理 · 架构老王 · 测试小李 +1',
  );

  assert.deepEqual(
    buildNewChatSubmitPayload({
      mode: 'solo',
      selectedBot: 'arch-wang',
      selectedMembers: [],
      projectId: 'proj-1',
    }),
    {
      ok: true,
      payload: {
        mode: 'solo',
        agent: 'arch-wang',
        members: [],
        title: '',
        projectId: 'proj-1',
        firstMessage: '',
      },
    },
  );

  assert.deepEqual(
    buildNewChatSubmitPayload({
      mode: 'group',
      selectedBot: 'default',
      selectedMembers: ['default', 'DEFAULT'],
      title: '仅一人无效群',
      firstMessage: '',
    }),
    { ok: false, reason: 'need-two-members' },
  );

  assert.deepEqual(
    buildNewChatSubmitPayload({
      mode: 'group',
      selectedBot: 'default',
      selectedMembers: ['default', 'arch-wang', 'Default'],
      title: '  Default 助理 · 架构老王  ',
      projectId: 'proj-group-1',
      firstMessage: '',
    }),
    {
      ok: true,
      payload: {
        mode: 'group',
        agent: 'default',
        members: ['default', 'arch-wang'],
        title: 'Default 助理 · 架构老王',
        projectId: 'proj-group-1',
        firstMessage: '',
      },
    },
  );
});

test('NewChatDialog 渲染：两步极简选角/建群工作流（无手填名称框）、离线防护与多语言切换', () => {
  setLocale('zh-CN');

  const closed = renderToStaticMarkup(
    React.createElement(NewChatDialog, {
      snapshot: {
        isOpen: false,
        initialMode: 'solo',
        profiles: PROFILES,
        projects: [],
        selectedProfile: 'default',
        gatewayConnected: true,
      },
      actions: NOOP_ACTIONS,
    }),
  );
  assert.equal(closed, '', '关闭态不得输出任何 DOM');

  const soloWithProjects = renderToStaticMarkup(
    React.createElement(NewChatDialog, {
      snapshot: {
        isOpen: true,
        initialMode: 'solo',
        profiles: PROFILES,
        projects: [{ id: 'p1', name: 'Flux Repo', path: '/repo' }],
        selectedProfile: 'arch-wang',
        selectedProjectId: 'p1',
        gatewayConnected: true,
      },
      actions: NOOP_ACTIONS,
    }),
  );
  assert.ok(soloWithProjects.includes('data-testid="new-chat-dialog"'));
  assert.ok(soloWithProjects.includes('data-mode="solo"'));
  assert.match(soloWithProjects, /role="dialog"[^>]*\bmax-w-flow\b/);
  assert.match(soloWithProjects, /<footer[^>]*>[\s\S]*data-testid="new-chat-start-group"[\s\S]*<\/footer>/);
  assert.ok(soloWithProjects.includes('data-new-chat-bot="default"'));
  assert.ok(soloWithProjects.includes('data-new-chat-bot="arch-wang"'));
  assert.ok(soloWithProjects.includes('data-testid="new-chat-start-group"'), '单聊列表底部必须提供发起多智能体群聊入口');
  assert.ok(soloWithProjects.includes('选择智能体'));
  assert.ok(soloWithProjects.includes('发起多智能体群聊'));
  assert.ok(soloWithProjects.includes('id="new-chat-project-select"'), '有项目时应保留工作区选择器');
  assert.ok(soloWithProjects.includes('data-tooltip="关闭新建窗口"'), '关闭按钮必须消费 Tooltip');
  assert.equal(soloWithProjects.includes('title="关闭新建窗口"'), false, '严禁渲染原生 title 黑块');
  assert.equal(soloWithProjects.includes('id="new-chat-title-input"'), false, '不再要求填写会话名称');
  assert.equal(soloWithProjects.includes('id="new-chat-composer-input"'), false, '不再在弹窗内放置额外输入框');
  assert.equal(soloWithProjects.includes('data-testid="new-chat-submit-btn"'), false, '点击 Agent 即生效，不得有确认按钮');
  assert.equal(soloWithProjects.includes('点击即可开启新对话'), false, '不得渲染冗余点击引导文案');
  assert.ok(soloWithProjects.includes('全能中枢'), '真实自定义简介必须保留展示');

  const soloOfflineEmpty = renderToStaticMarkup(
    React.createElement(NewChatDialog, {
      snapshot: {
        isOpen: true,
        initialMode: 'solo',
        profiles: [],
        projects: [],
        selectedProfile: '',
        gatewayConnected: false,
      },
      actions: NOOP_ACTIONS,
    }),
  );
  assert.match(soloOfflineEmpty, /<button(?=[^>]*id="new-chat-project-select")(?=[^>]*\sdisabled="")[^>]*>/);
  assert.ok(soloOfflineEmpty.includes('当前未连接网关'), '断线时必须提示网关未连接');
  assert.ok(soloOfflineEmpty.includes('data-new-chat-bot="default"'), '无 profile 时应兜底展示 Default 助理');
  assert.ok(
    /disabled=""[^>]*data-new-chat-bot="default"|data-new-chat-bot="default"[^>]*disabled=""/.test(soloOfflineEmpty),
    '断线时 Agent 直选按钮必须禁用',
  );

  const groupView = renderToStaticMarkup(
    React.createElement(NewChatDialog, {
      snapshot: {
        isOpen: true,
        initialMode: 'group',
        profiles: PROFILES,
        projects: [],
        selectedProfile: 'default',
        gatewayConnected: true,
      },
      actions: NOOP_ACTIONS,
    }),
  );
  assert.ok(groupView.includes('data-mode="group"'));
  assert.match(groupView, /role="dialog"[^>]*\bmax-w-flow\b/);
  assert.match(groupView, /<button[^>]*data-variant="outline"[^>]*data-action-size="true"[^>]*>取消<\/button>/);
  assert.ok(groupView.includes('data-testid="new-chat-back-btn"'), '群聊步必须提供返回上一步按钮');
  assert.ok(groupView.includes('data-tooltip="返回"'), '返回按钮必须消费 Tooltip');
  assert.ok(groupView.includes('data-tooltip="关闭新建窗口"'), '群聊关闭按钮必须消费 Tooltip');
  assert.equal(groupView.includes('title="关闭新建窗口"'), false, '群聊关闭按钮严禁渲染原生 title');
  assert.ok(groupView.includes('data-new-chat-member="default"'));
  assert.ok(groupView.includes('data-new-chat-member="arch-wang"'));
  assert.ok(groupView.includes('选择群聊成员'));
  assert.ok(groupView.includes('确认创建'));
  assert.ok(groupView.includes('至少选 2 位智能体'), '初始未选满 2 人时必须提示最少人数');
  assert.ok(
    /disabled=""[^>]*data-testid="new-chat-submit-btn"|data-testid="new-chat-submit-btn"[^>]*disabled=""/.test(groupView),
    '未选满 2 人时确认创建按钮必须禁用',
  );
  assert.equal(groupView.includes('id="new-chat-title-input"'), false, '群聊步同样不得出现名称输入框');
  assert.equal(groupView.includes('id="new-chat-composer-input"'), false, '群聊步不得出现开场白输入框');

  setLocale('en-US');
  const enSoloHtml = renderToStaticMarkup(
    React.createElement(NewChatDialog, {
      snapshot: {
        isOpen: true,
        initialMode: 'solo',
        profiles: PROFILES,
        projects: [],
        selectedProfile: 'default',
        gatewayConnected: true,
      },
      actions: NOOP_ACTIONS,
    }),
  );
  assert.ok(enSoloHtml.includes('New conversation'));
  assert.ok(enSoloHtml.includes('Choose an agent'));
  assert.ok(enSoloHtml.includes('Start group chat'));
  assert.equal(enSoloHtml.includes('Click to start a new conversation'), false, '英文模式同样不得渲染冗余占位文案');

  const enGroupHtml = renderToStaticMarkup(
    React.createElement(NewChatDialog, {
      snapshot: {
        isOpen: true,
        initialMode: 'group',
        profiles: PROFILES,
        projects: [],
        selectedProfile: 'default',
        gatewayConnected: true,
      },
      actions: NOOP_ACTIONS,
    }),
  );
  assert.ok(enGroupHtml.includes('Select group members'));
  assert.ok(enGroupHtml.includes('Create group'));
  setLocale('zh-CN');

  // 0 成员 CollageAvatar 必须渲染 SVG，严禁回退原生 👥 emoji
  const emptyCollageHtml = renderToStaticMarkup(
    React.createElement(CollageAvatar, { members: [], profiles: PROFILES, size: 36 }),
  );
  assert.ok(emptyCollageHtml.includes('<svg'), '0 成员拼贴头像必须渲染 SVG 矢量图标');
  assert.equal(emptyCollageHtml.includes('👥'), false, '严禁使用原生 👥 emoji');
});

test('newChatModel 交互纯函数：IME/Shift+Enter 防误触、项目有效性校验与冷启动 profiles 同步', () => {
  // 1. shouldSubmitNewChatComposerKey 四象限
  assert.equal(
    shouldSubmitNewChatComposerKey({ key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13, canSubmit: true }),
    true,
  );
  assert.equal(
    shouldSubmitNewChatComposerKey({ key: 'Enter', shiftKey: true, isComposing: false, keyCode: 13, canSubmit: true }),
    false,
    'Shift+Enter 仅换行不得提交',
  );
  assert.equal(
    shouldSubmitNewChatComposerKey({ key: 'Enter', shiftKey: false, isComposing: true, keyCode: 13, canSubmit: true }),
    false,
    'IME isComposing 期间按 Enter 不得提交',
  );
  assert.equal(
    shouldSubmitNewChatComposerKey({ key: 'Enter', shiftKey: false, isComposing: false, keyCode: 229, canSubmit: true }),
    false,
    'Chromium keyCode=229 组合键输入不得提交',
  );
  assert.equal(
    shouldSubmitNewChatComposerKey({ key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13, canSubmit: false }),
    false,
    '未连接或人数不足禁发时 Enter 不得提交',
  );

  // 2. resolveValidProjectId
  assert.equal(resolveValidProjectId([{ id: 'p1', name: 'P1' }], 'p1'), 'p1');
  assert.equal(resolveValidProjectId([{ id: 'p1', name: 'P1' }], 'deleted-p'), '');
  assert.equal(resolveValidProjectId([], 'p1'), '');

  // 3. syncDialogSelectionOnProfiles：异步拉回后未触碰时自动补全，已触碰时不覆盖用户选择
  assert.deepEqual(
    syncDialogSelectionOnProfiles({
      profiles: PROFILES,
      selectedProfile: 'arch-wang',
      currentBot: 'default',
      currentMembers: [],
      userTouched: false,
    }),
    { nextMembers: ['arch-wang', 'default'] },
  );
  assert.deepEqual(
    syncDialogSelectionOnProfiles({
      profiles: PROFILES,
      selectedProfile: 'arch-wang',
      currentBot: 'stale-bot',
      currentMembers: ['stale-bot'],
      userTouched: false,
    }),
    { nextBot: 'arch-wang', nextMembers: ['arch-wang', 'default'] },
  );
  assert.deepEqual(
    syncDialogSelectionOnProfiles({
      profiles: PROFILES,
      selectedProfile: 'arch-wang',
      currentBot: 'qa-li',
      currentMembers: ['qa-li'],
      userTouched: true,
    }),
    {},
    '用户手动修改后不得再被异步 profiles 覆盖',
  );

  // 4. createNewChatSubmitGate：并发重入互斥、令牌校验与跨周期 stale finally 隔离
  const gate = createNewChatSubmitGate();
  assert.equal(gate.isBusy(), false);
  const t1 = gate.begin();
  assert.equal(typeof t1, 'number');
  assert.equal(gate.isBusy(), true);
  assert.equal(gate.begin(), null, '在途提交期间重复点击必须被拦截');
  assert.equal(gate.end(t1 + 99), false, '不匹配的令牌不得错误解锁');
  assert.equal(gate.isBusy(), true);
  gate.reset();
  assert.equal(gate.isBusy(), false);
  const t2 = gate.begin();
  assert.notEqual(t2, t1);
  assert.equal(gate.end(t1), false, '关窗重开前在途请求 t1 的迟到 finally 绝不能解开新请求 t2');
  assert.equal(gate.isBusy(), true);
  assert.equal(gate.end(t2), true);
  assert.equal(gate.isBusy(), false);
});

test('新建会话始终展示项目入口，仅有活跃项目时启用选择', () => {
  setLocale('zh-CN');
  const onlyArchivedHtml = renderToStaticMarkup(
    React.createElement(NewChatDialog, {
      snapshot: {
        isOpen: true,
        initialMode: 'solo',
        profiles: PROFILES,
        projects: [{ id: 'arch-1', name: '已归档项目', path: '/old', archived: true }],
        selectedProfile: 'default',
        gatewayConnected: true,
      },
      actions: NOOP_ACTIONS,
    }),
  );
  assert.match(onlyArchivedHtml, /<button(?=[^>]*id="new-chat-project-select")(?=[^>]*\sdisabled="")[^>]*>/);
  assert.match(onlyArchivedHtml, />默认</);
  assert.doesNotMatch(onlyArchivedHtml, /已归档项目/);

  const mixedHtml = renderToStaticMarkup(
    React.createElement(NewChatDialog, {
      snapshot: {
        isOpen: true,
        initialMode: 'solo',
        profiles: PROFILES,
        projects: [
          { id: 'p-live', name: 'FluxLive', path: '/work/flux', archived: false },
          { id: 'p-arch', name: 'FluxOld', path: '/work/old', archived: true },
        ],
        selectedProfile: 'default',
        gatewayConnected: true,
      },
      actions: NOOP_ACTIONS,
    }),
  );
  assert.ok(mixedHtml.includes('id="new-chat-project-select"'));
  assert.doesNotMatch(mixedHtml, /<button(?=[^>]*id="new-chat-project-select")(?=[^>]*\sdisabled="")[^>]*>/);
  assert.ok(mixedHtml.includes('项目'));
  assert.ok(mixedHtml.includes('默认'));
  assert.equal(mixedHtml.includes('FluxOld'), false, '已归档项目不得出现在新建选择器');
  assert.equal(mixedHtml.includes('归属'), false);
  assert.equal(mixedHtml.includes('走网关默认配置'), false);

  const selectedProjHtml = renderToStaticMarkup(
    React.createElement(NewChatDialog, {
      snapshot: {
        isOpen: true,
        initialMode: 'solo',
        profiles: PROFILES,
        projects: [
          { id: 'p-live', name: 'FluxLive', path: '/work/flux', archived: false },
          { id: 'p-arch', name: 'FluxOld', path: '/work/old', archived: true },
        ],
        selectedProfile: 'default',
        selectedProjectId: 'p-live',
        gatewayConnected: true,
      },
      actions: NOOP_ACTIONS,
    }),
  );
  assert.ok(selectedProjHtml.includes('FluxLive'));

  const staleArchivedSelectionHtml = renderToStaticMarkup(
    React.createElement(NewChatDialog, {
      snapshot: {
        isOpen: true,
        initialMode: 'solo',
        profiles: PROFILES,
        projects: [
          { id: 'p-live', name: 'FluxLive', path: '/work/flux', archived: false },
          { id: 'p-arch', name: 'FluxOld', path: '/work/old', archived: true },
        ],
        selectedProfile: 'default',
        selectedProjectId: 'p-arch',
        gatewayConnected: true,
      },
      actions: NOOP_ACTIONS,
    }),
  );
  assert.equal(staleArchivedSelectionHtml.includes('FluxOld'), false, '选中已归档项目必须自动回退为「默认」');
  assert.ok(staleArchivedSelectionHtml.includes('默认'));

  setLocale('en-US');
  const enHtml = renderToStaticMarkup(
    React.createElement(NewChatDialog, {
      snapshot: {
        isOpen: true,
        initialMode: 'solo',
        profiles: PROFILES,
        projects: [{ id: 'p-live', name: 'FluxLive', path: '/work/flux' }],
        selectedProfile: 'default',
        gatewayConnected: true,
      },
      actions: NOOP_ACTIONS,
    }),
  );
  assert.ok(enHtml.includes('Project'));
  assert.ok(enHtml.includes('Default'));
  setLocale('zh-CN');
});

test('NewChatDialog 清除自定义文件夹绑定：点击 X 后提交载荷显式传 containerId: "" 且不回退旧目录', async () => {
  setLocale('zh-CN');
  // 1. buildNewChatSubmitPayload 保留显式传入的空 containerId，省略未传键
  const omittedOutcome = buildNewChatSubmitPayload({
    mode: 'solo',
    selectedBot: 'default',
    selectedMembers: [],
    projectId: '',
  });
  assert.equal(omittedOutcome.ok, true);
  assert.equal('containerId' in omittedOutcome.payload, false);

  const clearedOutcome = buildNewChatSubmitPayload({
    mode: 'solo',
    selectedBot: 'default',
    selectedMembers: [],
    projectId: '',
    containerId: '',
  });
  assert.equal(clearedOutcome.ok, true);
  assert.equal(clearedOutcome.payload.containerId, '', '显式清空时必须透传 containerId: ""');

  // 2. 运行真实 NewChatDialog 状态机：点击「移出当前文件夹」X 后再选 Bot，onSubmit 收到 containerId: ""
  const states = [];
  const refs = [];
  const memos = [];
  let sIdx = 0;
  let rIdx = 0;
  let mIdx = 0;
  const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const renderOnce = (elProps) => {
    sIdx = 0;
    rIdx = 0;
    mIdx = 0;
    const prevH = internals.H;
    internals.H = {
      useState(init) {
        const idx = sIdx++;
        if (idx >= states.length) states.push(typeof init === 'function' ? init() : init);
        return [
          states[idx],
          (next) => {
            states[idx] = typeof next === 'function' ? next(states[idx]) : next;
          },
        ];
      },
      useRef(init) {
        const idx = rIdx++;
        if (idx >= refs.length) refs.push({ current: init });
        return refs[idx];
      },
      useMemo(factory, deps) {
        const idx = mIdx++;
        if (idx >= memos.length) memos.push({ val: factory(), deps });
        else if (
          !deps ||
          !memos[idx].deps ||
          deps.length !== memos[idx].deps.length ||
          deps.some((d, i) => !Object.is(d, memos[idx].deps[i]))
        ) {
          memos[idx] = { val: factory(), deps };
        }
        return memos[idx].val;
      },
      useCallback(fn) {
        return fn;
      },
      useEffect() {},
      useLayoutEffect() {},
    };
    try {
      let node = NewChatDialog(elProps);
      if (node && typeof node.type === 'function') {
        node = node.type(node.props);
      }
      return expandNewChatTree(node);
    } finally {
      internals.H = prevH;
    }
  };
  const collectElements = (node, pred, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) {
      for (const child of node) collectElements(child, pred, out);
      return out;
    }
    if (pred(node)) out.push(node);
    if (node.props?.children) collectElements(node.props.children, pred, out);
    return out;
  };

  const submitted = [];
  const dialogProps = {
    snapshot: {
      isOpen: true,
      initialMode: 'solo',
      profiles: PROFILES,
      projects: [],
      folders: [{ id: 'fld-1', name: '紧急修复', order: 0 }],
      selectedProfile: 'default',
      selectedContainerId: 'fld-1',
      gatewayConnected: true,
    },
    actions: {
      onClose: () => {},
      onModeChange: () => {},
      onSubmit: async (payload) => {
        submitted.push(payload);
        return { ok: true };
      },
    },
  };

  let tree = renderOnce(dialogProps);
  const clearBtn = collectElements(tree, (n) => n.props?.['aria-label'] === '移出当前文件夹')[0];
  assert.ok(clearBtn, '必须渲染带移出文件夹无障碍标签的清除按钮');
  assert.ok(String(clearBtn.props.className).includes('size-7'));
  assert.ok(String(clearBtn.props.className).includes('rounded-card'));

  clearBtn.props.onClick();
  tree = renderOnce(dialogProps);
  assert.equal(collectElements(tree, (n) => n.props?.['aria-label'] === '移出当前文件夹').length, 0);
  const botBtn = collectElements(tree, (n) => n.props?.['data-new-chat-bot'] === 'default')[0];
  assert.ok(botBtn);
  await botBtn.props.onClick();
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].containerId, '', '解绑后提交必须显式携带 containerId: ""');
});

test('NewChatDialog 多网关平铺：不同实例同名 default BOT 互不冲突并各自携带 gatewayId 与实例微标', async () => {
  setLocale('zh-CN');
  const submitted = [];
  const multiProfiles = [
    { name: 'default', displayName: '大总管', gatewayId: 'gw-1', gatewayLabel: 'NodeA' },
    { name: 'default', displayName: '大总管', description: '   ', gatewayId: 'gw-2', gatewayLabel: 'NodeB' },
    { name: 'arch', displayName: '架构师', gatewayId: 'gw-2', gatewayLabel: 'NodeB' },
  ];
  const multiGateways = [
    { id: 'gw-1', label: 'NodeA', connected: true },
    { id: 'gw-2', label: 'NodeB', connected: false },
  ];
  const html = renderToStaticMarkup(
    React.createElement(NewChatDialog, {
      snapshot: {
        isOpen: true,
        initialMode: 'solo',
        profiles: multiProfiles,
        projects: [],
        selectedProfile: 'default',
        gatewayConnected: true,
        gateways: multiGateways,
      },
      actions: { onClose: () => {}, onSubmit: () => {} },
    }),
  );
  assert.equal(html.includes('new-chat-gateway-select'), false);
  assert.ok(html.includes('data-gateway-badge="NodeA"'));
  assert.ok(html.includes('data-gateway-badge="NodeB"'));
  assert.equal(html.includes('@NodeA'), false);
  assert.equal(html.includes('点击即可开启新对话'), false, '多网关无简介 BOT 也不得显示“点击即可开启新对话”');
  assert.equal(html.includes('>   <'), false, '纯空白 description 裁剪后不得渲染空白副标题节点');
  const nodeABadgeStart = html.indexOf('data-gateway-badge="NodeA"');
  const nodeABadgeEnd = html.indexOf('</button>', nodeABadgeStart);
  assert.equal(html.slice(nodeABadgeStart, nodeABadgeEnd).includes('lucide-wifi-off'), false, '在线网关 NodeA 微标不得标为离线');
  const nodeBBadgeStart = html.indexOf('data-gateway-badge="NodeB"');
  const nodeBBadgeEnd = html.indexOf('</button>', nodeBBadgeStart);
  assert.ok(html.slice(nodeBBadgeStart, nodeBBadgeEnd).includes('lucide-wifi-off'), '离线网关 NodeB 微标必须标为离线');

  // 单网关（即使 gateways 带 label）在单聊与群聊模式下都不渲染网关微标
  for (const singleMode of ['solo', 'group']) {
    const singleGwHtml = renderToStaticMarkup(
      React.createElement(NewChatDialog, {
        snapshot: {
          isOpen: true,
          initialMode: singleMode,
          profiles: [{ name: 'only', displayName: 'OnlyBot', gatewayId: 'gw-1', gatewayLabel: 'NodeA' }],
          projects: [],
          selectedProfile: 'only',
          gatewayConnected: true,
          gateways: [{ id: 'gw-1', label: 'NodeA', connected: true }],
        },
        actions: { onClose: () => {}, onSubmit: () => {} },
      }),
    );
    assert.equal(singleGwHtml.includes('data-gateway-badge='), false, `${singleMode} 单网关不得显示网关微标`);
  }

  // 方案 1A 确定性排序：不受 timestamp 与离线状态干扰，NodeA 在 NodeB 前、default 置顶
  const ordered = sortNewChatProfiles(
    [
      { name: 'zoe', displayName: 'Zoe', gatewayId: 'gw-2', gatewayLabel: 'NodeB', timestamp: 9999 },
      { name: 'default', displayName: '大总管', isDefault: true, gatewayId: 'gw-2', gatewayLabel: 'NodeB', timestamp: 10 },
      { name: 'alpha', displayName: 'Alpha', gatewayId: 'gw-1', gatewayLabel: 'NodeA', timestamp: 50, gatewayOffline: true },
      { name: 'default', displayName: '大总管', isDefault: true, gatewayId: 'gw-1', gatewayLabel: 'NodeA', timestamp: 1 },
    ],
    [
      { id: 'gw-1', label: 'NodeA', connected: false },
      { id: 'gw-2', label: 'NodeB', connected: true },
    ],
  );
  assert.deepEqual(
    ordered.map((p) => `${p.gatewayId}:${p.name}`),
    ['gw-1:default', 'gw-1:alpha', 'gw-2:default', 'gw-2:zoe'],
  );
  const fallbackOrdered = sortNewChatProfiles([
    { name: 'b', gatewayId: 'gw-z', gatewayLabel: 'Zeta' },
    { name: 'a', gatewayId: 'gw-a', gatewayLabel: 'Alpha' },
    { name: 'b2', gatewayId: 'gw-z2', gatewayLabel: 'Alpha' },
  ]);
  assert.equal(fallbackOrdered[0].gatewayId, 'gw-a');
  const frozen = stabilizeNewChatProfileOrder(
    [
      { name: 'a', gatewayId: 'gw-1' },
      { name: 'b', gatewayId: 'gw-1' },
      { name: 'newbie', gatewayId: 'gw-1' },
    ],
    ['gw-1::b', 'gw-1::a'],
  );
  assert.deepEqual(frozen.map((p) => p.name), ['b', 'a', 'newbie']);
  assert.deepEqual(stabilizeNewChatProfileOrder(ordered, []).length, 4);

  // 单聊智能体行不含右箭头（只有底部群聊入口保留右箭头），且网关标识居中作为行尾兄弟节点贴右对齐
  assert.match(html, /class="block truncate text-body font-medium text-foreground">大总管<\/span><\/span><span[^>]*data-gateway-badge="NodeA"/);
  const startGroupIdx = html.indexOf('data-testid="new-chat-start-group"');
  const listSectionHtml = html.slice(0, startGroupIdx);
  assert.equal(listSectionHtml.includes('lucide-chevron-right'), false, '单聊智能体行不得再渲染右箭头');
  assert.ok(html.slice(startGroupIdx).includes('lucide-chevron-right'), '底部发起多智能体群聊仍应保留右箭头');

  const groupHtml = renderToStaticMarkup(
    React.createElement(NewChatDialog, {
      snapshot: {
        isOpen: true,
        initialMode: 'group',
        profiles: multiProfiles,
        projects: [],
        selectedProfile: 'default',
        gatewayConnected: true,
        gateways: multiGateways,
      },
      actions: { onClose: () => {}, onSubmit: () => {} },
    }),
  );
  assert.match(groupHtml, /class="block truncate text-body font-medium text-foreground">大总管<\/span><\/span><span[^>]*data-gateway-badge="NodeB"/);
  const gNodeAStart = groupHtml.indexOf('data-gateway-badge="NodeA"');
  const gNodeAEnd = groupHtml.indexOf('</button>', gNodeAStart);
  assert.equal(groupHtml.slice(gNodeAStart, gNodeAEnd).includes('lucide-wifi-off'), false);
  const gNodeBStart = groupHtml.indexOf('data-gateway-badge="NodeB"');
  const gNodeBEnd = groupHtml.indexOf('</button>', gNodeBStart);
  assert.ok(groupHtml.slice(gNodeBStart, gNodeBEnd).includes('lucide-wifi-off'));

  const states = [];
  const refs = [];
  const memos = [];
  const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const renderOnce = (elProps) => {
    let sIdx = 0;
    let rIdx = 0;
    let mIdx = 0;
    const prevH = internals.H;
    internals.H = {
      useState: (init) => {
        const i = sIdx++;
        if (i >= states.length) states.push(typeof init === 'function' ? init() : init);
        return [states[i], (v) => { states[i] = typeof v === 'function' ? v(states[i]) : v; }];
      },
      useRef: (init) => {
        const i = rIdx++;
        if (i >= refs.length) refs.push({ current: init });
        return refs[i];
      },
      useMemo: (f, d) => {
        const i = mIdx++;
        if (i >= memos.length) {
          memos.push({ val: f(), deps: d });
        } else {
          const prev = memos[i].deps;
          const changed = !d || !prev || d.length !== prev.length || d.some((v, idx) => !Object.is(v, prev[idx]));
          if (changed) memos[i] = { val: f(), deps: d };
        }
        return memos[i].val;
      },
      useEffect() {},
      useCallback: (f) => f,
    };
    try {
      let node = NewChatDialog(elProps);
      if (node && typeof node.type === 'function') {
        node = node.type(node.props);
      }
      return expandNewChatTree(node);
    } finally {
      internals.H = prevH;
    }
  };
  const collectElements = (node, pred, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) { node.forEach((c) => collectElements(c, pred, out)); return out; }
    if (pred(node)) out.push(node);
    if (node.props?.children) collectElements(node.props.children, pred, out);
    return out;
  };
  // 1) 独立状态渲染初始非空列表并锁定顺序；2) 重命名后按 1A 原本会倒序但锁序使其保持初版顺序
  const lockableProfiles = [
    { name: 'a', displayName: 'Alpha', gatewayId: 'gw-1', gatewayLabel: 'NodeA' },
    { name: 'b', displayName: 'Beta', gatewayId: 'gw-1', gatewayLabel: 'NodeA' },
  ];
  const lockStates = [];
  const lockRefs = [];
  const lockMemos = [];
  const renderLockCase = (profilesInput) => {
    let si = 0; let ri = 0; let mi = 0;
    const savedH = internals.H;
    internals.H = {
      useState: (init) => {
        const idx = si++;
        if (idx >= lockStates.length) lockStates.push(typeof init === 'function' ? init() : init);
        return [lockStates[idx], (v) => { lockStates[idx] = typeof v === 'function' ? v(lockStates[idx]) : v; }];
      },
      useRef: (init) => {
        const idx = ri++;
        if (idx >= lockRefs.length) lockRefs.push({ current: init });
        return lockRefs[idx];
      },
      useMemo: (f, d) => {
        const idx = mi++;
        if (idx >= lockMemos.length) lockMemos.push({ val: f(), deps: d });
        else {
          const prev = lockMemos[idx].deps;
          const changed = !d || !prev || d.length !== prev.length || d.some((v, k) => !Object.is(v, prev[k]));
          if (changed) lockMemos[idx] = { val: f(), deps: d };
        }
        return lockMemos[idx].val;
      },
      useEffect() {},
      useCallback: (f) => f,
    };
    try {
      let node = NewChatDialog({
        snapshot: {
          isOpen: true,
          initialMode: 'solo',
          profiles: profilesInput,
          projects: [],
          selectedProfile: 'a',
          gatewayConnected: true,
          gateways: multiGateways,
        },
        actions: { onClose: () => {}, onSubmit: async () => ({ ok: true }) },
      });
      if (node && typeof node.type === 'function') {
        node = node.type(node.props);
      }
      return expandNewChatTree(node);
    } finally {
      internals.H = savedH;
    }
  };
  const lockedFirstTree = renderLockCase(lockableProfiles);
  const lockedOrder = collectElements(lockedFirstTree, (n) => Boolean(n.props?.['data-new-chat-bot']))
    .map((n) => n.props['data-new-chat-bot']);
  assert.deepEqual(lockedOrder, ['a', 'b'], '首次到达的非空列表必须正常渲染并锁定 [a, b]');

  const renamedProfiles = [
    { name: 'a', displayName: 'Zeta', gatewayId: 'gw-1', gatewayLabel: 'NodeA' },
    { name: 'b', displayName: 'Beta', gatewayId: 'gw-1', gatewayLabel: 'NodeA' },
  ];
  const rerenderLockedTree = renderLockCase(renamedProfiles);
  const rerenderBotOrder = collectElements(rerenderLockedTree, (n) => Boolean(n.props?.['data-new-chat-bot']))
    .map((n) => n.props['data-new-chat-bot']);
  assert.deepEqual(rerenderBotOrder, ['a', 'b'], '显示名从 Alpha 改为 Zeta 后锁定顺序仍必须保持 [a, b]');

  const dialogProps = {
    snapshot: {
      isOpen: true,
      initialMode: 'solo',
      profiles: multiProfiles,
      projects: [],
      selectedProfile: 'default',
      gatewayConnected: true,
      gateways: multiGateways.map((g) => ({ ...g, connected: true })),
    },
    actions: {
      onClose: () => {},
      onSubmit: async (payload) => {
        submitted.push(payload);
        if (payload.mode === 'group') return { ok: false, error: 'Group creation failed' };
        return { ok: true };
      },
    },
  };
  const t2 = renderOnce(dialogProps);
  const nodeBBot = collectElements(
    t2,
    (n) => n.props?.['data-new-chat-bot'] === 'default' && n.props?.['data-gateway-id'] === 'gw-2',
  )[0];
  assert.ok(nodeBBot);
  await nodeBBot.props.onClick();
  assert.equal(submitted[0].agent, 'default');
  assert.equal(submitted[0].gatewayId, 'gw-2');

  const byId = id => collectElements(renderOnce(dialogProps), n => n.props?.['data-testid'] === id)[0];
  const member = name => collectElements(renderOnce(dialogProps),
    n => n.props?.['data-new-chat-member'] === name && n.props?.['data-gateway-id'] === 'gw-2')[0];
  byId('new-chat-start-group').props.onClick();
  member('default').props.onClick();
  assert.equal(byId('new-chat-submit-btn').props.disabled, true);
  member('arch').props.onClick();
  const disconnected = dialogProps.snapshot.gateways.find(g => g.id === 'gw-2');
  disconnected.connected = false;
  assert.equal(byId('new-chat-submit-btn').props.disabled, true);
  assert.ok(byId('new-chat-offline-hint'));
  assert.equal(member('arch').props['aria-checked'], true);
  const scrollArea = collectElements(renderOnce(dialogProps), n => n.props?.className?.includes('scrollbar-thin'))[0];
  assert.ok(scrollArea);
  assert.equal(collectElements(scrollArea, n => n.props?.['data-testid'] === 'new-chat-offline-hint').length, 0);
  byId('new-chat-back-btn').props.onClick();
  assert.equal(byId('new-chat-offline-hint'), undefined);
  const alternate = collectElements(renderOnce(dialogProps),
    n => n.props?.['data-new-chat-bot'] === 'default' && n.props?.['data-gateway-id'] === 'gw-1')[0];
  assert.equal(alternate.props.disabled, false);
  dialogProps.snapshot.projects = [{ id: 'p-a', name: 'A', gatewayId: 'gw-1' }];
  const projectSelector = collectElements(renderOnce(dialogProps), n => n.props?.id === 'new-chat-project-select')[0];
  projectSelector.props.onChange('p-a');
  byId('new-chat-start-group').props.onClick();
  assert.ok(byId('new-chat-offline-hint'));
  disconnected.connected = true;
  assert.equal(byId('new-chat-offline-hint'), undefined);
  assert.equal(member('default').props['aria-checked'], true);
  assert.equal(member('arch').props['aria-checked'], true);
  assert.equal(submitted.length, 1);
  const submit = byId('new-chat-submit-btn');
  assert.equal(submit.props.children, '确认创建 (2)');
  assert.equal(submit.props.disabled, false);
  submit.props.onClick();
  assert.equal(byId('new-chat-submit-btn').props.disabled, true);
  assert.equal(byId('new-chat-back-btn').props.disabled, true);
  assert.equal(submitted.length, 2);
  assert.deepEqual(submitted[1].members, ['default', 'arch']);
  assert.equal(submitted[1].gatewayId, 'gw-2');
  assert.equal(submitted[1].projectId, undefined, '群聊不能提交其他网关的项目');
  assert.equal(submitted[1].title, '大总管 · 架构师');
  await Promise.resolve();
  assert.equal(byId('new-chat-error').props.children, 'Group creation failed');
  assert.equal(byId('new-chat-submit-btn').props.disabled, false);
  byId('new-chat-back-btn').props.onClick();
  assert.equal(byId('new-chat-error'), undefined);
  assert.equal(submitted.length, 2);
});
