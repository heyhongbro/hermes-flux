# 功能树：移动端「成果物」A2 重设计、全站可复用 UI 套件与桌面端 `.icon-btn` 修复（穷尽叶子清单 · 双审修订版）

> 关联测试设计：[`docs/testing/inspector-reusable-ui-spec.md`](../testing/inspector-reusable-ui-spec.md)。
> 设计规范：[`docs/design-system/README.md`](../design-system/README.md)。
> 审阅状态：已接收阶段 3 双独立只读子 Agent 审查意见（覆盖完备性与反假绿），全部补充叶子节点、事件兼容性、门禁盲区与 Harness 缺口已闭环修订。
> 覆盖状态口径：表内状态将在 Stage 4/5/7 完成后依次由 `🟡 待实现` 更新为 `✅ 已测`。

---

## 零、改动点与关联影响面枚举（阶段 1）

1. **L1 原子层：官方 shadcn/ui `primitives/Tabs`（`@radix-ui/react-tabs`）**
   - 直接能力：安装 `@radix-ui/react-tabs`，新增 `packages/ui/src/components-react/primitives/Tabs.tsx`（导出 `Tabs`、`TabsList`、`TabsTrigger`、`TabsContent`）并从 `primitives/index.ts` 导出。
   - 支持形态：`underline`（`align: 'start' | 'equal'`、`indicator: 'label' | 'cell'`、`hairline?: boolean`，支持**方案 A2** 四等分铺满 + 贴字宽 `2px` 滑动指示线，采用 `h-1 scale-y-50 origin-bottom bg-foreground rounded-full` 同时满足 `gallery.mjs` `borderWidth <= 1` 与 `visual/fractional-spacing` 零小数网格门禁）与 `segmented`；支持 `density: 'desktop' | 'mobile'`（`underline` 移动端保持 `h-9` 视觉高 + `after:-inset-y-1 after:inset-x-0` `>=44px` 隐形热区；`segmented` 移动端保持既有 `min-h-11` 兼容合同）。
   - 事件兼容：Radix `TabsTrigger` 原生仅在 `onMouseDown` / `onKeyDown` 切换状态，包装层补齐 `onClick` 委托（含 `disabled` 与当前值守卫），确保真实触控、CDP DOM `.click()` 与既有 React Hook Driver 单测全链路一致。
   - 传递影响面：`packages/ui/package.json`、`package-lock.json`、`packages/ui/src/components-react/patterns/FilterTabs.tsx`、`packages/ui/__tests__/primitives-consumption.test.mjs`。

