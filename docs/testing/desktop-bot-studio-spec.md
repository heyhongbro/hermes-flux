# 测试设计文档：桌面端 Bot Studio 重构（Stage 3 · 双审加固版）

> 对应功能树：[`docs/feature-trees/desktop-bot-studio.md`](../feature-trees/desktop-bot-studio.md)。
> 目标：100% 覆盖功能树全部叶子节点，确保无假绿断言（先红后绿）。

---

## 一、单元测试设计（L2：`packages/ui/__tests__/desktop-bot-studio.test.mjs` + `bot-panel-logic.test.mjs` + `settings-modal.test.mjs`）

| 用例 ID | 覆盖功能树节点 | 验证内容与反假绿机制 |
| :--- | :--- | :--- |
| `UT-DBOT-01` | `FT-DBOT-GAL-01`, `FT-DBOT-GAL-02` | 渲染 `SettingsModal`（`section="agents"`）：断言默认渲染 `data-bot-view="gallery"`；在 `gallery` 与 `studio` 双视图下均断言 `[data-bot-rail]` 与 `[data-bot-carousel]` 计数为 `0`；断言页面文本不含 `/:\d{2,5}\|\bms\b\|https?:\/\/\|ws:\/\/\|彼此隔离\|共\s*\d+\s*个/i`。 |
| `UT-DBOT-02` | `FT-DBOT-GAL-03`, `FT-DBOT-GAL-04` | 多网关（`gateways.length >= 2`）与边界态：断言渲染网关作用域分段条（仅显示「全部网关」与各网关名称，正则校验不含端口/RTT/URL/计数）、选 `全部网关` 时按网关名称分组展示、选单网关触发 `onSelectSettingsGateway`、单选离线网关时展示 `GatewayScopeGuard`、单网关隐藏作用域条且 `SettingsModal` 不在外层重复渲染 `GatewaySwitcher`；覆盖搜索过滤、「重置搜索」空态、加载骨架、`list_error` 重试、空花名册与禁用态 `bot.createFirst`。 |
| `UT-DBOT-03` | `FT-DBOT-GAL-05`, `FT-DBOT-STU-01`, `FT-DBOT-STU-03` | 画廊卡片交互与极简顶栏：校验卡片含默认徽标、脏标、网关名与能力计数；点击卡片与键盘 `Enter`/`Space` 均触发 `onSelectBotSettle` 并进入 `data-bot-view="studio"`；支持非默认 Bot「设为默认」；在 `studio` 校验 Bar 1 仅含 `[data-bot-back="true"]` 与关闭钮，且 Bar 1 内 `<img>` 计数为 `0`、不含冗余 ID/「已同步」文本；覆盖 `loading_detail` 骨架与 `detail_error` 重试。 |
| `UT-DBOT-04` | `FT-DBOT-STU-02`, `FT-DBOT-BAS-01` | 6 Tab 导航与基本信息表单：校验 `ArrowLeft`/`ArrowRight`/`Home`/`End` 键盘切 Tab、`focusAnchor` 与 `requestedTab` 直达；校验 `copyBotIdBtn` 图标按钮存在、点击调用 `onCopy` 并提示、存在重置头像小图标（`canResetAvatar`）、`#bot-description`、`GroupedModelSelect`、`Switch`（设为默认）、只读网关名称，且**不存在**重复能力概览区块。 |
| `UT-DBOT-05` | `FT-DBOT-SOUL-01`, `FT-DBOT-DRF-01` | SOUL 编辑器与草稿流：校验行号槽、快捷变量、模板菜单、`64KB` 超限 `role="alert"`；修改后 `data-bot-save-dock="true"` 出现，验证重置按钮恢复原文与保存提交；验证 `errorBanner` 关闭、`confirmPending` 二次确认与 `view.exitPrompt` 弹窗三按钮。 |
| `UT-DBOT-06` | `FT-DBOT-SKL-01` | 技能 Tab 与二级详情页：验证搜索/状态筛选/`Switch` 切换/`SkillInstallDialog` 入口；点击技能行**前后**对比 `[role="dialog"], [aria-modal="true"]` 计数严格不变（`after === before`），且 `[data-bot-subpage="skill"]` 可见、不在任何 `role="dialog"` 内、支持预览/源码切换、复制文档与返回；`Esc` 退回列表且不关闭 `SettingsModal`。 |
| `UT-DBOT-07` | `FT-DBOT-MEM-01`, `FT-DBOT-MEM-02` | 记忆 Tab 单栏与只读二级详情页：Tab 文案为「记忆」（中英文同步校验）；断言无右侧 `300px` 分栏（`[data-memory-inspector]` 为 0）；支持「星图 / 列表」切换（`data-memory-view="star|list"`）、类型过滤、列表搜索、刷新与加载/报错/空态；分别从**星图节点**和**列表行**点击进入 `[data-bot-subpage="memory"]`，均断言 `[role="dialog"], [aria-modal="true"]` 计数不变、内部 `textarea, input:not([type="hidden"]), [contenteditable="true"]` 计数为 `0`、无 `/编辑\|保存\|删除\|edit\|save\|delete/i` 按钮、支持关联节点芯片跳转与 `Esc` 退回。 |
| `UT-DBOT-08` | `FT-DBOT-TOOL-01`, `FT-DBOT-MCP-01` | 工具与 MCP 交互：实际触发工具开关切换、校验 `authoritative === false` 只读保护；触发 MCP 探活、`McpAddDialog` 与 `McpRemoveConfirmDialog` 打开与交互。 |

