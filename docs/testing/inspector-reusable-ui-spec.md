# 测试用例设计规格：移动端检查舱 A2、全站可复用 UI 套件与桌面端 `.icon-btn` 修复（双审修订版）

> 对应功能树：[`docs/feature-trees/inspector-and-reusable-ui.md`](../feature-trees/inspector-and-reusable-ui.md)
> 遵循工作流：[`docs/development-workflow.md`](../development-workflow.md)（已闭环吸收阶段 3 双独立只读子 Agent 审查反馈，消除假绿、陈旧阈值与事件模型错位）

---

## 一、测试分层、运行环境与 CI 门禁矩阵

| 套件 / 文件 | 运行层 & 视口 | 真实中间件 / 环境 | CI 工作流与防跳过守卫 |
| :--- | :--- | :--- | :--- |
| `packages/ui/__tests__/tabs-filter-batch-patterns.test.mjs` | L2 组件与无障碍单测（新增，含 React `ArtifactsPane` 完整闭环测试） | React Hook Driver + SSR (`renderToStaticMarkup`) + DOM mock | `ci-gates-and-unit.yml` (`census-check` + `coverage:new >= 90%`) |
| `packages/ui/__tests__/mobile-deliverables.test.mjs` | L2 移动端成果物单测（升级至 `helpers/reactHookDriver.mjs`） | React Hook Driver + SSR | `ci-gates-and-unit.yml` |
| `packages/ui/__tests__/mobile-settings-subpages.test.mjs`、`patterns-components.test.mjs`、`mobile-design-system-alignment.test.mjs`、`turn-deliverables-gallery.test.mjs`、`inspector-file-tree.test.mjs`、`mobile-workspace-shell.test.mjs`、`automation-dashboard.test.mjs`、`automation-ui-mutation-panels.test.mjs`、`mobile-bot-and-provider-pages.test.mjs`、`status-pod.test.mjs`、`i18n-dict-integrity.test.mjs`、`primitives-consumption.test.mjs` | L2 既有组件、消费守卫与 i18n 全回归 | React Hook Driver + SSR + 静态解析 | `ci-gates-and-unit.yml`（注：`mobile-workspace-shell.test.mjs` 接近行数上限，新用例一律放入 `tabs-filter-batch-patterns.test.mjs` 与 `mobile-deliverables.test.mjs`） |
| `packages/desktop/__tests__/unit/titlebar-geometry.test.mjs`、`artifacts-mount.test.mjs`、`artifacts-pane-controller.test.mjs`、`mobile-deliverables-wiring.test.mjs` | L2 桌面 CSS 顺序/规则断言与挂载控制器回归 | Node `node --test` | `ci-gates-and-unit.yml` |
| `packages/desktop/__tests__/cdp/deliverables-and-folder-ux-cdp.test.mjs` | L3 Blink CDP 成果物与检查舱测试（同步第 790 行 `.m-inspector__seg-btn` -> `[role="tab"]`） | 真实 Chromium CDP + Electron/Web 渲染 | `e2e-common.yml` -> `blink-cdp-ui-suite` |
| `npm run gates:changed` & `npm run verify:gallery` | L2 静态门禁 + 真实 Chrome Gallery 几何/色阶/边框普查 | Gate 4e (`visual.mjs`) + Headless Chrome | `ci-gates-and-unit.yml` |
| `e2e/l3/19-desktop-inspector-icon-btn-and-batch.spec.mjs` | L3 Desktop Playwright E2E (`1280×800`) | 真实 `start-browser-live.mjs` + `ephemeral-gateway-harness.mjs` | `e2e-common.yml` -> `playwright-l3`（加入 `desktop` 匹配） |
| `e2e/l3/19b-mobile-inspector-reusable-ui.spec.mjs` | L3 Mobile Playwright E2E (`390×844`, `320×740`, `430×932`) | 真实 `start-browser-live.mjs` + `ephemeral-gateway-harness.mjs` | 加入 `e2e/l3/playwright.config.mjs` `mobile` `testMatch`；合并 `origin/feat/relay`（PR #55–#58）后 `--project=desktop --project=mobile` 共 58 条（含 5 条跨端跳过），`e2e-common.yml` `FLUX_L3_MIN_PASSED` 按既有增量约定由 `'49'` 调升为 **`'51'`**（含本次新增 `19A` + `19bA`），`FLUX_L3_MAX_SKIPPED` 维持 `'5'` |
| `e2e/l3/06-mobile-settings-and-workspace-geometry.spec.mjs` & `16b-mobile-composer-slash-skills-mentions.spec.mjs` | L3 Mobile 既有几何与文件阅读器回归 | 真实 `start-browser-live.mjs` + `ephemeral-gateway-harness.mjs` | `e2e-common.yml` -> `playwright-l3` |

