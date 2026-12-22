import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LeftRail } from '../../dist/components-react/LeftRail.js';
import { buildGroupedLeftRailModel } from '../../dist/components-react/groupedLeftRailModel.js';
import { NewChatDialog } from '../../dist/components-react/NewChatDialog.js';
import { renderInputDock } from '../../dist/components-react/input-dock/index.js';
import { renderContextMenuHtml as renderContextMenu } from '../../dist/components-react/contextMenuStaticRender.js';
import { BotManagerView } from '../../dist/components-react/settings/BotManagerView.js';

/** 左轨 React 岛的测试渲染入口，统一使用 GroupedLeftRail。 */
function renderLeftRail(props = {}) {
  const noop = () => {};
  return renderToStaticMarkup(React.createElement(LeftRail, {
    groupedModel: buildGroupedLeftRailModel({
      activeSessionId: props.activeSessionId || '',
      activeFocus: props.activeFocus,
      sessions: props.sessions || [],
      profileName: props.profileName || 'default',
      profiles: props.profiles || [],
      groups: props.groups || [],
      searchQuery: props.searchQuery || '',
      showRowSubtitle: props.showRowSubtitle,
      isBotsGroupExpanded: props.isBotsGroupExpanded,
      isSessionsGroupExpanded: props.isSessionsGroupExpanded,
      isGroupsGroupExpanded: props.isGroupsGroupExpanded,
      error: props.error,
    }),
    collapsed: Boolean(props.collapsed),
    searchQuery: props.searchQuery || '',
    editingGroupRoomId: props.editingGroupRoomId,
    onSelectSession: noop,
    onSelectBot: noop,
    onSelectGroup: noop,
    onOpenSessionMenu: noop,
    onOpenBotMenu: noop,
    onOpenGroupMenu: noop,
    onSearchChange: noop,
    onNewChat: noop,
    onToggleSessions: noop,
    onToggleGroups: noop,
    onStartGroupRename: noop,
    onConfirmGroupRename: noop,
    onCancelGroupRename: noop,
    onResizeStart: noop,
  }));
}
import { renderMessages } from '../helpers/renderMessages.mjs';