---

## 二、真实浏览器 E2E 测试设计（L3：`e2e/l3/19-desktop-bot-studio.spec.mjs`）

> 严禁在 `E2E-DBOT-01..04` 内使用 `test.skip()`；接入 `.github/workflows/e2e-common.yml`（`playwright-l3` 真实 Vite 渲染器 + 真实 Gateway 协议），并同步提升 `FLUX_L3_MIN_PASSED`。

| 用例 ID | 覆盖功能树节点 | 真实浏览器闭环步骤与防假绿断言 |
| :--- | :--- | :--- |
| `E2E-DBOT-01` | `FT-DBOT-GAL-01..05` | 打开桌面设置 -> Bots：校验默认处于 `data-bot-view="gallery"`、`[data-bot-rail]`/`[data-bot-carousel]` 为 0、无地址/延迟/统计废话；验证多网关分组/切换展示（仅名称）、搜索筛选与重置、卡片点击/键盘进入 `studio` 并拉取真实 Gateway 详情。 |
| `E2E-DBOT-02` | `FT-DBOT-STU-01..02`, `FT-DBOT-BAS-01`, `FT-DBOT-SOUL-01`, `FT-DBOT-DRF-01` | 校验 Bar 1 仅留 `← 返回上一级`（无头像/名称/ID/已同步）、`ArrowRight` 键盘切 Tab、基本信息图标复制 ID、修改 `SOUL.md` 并保存 -> **关闭设置弹窗后重新打开再次进入该 Bot** 断言修改仍已持久化；修改草稿点击返回触发 `exitPrompt` 验证防误丢。 |
| `E2E-DBOT-03` | `FT-DBOT-SKL-01`, `FT-DBOT-MEM-01..02` | 「技能」Tab 点击技能行进入 `[data-bot-subpage="skill"]`（断言弹窗计数严格不变），按 `Esc` 仅退回技能列表（设置窗仍开启）；「记忆」Tab 切换 `星图` / `列表` 视图，分别点击星图节点与列表行进入 `[data-bot-subpage="memory"]`，断言无任何输入框/编辑/保存/删除按钮且弹窗计数不变，点击返回。 |
| `E2E-DBOT-04` | `FT-DBOT-TOOL-01`, `FT-DBOT-MCP-01` | 「工具」Tab 搜索并切换工具开关；「MCP」Tab 搜索、打开 `McpAddDialog` 校验回归正常。 |
