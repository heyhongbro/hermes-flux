# Flux Design System 2.0

> 桌面、移动与浏览器预览的单一设计规范；具体数值与组件清单真值直接以代码包导出为准：[skins.ts](../../packages/ui/src/tokens/skins.ts)、[flux.ts](../../packages/ui/src/tokens/flux.ts)、[tailwind-entry.css](../../packages/ui/src/tailwind-entry.css)、[primitives/index.ts](../../packages/ui/src/components-react/primitives/index.ts)（基础原语）、[patterns/index.ts](../../packages/ui/src/components-react/patterns/index.ts)（跨页模式）与 [Button.tsx](../../packages/ui/src/components-react/primitives/Button.tsx)（Button 变体与密度类型）。历史视觉稿见 [previews/README.md](./previews/README.md)。

## 0. 裁决顺序

遇到规范与视觉稿或旧实现冲突时，按以下优先级裁决：

1. **用户明确要求**
2. **Design 2.0 核心原则与公共组件契约**（本文与 `@hermes-flux/ui` 公共导出）
3. **页面视觉稿**（仅作布局、信息架构与流程参考）

偏离公共约定须在提交或评审说明中留痕理由；缺少明确依据时复用最接近的现有模式。

## 1. Reuse, Never Reinvent

- **唯一组件入口**：交互控件一律复用 [primitives/index.ts](../../packages/ui/src/components-react/primitives/index.ts)（基础原语），跨页结构一律复用 [patterns/index.ts](../../packages/ui/src/components-react/patterns/index.ts)（跨页模式）。
- **按钮语义**：每个操作区通常仅一个 `default` 主动作；常规工具与对话框次操作用 `outline`（`bg-card` + 描边）；高危最终确认用 `destructive`；完整变体与尺寸密度类型见 [Button.tsx](../../packages/ui/src/components-react/primitives/Button.tsx)（禁止业务页覆写颜色）。
- **禁止裸写原生控件**：业务组件禁止裸写 `<button>`、文本/搜索 `<input>`、`<select>`、`<textarea>` 及手写 `role="switch|dialog|menu"`。
- **单向与按文件导入**：`components-react/` 内部一律按文件导入（`../primitives/<Name>.js`，禁止 barrel）；禁止跨业务域偷引 `settings/` 内部实现。
- **扩公共、不复制**：缺少小变体或密度态时只扩展公共组件，不在业务页复制私有变体，并禁止留存仅被 `Gallery.tsx` 或测试引用的僵尸组件。

## 2. Single Token Truth

- **双皮肤单真值**：全站仅深色与浅色两套皮肤（跟随系统只决定择其一，旧皮肤 ID 仅在读取边界归一化）。色值唯一真值在 [skins.ts](../../packages/ui/src/tokens/skins.ts)，尺寸/字阶/圆角/动效在 [flux.ts](../../packages/ui/src/tokens/flux.ts)；改色后运行 `node --experimental-strip-types scripts/design-audit/emit-skins.mjs` 同步首屏样式，确保宿主、Portal、预览同源。
- **全量消费语义 Token**：语义色（`background`/`sidebar`/`panel`/`card`/`popover`/`foreground`/`info`/`success`/`warning`/`destructive`）、4px 网格、圆角（`inner`/`card`/`panel`/`window`/`full`）、阴影（`card`/`window`/`dock`）、字阶（`hero`–`micro`）、字体（`font-ui`/`font-code`）与动效（`--duration-fast`/`--duration-normal`，遵守减少动态效果偏好）一律走语义 Token。
- **层级与零覆写**：平铺容器零阴影，浮层才投影，严禁「盒中盒」；禁止向原语传颜色/表面覆写或硬编码色值、字号、圆角像素及任意值/小数间距。

## 3. Unified Overlays & Sheets

- **桌面弹框**：一律走 `ModalShell`（禁止新建裸 `DialogContent` 或手搓 `ConfirmModal`）；最多允许 **1 层**子确认弹窗；保证键盘可达、Esc 分层与关闭后恢复焦点。
- **移动端底部抽屉（收口为 2 种标准态）**：
  1. **无标题卡片式（选单 / 菜单类）**：顶部抓手、无标题、无 `×` 关闭按钮、分组圆角卡片与统一选中态（用于模型、审批、网关及操作选单）。
  2. **有标题表单式（输入 / 筛选 / 二级确认）**：顶部抓手 + 标题 + 底部安全区主次操作。
- **深度边界**：长流程或复杂表单走全屏子页，严禁抽屉套抽屉。

## 4. Gateway & Scope Discipline

- **唯一标准**：正式以 **`GatewaySwitcher` + `GatewayScopeGuard`** 作为多网关切换与不可用态拦截的唯一标准（已废弃 `GatewayScope` / `GatewayResources`）。
- **单网关隐身与竞态防护**：仅 1 个有效网关时自动隐身；多网关写操作须显式绑定目标 `gatewayId`，异步读写捕获发起时的目标并拦截过期响应回写。
- **克制呈现**：`GatewaySwitcher` 不显示 gateway 地址与 URL，保持充裕的高度、留白与呼吸感；禁止各业务页手搓网关选择器或模型选择器。

## 5. Platform Density & UX Baseline

- **桌面端**：13px 正文，常规操作 32px（`size="action"`）/ 紧凑工具 28px（`size="xs"`），停靠检查器采用 `bg-card` 表面且顶部最多双栏（40px 标题栏 + 36px 工具栏）。
- **移动端**：显式传递 `density="mobile"`，15px 正文，全部交互热区 ≥44×44px；仅独占整行的主按钮可见高 44px（`fullWidth`），其余行内/并排按钮可见高 32px（扩展热区 ≥44×44px）；底部浮层留出 `var(--m-bottom-inset)` 兼顾安全区与软键盘；**严禁把关键操作藏在 hover 后**；遵循原生返回栈逐层退回。
- **双端通用**：同一视图维持单一对齐主轴；所有异步区必有加载（`Skeleton`）、空态（`EmptyState`）与错态恢复；高危/破坏性操作必经二次确认；全量 17 种语言用户可见文案与可访问名称一律走 `t()`（同步 [messages](../../packages/ui/src/i18n/messages)），允许长文案换行且不截断关键语义。

## 6. Gate Over Reminder

- **静态门禁兜底**：非组件标签、Token 越界、样式表硬编码色值/字号/圆角、跨业务域偷引 `settings/` 与僵尸组件由自动化门禁拦截（见 [quality-gates.md](../quality-gates.md)）；提交前至少跑通 `npm run build:ui`、`node --test packages/ui/__tests__/flux-cutover.test.mjs`、`npm run gates`。
- **视觉与双视角盲审**：视觉改动须运行 `npm run verify:flux-gallery`（共享组件改动叠加 `npm run verify:gallery`），覆盖窄屏、深浅主题、长文案与异常态；代码 Review 通过后、交付用户前，由独立只读子 Agent 对照本文与 `@hermes-flux/ui` 公共导出执行**代码 + 渲染双视角盲审**。
