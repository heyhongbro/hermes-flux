# 功能树：移动端 Bot 配置子页 & 模型提供商页全屏化改造（穷尽叶子清单 · 双审修订版）

> 关联测试设计：[`docs/testing/mobile-bot-and-provider-pages-spec.md`](../testing/mobile-bot-and-provider-pages-spec.md)。
> 设计规范：[`docs/design-system/README.md`](../design-system/README.md)。
> 审阅状态：已通过阶段 3 双独立只读子 Agent 审查（覆盖穷尽性 & 反假绿真中间件），全部补充叶子节点与门禁约束已闭环修订。
> 覆盖状态口径：表内状态将在 Stage 4/5/7 完成后依次由 `🟡 待实现` 更新为 `✅ 已测`。

---

## 零、改动点与关联影响面枚举（阶段 1）

1. **移动端模型提供商页域（`ProvidersAdminPanel` + `SwitchDefaultProviderDialog` + `MobileSettingsPage`）**
   - 直接能力：将 `ProvidersAdminPanel` 内最后一个仍弹出居中弹框的「切换默认提供商并关闭当前提供商」（`SwitchDefaultProviderDialog`）在 `mobileShell` 下改为 `presentation="page"` 全屏子页；与 PR #51 已全屏化的「添加提供商」「编辑提供商」「查看模型」形成完整闭环。
     - 传递影响面：
       - `packages/ui/src/components-react/settings/SwitchDefaultProviderDialog.tsx`（新增 `presentation?: 'dialog' | 'page'` 与 `onBusyChange?: (busy: boolean) => void`；成功关闭前同步调用 `onBusyChange?.(false)` 防死锁；移动端使用 `FilterTabs`、`ModelSearchBar`、`Surface level="card"`、`Badge`、`EmptyState` 与文流内单行底栏、全量交互控件走 `density="mobile"` 与 `>=44px` 触控热区、保留桌面端 `ModalShell`）；
       - `packages/ui/src/components-react/settings/ProvidersAdminPanel.tsx`（新增 `switchBusyRef`、`closeSwitchDefault`、`handleSwitchBusyChange`；`nestedNav` 同步发布 `{ title, onBack, backDisabled }`；`isMobileShell && switchTarget` 时返回 `<SwitchDefaultProviderDialog presentation="page" />`；切换出 `providers` 或卸载时清理）；
       - `packages/ui/src/components-react/mobile/MobileSettingsPage.tsx`（扩展 `nestedNav` 类型支持 `backDisabled?: boolean` 并透传至 `MobileFloatingBackBar`，同时维持 `GatewaySwitcher` 隐藏与滚动条复位、`hermes-mobile-back` 回调同步）；
       - `packages/ui/src/components-react/patterns/FilterTabs.tsx` & `ModelSelector.tsx`（`FilterTabs` 支持 `dataFilter` -> `data-provider-filter` 与 `data-density`；`ModelSearchBar` 移动端切换 `rounded-card border border-border bg-input`、取消 `h-8` 覆写并给清空按钮注入 `density={density}` 与 `disabled={disabled}`）；
       - `packages/ui/src/components-react/settings/AddProviderDialog.tsx`、`LoginPanel.tsx`、`InlineStrip.tsx`、`LoadBoundary.tsx`、`BotAvatarToggle.tsx` & `packages/ui/src/components-react/patterns/SkillMarkdownView.tsx`（消除全部移动端全屏子页内嵌套 `.surface-raised` 与纯 `<p>` 空态，统一使用 L1 `<Surface level="card" bordered>` 与 `<EmptyState>`；`BotAvatarToggle(compact)` 补充基底 `border-transparent` + 选中态 `border-border-subtle bg-card-active`）。