---

## 二、反假绿统一校验基线与 Harness 扩展（所有 L2 / L3 必守）

1. **防白方块样式假绿与 `.active-tool-btn` 区分（`FT-DSK-ICO-01`）**：
   - 在真实浏览器里采集工作区文件树（`#btn-file-tree-refresh`、`#btn-file-tree-toggle`、`#btn-file-tree-expand`）、预览控制栏（`#btn-inspector-back-status`、`#toggle-inspector-fullscreen-btn`、`#toggle-inspector-close-btn`、`#btn-file-search`、`#btn-file-toggle-lineno`、`#btn-file-open-external`、`#btn-file-copy-content`、`#btn-file-copy-path`、`#btn-file-download`、`#btn-close-search`）以及 `SubagentDetailView` 顶栏 `.icon-btn` 的计算样式：
   - **常态按钮**（不含 `.active-tool-btn`）：`backgroundColor === 'rgba(0, 0, 0, 0)'`、`borderTopWidth === '1px'`、`borderTopColor === 'rgba(0, 0, 0, 0)'`、`width` 与 `height` 在 `[27, 29]` 内、深色下 `color !== 'rgb(0, 0, 0)'`；
   - **激活态按钮**（如 `rendered` 视图下的 `#btn-file-toggle-mode.active-tool-btn`）：`backgroundColor` 等于 `--card-active` 计算色；切换为 `raw` 或非预览文件后恢复透明 `rgba(0, 0, 0, 0)`；
   - **交互态与禁用态**：真实 `hover()` 切换至 `--card-hover`，键盘 `Tab` 聚焦触发 `:focus-visible` 呈现 `--ring` 轮廓，二进制/大文件下 `:disabled` 按钮呈现 `opacity: 0.35`，且切换 `jade-white` 浅色皮肤复测。
2. **防移动端双层 Tab 假绿与贴字宽滑线精准对齐（`FT-MOB-INS-01..04`）**：
   - 正断言 `[data-testid="mobile-inspector-pane"] [role="tablist"]` 数量严格 `=== 1`，且 `.m-artifacts-toolbar [role="tablist"]` 为 `0`；
   - 跨 `390×844` / `320×740` / `430×932` 校验 4 个 `[role="tab"]`：`maxTabWidth - minTabWidth <= 2`、`Math.abs(tablistLeftOffset - tablistRightOffset) <= 4`、`tablistLeftOffset >= 8`、`tablist.height <= 44`、顶部整体控高 `segWrapRect.height < 88`，且内容首元素 `firstContentRect.top >= bottomOfTopChrome`（零重叠遮挡）；
   - 贴字宽滑线直接对照激活页签内的 `<span data-tab-label="true">` 实测：`Math.abs(gliderRect.width - labelRect.width) <= 4`、`gliderRect.width < tabRect.width - 4`、`Math.abs(gliderCenter - labelCenter) <= 2`，并在切换页签后校验滑线水平坐标与宽度变化。
3. **Radix Portal 与 DOM 键盘边界诚实校验**：
   - `@radix-ui/react-dropdown-menu` 的 `MenuPrimitive.Portal` 在 Node SSR / `reactHookDriver` 中返回 `null`，且 `reactHookDriver` 不模拟 DOM `ArrowRight`/`Home`/`End` 焦点移动；因此 Node L2 测试聚焦 Props/Trigger 状态/回调/降级分支，**真实 Radix `[role="menu"]` 展开、`[role="menuitemradio"]` 计数与 `aria-checked`、0 数量分类隐藏以及键盘 `ArrowRight`/`Home`/`End` 页签切换全部在 L3 真实 Chromium 中强制断言**。
4. **`ephemeral-gateway-harness.mjs` 最小真实协议扩展**：
   - 新增 `opts.messagesBySession`（及 `gw.seedSessionMessages`）与 `opts.promptSubmitHandler`（经真实 `/api/sessions/:id/messages` 与 `prompt.submit` 下发含 `MEDIA:` 图片/文档/视频消息，支持 1 项与 4+ 项成果物会话，零 UI 内部 state 篡改）；
   - 在 `/api/fs/download` & `/api/files/download` 补齐 `.mp4`（`video/mp4`）、`.html`（`text/html`）、`.md`（`text/markdown`）、`.svg`（`image/svg+xml`）MIME 头，并支持与工作区文件/Diff 协同。

---

## 三、L2 单元测试设计矩阵

