# 功能树：桌面端 Bot Studio 重构（画廊总览 · 多网关 · 极简详情 · 记忆/技能二级详情页）

> 关联工作流：[`docs/development-workflow.md`](../development-workflow.md)（阶段 1 改动点枚举 + 阶段 2 叶子功能树）。
> 关联测试设计：[`docs/testing/desktop-bot-studio-spec.md`](../testing/desktop-bot-studio-spec.md)。
> 设计规范：[`docs/design-system/README.md`](../design-system/README.md) & `flux-cloud-platform/.agents/rules/ui-rules.md`。

---

## 零、改动点与关联影响面枚举（阶段 1）

1. **桌面端 Bots 导航与总览画廊域（`SettingsModal` + `BotManagerView` + `botPanelLogic`）**
   - 直接能力：
     - 保留 `SettingsModal` 左侧 `216px` 一级设置导航栏，彻底移除 `BotManagerView` 内部的嵌套二级左侧头像树（`BotHeroCarousel` 不再在桌面端 `BotManagerView` 中渲染）。
     - `BotManagerView` 顶层分为双视图：`gallery`（Bots 卡片画廊）与 `studio`（Bot 专注工作台），默认进入 `gallery`（或由 `focusAnchor` / `requestedTab` 跳转直达指定 Tab）。
     - 多网关展示与信息减噪：
       - Gallery 顶部提供标题 `Bots` 与搜索框（按名称/ID/模型搜索）；多网关时提供网关作用域切换条（`全部网关` + 各网关**仅名称**），去掉 `SettingsModal` 外层为 `agents` 重复渲染的 `GatewaySwitcher variant="bar"`，保留 `GatewayScopeGuard` 对单选离线网关的拦截兜底；
       - 严格克制信息输出：Gallery **不展示**统计副标题（“共 N 个智能体…”）、解释性文案（“不同网关实例彼此隔离…”）、网关地址/端口或延迟/数量统计（`3 个 Bot · 12ms`）。
       - 卡片展示头像、显示名称、「默认」徽标、草稿脏标、所属网关**名称**、职责简介、当前模型、能力计数及「设为默认」快捷操作；点击卡片进入 `studio`。空花名册保持 `bot.createFirst` 禁用态引导。
2. **桌面端 Bot 工作台顶栏、草稿流与 Tab 结构域（`BotManagerView` + `bot.ts`）**
   - 直接能力：
     - 进入 `studio` 详情页后，Bar 1 极简返回栏**仅保留 `← 返回上一级`** 按钮，删除顶部重复的头像、名称、默认徽标、所属网关、右上角 ID 文本以及「已同步」状态徽章。
     - Bar 2 保持 6 个扁平一级 Tab：`基本信息`、`人设 SOUL`、`工具`、`技能`、`MCP`、`记忆`（由「认知星图」更名为「记忆」）。
     - `基本信息`（`basic`）：纯表单布局，将「复制 Bot ID」收敛为头像与标识旁的小图标按钮（hover 显示完整 ID，点击复制），将「重置头像」保持为轻量图标，下方为显示名称、主推理模型（`GroupedModelSelect`）、职责简介、设为默认开关（`Switch`）与只读所属网关名称行；**不展示**与顶部 Tab 重复的能力概览区。
     - `人设 SOUL`（`soul`）：独立全宽 `SOUL.md` 代码编辑器（行号槽、字节计数、`64KB` 超限警告、快捷插入变量与模板菜单）。
     - 跨 Tab 草稿与弹窗闭环：保留 `data-bot-save-dock`（保存/重置）、`errorBanner`（失败提示与关闭）、`confirmPending`（高价/二次确认条）以及 `view.exitPrompt`（存在未保存草稿时退出/返回确认弹窗）。
3. **技能与记忆二级详情页域（`BotManagerView` + `SkillDetailDialog` + `CognitiveStarMapPanel` + `ConstellationNodeDetailDialog`）**
   - 直接能力：
     - **记忆（`constellation` / 记忆 Tab）**：单栏全宽，取消左右分栏；提供 **「星图 / 列表」** 双视图切换、类型过滤、列表态关键词搜索与刷新；记忆**严格只读不可编辑**，点击星图节点或列表行直接进入全屏二级详情页（顶栏 `← 返回记忆`，只读展示类型、引用次数、更新时间、正文与关联节点跳转，无编辑框与删除按钮）。
     - **技能（`skills` Tab）**：点击技能行**不再弹出 `SkillDetailDialog` 模态框**，而是直接进入全屏二级详情页（顶栏 `← 返回技能` + 复制文档按钮，支持预览/源码切换与居中阅读完整 `SKILL.md`）。
   - 传递影响面（不破坏既有移动端与跨功能域）：
     - `packages/ui/src/components-react/mobile/MobileBotSubpage.tsx` 与 `MobileInspectorScreen.tsx` 保持现有行为与测试契约不变；
     - `packages/ui/src/i18n/messages/bot.ts` 更新 `bot.tabConstellation`（及新增 `zhBot`/`enBot` 文案 key，保持中英文键集合完全一致）；
     - `packages/ui/__tests__/` 与 `e2e/l3/` 相关测试同步适配与增强。

