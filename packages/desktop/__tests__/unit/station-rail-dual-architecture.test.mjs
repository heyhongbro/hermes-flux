/**
 * 桌面端单栏分组左侧栏（GroupedLeftRail）与三态独立性端到端渲染契约测试（React 实现）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderLeftRailHtml } from '../../../../packages/ui/dist/index.js';
import { assertCollapsedRailGeometry } from '../../../../packages/ui/__tests__/helpers/rail-geometry.mjs';

const NOW = new Date(2026, 10, 3, 15, 30).getTime();

function renderRail(props = {}) {
  return renderLeftRailHtml({
    activeSessionId: props.activeSessionId || '',
    activeFocus: props.activeFocus,
    sessions: props.sessions || [],
    profileName: props.profileName || 'default',
    profiles: props.profiles || [],
    groups: props.groups || [],
    searchQuery: props.searchQuery || '',
    showRowSubtitle: props.showRowSubtitle,
    error: props.error,
    collapsed: Boolean(props.collapsed),
    editingGroupRoomId: props.editingGroupRoomId,
  });
}

function botButton(markup, name) {
  return markup.match(new RegExp(`<button[^>]*data-profile="${name}"[\\s\\S]*?<\\/button>`))?.[0] ?? '';
}

function between(markup, startMarker, endMarker) {
  const start = markup.indexOf(startMarker);
  if (start === -1) return '';
  const end = endMarker ? markup.indexOf(endMarker, start + startMarker.length) : markup.length;
  return markup.slice(start, end === -1 ? markup.length : end);
}

test('Grouped Left Rail Architecture & State Invariants (React)', async (t) => {
  const baseProfiles = [
    { name: 'default', displayName: 'Default 助理', isDefault: true, activityState: 'read', lastMessage: '主中枢已就绪', lastTime: '10:00' },
    { name: 'arch-wang', displayName: '架构老王', activityState: 'running', lastMessage: '已完成 SQLite WAL 锁模型复查', lastTime: '10:42', avatar: 'data:image/png;base64,mock-avatar' },
    { name: 'fe-zhang', displayName: '前端小张', activityState: 'unread', lastMessage: '页面组件已完成重构', lastTime: '09:30' },
    { name: 'qa-li', displayName: '测试小李', activityState: 'read', lastMessage: '全量门禁回归测试已跑通', lastTime: '08:15' },
  ];

  await t.test('1. 单栏分组容器完整渲染，彻底无双轨微轨残留', () => {
    const html = renderRail({ profiles: baseProfiles });

    assert.equal(html.includes('id="flux-station-rail"'), false, '必须彻底移除双轨物理微轨');
    assert.ok(html.includes('data-rail-layout="grouped"'), '容器必须标记 grouped');
    assert.ok(html.includes('id="rail-bots-nested-list"'));
    assert.ok(html.includes('data-profile="arch-wang"'));
    assert.ok(html.includes('data-profile="fe-zhang"'));
    assert.ok(html.includes('data-profile="qa-li"'));
  });

  await t.test('2. 三态指示器在分组 BOT 行中的精准映射（running 点云 / unread 已完成 / read 时间）', () => {
    const html = renderRail({ profiles: baseProfiles, profileName: 'arch-wang', activeFocus: { type: 'bot', botName: 'arch-wang' } });

    const wang = between(html, 'data-profile="arch-wang"', '</button>');
    assert.ok(wang.includes('activity-pulse-indicator'), '执行中 Agent 必须含脉冲');
    assert.equal(wang.includes('activity-unread-badge'), false, '执行中严禁展示未读徽标');
    assert.equal(wang.includes('<time'), false, '执行中时间让位');

    const zhang = between(html, 'data-profile="fe-zhang"', '</button>');
    assert.ok(zhang.includes('activity-unread-badge'), '未读 Agent 必须含已完成指示器');
    assert.equal(zhang.includes('activity-pulse-indicator'), false, '未读态严禁展示运行脉冲');

    const li = between(html, 'data-profile="qa-li"', '</button>');
    assert.equal(li.includes('activity-pulse-indicator'), false, '已读 Agent 严禁脉冲');
    assert.equal(li.includes('activity-unread-badge'), false, '已读 Agent 严禁未读徽标');
    assert.ok(li.includes('<time'), '已读 Agent 必须保留最后活跃时间');
  });

  await t.test('3. 列表副标题默认开启（双行 48px），关闭 showRowSubtitle 后切换为单行 40px', () => {
    const singleHtml = renderRail({
      activeFocus: { type: 'bot', botName: 'arch-wang' },
      profileName: 'arch-wang',
      profiles: baseProfiles,
      showRowSubtitle: false,
    });
    assert.equal(singleHtml.includes('已完成 SQLite WAL 锁模型复查'), false, '关闭副标题后单行模式隐藏副标题');
    assert.ok(singleHtml.includes('min-h-10'));

    const dualHtml = renderRail({
      activeFocus: { type: 'bot', botName: 'arch-wang' },
      profileName: 'arch-wang',
      profiles: baseProfiles,
    });
    const card = botButton(dualHtml, 'arch-wang');
    assert.ok(card.includes('架构老王'), '必须包含当前 Agent 显示名称');
    assert.ok(card.includes('已完成 SQLite WAL 锁模型复查'), '默认开启副标题后必须包含最新消息摘要');
    assert.ok(card.includes('min-h-12'));
  });

  await t.test('4. 折叠不变量 - 折叠态彻底收拢至 0px，抽屉与把手不渲染', () => {
    const collapsed = renderRail({ collapsed: true, profiles: baseProfiles, profileName: 'default' });

    assert.equal(collapsed.includes('id="flux-station-rail"'), false);
    assertCollapsedRailGeometry(collapsed);
    assert.equal(collapsed.includes('flux-context-drawer'), false, '折叠态抽屉必须整体不渲染');

    const normal = renderRail({ profiles: baseProfiles, profileName: 'arch-wang', activeFocus: { type: 'bot', botName: 'arch-wang' } });
    const wang = botButton(normal, 'arch-wang');
    assert.ok(/\bactive\b/.test(wang), '当前 Agent 行必须处于激活态');
  });

  await t.test('5. 网关真实头像优先渲染 img，无资产时安全回退 SVG', () => {
    const html = renderRail({ activeFocus: { type: 'bot', botName: 'arch-wang' }, profileName: 'arch-wang', profiles: baseProfiles });
    assert.ok(html.includes('src="data:image/png;base64,mock-avatar"'), '有自定义头像必须渲染真实 img');

    const zhang = between(html, 'data-profile="fe-zhang"', '</button>');
    assert.equal(zhang.includes('<img'), false, '无自定义头像严禁渲染 img');
    assert.ok(zhang.includes('<svg'), '无自定义头像必须回退几何图腾');
  });

  await t.test('6. 跨 Bot 普通会话与群聊在单栏全览展示且可通过搜索隔离过滤', () => {
    const mixedSessions = [
      { id: 's-default', title: 'Default 的主任务', botName: 'default', timestamp: 1000 },
      { id: 's-wang-1', title: '老王专属架构评审', botName: 'arch-wang', timestamp: 3000 },
      { id: 's-zhang-1', title: '小张的前端改动', botName: 'fe-zhang', timestamp: 5000 },
    ];
    const mixedGroups = [
      { roomId: 'g-wang', name: '老王架构专班', members: ['arch-wang'], updatedAt: 8000 },
      { roomId: 'g-zhang', name: '前端攻坚群', members: ['fe-zhang'], updatedAt: 9000 },
    ];

    const allHtml = renderRail({ profiles: baseProfiles, sessions: mixedSessions, groups: mixedGroups });
    assert.ok(allHtml.includes('老王专属架构评审'));
    assert.ok(allHtml.includes('小张的前端改动'));
    assert.ok(allHtml.includes('Default 的主任务'));
    assert.ok(allHtml.includes('老王架构专班'));
    assert.ok(allHtml.includes('前端攻坚群'));

    const wangSearch = renderRail({ profiles: baseProfiles, sessions: mixedSessions, groups: mixedGroups, searchQuery: '老王' });
    assert.ok(wangSearch.includes('老王专属架构评审'));
    assert.ok(wangSearch.includes('老王架构专班'));
    assert.equal(wangSearch.includes('小张的前端改动'), false);
    assert.equal(wangSearch.includes('前端攻坚群'), false);
  });

  await t.test('7. 变异检验：纯已读行不得出现任何脉冲/未读指示器', () => {
    const html = renderRail({
      profiles: [{ name: 'only-read', displayName: '纯已读', activityState: 'read', timestamp: NOW }],
      activeFocus: { type: 'bot', botName: 'only-read' },
      profileName: 'only-read',
    });
    const bot = between(html, 'data-profile="only-read"', '</button>');
    assert.equal(bot.includes('activity-pulse-indicator'), false);
    assert.equal(bot.includes('activity-unread-badge'), false);
  });
});