### 3.1 `packages/ui/__tests__/tabs-filter-batch-patterns.test.mjs`（新增）

| 用例编号 | 覆盖功能树节点 | 测试内容与不可证伪断言（Fail on Breakage） |
| :--- | :--- | :--- |
| `TC-L2-TAB-01` | `FT-UI-TAB-01..04` | 1) 测试 `primitives/Tabs`（`variant="underline"`，`align="equal"` 覆 2/3/4/5 项，`align="start"`，`indicator="label"` vs `"cell"`，`hairline={true}` vs 默认 `false`，`density="mobile"` `h-9` + `after:-inset-y-1 after:inset-x-0`，`variant="segmented"` `min-h-11`）；<br>2) 测受控 `value` / `onValueChange`（`.props.onClick()` 委托触发）、非受控 `defaultValue`、`disabled` 拦截、空 `options` 与未命中 `value` 不崩溃；<br>3) 通过模拟 DOM `getBoundingClientRect` + `ResizeObserver` 校验 `indicator="label"` 精准量测 `[data-tab-label]` 而非整格宽，并验证无 `ResizeObserver` 时的内嵌降级指示线（含 `h-1 scale-y-50 origin-bottom`，零 `border-b-2` 与 `h-0.5`）。 |
| `TC-L2-TAB-02` | `FT-UI-TAB-05` | 测试重构后的 `<FilterTabs>`：验证 `disabled?: boolean`、`align`、`indicator`、`hairline`、`trailing`、`dataFilter` -> `data-provider-filter`、`data-density`、`data-active` 与 `onChange` 兼容。 |
| `TC-L2-SEL-01` & `TC-L2-FLT-01` | `FT-UI-SEL-01`, `FT-UI-FLT-01..04` | 1) 测试 `<Select>` `fit="full"`（默认）vs `fit="auto"`、`variant="tinted"`、`touchHalo`（`after:-inset-y-2`）、`disabled` 与无匹配 `placeholder`；<br>2) 测试 `<CollectionFilterBar>`：`presentation="menu"` 默认、0 个 `[role="tablist"]`、默认态 `variant="ghost"` 且隐藏重置钮、非默认态 `variant="tinted"`（`bg-primary-subtle`）且显示带 `resetAriaLabel` 与 `after:-inset-2` 热区的 `×` 重置钮（点击恢复 `defaultValue`）、`disabled`、自定义计数格式化与 `trailing` 插槽。 |
| `TC-L2-BAT-01` | `FT-UI-BAT-01..04` | 1) `<SelectionModeToggle>`：`iconOnly`（含 `aria-label`）与文字双形态、`disabled`、`aria-pressed`、`density="mobile"`；<br>2) `<SelectionCheckBadge>`：`overlay`/`inline`、`size="sm" | "md"`、`aria-hidden="true"`、`data-checked`；<br>3) `<BatchActionBar>`：`sticky-bottom`/`inline`/`footer` 与双密度；`selectedCount === 0` 时下载/分享均 `disabled`；`totalCount === 0` 时全选 `disabled`；可选独立 `selectedCountLabel`、`extraActions` 与仅下载无分享态；<br>4) `<MediaActionButtons>`：验证 `e.stopPropagation()` 被真实调用、`revealOnHover`、`variant`、`disabled` 与四类回调组合。 |
| `TC-L2-DSK-ART-01` | `FT-DSK-ART-01` | **React `ArtifactsPane` 完整闭环测试**：`isOpen=false` 返回 `null`；`rows.length=0` 渲染 `EmptyState` 且无工具/批量栏；`countVid=0` 隐视频 tab；分类 + 搜索过滤及无匹配 `EmptyState`；`grid` <-> `list` 视图切换验证 `SelectionCheckBadge`（`overlay` vs `inline`）与 `MediaActionButtons`（桌面无分享钮 + `stopPropagation()`）；`Enter`/`Space` 键盘打开；`isFullscreen`；`SelectionModeToggle` + `BatchActionBar` 全选/单选/`0` 选禁用/批量下载。 |

### 3.2 `packages/ui/__tests__/mobile-deliverables.test.mjs`（升级）