2. **L1 原子扩展与 L2 模式层：`Select` / `CollectionFilterBar` / `BatchActionBar`**
   - `selectTrigger.tsx` 与 `primitives/Select.tsx`：新增 `variant: 'tinted'`（定义于原语内部 `cva`，避免业务层传色触发 `visual/no-primitive-color-override`）、`fit: 'full' | 'auto'`（默认保持 `'full'` 兼容全部 8 处现有消费者）、`touchHalo?: boolean`（`h-8` 紧凑触发器 + `after:-inset-y-2 after:-inset-x-1` `48px` 隐形触控热区）。
   - `patterns/CollectionFilterBar.tsx`：封装 `primitives/Select`（默认 `presentation="menu"`，支持 `'sheet' | 'auto'`）+ 激活态一键清除按钮（`Button size="icon-xs"` + 移动端 `after:-inset-2` 热区）+ 右侧 `trailing` 插槽。
   - `patterns/BatchActionBar.tsx`：统一导出 `SelectionModeToggle`、`SelectionCheckBadge`、`BatchActionBar`（`placement: 'sticky-bottom' | 'inline' | 'footer'`，`density: 'desktop' | 'mobile'`）、`MediaActionButtons`（单条下载与分享，`e.stopPropagation()` 防穿透）。
   - **全站三大业务消费端与展示面同步收口**：
     1. `packages/ui/src/components-react/mobile/MobileInspectorScreen.tsx` + `packages/ui/src/styles/mobile-shell.css`（第一层切为方案 A2 四等分贴字宽下划线 `FilterTabs`，第二层切为 `CollectionFilterBar presentation="menu"` + `SelectionModeToggle` + `SelectionCheckBadge` + `MediaActionButtons` + `BatchActionBar`）；
     2. `packages/ui/src/components-react/inspector/ArtifactsPane.tsx`（桌面右侧栏切为 `SelectionModeToggle` + `SelectionCheckBadge` + `MediaActionButtons` + `BatchActionBar placement="footer"`）；
     3. `packages/ui/src/components-react/conversation/TurnDeliverables.tsx`（对话气泡成果物切为 `SelectionModeToggle` + `SelectionCheckBadge` + `BatchActionBar placement="inline"`）；
     4. `packages/ui/src/components-react/gallery/Gallery.tsx` + `packages/ui/src/i18n/messages/gallery.ts`（增补 `Tabs`、`CollectionFilterBar`、`BatchActionBar` 展区，兼容 `gallery.mjs`）；
     5. 校验所有现有 `FilterTabs` 消费者（`AutomationDashboard`、`MobileAutomationScreen`、`MobileBotSubpage`、`SwitchDefaultProviderDialog`、`ArtifactsPane`、`Gallery`）无双重分割线与退化。

3. **桌面端 `.icon-btn` 白方块样式回归修复**
   - 直接能力：修复 `packages/desktop/src/renderer/styles.css` 第 834 行在 commit `f140395` 把 `.icon-btn` 收窄为 `.flux-titlebar .icon-btn` 导致的样式丢失问题，恢复为 `.icon-btn, .flux-titlebar .icon-btn`（置于 `.active-tool-btn` 与 `@media (max-width: 768px)` 之前），并补充 `.icon-btn:focus-visible` 焦点环（保留独立 `.flux-titlebar .icon-btn:focus-visible` 规则）。
   - 传递影响面：
     - 桌面右侧工作区文件树：`#btn-file-tree-refresh`、`#btn-file-tree-toggle`、`#btn-file-tree-expand`；
     - 桌面右侧预览窗控与文件工具栏：`#btn-inspector-back-status`、`#toggle-inspector-fullscreen-btn`、`#toggle-inspector-close-btn`、`#btn-file-toggle-mode`、`#btn-file-search`、`#btn-file-toggle-lineno`、`#btn-file-open-external`、`#btn-file-copy-content`、`#btn-file-copy-path`、`#btn-file-download`、`#btn-close-search`；
     - `SubagentDetailView.tsx` 顶栏 3 个按钮（`subagent-back-btn`、`subagent-fullscreen-btn`、`subagent-close-btn`）及 `@media (max-width: 768px)` 移动热区；
     - `Titlebar` `.flux-titlebar .icon-btn` 优先级与移动端 `28×28px + ::after(-8px)` 几何不变量。

4. **设计系统规则、机械门禁与测试/Harness 同步**
   - `AGENTS.md` 与 `docs/design-system/README.md`：写入简洁两句话「禁止重复造轮子、UI 优先复用 `primitives/` 与 `patterns/`」硬规约及速查表；
   - `scripts/gates/rules/visual.mjs`：将 `Tabs` / `TabsList` / `TabsTrigger` / `CollectionFilterBar` / `BatchActionBar` 纳入 `noPrimitiveColorOverride`（或新增语义覆写守卫）并在 `noPrimitiveCssOverride` 中增加 `[role="tablist"]` / `[role="tab"]` / `[data-tabs-glider]` 防护，同步在 `scripts/verify/gallery.mjs` 验证新组件真实挂载；
   - `e2e/l3/harness/ephemeral-gateway-harness.mjs`：扩展 `messagesBySession` / `promptSubmitHandler` 与 `.mp4`/`.html`/`.md`/`.svg` MIME 响应；
   - 更新受影响现有测试（`mobile-settings-subpages.test.mjs`、`mobile-deliverables.test.mjs`、`turn-deliverables-gallery.test.mjs`、`primitives-consumption.test.mjs`、`titlebar-geometry.test.mjs`、`deliverables-and-folder-ux-cdp.test.mjs`）及 `e2e/l3/playwright.config.mjs`、`.github/workflows/e2e-common.yml`（修正 `FLUX_L3_MIN_PASSED` 基线）。