---

## 一、功能树：桌面端 Bots 总览画廊（Gallery）

| 节点编号 | 层级路径（入口 -> 交互 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-DBOT-GAL-01` | 设置弹窗 -> 左侧导航「Bots」-> 默认进入 `gallery` 总览页（`data-bot-view="gallery"`），**零嵌套二级 Bot 左树**（不渲染 `BotHeroCarousel` / `[data-bot-rail]`） | P0 | ✅ 已测 | N/A（已有独立 Bot Hub） | 真实 React 渲染 + 浏览器 L3 |
| `FT-DBOT-GAL-02` | 画廊信息减噪：页头仅显示 `Bots` 标题与搜索框（`data-bot-gallery-search`）；严禁出现“共 N 个智能体…”副标题、“不同网关实例彼此隔离…”提示、网关地址/端口或 `N 个 Bot · Nms` 延迟统计 | P0 | ✅ 已测 | N/A | 真实渲染 DOM 文本断言 |
| `FT-DBOT-GAL-03` | 多网关展示与离线兜底：`gateways.length >= 2` 时，画廊顶部渲染网关作用域分段条（`全部网关` + 各网关**仅名称**），`SettingsModal` 不再外层重复渲染 `GatewaySwitcher variant="bar"`；选 `全部网关` 时按网关名称分组展示卡片（组头仅状态点 + 网关名称，离线网关标离线态），选单个网关时切换 `selectedGatewayId`（若单选离线网关由 `GatewayScopeGuard` 拦截引导）；单网关时不渲染多余作用域条 | P0 | ✅ 已测 | N/A | 多网关快照状态 + `onSelectSettingsGateway` |
| `FT-DBOT-GAL-04` | 画廊搜索与空态/异常态：按名称、ID 或模型实时过滤卡片；零命中展示 `EmptyState` 与「重置搜索」按钮；花名册加载中展示骨架、加载失败展示重试按钮、空花名册展示引导空态与禁用态 `bot.createFirst` | P1 | ✅ 已测 | N/A | 真实状态机与交互 |
| `FT-DBOT-GAL-05` | Bot 卡片交互：卡片展示头像、名称、「默认」徽标、脏标、所属网关名称、简介、主模型与能力计数；点击卡片（或按 `Enter`/`Space`）触发 `onSelectBotSettle` 并进入 `studio` 工作台；非默认 Bot 支持悬停/聚焦显出「设为默认」快捷操作 | P0 | ✅ 已测 | N/A | 真实 Gateway `profiles` 切换 |

---

## 二、功能树：桌面端 Bot 专注工作台与草稿流（Studio）

| 节点编号 | 层级路径（入口 -> 交互 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-DBOT-STU-01` | 极简返回顶栏：进入 `studio`（`data-bot-view="studio"`）后，Bar 1 仅保留 `← 返回上一级`（`data-bot-back="true"`）；删除顶部重复头像 `<img>`、名称、默认标签、所属网关、右上角 ID 文本及「已同步」徽章；点击返回退出至 `gallery` | P0 | ✅ 已测 | N/A | 真实交互 + DOM 断言 |
| `FT-DBOT-STU-02` | 6 个一级 Tab 切换与键盘可达：`基本信息`、`人设 SOUL`、`工具`、`技能`、`MCP`、`记忆`；支持 `ArrowLeft`/`ArrowRight`/`Home`/`End` 切换、`focusAnchor` 检索直达及 `view.requestedTab` 外部直达自动入工作台并切 Tab | P0 | ✅ 已测 | N/A | 键盘导航 + `focusAnchor` |
| `FT-DBOT-STU-03` | 工作台详情加载与异常态：进入 `studio` 后若 `status === 'loading_detail'` 展示详情骨架屏；若 `status === 'detail_error'` 展示错误提示与重试按钮（触发 `onSelectBotSettle`） | P1 | ✅ 已测 | 已有独立状态 | 真实状态机与重试 |
| `FT-DBOT-BAS-01` | `基本信息` Tab 纯表单：头像悬停上传 + 旁边小图标按钮复制 Bot ID（`aria-label`/`title` 含完整 ID，点击写入剪贴板并触发通知）+ 可重置时显示重置头像小图标（`canResetAvatar`）；双列「显示名称」与「主推理模型」（`GroupedModelSelect`）；「职责简介」；「设为默认」`Switch`；只读所属网关名称（仅名称）；无冗余能力概览 | P0 | ✅ 已测 | 已有独立表单 | 真实 Gateway `profiles.update` |
| `FT-DBOT-SOUL-01` | `人设 SOUL` Tab：`SOUL.md` 编辑器（同步行号槽、UTF-8 字节统计、`64KB` 超限 `role="alert"` 警告、快捷插入 `{{user_name}}`/`{{workspace_root}}`、模板菜单套用架构师/审查员模板） | P0 | ✅ 已测 | 已有独立页 | 真实 Gateway `SOUL.md` 保存 |
| `FT-DBOT-DRF-01` | 跨 Tab 草稿、保存胶囊、确认条与退出弹窗：任意配置修改后底部浮起 `data-bot-save-dock="true"`（支持「重置」恢复原文与「保存」持久化）；保存失败展示可关闭 `errorBanner`；网关返回 `confirmRequired` 时展示 `confirmPending` 二次确认条；存在未保存草稿时触发退出/切换展示 `view.exitPrompt` 确认弹窗（取消 / 保留草稿 / 放弃更改） | P0 | ✅ 已测 | 已有 `MobileBotSaveBar` | 真实 Gateway 持久化 + 关闭重开验证 |