2. **移动端 Bot 配置子页与新建向导域（`MobileBotSubpagePanel` + `MobileBotWizardSheet` + `MobileWorkspaceShell` + `mobileShellModel`）**
   - 直接能力：
     - `MobileBotSubpagePanel` 下挂全部 5 个弹框彻底改为全屏子页（`presentation="page"`）：
       1. `McpAddDialog`（MCP 子页 → 添加 MCP；`custom` 表单包裹于 L1 `Surface level="card"`）
       2. `McpRemoveConfirmDialog`（MCP 子页 → 删除 MCP 确认）
       3. `SkillInstallDialog`（Skills 子页 → 安装技能）
       4. `SkillDetailDialog`（Skills 子页 → 点击技能查看详情）
       5. `ConstellationNodeDetailDialog`（Memory 子页 → 认知星图节点/技能详情）
     - `MobileBotWizardSheet`（Bot Hub → `+` 新建数字员工）从底部抽屉改为 `.m-bot-subpage` 全屏新页面（`data-presentation="page"`），配备 `MobileFloatingBackBar`、`Cancel` 与 `Submit` 全宽底栏按钮（`wizard.busy` 时同步禁用表单输入与所有退出按钮），并将表单包裹于 `.m-settings-card.m-settings-card--form` 保证在 `jade-white` 等 5 套皮肤下 `--card` 与 `--background` / `--input` 分层清晰（注：克隆模式下点开 `<Select density="mobile">` 选择克隆源 Bot 时仍由原子组件拉起系统级底部选择浮层，未展开时页面零弹框）。
   - 传递影响面：
     - `packages/ui/src/components-react/mobile/MobileMenuPrimitives.tsx`（`MobileFloatingBackBar` 支持 `backDisabled?: boolean`）；
     - `packages/ui/src/components-react/mobile/mobileShellModel.ts` & `MobileWorkspaceShell.tsx`（`MobileBackNavState` 新增 `botNestedBack?: boolean`、`MobileBackAction` 新增 `'botNestedBack'`；`reduceMobileBackAction` 在 `homeTab === 'bots' && botSubpage != null` 且 `botNestedBack` 为真时优先回退嵌套页；`closeBotWizard` 在 `wizard.busy` 时拦截硬件返回；`MobileBotSubpagePanel` 接入 `onNestedBackStateChange`）；
     - `packages/ui/src/components-react/learning/ConstellationNodeDetailDialog.tsx`、`CognitiveStarMapPanel.tsx` & `packages/ui/src/components-react/mobile/MobileConstellationPanel.tsx`（`ConstellationNodeDetailDialog` 新增 `presentation?: 'dialog' | 'page'` 与 `onBusyChange`；`CognitiveStarMapPanel` / `MobileConstellationPanel` 支持可选 `mobileShell` 注入以替代内置图谱渲染全屏详情页，且严禁引入 `settings/` 跨模块依赖；`MobileInspectorScreen.tsx` 不传 `mobileShell`，独立弹窗模式完全保留）；
     - `packages/ui/src/styles/constellation.css`（第 701–703 行移动端弹窗居中与 `100dvh` 宽高限定加上 `:not([data-presentation="page"])` 作用域，消除 `translate: -50% 0` 与 `100dvh` 盒模型对全屏页的污染；为全屏详情页 `[data-constellation-detail-dialog="true"][data-presentation="page"] .constellation-detail-relations` 提供 `background: var(--card)` 分层，同时完整保留 `settings-modal.test.mjs` 对独立弹窗的正则契约与 `>=44px` 按钮规则）；
     - `packages/mobile/__tests__/cdp-mobile-bridge.test.mjs`、`packages/ui/__tests__/primitives-consumption.test.mjs`、`packages/ui/__tests__/mobile-design-system-alignment.test.mjs`、`packages/ui/__tests__/mobile-workspace-shell.test.mjs`、`packages/ui/__tests__/mobile-shell-model.test.mjs`、`packages/ui/__tests__/mobile-bot-and-provider-pages.test.mjs`、`e2e/l3/18b-mobile-bot-and-provider-pages.spec.mjs`、`e2e/l3/05b-real-hermes-gateway-crud.spec.mjs`、`e2e/l3/06-mobile-settings-and-workspace-geometry.spec.mjs`、`e2e/l3/playwright.config.mjs`、`.github/workflows/e2e-common.yml`（全量测试与 CI 防跳过门禁固化）。

---

## 一、功能树 A：移动端模型提供商页（`ProvidersAdminPanel` + `MobileSettingsPage`）