---

## 一、功能树 A：L1 / L2 可复用 UI 原语与模式组件

### A.1 `primitives/Tabs`（`@radix-ui/react-tabs`）与 `patterns/FilterTabs`

| 节点编号 | 层级路径（组件 -> 变体 -> 叶子行为与边界） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件/验证要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-UI-TAB-01` | `primitives/Tabs` 基于 `@radix-ui/react-tabs` 渲染 `role="tablist"`、`role="tab"`、`role="tabpanel"`；支持受控 `value` / `onValueChange` 与非受控 `defaultValue`；点击（含 `onMouseDown` 与 `onClick` 委托）、键盘 `ArrowLeft`/`ArrowRight`/`Home`/`End`/`Space`/`Enter` 切换聚焦与激活态（自动跳过 `disabled` 页签）；支持空 `options = []` 与未命中 `value`（隐藏滑轨不崩溃） | P0 | ✅ 已测 | ✅ 已测 | L2 SSR/Driver + L3 真实键盘与点击 |
| `FT-UI-TAB-02` | `TabsList` 支持 `variant="underline"`（无外框，可选 `hairline?: boolean` 默认 `false` 避免与外层 `MobileAutomationScreen`/`SwitchDefaultProviderDialog`/`RightInspectorShell` 产生双线，设为 `true` 时输出 `border-b border-border-subtle`）与 `align="equal"`（2/3/4/5 项等分网格 `grid-cols-N` 或 `flex-1` 兜底，`maxWidth - minWidth <= 2px`）及 `align="start"` | P0 | ✅ 已测 | ✅ 已测 | L2 类名与边界断言 + L3 几何实测 |
| `FT-UI-TAB-03` | `indicator="label"` 模式通过 `<span data-tab-label="true">` 实测文字宽度并驱动 `<span data-tabs-glider="true">` 贴字居中滑动线（采用 `h-1 scale-y-50 origin-bottom bg-foreground rounded-full`，满足 `borderWidth === 0` 且零 `h-0.5`），`indicator="cell"` 铺满触发器宽；切换 Tab、动态增减选项（如 `countVid === 0`）、或 `ResizeObserver` 触发重算时同步跟随；SSR / 无 DOM `ResizeObserver` 环境提供触发器内嵌降级指示线 | P1 | ✅ 已测 | ✅ 已测 | L2 模拟 DOM/降级 + L3 滑轨居中实测 |
| `FT-UI-TAB-04` | `variant="underline"` + `density="mobile"` 视觉保持 `h-9`（`36px`）轻盈高度并以 `after:-inset-y-1 after:inset-x-0` 扩出 `44px` 触控热区；`variant="segmented"` + `density="mobile"` 保持 `min-h-11` 兼容既有契约 | P0 | ✅ 已测 | ✅ 已测 | L2 + Gate 4e + `gallery.mjs` |
| `FT-UI-TAB-05` | `patterns/FilterTabs` 底层完全收敛到 `primitives/Tabs`，新增 `disabled?: boolean`、`align?: 'start' | 'equal'`、`indicator?: 'label' | 'cell'`、`hairline?: boolean`，保留 `variant`、`density`、`trailing`、`dataFilter`（-> `data-provider-filter`）、`data-density`、`data-active`、`testId`；全部 6 处现有消费者（`AutomationDashboard`、`MobileAutomationScreen`、`MobileBotSubpage`、`SwitchDefaultProviderDialog`、`ArtifactsPane`、`Gallery`）零回归 | P0 | ✅ 已测 | ✅ 已测 | 全量现有单测 + `verify:gallery` |

### A.2 `primitives/Select` 扩展与 `patterns/CollectionFilterBar`

| 节点编号 | 层级路径（组件 -> 交互 -> 叶子行为与边界） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件/验证要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-UI-SEL-01` | `selectTrigger.tsx` 与 `primitives/Select` 新增 `variant="tinted"`（`bg-primary-subtle`）、`fit="full" | "auto"`（默认 `'full'` 保障全部 8 处现有消费者零缩窄）、`touchHalo?: boolean`（`h-8` 紧凑视觉 + `after:-inset-y-2 after:-inset-x-1` 48px 触控热区）；保留 `disabled` 触发器/选项、无匹配 `value` 回落 `placeholder`、`aria-expanded`、`Esc`/点外关闭及 `presentation="menu" | "sheet" | "auto"` | P0 | ✅ 已测 | ✅ 已测 | L2 + Gate 4e (`no-primitive-color-override`) |
| `FT-UI-FLT-01` | `CollectionFilterBar` 左侧渲染 `<Select fit="auto" touchHalo />`：默认态 `variant="ghost"`，激活非默认过滤时切换为 `variant="tinted"`，自定义 `renderValue` 显示筛选图标、当前文案与等宽计数（`tabular-nums`）；支持 `disabled` | P0 | ✅ 已测 | ✅ 已测 | L2 + L3 |
| `FT-UI-FLT-02` | `presentation="menu"`（移动端筛选条默认偏好）点击触发器后经 Radix `MenuContent` 弹出锚定单选菜单（`role="menu"` / `role="menuitemradio"`），展示全部选项、对应计数及 `aria-checked="true"`；支持 `presentation="sheet"` / `"auto"` | P0 | ✅ 已测 | ✅ 已测 | L3 真实 Radix Portal 菜单与 `aria-checked` |
| `FT-UI-FLT-03` | 非默认过滤态（`value !== defaultValue`）渲染一键清除按钮（`<Button variant="ghost" size="icon-xs">`，带 `resetAriaLabel` 与移动端 `after:-inset-2` 热区），点击立即调用 `onChange(defaultValue)` 恢复；默认态隐藏清除按钮 | P1 | ✅ 已测 | ✅ 已测 | L2 + L3 |
| `FT-UI-FLT-04` | 右侧提供 `trailing` 插槽，整体单行排列（`320px` 窄屏下左侧触发器可安全截断且与右侧插槽不溢出/不重叠），绝不渲染第二个 `role="tablist"` | P0 | ✅ 已测 | ✅ 已测 | L2 + L3 `320px` 几何校验 |