---

## 三、功能树：工具、MCP、技能与记忆单栏及只读二级详情页

| 节点编号 | 层级路径（入口 -> 交互 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-DBOT-TOOL-01` | `工具` Tab：工具搜索、全部/已启用/未启用筛选、`Switch` 开关；`authoritative === false` 时锁定只读并展示保护提示 | P0 | ✅ 已测 | 已有独立子页 | 真实 Gateway `toolsets` |
| `FT-DBOT-MCP-01` | `MCP` Tab：MCP 搜索、全部/已启用/未启用筛选、在线/离线/未知状态点、`Switch` 开关、单服务探活、「添加 MCP」弹窗（`McpAddDialog`）与「移除 MCP」二次确认弹窗（`McpRemoveConfirmDialog`） | P0 | ✅ 已测 | 已有独立子页 | 真实 Gateway `mcp.servers.*` |
| `FT-DBOT-SKL-01` | `技能` Tab 与二级详情页：搜索、全部/已启用/未启用筛选、`Switch` 开关与「安装技能」弹窗（`SkillInstallDialog`）；点击任意技能条目**不弹出 `[role="dialog"]` 模态框**，而是进入全屏二级详情页（`data-bot-subpage="skill"`，顶部 `← 返回技能` + 复制文档按钮，支持预览/源码切换与加载/报错重试/空态）；点击返回或按 `Esc` 仅退回技能列表（不关闭 `SettingsModal`） | P0 | ✅ 已测 | 已有 `presentation="page"` | 真实 Gateway `skills.manage` |
| `FT-DBOT-MEM-01` | `记忆` Tab 单栏双视图：Tab 标题为「记忆」；主区**单栏全宽**（无右侧 `300px` 检视分栏），工具栏提供 **「星图 / 列表」** 切换（`data-memory-view="star|list"`）、类型筛选、列表态关键词搜索与刷新；支持加载态、错误重试态、空态、列表零命中态与 `isProfileMismatch` 防串台 | P0 | ✅ 已测 | 已有 `CognitiveStarMapPanel` | 真实 Gateway `/api/learning/graph` |
| `FT-DBOT-MEM-02` | 记忆只读二级详情页：从星图点击节点或从列表点击条目，进入全屏二级详情页（`data-bot-subpage="memory"`，顶部 `← 返回记忆`），**只读**展示类型、引用次数、更新时间、记忆正文与关联节点跳转芯片（含加载/报错重试）；**不渲染任何 `<textarea>` / `<input>` / `[contenteditable="true"]` 与编辑/保存/删除按钮**；点击返回或按 `Esc` 仅退回记忆页（不关闭 `SettingsModal`） | P0 | ✅ 已测 | 已有 `presentation="page"` | 真实 Gateway `/api/learning/node` |