| 用例编号 | 覆盖功能树节点 | 测试内容与不可证伪断言 |
| :--- | :--- | :--- |
| `TC-L2-MOB-01` | `FT-MOB-INS-01..06` | 使用 `helpers/reactHookDriver.mjs` 完整验证 `MobileInspectorScreen`：<br>1) 全局仅 **1 个** `role="tablist"`（`variant="underline"` `align="equal"` `indicator="label"` `hairline`），群聊 `activeFocus.type === 'group'` 切换至「成员」与 `emptyMembers`/`groupMembers`；<br>2) `artifacts.length === 0` 渲染 `EmptyState` 且不渲染 `CollectionFilterBar`/`BatchActionBar`；<br>3) 非空态渲染 `CollectionFilterBar`（`presentation="menu"`）与 `SelectionModeToggle`；过滤无视频数据时可选分类仅含 `all`/`image`/`doc`；切换至 `'image'`/`'doc'`/`'video'` 过滤条数准确、激活 `mobile-artifacts-filter-reset` 并可一键复位；模拟列表缩水导致当前筛选零命中时渲染 `EmptyState`（`artifactsNoMatch`）+ 可用重置钮；<br>4) 纯图片或纯文档隐藏小标题；`resolveMediaUrl` 拒绝 `*.relay.hermes.internal`；`onOpenMediaLightbox` 缺省回落 `onOpenArtifactFile` -> `onOpenWorkspaceFile` -> `onOpenItem`；`MediaActionButtons` 阻止冒泡；<br>5) 多选模式：`0` 选禁用下载/分享；`selectAll` 仅选中当前过滤可见集；`onDownloadArtifacts` 后退出多选并清空，`onShareArtifacts` 后保留多选；`artifacts.length === 0` 自动退出多选。 |

### 3.3 `packages/desktop/__tests__/unit/titlebar-geometry.test.mjs`（补充）

| 用例编号 | 覆盖功能树节点 | 测试内容与不可证伪断言 |
| :--- | :--- | :--- |
| `TC-L2-ICO-01` | `FT-DSK-ICO-01..02` | 解析 `packages/desktop/src/renderer/styles.css`：<br>1) 断言基础区域（在 `.active-tool-btn` 与 `@media (max-width: 768px)` 之前）存在同时包含 `.icon-btn` 与 `.flux-titlebar .icon-btn` 的规则块，且含 `width: 28px`、`height: 28px`、`border: 1px solid transparent`、`background: transparent`、`color: var(--secondary-foreground)`；<br>2) 断言 `.icon-btn:hover`、`.icon-btn:disabled`、`.icon-btn:focus-visible` 与 `.flux-titlebar .icon-btn:focus-visible` 全部完整；<br>3) 断言移动端 `@media (max-width: 768px)` 顶栏几何不变量完全保留。 |

### 3.4 `scripts/gates/rules/visual.mjs`、`scripts/verify/gallery.mjs` 与既有单测更新

- `scripts/gates/rules/visual.mjs`：扩展 `noPrimitiveColorOverride`（纳入 `Tabs`、`TabsList`、`TabsTrigger`、`CollectionFilterBar`、`BatchActionBar`、`SelectionModeToggle`、`SelectionCheckBadge`、`MediaActionButtons`）与 `noPrimitiveCssOverride`（禁止样式表直接覆写 `[role="tablist"]`、`[role="tab"]`、`[data-tabs-glider]`）；
- `scripts/verify/gallery.mjs`：除通用计算样式普查外，显式断言 Gallery 真实挂载了 `[data-tabs-glider="true"]`、`[data-pattern="collection-filter-bar"]`、`[data-pattern="batch-action-bar"]`；
- 同步更新 `mobile-settings-subpages.test.mjs`（445–446 行适配新 A2 标记）、`turn-deliverables-gallery.test.mjs`、`primitives-consumption.test.mjs`（新增 `Tabs` 为 `consumed`）、`packages/desktop/__tests__/cdp/deliverables-and-folder-ux-cdp.test.mjs`（第 790 行改用 `[role="tab"]`）。

---

## 四、L3 真实浏览器 Playwright 用例设计矩阵

### 4.1 `e2e/l3/19-desktop-inspector-icon-btn-and-batch.spec.mjs`（Desktop `1280×800`）