### A.3 `patterns/BatchActionBar`（统一多选、勾选、下载、分享套件）

| 节点编号 | 层级路径（子件 -> 交互 -> 叶子行为与边界） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件/验证要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-UI-BAT-01` | `SelectionModeToggle`：统一「多选 / 完成」切换按钮（基于 `Button`），支持 `iconOnly`（必带 `aria-label` + 可选 `title` 配合 `<Tooltip>`）、文字双态、`disabled`、`aria-pressed` 及 `density` 密度自适应 | P0 | ✅ 已测 | ✅ 已测 | L2 + L3 |
| `FT-UI-BAT-02` | `SelectionCheckBadge`：统一卡片右上角（`placement="overlay"`, `size="md"` `size-5 rounded-full`）与列表行内（`placement="inline"`, `size="sm"` `size-4 rounded-inner` 或 `md`）选中圆标，带 `aria-hidden="true"`、`data-checked="true" \| "false"` 与语义 Token | P1 | ✅ 已测 | ✅ 已测 | L2 + L3 |
| `FT-UI-BAT-03` | `BatchActionBar`：统一全选/取消全选（`totalCount === 0` 时全选禁用）、可选独立已选计数（如桌面 `ArtifactsPane` 与 `TurnDeliverables` 展示，移动端将计数内嵌按钮则可省略）、下载按钮与可选分享按钮（`selectedCount === 0` 时两者均 `disabled`）、可选 `extraActions` 插槽，支持 `placement="sticky-bottom" | "inline" | "footer"` 与 `density="desktop" | "mobile"` | P0 | ✅ 已测 | ✅ 已测 | L2 + L3 |
| `FT-UI-BAT-04` | `MediaActionButtons`：统一单条目快捷下载/分享图标按钮组（基于 `Button`），自动执行 `e.stopPropagation()` 防穿透父卡片点击；支持 `variant="secondary" | "ghost"`、`revealOnHover`（桌面悬浮显示、移动常显 `>= 44px` 热区），无任何回调时返回 `null` | P1 | ✅ 已测 | ✅ 已测 | L2 + L3 |

---

## 二、功能树 B：移动端检查舱（方案 A2）与双端三大消费端收口

### B.1 移动端检查舱顶栏与「成果物」Tab（`MobileInspectorScreen.tsx`）

| 节点编号 | 层级路径（入口 -> 交互 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-MOB-INS-01` | 进入检查舱（`mobile-inspector-pane`）：顶部 `.m-inspector__seg-wrap` 渲染唯一一套四等分铺满发丝下划线 `FilterTabs`（`variant="underline" align="equal" indicator="label" hairline density="mobile"`，顺序为 `子代理/成员 | 成果物 | 变更 | 文件` / `Agents/Members | Outputs | Diffs | Files`，默认选中第 1 项，无外层方盒、无第二个 `tablist`）；中英文等宽分布（`max - min <= 2px`）、左右对称（`>= 8px`）、顶部总控高 `< 88px` 且首张内容卡无遮挡、多视口（`320/390/430`）无溢出，贴字宽滑线精准居中（`|gliderCenter - labelCenter| <= 2px` 且 `|gliderWidth - labelWidth| <= 4px`） | P0 | N/A | ✅ 已测 | 真实浏览器多视口 & 双语几何实测 |
| `FT-MOB-INS-02` | 页签切换与状态保持：点击或键盘 `ArrowRight`/`Enter` 切换 4 个页签（含群聊 `activeFocus.type === 'group'` 第 1 项展示 `成员` / `groupState.memberActivity` 实时活跃与静态回退），滑轨同步跟随；切至 `子代理`/`变更`/`文件` 时不渲染成果物筛选栏，切回「成果物」保持内容完整 | P0 | N/A | ✅ 已测 | 真实浏览器交互 + Gateway 数据 |
| `FT-MOB-INS-07` | 「子代理」首栏（`MobileInspectorSubagentsPane`）：同源消费 `SubagentStore`，空态使用 `EmptyState`；`queued`/`running` 置顶（按 `startedAt` 升序），终态折叠保留（有活跃任务默认收起，仅终态默认展开，`focusKey` 变更重置展开态）；复用 `SubagentRow(density="mobile")` 与 `Badge(size="status")`，合成 `deleg:` ID 隐藏终止钮，真实活跃任务行内 `终止` 按钮防冒泡并满足 32px 可见高 / >=44px 热区；展示 `listSyncError` 与群聊 `groupError`/`blocked` 徽标 | P0 | N/A | ✅ 已测 | L2 单测 + `verify:flux-gallery` 双语双主题多视口 |
| `FT-MOB-INS-08` | 移动端子代理全屏详情与返回栈（`.m-inspector__subagent-detail`, `z-index: 28`）：复用 `SubagentDetailView(density="mobile")`，含 `subagent-switcher`、遥测/耗时/Token/可点击文件芯片（文件阅读器 `.m-inspector__reader` 叠在 `z-index: 30` 上层，返回优先级 `reader > subagent > stage`）、`compactTrace: true` 只读执行流与 `degraded_tail` 日志、运行期双行 Steer 表单与单任务终止、终态复制摘要与引用回主对话输入框；进入检查舱默认重置到 `subagents`，离开检查舱或切换页签立即停止详情轮询 | P0 | N/A | ✅ 已测 | L2 UI + 协调器单测 + `verify:flux-gallery` |
| `FT-MOB-INS-03` | 「成果物」空态（`artifacts.length === 0`）：直接渲染 `EmptyState`，不渲染 `CollectionFilterBar`、`SelectionModeToggle` 与 `BatchActionBar` | P1 | N/A | ✅ 已测 | L2 + L3 |
| `FT-MOB-INS-04` | 「成果物」筛选条（`CollectionFilterBar presentation="menu"`）：仅列出数量 `> 0` 的可用类别 + `全部`（若无视频则不列 `视频` 选项）；点击打开 Radix `DropdownMenu` 显示等宽计数；切换类别实时过滤并使触发器进入 `tinted` 高亮态与显示 `×` 重置钮；若已选类别在数据缩水后零命中则展示 `EmptyState`（`artifactsNoMatch`）+ 可用重置钮 | P0 | N/A | ✅ 已测 | L2 + L3 真实菜单与过滤闭环 |
| `FT-MOB-INS-05` | 「成果物」普通浏览交互：图片/文档混排时显示分组小标题，纯图片或纯文档时自动隐藏分组小标题；缩略图走 `resolveMediaUrl` 水合且拦截 `*.relay.hermes.internal` 合成 URL 并提供兜底图标；点击图片优先 `onOpenMediaLightbox`（缺省回落 `onOpenArtifactFile` -> `onOpenWorkspaceFile` -> `onOpenItem`）；文档/视频单条 `MediaActionButtons` 按回调条件渲染且不穿透行点击，点击文档进全屏阅读器 | P0 | N/A | ✅ 已测 | L2 + L3 |
| `FT-MOB-INS-06` | 「成果物」多选批量操作：点击 `SelectionModeToggle`（`mobile-artifacts-select-toggle`）进入多选并隐藏单条快捷按钮；勾选态渲染 `SelectionCheckBadge`；`BatchActionBar`（`sticky-bottom`）在 `0` 选中时禁用下载/分享；全选严格作用于当前过滤后的可见条目（切换筛选不丢已选或在退出多选时清空）；点击下载触发 `onDownloadArtifacts` 并**退出多选且清空选择**，点击分享触发 `onShareArtifacts` 并**保留多选态**（浏览器无原生分享时安全弹出 `shareUnsupported` 提示无报错）；`artifacts.length === 0` 时自动退出多选 | P0 | N/A | ✅ 已测 | L2 + L3 真实点击流 |