| 节点编号 | 层级路径（入口 -> 交互 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-PRV-SW-01` | 提供商页 -> 点击某 Bot 已激活（默认）头像 -> 打开 `SwitchDefaultProviderDialog`：`data-testid="switch-default-dialog"`、`data-presentation="page"`、自身及子孙均非 `[role="dialog"]`、`.m-settings-page [role="dialog"]` 计数为 `0`、主提供商列表被替换；桌面端仍以 `ModalShell` `role="dialog"` 居中弹窗呈现 | P0 | ✅ 已测 (`12b`) | ✅ 已测 | 真实浏览器渲染 |
| `FT-PRV-SW-02` | 全屏切换页顶栏与外层壳联动：隐藏 `settings-gateway-scope-bar`；`MobileFloatingBackBar` 标题显示 `settings.providerSwitchTitle`；注册 `settingsNestedBack` 使点击顶部返回或触发 `hermes-mobile-back` 退回提供商列表并恢复作用域栏；进入与退出时 `.m-settings-page__scroll.scrollTop` 复位至 `0` | P0 | N/A | ✅ 已测 | 真实浏览器 + 状态机 |
| `FT-PRV-SW-03` | 候选过滤、空态与选择：移动端 `presentation="page"` 在 L1 `<Surface level="card" bordered>` 主列表卡片顶栏内置统一搜索框（`ModelSearchBar` `density="mobile"`：`rounded-card border border-border bg-input` 搭配 `<Input>` 与 `pending \|\| busy` 禁用感知的 `min-h-11` 清空按钮，仅 `totalCandidates > 6` 时显示）与下划线页签过滤（`FilterTabs` `variant="underline"` `density="mobile"` `dataFilter` -> `data-provider-filter` 与 `data-density="mobile"`，仅 `groups.length > 1` 且无搜索词时展示），消除 `HorizontalSourceRail` 在全屏页下的缩进/悬空分隔线与 44px 重黑胶囊，且无头部时不渲染孤立底边分割线；分组头使用 `ProviderVendorIcon` 与 `<Badge variant="secondary">`；无任何可切换候选或搜索零命中时使用 `EmptyState`（`size="compact"`）并禁用确认钮；缺 `currentModel` 时提示文本回落 `providerSwitchBodyNoModel`；单选行 `rounded-card min-h-11`（`>=44px`）、`ModelOptionRow size="comfortable"`、分组间以 `border-t border-border-subtle first:border-t-0` 发丝分割、无嵌套 `max-h-picker-list` 滚动裁切，切换选中模型时清空旧告警与报错 | P1 | ✅ 已测 (`12b`) | ✅ 已测 | 真实 Gateway `POST /api/model/set` |
| `FT-PRV-SW-04` | 确认切换闭环与文流内单行操作底栏（成功 / 高价二次确认 / 失败 / 取消）：移动端底部操作栏采用文档流内紧致单行设计（禁用粘性悬浮以免在 `320×740` 或滚动点击最末行 `beta-1` 时遮挡选项），若存在高价/错误 `noticeContent` 则紧贴操作行上方以 `<Surface level="card" padding="normal" bordered>` 呈现，操作行采用左轻右重单行布局（`ghost` 取消按钮 `switch-default-cancel-btn` + `flex-1` `default` 确认按钮 `switch-default-confirm-btn`，均为 `density="mobile"`），使 `390×844` 首屏完全可见零截断且底行零遮挡；点击确认调 `onSwitchDefaultAndDisableProvider` 并在真网关持久化新默认模型且禁用旧提供商；若网关返回 `confirmRequired: true`，留页展示警告 `role="alert"` 并切换按钮为「仍然切换并关闭」，二次点击带 `confirmExpensive: true` 完成切换；若失败/抛错则清掉高价告警、展示错误 `role="alert"` 并留页；点击取消退出页且不发请求 | P0 | ✅ 已测 (`12b`) | ✅ 已测 | 真实 Gateway `POST /api/model/set` + `DELETE` |
| `FT-PRV-SW-05` | 在途提交互斥与生命周期防泄漏：点击确认后同步触发 `onBusyChange(true)`，提交期间 `MobileFloatingBackBar` 处于 `backDisabled` 态且阻断 `settingsNestedBack` 与取消按钮；请求成功后**先**同步调用 `onBusyChange(false)` 再 `onClose()`（零死锁），失败后恢复可返回态；离开 `providers` 子页（切换 `subpage`）或关闭 `MobileSettingsPage`（`open=false`）时重置 `switchTarget` 与 `switchBusyRef` | P0 | N/A | ✅ 已测 | 真实异步状态闭环 |
| `FT-PRV-RG-01` | PR #51 已有 3 个全屏提供商/项目子页回归保持绿态：添加提供商（订阅/自定义）、编辑提供商、查看模型、新建项目均保持 `data-presentation="page"` 与零内部 `role="dialog"` | P0 | ✅ 已测 (`11B`/`12`) | ✅ 已测 (`06`/`15`) | 真实 Gateway + Docker 真网关 (`05b`) |
| `FT-DS-MOBILE-01` | 全量移动端 `presentation="page"` 全屏子页视觉与原语统一：全部全屏改造页（`SwitchDefaultProviderDialog`、`AddProviderDialog`、`SkillInstallDialog`、`SkillDetailDialog`、`McpAddDialog` 含预设与自定义表单、`McpRemoveConfirmDialog`、`ConstellationNodeDetailDialog`）及嵌套子组件（`SkillMarkdownView`、`LoginPanel`、`InlineStrip`、`LoadBoundary`）在 `presentation="page"` 下的卡片/告警/列表容器严格使用 L1 `<Surface level="card" bordered>`（`bg-card` + `1px border-border-subtle`），严禁在 `L0 --background` 全屏画布内使用 `surface-raised`（仅保留给桌面端 `L3 --popover` 弹窗）；`constellation.css` 全屏详情页 `.constellation-detail-relations` 使用 `var(--card)`；所有空态使用 `patterns/EmptyState`；`BotAvatarToggle` `compact` 基底含 `border border-transparent`、选中态使用 `border-border-subtle bg-card-active`；同步更新 `primitives-consumption.test.mjs` 登记表，全程严格遵守 `visual/no-primitive-color-override` 与 4px 间距网格 | P0 | ✅ 已测 (`12b`) | ✅ 已测 | 真实渲染计算样式 (`bg-card === --card !== canvasBg`) + 视觉门禁 |

---

## 二、功能树 B：移动端 Bot 配置子页 & 新建 Bot 向导（`MobileBotSubpage` / `MobileBotWizardSheet`）

### B.1 添加 MCP 服务器（`subpage === 'mcp'` -> `McpAddDialog`）

| 节点编号 | 层级路径（入口 -> 交互 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-BOT-MCPA-01` | Bot `mcp` 子页 -> 点击 `mobile-bot-cap-action`（添加 MCP）-> 全屏渲染 `McpAddDialog`（`data-mcp-add-dialog="true"`、`data-mcp-add-scroll="true"`、`data-presentation="page"`、自身及子孙非 `role="dialog"`、`.m-bot-subpage` 内部与外层悬浮均无弹窗、原 MCP 列表已替换）；`MobileFloatingBackBar` 标题显示 `bot.mcpAddTitle`、隐藏 `MobileBotSaveBar`（即便 `dirty=true`）、注册 `botNestedBack`、滚动复位；桌面端保持 `ModalShell` 弹窗 | P0 | ✅ 已测 (`11B`) | ✅ 已测 | 真实 Gateway `mcp.catalog` |
| `FT-BOT-MCPA-02` | 模式页签与预设目录：`SegmentedControl`（`density="mobile"`，`fullWidth`）切换「预设目录 / 自定义配置」并清报错；预设目录支持 `density="mobile"` 搜索、加载态、失败重试按钮（`density="mobile"`）、空态；已安装项禁用；`requires.length === 0` 预设点击即提交安装并退回 MCP 列表；需环境变量预设（如 `postgres`）展开别名/Token 卡片（`#mcp-preset-alias`/`#mcp-preset-token` 均为 `density="mobile"`）并显出底部提交钮 | P0 | ✅ 已测 (`11B`) | ✅ 已测 | 真实 Gateway `mcp.catalog` / `mcp.servers.add` |
| `FT-BOT-MCPA-03` | 自定义 `stdio`/`http` 与提交互斥：自定义配置表单采用 `density="mobile"` 输入框、`SegmentedControl` 传输模式切换（`stdio` 含 `command`/`args`/`env` Textarea、`http` 含 `url`/`bearerToken`）与 `flex-col-reverse` 全宽按钮（取消/提交）；仅 `draft.mode === 'custom' || selectedPreset` 时显示提交按钮；非法/空必填校验与 RPC 报错均就地 `role="alert"` 展示且留页保留已填草稿；提交期间 `submitting` 禁用输入/页签/按钮并同步 `onBusyChange(true)` 锁定 `MobileFloatingBackBar`（`backDisabled`）与 `botNestedBack`；成功后**先** `onBusyChange(false)` 再 `onClose()`，失败后解除锁定 | P0 | ✅ 已测 | ✅ 已测 | 真实 Gateway `mcp.servers.add` |