| 用例编号 | 覆盖功能树节点 | 执行步骤与不可证伪硬断言 |
| :--- | :--- | :--- |
| `19A · Desktop Inspector .icon-btn Computed Styles, File Toolbar & Artifacts BatchActionBar` | `FT-DSK-ICO-01..02`, `FT-DSK-ART-01`, `FT-CNV-DLV-01` | 启动临时网关（注入多级目录、预览文本与二进制占位文件、仅 1 项成果物的会话 S1 与含 3 项图片/文档成果物的会话 S2 + 运行中子代理条目）：<br>1) 会话 S1：验证单条成果物隐藏 `turn-deliverables-select-toggle`；切至会话 S2：验证 `turn-deliverables-select-toggle` 进入多选后渲染 `turn-deliverables-batch-bar`（桌面端不含 `turn-deliverables-batch-share`），`0` 选时 `turn-deliverables-batch-download` 禁用，勾选 2 项后启用；<br>2) 打开右侧检查舱文件树（`data-tab="files"`）：实测 `#btn-file-tree-refresh`、`#btn-file-tree-toggle`、`#toggle-inspector-fullscreen-btn`、`#toggle-inspector-close-btn` 计算样式（透明底 `rgba(0,0,0,0)`、`1px solid transparent` 边框、`28×28` 尺寸、非黑前景色）；点击收起文件树验证 `#btn-file-tree-expand`、展开并打开 Markdown 文件验证 `#btn-file-toggle-mode`（`rendered` 呈 `--card-active`，切至源码恢复透明）、`#btn-file-search`（打开后测 `#btn-close-search`）、`#btn-file-open-external`/`#btn-file-copy-path`/`#btn-file-download` 均透明 28px；加载二进制文件验证 `:disabled`（`opacity === '0.35'`）；实测 `:hover` 变色与键盘 `:focus-visible` 焦点环；切浅色 `jade-white` 复核无白底退化；<br>3) 打开右侧成果物分栏（`data-tab="artifacts"`）：验证 `desktop-artifacts-select-toggle` 进入多选后 `desktop-artifacts-batch-download-btn` 初始 `disabled`，点全选启用、`grid <-> list` 切换均有 `SelectionCheckBadge`、点下载按钮触发导出；检查子代理详情（若打开）`subagent-back-btn` / `subagent-close-btn` 同满足透明 `28×28`；全程 `guard.assertClean()`。 |

### 4.2 `e2e/l3/19b-mobile-inspector-reusable-ui.spec.mjs`（Mobile `390×844`, `320×740`, `430×932`）

| 用例编号 | 覆盖功能树节点 | 执行步骤与不可证伪硬断言 |
| :--- | :--- | :--- |
| `19bA · Mobile Inspector A2 Tabs, Radix Menu Filter, Keyboard Nav & BatchActionBar` | `FT-MOB-INS-01..06`, `FT-CNV-DLV-01` | 启动临时网关（注入图片 `.png` ×2 + 文档 `.md`/`.html` + 视频 `.mp4` 的多成果物会话 S1、无视频仅图片+文档会话 S2、0 成果物会话 S3、以及群聊 G1）：<br>1) 手机视口 (`390×844`) 进 S1 验证对话内 `TurnDeliverables` 移动端多选存在 `turn-deliverables-batch-share` 且 `0` 选禁用 -> 勾选启用；打开 `mobile-inspector-pane`：<br>   - 断言 `[data-testid="mobile-inspector-pane"] [role="tablist"]` 数量严格 `=== 1`，`.m-artifacts-toolbar [role="tablist"]` 为 `0`；<br>   - 在 `390×844`、`320×740`、`430×932` 下分别校验：4 个 `[role="tab"]` 等宽（`max - min <= 2`）、左右对称（`>= 8px`）、`tablist.height <= 44`、顶部控高 `segWrapRect.height < 88`、首张内容与顶部控件零纵向重叠（`firstRect.top >= topChromeBottom`）、`[data-tabs-glider="true"]` 宽度与 `<span data-tab-label>` 吻合（`|gliderW - labelW| <= 4 && gliderW < tabW - 4 && |gliderCenter - labelCenter| <= 2`）；<br>2) 使用真实键盘 `ArrowRight` / `Home` / `End` 切换页签并验证 `aria-selected`、`[data-tabs-glider="true"]` 移动与对应面板内容（`变更`/`文件`/`记忆`）渲染正常且不与顶栏重叠；<br>3) 回到「成果物」，点击 `mobile-artifacts-filter-trigger` 弹出真实 Radix `[role="menu"]`：断言每个 `[role="menuitemradio"]` 均含准确计数与单选状态；选择「图片」后网格过滤、触发器切 `data-variant="tinted"`（非透明背景）、重开菜单见图片项 `aria-checked="true"`、点击 `mobile-artifacts-filter-reset` 恢复全部；切至 S2 验证 0 数量「视频」分类自动隐藏，切至 S3 验证 `EmptyState` 且无筛选条；<br>4) 在 S1 进入多选：`0` 选时 `mobile-artifacts-batch-download` 与 `mobile-artifacts-batch-share` 均 `disabled`；勾选 2 项启用，点击分享验证提示无报错且保留多选，点击全选/下载触发清理并退出多选；<br>5) 切 `jade-white` 浅色皮肤验证前景/背景对比度与零溢出，切英文（或群聊 G1 测「成员」）验证双语/群聊均衡与 `guard.assertClean()`。 |