### B.2 桌面端成果物侧栏（`ArtifactsPane.tsx`）与对话气泡成果物（`TurnDeliverables.tsx`）

| 节点编号 | 层级路径（入口 -> 交互 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-DSK-ART-01` | 桌面端 `ArtifactsPane`：`isOpen === false` 返回 `null`；`isFullscreen` 切换 `RightInspectorShell mode="fullscreen"`（`bordered={false}`）；`rows.length === 0` 展示 `EmptyState`（隐筛选条与批量底栏）；`countVid === 0` 隐藏视频筛选 tab；支持搜索 + 分类联合过滤与零命中 `EmptyState`；`grid` / `list` 视图切换复用 `SelectionCheckBadge`（`overlay` vs `inline`）与 `MediaActionButtons`（悬浮显示 + `stopPropagation`，桌面无 `onShare` 不显分享钮）；支持 `Enter`/`Space` 键盘打开与 `activeFilePath` 高亮；`SelectionModeToggle` 与 `BatchActionBar`（`footer`，`0` 选禁用）全部保留既有 `data-testid` | P0 | ✅ 已测 | N/A | L2 React 组件测试 + L3 真实浏览器 |
| `FT-CNV-DLV-01` | 对话气泡 `TurnDeliverables`：仅在 `deliverables.length >= 2 && (onDownloadDeliverables || onShareDeliverables)` 时显示 `SelectionModeToggle`（单条目或无回调时隐藏）；进入多选后在图片、视频、文档三类条目上均渲染 `SelectionCheckBadge`（含失败图片降级框）与隐藏单条快捷按钮；`BatchActionBar`（`inline`）在桌面端按 `onShareDeliverables === undefined` 仅展下载、在移动端同时展下载与分享，`selectedCount === 0` 时禁用，下载后自动退出多选并清空 | P0 | ✅ 已测 | ✅ 已测 | L2 + L3 双端实测 |

---

## 三、功能树 C：桌面端 `.icon-btn` 白方块回归修复与规范固化

| 节点编号 | 层级路径（入口 -> 计算样式 -> 叶子行为与边界） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-DSK-ICO-01` | 桌面右侧工作区文件树（`#btn-file-tree-refresh`、`#btn-file-tree-toggle`、`#btn-file-tree-expand`）、预览面板与工具栏全部 10 个控制按钮（`#btn-inspector-back-status`、`#toggle-inspector-fullscreen-btn`、`#toggle-inspector-close-btn`、`#btn-file-toggle-mode`、`#btn-file-search`、`#btn-file-toggle-lineno`、`#btn-file-open-external`、`#btn-file-copy-content`、`#btn-file-copy-path`、`#btn-file-download`、`#btn-close-search`）以及 `SubagentDetailView` 顶栏 3 个按钮（`subagent-back-btn`、`subagent-fullscreen-btn`、`subagent-close-btn`）：非激活常态具有 `backgroundColor === rgba(0, 0, 0, 0)`、`border: 1px solid transparent`、`28×28px` 尺寸与 `var(--secondary-foreground)` 图标色（深浅双皮肤均绝非白底黑字方块）；`.active-tool-btn`（如 `rendered` 模式 `#btn-file-toggle-mode`）呈现 `--card-active` 激活底；悬停呈现 `--card-hover`；`:focus-visible` 呈现 `--ring`；`:disabled` 呈现 `opacity: 0.35` | P0 | ✅ 已测 | N/A | L2 CSS 顺序/规则断言 + L3 计算样式实测（深浅双皮肤） |
| `FT-DSK-ICO-02` | 回归保护：`Titlebar` 内 `.flux-titlebar .icon-btn` 优先级、`--ring` 焦点环、移动端 `@media (max-width: 768px)` `28×28px + ::after(-8px)` 及 `SubagentDetailView` 移动端隐藏全屏键与 `44px` 返回/关闭热区全部保真零回归 | P0 | ✅ 已测 | ✅ 已测 | L2 `titlebar-geometry.test.mjs` |
| `FT-GOV-DOC-01` | 规范、展示与门禁闭环：`AGENTS.md` 与 `docs/design-system/README.md` 写入简洁两句话的「禁止重复造轮子、UI 优先复用组件」硬规则及速查表；`Gallery.tsx` 与 `i18n/messages/gallery.ts` 接入 `Tabs`、`CollectionFilterBar`、`BatchActionBar` 并通过 `verify:gallery` 与 `i18n-dict-integrity`；`primitives-consumption.test.mjs` 登记 `Tabs` 为 `consumed`；`visual.mjs` 将 `Tabs*`、`CollectionFilterBar`、`BatchActionBar` 与 `[role="tablist"]`/`[role="tab"]`/`[data-tabs-glider]` 纳入原生颜色/CSS 覆写门禁 | P0 | ✅ 已测 | ✅ 已测 | Gate 4e + `verify:gallery` + `primitives-consumption` + `i18n-dict-integrity` |