### B.2 移除 MCP 服务器确认（`subpage === 'mcp'` -> `McpRemoveConfirmDialog`）

| 节点编号 | 层级路径（入口 -> 交互 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-BOT-MCPR-01` | Bot `mcp` 子页 -> 点击某服务器行删除图标 -> 全屏渲染 `McpRemoveConfirmDialog`（`data-mcp-remove-dialog="true"`、`data-presentation="page"`、自身及子孙非 `role="dialog"`、原 MCP 列表已替换）；隐藏 `MobileBotSaveBar`（即便 `dirty=true`）、注册 `botNestedBack`、顶部返回栏标题展示 `bot.mcpRemoveConfirmTitle`；桌面端保持 `ModalShell` 弹窗 | P0 | ✅ 已测 (`11B`) | ✅ 已测 | 真实渲染 DOM |
| `FT-BOT-MCPR-02` | 确认按钮栈与删后清理：`flex-col-reverse` 按钮组内取消按钮为 DOM 第 0 项、破坏性删除按钮为 DOM 第 1 项（均为 `density="mobile"` 占满宽）；点击取消无副作用退回列表；`removingMcp` 期间禁用取消/删除钮且 `backDisabled=true` 阻断返回栏与 `botNestedBack`；确认成功调 `mcp.servers.remove`、发通知、递增 `probeEpochRef` 并清除 `mcpOverrides[name]`（同步解除 `removingMcpRef`）后退回列表；失败发提示、解除 `removingMcpRef` 且留在确认页 | P0 | ✅ 已测 (`11B`) | ✅ 已测 | 真实 Gateway `mcp.servers.remove` |

### B.3 安装技能市场（`subpage === 'skills'` -> `SkillInstallDialog`）

| 节点编号 | 层级路径（入口 -> 交互 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-BOT-SKLI-01` | Bot `skills` 子页 -> 点击 `mobile-bot-cap-action`（安装技能）-> 全屏渲染 `SkillInstallDialog`（`data-skill-install-dialog="true"`、`data-skill-install-scroll="true"`、`data-presentation="page"`、自身及子孙非 `role="dialog"`、原技能列表已替换）；隐藏 `MobileBotSaveBar`（即便 `dirty=true`）、注册 `botNestedBack`、顶部返回栏显示 `bot.skillHubTitle`；桌面端保持 `ModalShell` 弹窗 | P0 | ✅ 已测 (`11B`) | ✅ 已测 | 真实 Gateway `skills.manage` (`browse`/`search`) |
| `FT-BOT-SKLI-02` | 搜索、分页、安装反馈与在途锁定：打开自动发起首屏浏览；`density="mobile"` 搜索表单与翻页上下页按钮（`totalPages > 1` 时可见，受 `loading`/`installingId` 互斥）；`seqRef` 丢弃迟到旧搜索响应；加载态/空态/错误态；安装成功立即切为「已安装」禁用态并入 `sessionInstalled` 且同步到真实 Gateway；安装中同步 `onBusyChange(true)` 锁定返回栏（`backDisabled`）、`botNestedBack` 与底部全宽关闭钮，结束后解除锁定；错误就地提示 | P0 | ✅ 已测 (`11B`) | ✅ 已测 | 真实 Gateway `skills.manage` (`install`) |