test('P0 & P1 Features Rigorous Suite - Multi-Quadrant & Mutation Verified', async (t) => {
  await t.test('1. 发言者身份 Badge: 仅非 user 且有 sender 时渲染，变异断言角色隔离', () => {
    // 1.1 Assistant with sender -> 必须渲染 badge、名称与头像
    const assistantHtml = renderMessages([
        {
          id: 'msg-group-1',
          role: 'assistant',
          content: '各位专家，这是第一轮推演方案。',
          sender: 'arch-wang',
          senderAvatar: 'data:image/png;base64,mock',
          timestamp: '14:20',
        },
      ]);
    assert.ok(assistantHtml.includes('message-sender-badge'), 'Assistant 消息必须包含发言者信息徽章');
    assert.ok(assistantHtml.includes('arch-wang'), '必须展示发言智能体名称');
    assert.ok(assistantHtml.includes('data:image/png;base64,mock'), '必须包含发言智能体头像');

    // 1.1b 群聊场景：多智能体连续发言（同为 assistant 但 sender 不同），第二位智能体必须完整呈现发言者身份与独立头像
    const groupChatHtml = renderMessages([
        {
          id: 'msg-g-1',
          role: 'assistant',
          content: '架构方案推演中...',
          sender: 'arch-wang',
          senderAvatar: 'data:image/png;base64,arch-avatar',
          timestamp: '14:20',
        },
        {
          id: 'msg-g-2',
          role: 'assistant',
          content: '前端与美学已跟进对齐！',
          sender: 'aura',
          senderAvatar: 'data:image/png;base64,aura-avatar',
          timestamp: '14:21',
        },
      ], { mode: 'group' });
    assert.ok(groupChatHtml.includes('arch-wang'), '第一位发言智能体必须呈现');
    assert.ok(groupChatHtml.includes('data:image/png;base64,arch-avatar'), '第一位智能体头像必须呈现');
    assert.ok(groupChatHtml.includes('aura'), '第二位不同发言智能体必须呈现');
    assert.ok(groupChatHtml.includes('data:image/png;base64,aura-avatar'), '第二位智能体头像必须呈现（防连续 assistant 吞头像）');

    // 1.2 User message -> 严禁包含 message-sender-badge
    const userHtml = renderMessages([
        {
          id: 'msg-user-1',
          role: 'user',
          content: '你好',
          sender: 'user',
          timestamp: '14:21',
        },
      ]);
    assert.ok(!userHtml.includes('message-sender-badge'), 'User 消息严禁渲染发言者身份徽章');
  });

  await t.test('2. 会话与群聊三态指示器: 排他性与准确性检验 (running / unread / read)', () => {
    const railHtml = renderLeftRail({
      collapsed: false,
      activeSessionId: 'sess-1',
      profileName: 'default',
      gatewayOnline: true,
      gatewayLatencyMs: 20,
      sessions: [
        {
          id: 'sess-1',
          title: '已读会话',
          activityState: 'read',
        },
        {
          id: 'sess-2',
          title: '正在回答会话',
          activityState: 'running',
        },
        {
          id: 'sess-3',
          title: '未读会话',
          activityState: 'unread',
        },
      ],
      groups: [
        {
          roomId: 'room-1',
          name: '测试研讨群',
          members: ['arch-wang', 'default'],
          activityState: 'running',
        },
        {
          roomId: 'room-2',
          name: '已读研讨群',
          members: ['arch-wang', 'default'],
          activityState: 'read',
        },
      ],
    });

    // 正向断言
    assert.ok(railHtml.includes('activity-pulse-indicator'), '必须渲染正在回答的动态脉冲指示器');
    assert.ok(railHtml.includes('activity-unread-badge'), '必须渲染未读小圆点徽标');

    // 排他性断言：纯 read 会话的 row 内绝对不能包含指示器类名
    const sess1Chunk = railHtml.slice(railHtml.indexOf('data-id="sess-1"'), railHtml.indexOf('data-id="sess-2"'));
    assert.ok(!sess1Chunk.includes('activity-pulse-indicator'), '已读会话严禁包含运行中指示器');
    assert.ok(!sess1Chunk.includes('activity-unread-badge'), '已读会话严禁包含未读小圆点徽标');
  });

  await t.test('3. 工具执行卡片: 单工具直通、运行态默认折叠并显示当前命令、失败汇总与完成折叠', () => {
    // 3.1 极限边界：单个工具时必须直通，严禁渲染外层打包卡片
    const singleToolHtml = renderMessages([
        {
          id: 'msg-single-tool',
          role: 'assistant',
          content: '正在单步执行',
          toolCalls: [
            {
              id: 'tc-solo',
              name: 'read_file',
              status: 'completed',
              args: '{"path":"main.ts"}',
            },
          ],
          timestamp: '14:21',
        },
      ]);
    assert.ok(!singleToolHtml.includes('conv-package'), '单工具调用严禁渲染外层打包卡片');

    // 3.2 运行态多工具：必须渲染打包卡片且默认 open 展开
    const runningToolsHtml = renderMessages([
        {
          id: 'msg-tools-running',
          role: 'assistant',
          content: '正在多步分析',
          toolCalls: [
            { id: 'tc-1', name: 'read_file', status: 'completed', args: '{"path":"a.ts"}' },
            { id: 'tc-2', name: 'execute_shell', status: 'running', args: '{"command":"npm test"}' },
          ],
          timestamp: '14:22',
        },
      ]);
    assert.match(runningToolsHtml, /class="flux-turn-trace"[^>]*>[\s\S]*?data-status="running"/);
    assert.ok(runningToolsHtml.includes('conv-package'), '多工具必须渲染打包卡片');
    assert.doesNotMatch(runningToolsHtml, /<details\b[^>]*\sopen\b/, '工具运行只更新摘要，不自动展开');
    assert.ok(runningToolsHtml.includes('执行中'), '包含运行中工具时必须显示正在执行状态');
    assert.ok(runningToolsHtml.includes('npm test'), '卡片头部必须实时渲染当前正在执行的命令');
    assert.ok(!runningToolsHtml.includes('[object Object]'), '严禁泄露 [object Object] 裸文本');

    // 3.3 负向异常多工具：包含失败工具时必须明确显示失败计数
    const failedToolsHtml = renderMessages([
        {
          id: 'msg-tools-failed',
          role: 'assistant',
          content: '执行完毕但有报错',
          toolCalls: [
            { id: 'tc-3', name: 'read_file', status: 'completed', args: '{"path":"a.ts"}' },
            { id: 'tc-4', name: 'execute_shell', status: 'failed', args: '{"command":"build"}' },
          ],
          timestamp: '14:23',
        },
      ]);
    assert.ok(failedToolsHtml.includes('失败 1'), '包含失败工具时必须展示失败汇总文案');
    assert.match(failedToolsHtml, /<details class="conv-package"[^>]*data-status="failed"/);
    assert.doesNotMatch(failedToolsHtml, /<details class="conv-package"[^>]*\bopen\b/, '无运行态工具时严禁默认展开');

    // 3.4 CSS 布局契约：长命令预览不得把「工具调用 · N」挤成竖排，也不得把「执行中 1/N」挤压截断
    const convCss = fs.readFileSync(new URL('../../src/styles/conversation.css', import.meta.url), 'utf8');
    const titleRule = /\.conv-package__title,\s*\.tool-package__title\s*\{([\s\S]*?)\}/.exec(convCss);
    const cmdRule = /\.conv-package__cmd\s*\{([\s\S]*?)\}/.exec(convCss);
    const statusRule = /\.conv-package__status,\s*\.tool-package__status\s*\{([\s\S]*?)\}/.exec(convCss);
    assert.ok(titleRule && cmdRule && statusRule, '必须定义 conv-package 头部三段式布局规则');
    assert.match(titleRule[1], /flex-shrink:\s*0/, '标题必须禁止收缩换行');
    assert.match(titleRule[1], /white-space:\s*nowrap/, '标题必须单行显示');
    assert.match(cmdRule[1], /flex:\s*1\s+1\s+0%/, '命令预览必须独占弹性中间列');
    assert.match(cmdRule[1], /min-width:\s*0/, '命令预览必须允许收缩省略');
    assert.match(statusRule[1], /flex:\s*0\s+0\s+auto/, '有命令时状态摘要必须固定宽度避免截断');
    assert.match(statusRule[1], /margin-left:\s*auto/, '状态摘要必须右对齐');
  });

  await t.test('4. 输入框自适应增高与 220px 上限', () => {
    const dockHtml = renderInputDock({
      selectedModel: 'gpt-4o',
      reasoningLevel: 'default',
      approvalMode: 'auto',
      isStreaming: false,
    });

    // 【规则】不再提供手动折叠：输入区随内容增高到上限后转内部滚动。
    assert.ok(!dockHtml.includes('dock-input-collapse-toggle'), '收起按钮已移除');
    assert.ok(!dockHtml.includes('已达上限'), '不得出现上限文案');
    const dockCss = fs.readFileSync(new URL('../../src/styles/conversation.css', import.meta.url), 'utf8');
    const textareaRule = /\.composer-dock__textarea\s*\{([\s\S]*?)\}/.exec(dockCss);
    assert.ok(textareaRule, '必须定义 .composer-dock__textarea');
    assert.match(textareaRule[1], /min-height:\s*66px/, '默认高度必须从 66px 起步（两行正文）');
    assert.match(textareaRule[1], /max-height:\s*220px/, '上限必须是 220px');
    assert.match(textareaRule[1], /overflow-y:\s*auto/, '触顶后交给内部滚动');
  });

  await t.test('5. 新建任务弹窗: 单选与多选 Agent 真实头像渲染、Workspace 下拉选择与标题自动生成', () => {
    const renderDialog = initialMode => renderToStaticMarkup(React.createElement(NewChatDialog, { actions: {}, snapshot: {
      initialMode, gatewayConnected: true, selectedProjectId: 'proj-1',
      isOpen: true,
      selectedProfile: 'default',
      profiles: [
        {
          name: 'arch-wang',
          displayName: '架构王',
          avatar: 'data:image/png;base64,arch-avatar-bytes',
        },
        {
          name: 'bot-bob',
          displayName: '鲍勃',
        },
      ],
      projects: [
        {
          id: 'proj-1',
          name: '电商重构工程',
          path: '/workspace/shop',
        },
      ],
    }}));
    const modalHtml = renderDialog("solo");
    const groupHtml = renderDialog("group");

    // 5.1 智能体头像变异断言：若删除头像代码，用例必须变红！
    assert.ok(modalHtml.includes('data:image/png;base64,arch-avatar-bytes'), '必须真实渲染指定 Agent 的图片头像');
    assert.ok(modalHtml.includes('data-new-chat-bot="arch-wang"'), '必须渲染智能体选择列表');

    // 5.2 群聊多选模式下的头像渲染
    assert.ok(groupHtml.includes('data-new-chat-member="arch-wang"') && groupHtml.includes('arch-avatar-bytes'), '必须包含群聊多选勾选框');

    // 5.3 Workspace 下拉选择
    assert.ok(modalHtml.includes('new-chat-project-select'), '必须包含项目/工作区选择下拉框');
    assert.ok(modalHtml.includes('电商重构工程'), '必须渲染候选工作区名称');

    assert.doesNotMatch(modalHtml + groupHtml, /new-chat-title-input|modal-task-title-input/);
  });

  await t.test('6. 项目甲板入口拔除后，左轨不再渲染项目卡片层（防死层复活）', () => {
    const railHtml = renderLeftRail({
      collapsed: false,
      activeSessionId: 'sess-shop-1',
      profileName: 'default',
      sessions: [
        {
          id: 'sess-shop-1',
          title: '修复支付订单超时',
          preview: '归属项目的会话',
          timestamp: Date.now(),
        },
      ],
    });

    assert.equal(railHtml.includes('rail-projects-deck'), false, '项目甲板层必须整体消失');
    assert.equal(railHtml.includes('project-accordion-unit'), false, '项目手风琴单元不得残留');
    // 归属项目的会话仍必须作为普通会话出现在会话甲板里，功能不因入口消失而丢失。
    assert.ok(railHtml.includes('修复支付订单超时'), '会话本体不得因项目甲板移除而消失');
  });

  await t.test('7. 右键上下文菜单分流测试 (Bot / Group / Session 三态全覆盖)', () => {
    // 8.1 Bot 右键菜单必须包含编辑智能体且彻底剔除清空历史
    const botMenu = renderContextMenu({
      x: 100,
      y: 200,
      targetType: 'bot',
      targetId: 'arch-wang',
      targetName: '架构王',
    });
    assert.ok(botMenu.includes('data-action="bot-chat"'), 'Bot 菜单必须包含进入专属工位');
    assert.ok(botMenu.includes('data-action="bot-edit"'), 'Bot 菜单必须包含编辑档案');
    assert.ok(botMenu.includes('data-action="copy-id"'), 'Bot 菜单必须包含复制 ID');
    assert.ok(!botMenu.includes('data-action="clear-history"'), 'Bot 菜单严禁包含清空历史');
    assert.ok(!botMenu.includes('data-action="disband-group"'), 'Bot 菜单严禁包含解散群聊');
    assert.ok(!botMenu.includes('data-action="mark-done"'), 'Bot 菜单严禁包含标记已完成');
    assert.ok(!botMenu.includes('data-action="new-folder-and-move"'), 'Bot 菜单严禁包含移动到文件夹');

    // 8.2 Group 右键菜单
    const groupMenu = renderContextMenu({
      x: 120,
      y: 240,
      targetType: 'group',
      targetId: 'room-alpha',
      targetName: '核心研讨群',
      folders: [{ id: 'fld-1', name: '研究目录' }],
    });
    assert.ok(groupMenu.includes('data-action="group-rename"'), '群聊菜单必须包含重命名');
    assert.ok(groupMenu.includes('data-action="mark-done"'), '群聊菜单必须包含标记已完成');
    assert.ok(groupMenu.includes('data-action="move-folder:fld-1"'), '群聊菜单必须包含移动到文件夹');
    assert.ok(groupMenu.includes('data-action="new-folder-and-move"'), '群聊菜单必须包含新建并移入文件夹');
    assert.ok(groupMenu.includes('data-action="disband-group"'), '群聊菜单必须包含解散群聊');
    assert.ok(!groupMenu.includes('data-action="archive"'), '群聊菜单严禁包含旧归档标识');

    // 8.3 Session 右键菜单
    const sessionMenu = renderContextMenu({
      x: 150,
      y: 300,
      targetType: 'session',
      targetId: 'sess-999',
      targetName: '订单超时排查',
      folders: [{ id: 'fld-1', name: '研究目录' }],
    });
    assert.ok(sessionMenu.includes('data-action="rename"'), '会话菜单必须包含重命名');
    assert.ok(sessionMenu.includes('data-action="pin"'), '会话菜单必须包含置顶');
    assert.ok(sessionMenu.includes('data-action="export"'), '会话菜单必须包含导出 Markdown');
    assert.ok(sessionMenu.includes('data-action="move-folder:fld-1"'), '会话菜单必须包含移动到文件夹');
    assert.ok(sessionMenu.includes('data-action="new-folder-and-move"'), '会话菜单必须包含新建并移入文件夹');
    assert.ok(sessionMenu.includes('data-action="mark-done"'), '会话菜单必须包含标记已完成（已完成=归档）');
    assert.ok(sessionMenu.includes('data-action="delete"'), '会话菜单必须包含删除');
    assert.ok(!sessionMenu.includes('data-action="bot-chat"'), '会话菜单严禁包含进入工位');
    assert.ok(sessionMenu.includes('role="menu"') && sessionMenu.includes('role="menuitem"'), '右键菜单必须声明 ARIA 菜单语义');
    assert.ok(sessionMenu.includes('class="ctx-divider"'), '右键菜单分割线应由统一 CSS 类承载');
    assert.equal(/font-size:\s*12px|border-radius:\s*9px|backdrop-filter:\s*blur\(20px\)/.test(sessionMenu), false, '右键菜单不得残存 12px/9px/毛玻璃旧式内联样式');
  });

  await t.test('8. BOT 面板取代旧内联编辑器：选择器、基础身份与保存/重置闭环', () => {
    // 【设计意图】旧 AgentProfileEditorModal 已删除，编辑入口收敛到设置中心 BOT 分区。
    //   本断言保留"编辑面板字段完备性"的原意，但改为对新 BotManagerView 的真实 SSR 产物下断言。
    const detail = {
      id: 'default',
      displayName: '赫尔墨斯',
      description: '核心通用全能架构助手',
      model: 'deepseek-chat',
      provider: 'custom',
      soul: '',
      avatar: undefined,
      isDefault: true,
      skills: { authoritative: false, rows: [] },
      toolsets: { authoritative: false, rows: [] },
      mcpServers: { authoritative: false, rows: [] },
    };
    const snapshot = {
      botManagement: {
        status: { status: 'idle', activeBotId: 'default' },
        roster: [
          { id: 'default', displayName: '赫尔墨斯', model: 'deepseek-chat', isDefault: true, hasDraft: false },
          { id: 'arch', displayName: '架构老王', model: '', isDefault: false, hasDraft: false },
        ],
        activeBotId: 'default',
        activeDetail: detail,
        availableModels: [],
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
        highlightBotId: undefined,
      },
    };
    const actions = new Proxy({}, { get: () => () => {} });
    const html = renderToStaticMarkup(React.createElement(BotManagerView, { snapshot, actions }));
    assert.ok(html.includes('data-bot-view="studio"'), '默认应直接进入 BOT 详情工作台');
    assert.ok(html.includes('data-testid="bot-switch-trigger"'), '头部必须渲染「切换 BOT」入口');
    assert.ok(html.includes('data-bot-copy-id="true"'), '必须包含图标化复制 Bot ID 按钮');
    assert.ok(html.includes('赫尔墨斯') && html.includes('data-testid="bot-name-edit-btn"'), '必须包含当前显示名称与内联改名入口');
    assert.ok(html.includes('id="bot-description"'), '必须包含职能描述文本域');
    assert.ok(html.includes('data-testid="bot-avatar-trigger"'), '必须包含圆形头像更换入口');
    const dirtyHtml = renderToStaticMarkup(
      React.createElement(BotManagerView, {
        snapshot: {
          ...snapshot,
          botManagement: {
            ...snapshot.botManagement,
            activeDraft: {
              displayName: '赫尔墨斯 v2',
              description: '核心通用全能架构助手',
              model: 'deepseek-chat',
              provider: 'custom',
              soul: '',
              isDefault: true,
              avatar: { kind: 'unchanged' },
              disabledSkills: [],
              enabledToolsets: [],
              enabledMcpServers: [],
            },
          },
        },
        actions,
      }),
    );
    assert.ok(dirtyHtml.includes('data-bot-save="true"'), '脏稿时必须包含保存修改按钮');
    assert.ok(dirtyHtml.includes('data-bot-reset="true"'), '脏稿时必须包含重置按钮');
    assert.equal(
      fs.existsSync(new URL('../../dist/components/Bot/AgentProfileEditorModal.js', import.meta.url)),
      false,
      '旧内联编辑器产物必须彻底删除',
    );
  });

  await t.test('9. 单栏分组架构：BOT 列表行三态与最新对话摘要在开启副标题时联动，默认单行模式清爽展示', () => {
    const railHtml = renderLeftRail({
      collapsed: false,
      activeSessionId: 'sess-1',
      profileName: 'default',
      showRowSubtitle: true,
      sessions: [],
      profiles: [
        {
          name: 'default',
          displayName: '赫尔墨斯',
          lastMessage: '已为您重构完架构模块',
          lastTime: '10分钟前',
          activityState: 'running',
          isDefault: true,
        },
        {
          name: 'arch-wang',
          displayName: '架构王',
          lastMessage: '请核实门禁不变量',
          lastTime: '1小时前',
          activityState: 'unread',
        },
      ],
    });

    assert.equal(railHtml.includes('flux-station-rail'), false, '必须彻底移除左侧双轨微轨');
    assert.ok(railHtml.includes('rail-bots-accordion-trigger'), '必须渲染 BOT 分组');
    assert.ok(railHtml.includes('赫尔墨斯'), '必须展示当前智能体显示名称');
    assert.ok(railHtml.includes('已为您重构完架构模块'), '开启副标题时必须展示智能体最新消息摘要');
    assert.equal(railHtml.includes('10分钟前'), false, '运行态 BOT 行必须让出时间，不得再显示相对时间戳');
    assert.ok(railHtml.includes('activity-pulse-indicator'), '运行中智能体必须包含运行态指示器');
    assert.ok(railHtml.includes('activity-unread-badge'), '未读智能体必须包含未读指示器');
  });

  await t.test('10. 群聊原地行内重命名 (inline rename) 渲染断言', () => {
    // 11.1 处于编辑状态下的房间
    const editingRailHtml = renderLeftRail({
      collapsed: false,
      activeSessionId: '',
      profileName: 'default',
      gatewayOnline: true,
      gatewayLatencyMs: 10,
      editingGroupRoomId: 'room-101',
      groups: [
        {
          roomId: 'room-101',
          name: '旧架构研讨组',
          members: ['default', 'arch-wang'],
        },
      ],
      sessions: [],
    });

    assert.ok(editingRailHtml.includes('rail-group-inline-rename-wrap'), '编辑态必须包含行内重命名容器');
    assert.ok(editingRailHtml.includes('rail-group-rename-input'), '必须包含重命名文本输入框');
    // 确认/取消按钮的语义已收编进 Button primitive，断言改为可观察的提交与取消语义
    assert.ok(editingRailHtml.includes('type="submit"'), '必须包含确认提交按钮');
    assert.ok(editingRailHtml.includes('取消'), '必须包含取消按钮文案');

    // 11.2 非编辑状态下的普通房间
    const normalRailHtml = renderLeftRail({
      collapsed: false,
      activeSessionId: '',
      profileName: 'default',
      gatewayOnline: true,
      gatewayLatencyMs: 10,
      editingGroupRoomId: undefined,
      groups: [
        {
          roomId: 'room-101',
          name: '旧架构研讨组',
          members: ['default', 'arch-wang'],
        },
      ],
      sessions: [],
    });

    assert.ok(!normalRailHtml.includes('rail-group-inline-rename-wrap'), '非编辑态严禁包含重命名输入框');
    assert.ok(normalRailHtml.includes('旧架构研讨组'), '必须展示群聊名称文本');
  });
});
