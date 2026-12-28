# Hermes Flux 客户端功能树总索引

> 本目录是客户端叶子级功能树真值源：核心/高危改动须递归更新至叶子节点，跨模块功能/缺陷改动增量更新触达节点，纯文档或局部微改不强制更新。

## 图例说明

- **重要度**：`P0`（阻断核心主链路或安全/数据红线） / `P1`（核心交互与体验） / `P2`（边缘辅助与兜底）
- **覆盖度**：
  - `✅ 已测` — 已由真实 Gateway / 真实浏览器 L3 E2E 闭环验证并固化进 GitHub Actions
  - `🟡 半测` — 仅由单测或模拟网关覆盖，尚未完成真实 Gateway / 双端 E2E 闭环
  - `❌ 漏测` — 代码已实现或需求要求，但无真实自动化验证（或功能尚未在对应端接线）

## 领域功能树索引

| 领域 | 文档 | 覆盖范围（Desktop + Mobile） | 关联 CI 工作流 |
| :--- | :--- | :--- | :--- |
| Flux 2.0 组件体系 | [flux-design-system.md](./flux-design-system.md) | 双主题、双端、网关范围、对话过程与全设置、工作区、左右栏、检查器及输入区 | ci-gates-and-unit.yml |
| 首次接入引导与直连地址表单 | [onboarding.md](./onboarding.md) | 桌面端全屏覆盖式引导外壳（隐藏工作区、50/50 通栏铺满、右上角低调设置按钮、Windows 窗控）、直连完整 `http://`/`https://` 地址单框校验与错误提示、移动端 Tab 引导复用 | `ci-gates-and-unit.yml`, `e2e-common.yml` (`playwright-l3`, `real-hermes-gateway-l3`) |
| 插件版本提醒与原生更新重启 | [plugin-update.md](./plugin-update.md) | Direct 与 Relay 网关通用 `plugins.manage` (`list`/`check`/`update`) 版本检测与一键更新、`consent_required`/`scan_blocked` 弹窗确认、Relay 断线重连核验与条件化原生 `POST /api/gateway/restart`、共享设置组件复用与 `.flux-floating-toast` 规范重构 | `ci-gates-and-unit.yml`, `e2e-common.yml` (`playwright-l3`) |
| 提示词输入框与审批弹框 | [composer-and-approvals.md](./composer-and-approvals.md) | 桌面/移动提示词输入框（斜杠命令全量、斜杠技能、`@` 文件与智能体引用）、审批策略切换器、审批停靠弹框（`approval` / `group_action` / `rpc_confirm` / 后台提醒胶囊 / 真实 Docker Gateway 危险命令拦截） | `e2e-common.yml` (`playwright-l3`, `real-hermes-gateway-l3`) |
| 移动端 Bot 配置子页 & 提供商页全屏化 | [mobile-bot-and-provider-pages.md](./mobile-bot-and-provider-pages.md) | 移动端「模型提供商」切换默认提供商全屏子页（含 PR #51 已有 3 页回归）；移动端 Bot 配置子页（`McpAddDialog`、`McpRemoveConfirmDialog`、`SkillInstallDialog`、`SkillDetailDialog`、`ConstellationNodeDetailDialog`）及新建 Bot 向导（`MobileBotWizardSheet`）全屏化与返回栈 | `ci-gates-and-unit.yml`, `e2e-common.yml` (`playwright-l3`, `blink-cdp-ui-suite`, `real-hermes-gateway-l3`) |
| 移动端检查舱 A2、全站可复用 UI 套件与桌面 `.icon-btn` 修复 | [inspector-and-reusable-ui.md](./inspector-and-reusable-ui.md) | 官方 `@radix-ui/react-tabs` 原语（等分铺满 + 贴字宽滑线）、`CollectionFilterBar`、`BatchActionBar` 套件，移动端检查舱 A2 重设计、桌面 `ArtifactsPane` 与 `TurnDeliverables` 收口、桌面右栏 `.icon-btn` 白方块修复与防重复造轮子规约 | `ci-gates-and-unit.yml`, `e2e-common.yml` (`playwright-l3`), `verify:gallery` |
| 桌面端 Bot Studio 重构 | [desktop-bot-studio.md](./desktop-bot-studio.md) | 桌面端 Bots 画廊总览（零二级左树、多网关作用域、克制信息输出）、极简返回顶栏、基本信息图标化 ID、单栏「记忆」星图/列表双视图与只读二级详情页、技能二级详情页 | `ci-gates-and-unit.yml`, `e2e-common.yml` (`playwright-l3`) |
| Relay `UNAUTHORIZED_CLIENT` 与设备身份重授权闭环 | [relay-device-authorization.md](./relay-device-authorization.md) | Core 错误识别与终态防重连自旋、`overview.devices` + `instances[*].devices` 吊销自动轮换、Desktop/Mobile `reauthorizeThisDevice` `SESSION_DEVICE_MISMATCH` 会话平滑清理、Settings/Manage/Cloud/Onboarding UI 重授权入口 | `ci-gates-and-unit.yml`, `e2e-common.yml` (`playwright-l3`) |
| 任务看板工作区（Kanban Workspace） | [kanban-workspace.md](./kanban-workspace.md) | 桌面右轨与移动 Hub 入口、多网关任务聚合与断线缓存、智能拆解与编排设置、实时执行舱、成果物预览与对话↔看板双向联动 | `ci-gates-and-unit.yml`, `e2e-common.yml` (`playwright-l3`, `blink-cdp-ui-suite`) |
| 全量客户端按钮 CRUD 巡检清单 | [`../testing/client-e2e-crud-checklist.md`](../testing/client-e2e-crud-checklist.md) | 入职引导、设置 10 大分区、提供商 OAuth/自定义端点、定时任务与蓝图、左轨会话/文件夹/群聊 CRUD | `e2e-common.yml`, `e2e-os-shells.yml` |