### B.4 技能详情查看（`subpage === 'skills'` -> `SkillDetailDialog`）

| 节点编号 | 层级路径（入口 -> 交互 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-BOT-SKLD-01` | Bot `skills` 子页 -> 点击某技能行 -> 全屏渲染 `SkillDetailDialog`（`data-skill-detail-dialog="true"`、`data-skill-detail-scroll="true"`、`data-presentation="page"`、自身及子孙非 `role="dialog"`、原技能列表已替换）；不受 `constellation.css` `-50%` 偏移与 `100dvh` 高度锁定影响（`translate === 'none'`、`maxHeight === 'none'`、`boundingBox().x >= 0`）；隐藏 `MobileBotSaveBar`（即便 `dirty=true`）、注册 `botNestedBack`；桌面端保持 `w-modal-xl` / `max-h-modal-xl` 弹窗 | P0 | ✅ 已测 (`11B`) | ✅ 已测 | 真实 Gateway `skills.manage` (`inspect`) / Docker 真技能 |
| `FT-BOT-SKLD-02` | 双视图切换、关联芯片与异步竞态守卫：头卡片展示名称、简介与元数据徽章（`uses`/`date`/`source`/`category`/`isPreview`/`tags`），可选 `relatedSkills` 跳转按钮（`density="mobile"`）；`SegmentedControl`（`density="mobile"`）切换「优雅预览 / 原始源码」；复制按钮（`density="mobile"`，空内容或加载中禁用）触发 `onCopy` 与提示；加载骨架、报错重试按钮（`density="mobile"`）、空态及 `seqRef` 防止切技能串台全部保真 | P1 | ✅ 已测 (`11B`) | ✅ 已测 | 真实 Gateway `skills.manage` (`inspect`) |

### B.5 记忆与学习认知星图详情（`subpage === 'memory'` -> `ConstellationNodeDetailDialog`）

| 节点编号 | 层级路径（入口 -> 交互 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-BOT-MEMD-01` | Bot `memory` 子页 -> 经星图画布节点（`mobile-constellation-open-detail`）或技能列表项点击进入 -> `MobileConstellationPanel` 经 `mobileShell` 将 `ConstellationNodeDetailDialog` 渲染为全屏子页（`data-constellation-detail-dialog="true"`、`data-variant="mobile"`、`data-presentation="page"`、自身及子孙非 `role="dialog"`）；隐藏内置 `ArrowLeft` 返回箭头（改用 `MobileFloatingBackBar`）、隐藏底部 `bot.memoryLocked` 说明卡与 `MobileBotSaveBar`、注册 `botNestedBack`；`translate === 'none'`、`maxHeight === 'none'`、`boundingBox().x >= 0`；桌面端及 `MobileInspectorScreen` 独立弹窗模式保持 `Dialog` 不变 | P0 | ✅ 已测 (`11B`) | ✅ 已测 | 真实 Gateway `/api/learning/graph` & `/api/learning/node` |
| `FT-BOT-MEMD-02` | 全屏详情读写、取消回退与防误退：区分 `skill:*`（并行调用 `onInspectSkill` 合并源码与来源）与 `memory:*`（不调 `onInspectSkill`）；加载态与失败重试按钮（`mobile-constellation-detail-retry`）；优雅预览 / 原始源码（`density="mobile"`）、复制、关联技能芯片跳转（`actionBusy` 禁用、`seqRef` 丢弃迟到响应并重置编辑/删除态）；编辑态 `Textarea` + 保存/取消编辑，保存失败展 `actionError` `role="alert"` 留页；两步删除（点删除/取消删除/确认删除 `onDeleteNode`），成功**先** `onBusyChange(false)` 再 `onClose()` 退回星图列表，失败展示告警留页；保存/删除期间 `backDisabled=true` 锁定返回栏、`botNestedBack` 与全部按钮，离开子页自动卸载清理 | P0 | ✅ 已测 (`11B`) | ✅ 已测 | 真实 Gateway `/api/learning/node` PUT & DELETE |

