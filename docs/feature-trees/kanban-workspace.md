# 任务看板工作区（Kanban Workspace）

> 重要度：`P0`（核心跨端多网关工作流） / `P1`（交互体验） / `P2`（兜底降级）。覆盖度以真实 L3 E2E 与单测结果为准。

## 1. 桌面端与移动端入口

- `P0` `✅ 已测` 桌面端最右侧微轨 `kanban` 入口（与文件、成果物、自动化平级，带 `review`/`blocked` 计数角标）。
- `P0` `✅ 已测` 移动端左上角 Hub 菜单「任务看板」入口（与定时任务同级），支持 Android 返回键逐层退栈（`closeKanbanOverlay -> switchHomeTab('chats')`）。
- `P1` `✅ 已测` 对话消息脚部「派发到看板」（`send-to-kanban`）预填标题、正文与建议模式（直派 / 拆解），桌面与移动端群聊 `...` 菜单均可用。

## 2. 多网关聚合与生命周期

- `P0` `✅ 已测` 跨所有已连接网关聚合看板与任务，支持按设备筛选、单设备隐藏冗余设备标签、断线保留离线缓存并提示重连。
- `P0` `✅ 已测` 任务状态流转覆盖 `backlog`、`ready`、`running`、`review`、`blocked`、`done`、`archived` 全生命周期。
- `P1` `✅ 已测` 看板打开时自适应轮询（列表 `8s`、详情 `4s`、运行中/拆解中 `2.5s`），关闭或卸载时清理定时器。
- `P1` `✅ 已测` 404/405/501 插件缺失按网关记录到 `pluginUnavailableGatewayIds` 平滑降级；`decompose` / `orchestration` 能力缺失仅降级对应能力，不污染整体看板可用性。

## 3. 智能拆解、协作编排与详情执行舱

- `P0` `✅ 已测` 新建与快速派发支持「直接执行」与「智能拆解」（`POST /tasks/:id/decompose`，`timeoutMs: 120_000`、`noRetry: true`），冷启动空白角色描述时提供一键生成并拆解入口。
- `P1` `✅ 已测` 父子任务树折叠展示与面包屑双向跳转；运行中任务详情顶部置顶实时执行卡片（耗时、日志尾流、跟尾开关、实时纠正、二次确认终止）。
- `P1` `✅ 已测` 执行结果支持 Markdown 预览、附件与引用文件路径提取预览、复制结果与日志、以及「在对话中继续」预填上下文跳转。
- `P1` `✅ 已测` 编排设置弹窗支持配置总控/默认执行角色、编辑角色职责描述与自动生成描述（`describe-auto`）。

## 4. 关联验证

- 单测：`packages/core/__tests__/kanban/kanban-normalizer.test.mjs`、`packages/desktop/__tests__/unit/kanban-service.test.mjs`、`packages/desktop/__tests__/unit/kanban-mount.test.mjs`、`packages/ui/__tests__/kanban-workspace.test.mjs`、`packages/ui/__tests__/kanban-modals-and-detail.test.mjs`
- L3 E2E：`e2e/l3/20-desktop-kanban-full-lifecycle.spec.mjs`、`e2e/l3/20b-mobile-kanban-full-lifecycle.spec.mjs`
- CDP：`packages/desktop/__tests__/cdp/openchamber-toolbar.test.mjs`、`packages/desktop/__tests__/cdp/status-bar-subagent-monitor-cdp.test.mjs`