### B.6 新建 Bot 向导全屏化（Bot Hub `+` -> `MobileBotWizardSheet`）

| 节点编号 | 层级路径（入口 -> 交互 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-BOT-WIZ-01` | Bot Hub -> 点击 `mobile-bot-create-trigger` -> 以 `.m-bot-subpage` 全屏页面呈现 `MobileBotWizardSheet`（`data-testid="mobile-bot-wizard-sheet"`、`data-presentation="page"`、`role="region"`，自身与内部无 `[role="dialog"]` / `.m-bottom-sheet`）；顶部渲染 `MobileFloatingBackBar`（`data-testid="mobile-bot-wizard-back"`，`backAriaLabel={t('mobile.common.close')}`）；打开时 `.m-bot-subpage__scroll.scrollTop` 复位；桌面端对应新建向导保持不变 | P0 | ✅ 已测 (`11B`) | ✅ 已测 | 真实 Gateway `profiles.create` + CDP + Docker 真网关 (`05b`) |
| `FT-BOT-WIZ-02` | 模式切换、皮肤分层表单卡片、提交与取消闭环：全宽 `SegmentedControl`（`density="mobile"`，`roleMode="radiogroup"`）切换空白/克隆模式；表单控件包裹于 `.m-settings-card.m-settings-card--form`（保证 `jade-white` 等 5 套皮肤下 `--card` 同时与 `--background`、`--input` 分层有对比度）；克隆模式在 `roster.length > 0` 时展示克隆来源 `<Select density="mobile">`（注：点开下拉时由原子组件弹出底层选择浮层，未点开时零弹窗）与渠道/凭据开关，`roster.length === 0` 时隐藏克隆扩展字段；支持 `wizard.error` 留页错误提示；`flex-col-reverse` 全宽 `density="mobile"` 提交与取消按钮；`wizard.busy` 时同步禁用返回钮（`backDisabled`）、取消钮、提交钮、所有输入/选择/开关并阻断 `hermes-mobile-back`（`closeBotWizard`）；创建成功调用 `profiles.create` 刷新花名册并关闭；空闲态点击返回/取消或触发 `hermes-mobile-back` 关闭向导留在 Bot Hub | P0 | N/A | ✅ 已测 | 真实 Gateway `profiles.create` + `cdp-mobile-bridge` |

### B.7 移动端返回栈与跨子页状态隔离（`reduceMobileBackAction` + `MobileWorkspaceShell` + `MobileBotSubpage`）

| 节点编号 | 层级路径（入口 -> 交互 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-BOT-NAV-01` | `reduceMobileBackAction` 与按钮返回栈优先级：`homeTab === 'bots' && botSubpage != null` 时，`botNestedBack: true` 返回 `{ handled: true, effect: 'botNestedBack' }`（优先于 `botBackToRoot`）；`botNestedBack: false` 返回 `botBackToRoot`；若 `settingsOpen: true` 或 `botWizardOpen: true` 等更高层栈存在则继续遵循全栈优先顺序；`MobileWorkspaceShell` 消费 `botNestedBack`（并按 `wizard.busy` 守卫 `closeBotWizard`）且把 `onNestedBackStateChange` 注入 `MobileBotSubpagePanel`；点击 `mobile-bot-subpage-back` 时同样先调 `activeNestedNav.onBack()` 再调 `onBack()` | P0 | N/A | ✅ 已测 | 单测 + 真实浏览器 `hermes-mobile-back` |
| `FT-BOT-NAV-02` | 切换重置、在途清洗与滚动复位：在 `MobileBotSubpagePanel` 中切换 `subpage`、切换 `activeId` 或关闭子页（`subpage === null`）时，清理 `mcpAddOpen`、`skillHubOpen`、`inspectingSkill`、`confirmRemoveMcp`、`constellationNestedNav`、全部在途 busy Ref（使慢响应到达时不再锁死或弹出旧界面）并清空 `onNestedBackStateChange(null)`；切换 `subpage`/`activeId` 或进入/退出嵌套页时 `.m-bot-subpage__scroll.scrollTop` 自动复位至 `0` | P1 | N/A | ✅ 已测 | 单测 Hook 驱动 + 真实浏览器 |

## 设置 → 模型与提供方（Design 2.0）

本节更新上文提供方页面的交互约定。桌面端沿用设置面板的导航层级，移动端使用全屏子页。

| 路径 | 行为 | 验证 |
| --- | --- | --- |
| 提供方 / 模型 | 订阅与自定义端点分组。未知品牌用名称首字或通用图标。按名称、ID 与模型展示名过滤。移动端点放大镜展开搜索，系统返回先退出搜索。 | mobile-settings-subpages、flux-settings |
| 提供方 → BOT 访问权限 | 各 BOT 按网关结果展示登录、继承、未登录或失败状态。登录会话绑定网关和 BOT。外部登录提供手动指引。 | providerSubscriptionTargets、providers-oauth-login、L3 12A / 12D / 12E |
| 选择模型 / 管理登录 | 目录合并模型，选择和替换仅使用目标 BOT 的清单。显式设为默认，高价模型再次确认。退出仅作用于所选凭据持有者。网关只提供继承标记时不推断来源，提示可能受影响的 BOT。使用中的默认提供方须先更换。 | providerViews、mobile-bot-and-provider-pages、L3 12C / 12E |
| 添加 / 编辑自定义端点 | 连接、模型、BOT 三步。编辑保留原有成员。独立页面默认保留现有模型，用户主动选择才更改。连接步骤使用评审稿的平铺表单，订阅列表保留 L1 卡片。 | L3 06 / 12B / 12F / 18bA、flux-settings |
