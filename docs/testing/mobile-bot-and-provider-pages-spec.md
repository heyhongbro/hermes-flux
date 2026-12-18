# 测试用例设计规格：移动端 Bot 配置子页 & 模型提供商页全屏化改造（双审修订版）

> 对应功能树：[`docs/feature-trees/mobile-bot-and-provider-pages.md`](../feature-trees/mobile-bot-and-provider-pages.md)
> 遵循工作流：[`docs/development-workflow.md`](../development-workflow.md)（已完成阶段 3 双独立只读子 Agent 评审，全部漏测枝叶与反假绿隐患已闭环修订）

---

## 一、测试分层、运行环境与 CI 门禁矩阵

| 套件 / 文件 | 运行层 & 视口 | 真实中间件 / 环境 | CI 工作流与防跳过守卫 |
| :--- | :--- | :--- | :--- |
| `packages/ui/__tests__/mobile-bot-and-provider-pages.test.mjs` | L2 组件与状态机单测 | React Hook Driver + SSR + DOM 全局替身（`withDomGlobals`） | `ci-gates-and-unit.yml` (`census-check` + `coverage:new >= 90%`) |
| `packages/ui/__tests__/mobile-shell-model.test.mjs` | L2 纯状态机单测 | Node 24 `node --test` | `ci-gates-and-unit.yml` |
| `packages/ui/__tests__/mobile-workspace-shell.test.mjs` | L2 组件单测（更新既有 Bot 子页导航、`McpRemove` 与 `MobileBotWizardSheet` 断言） | React Hook Driver | `ci-gates-and-unit.yml` |
| `packages/mobile/__tests__/cdp-mobile-bridge.test.mjs` | L3 真实 WebView/Blink CDP 桥接测试 | 内置 Chromium CDP + `packages/mobile/dist` 打包产物（`jade-white` 皮肤切换实测） | `e2e-common.yml` -> `blink-cdp-ui-suite` |
| `e2e/l3/18b-mobile-bot-and-provider-pages.spec.mjs` | L3 Playwright Mobile E2E (`390×844`, `320×740`, `430×932`) | 真实 `start-browser-live.mjs` + `ephemeral-gateway-harness.mjs`（真实 HTTP/WS + 状态持久化） | 加入 `playwright.config.mjs` `mobile` allowlist + `e2e-common.yml` -> `playwright-l3`（共 `49` 用例含 `5` 项预期跳过，实际预期通过 `44` = 现存 `40` + 新增 `4`；`FLUX_L3_MIN_PASSED` 从 `33` 上调至 `42` 且 `FLUX_L3_MAX_SKIPPED=5`） |
| `e2e/l3/06-mobile-settings-and-workspace-geometry.spec.mjs` | L3 Playwright Mobile 回归 (`390×844`, `320×740`, `430×932`) | 真实 `start-browser-live.mjs` + `ephemeral-gateway-harness.mjs` | 持续覆盖 PR #51 添加/编辑提供商、查看模型与新建项目全屏回归（`FT-PRV-RG-01`） |
| `e2e/l3/05b-real-hermes-gateway-crud.spec.mjs` | L3 真实上游 Docker 网关 E2E (`390×844`) | **真实 Docker `nousresearch/hermes-agent:stable`** (`127.0.0.1:9119`) + 预置 `e2e-echo-skill/SKILL.md` + 确定性 Mock OpenAI | `e2e-common.yml` -> `real-hermes-gateway-l3`（`FLUX_L3_MIN_PASSED=8`, `FLUX_L3_MAX_SKIPPED=0`） |
| `e2e/l3/11-settings-general-projects-bots-crud.spec.mjs` & `12b-settings-providers-full-matrix.spec.mjs` | L3 Desktop E2E (`1280×800`) 回归 | 真实 `start-browser-live.mjs` + `ephemeral-gateway-harness.mjs` | `e2e-common.yml` -> `playwright-l3` |

---

## 二、反假绿统一校验基线（所有 L2 / L3 / CDP 必守）

1. **防外壳 `role="dialog"` 误判（既不假红、也不假绿）**：
   - 外层 `MobileSettingsPage`（`.m-settings-page`）与 `MobileBotSubpagePanel`（`.m-bot-subpage`）自身壳节点带有 `role="dialog"`；同时内部或 `document.body` Portal 不得再出现业务弹窗。
   - 因此每个改造组件都必须**同时**校验三项：
     1. 目标全屏页根节点存在且带 `data-presentation="page"`，且**根节点自身不含 `role="dialog"`**（`el.getAttribute('role') !== 'dialog'`）；
     2. 壳内部后代及外层 Portal 均零弹窗：`.m-settings-page [role="dialog"]`、` .m-bot-subpage [role="dialog"]`、`[data-testid="mobile-bot-wizard-sheet"] [role="dialog"]`、`body [role="dialog"]:not(.m-settings-page):not(.m-bot-subpage)`、`.hf-dialog-sheet`、`.m-bottom-sheet` 计数全部为 `0`；
     3. 被覆盖的父列表（如 `provider-row-*`、`mobile-bot-cap-action`、`mobile-constellation-panel`）已卸载/隐藏（排除了“只是把弹窗藏起来却没切换成页面”的假绿）。
2. **`MobileBotSaveBar` 隐藏校验必须先亮后灭**：
   - 所有验证嵌套全屏页隐藏 `MobileBotSaveBar` 的测试（`TC-L2-BOT-01..05`、`18bC`、`18bD`），必须先制造脏草稿并**正断言 `[data-testid="mobile-bot-save-bar"]` 计数为 `1` 且可见**，打开嵌套页后断言其为 `0`，退回列表后断言其恢复为 `1`。
3. **禁止 `waitForTimeout` 与 `if (await ...)` 静默绕过**：
   - 所有 E2E 与 CDP 测试禁用固定 `setTimeout` 盲等，改用确定性 `expect.poll` / DOM 断言；所有真实网关断言直接强校验存在与成功，禁止 `if (await row.count())` 跳过关键路径。

---

## 三、L2 单元测试设计（`mobile-bot-and-provider-pages.test.mjs` + `mobile-shell-model.test.mjs`）

### 3.1 `mobile-shell-model.test.mjs` 新增用例
- **`TC-L2-NAV-01`**（覆盖 `FT-BOT-NAV-01`）：
  - `reduceMobileBackAction({ ...base, homeTab: 'bots', botSubpage: 'mcp', botNestedBack: true })` 严格返回 `{ handled: true, effect: 'botNestedBack' }`；
  - `botNestedBack: false` 时严格返回 `{ handled: true, effect: 'botBackToRoot' }`；
  - 组合优先级：`settingsOpen: true` 或 `botWizardOpen: true` 与 `homeTab: 'bots', botSubpage: 'mcp', botNestedBack: true` 并存时，高优先级层（`closeSettings` / `closeBotWizard`）仍优先。

### 3.2 `mobile-bot-and-provider-pages.test.mjs` 用例矩阵

| 用例编号 | 覆盖功能树节点 | 测试内容与不可证伪断言（Fail on Breakage） |
| :--- | :--- | :--- |
| `TC-L2-PRV-01` | `FT-PRV-SW-01..05` | 1) 直测 `<SwitchDefaultProviderDialog presentation="page" />`：`groups.length === 0` 空态禁确认；`groups.length === 1` 与 `totalCandidates <= 6` 时隐藏 `HorizontalSourceRail` 与搜索栏；`currentModel` 缺失时渲染 `providerSwitchBodyNoModel`；多组 `> 6` 候选时 `HorizontalSourceRail`（`density="mobile"`）、内联搜索栏（`<Input>` 与清空 `<Button>` 均带 `density="mobile"`，且 `pending` 时禁用）及 `providerModelSearchEmpty` 全分支可达，且选中候选清空旧告警/报错，不包含 `max-h-picker-list`；<br>2) 挂载 `MobileSettingsPage(subpage='providers')`：模拟 `scrollRef` 初始 `scrollTop = 180`，点击 `active` Bot 头像 -> 断言 `switch-default-dialog` 具 `data-presentation="page"` 且自身非 `role="dialog"`、`.m-settings-page [role="dialog"]` 计数 `0`、`settings-gateway-scope-bar` 为 `null`、`m-float-back-bar__title` 为 `t('settings.providerSwitchTitle')`、注册 `nestedBack`、`scrollTop === 0`；<br>3) 验证高价 `confirmRequired: true`（留页显示警告 + 切换确认文案，错误回落清警告留页）；<br>4) 挂起 deferred `onSwitchDefaultAndDisableProvider` 触发提交：校验按事件序记录 `['busy:true']`、`MobileFloatingBackBar` `disabled === true`、`mobile-settings-back` / `nestedBack` / `switch-default-cancel-btn` 全被阻塞；resolve `{ ok: true }` 后断言事件序为 `['busy:true', 'busy:false', 'close']`（同步先解 busy 再 close）、退回列表并恢复 `settings-gateway-scope-bar` 与 `nestedBack === null`；另测失败返回 `{ ok: false }` 后解除 `backDisabled` 允许退出；<br>5) 校验关闭 `MobileSettingsPage(open=false -> true)` 与切换 `subpage('providers' -> 'general' -> 'providers')` 均重置 `switchTarget` 与 `switchBusyRef`；<br>6) 断言桌面端 `<ProvidersAdminPanel>` 仍渲染 `role="dialog"` 弹窗（`SwitchDefaultProviderDialog` 非 `page`）。 |
| `TC-L2-BOT-01` | `FT-BOT-MCPA-01..03` | 1) 直测 `<McpAddDialog presentation="page" />`：`stdio`/`http` 两类自定义模式、`SegmentedControl`（`density="mobile"`, `fullWidth`）、`#mcp-preset-alias`/`#mcp-preset-token`（`density="mobile"`）、加载/重试（`density="mobile"`）/空态、已安装禁用、无 `requires` 一键预设提交、校验失败 `role="alert"` 留页保留表单、`flex-col-reverse` 全宽按钮（仅 `custom` 或 `selectedPreset` 显提交），并用事件序日志严格断言提交成功时 `['busy:true', 'busy:false', 'close']`；<br>2) 挂载 `MobileBotSubpagePanel(subpage='mcp')` 并制造 `dirty=true`：进入前断言 `mobile-bot-save-bar` 存在；点击 `mobile-bot-cap-action` -> 断言 `[data-mcp-add-dialog="true"]` 具 `data-presentation="page"` 且非 `role="dialog"`、`.m-bot-subpage [role="dialog"]` 计数 `0`、`mobile-bot-save-bar` 为 `null`、标题为 `t('bot.mcpAddTitle')`、`nestedBack` 已注册、`scrollRef.scrollTop` 归零；<br>3) 提交中（deferred promise）`MobileFloatingBackBar` `disabled === true`，点击返回/调 `nestedBack`/Cancel 均阻塞；失败后解除阻塞留页保草稿，成功后先解 busy 自动退回列表且 `mobile-bot-save-bar` 恢复；<br>4) 断言桌面端 `<McpAddDialog>` 无 `presentation="page"` 时仍渲染 `role="dialog"`。 |
| `TC-L2-BOT-02` | `FT-BOT-MCPR-01..02` | 挂载 `MobileBotSubpagePanel(subpage='mcp')` 且制造 `dirty=true` + 预先执行一次 `handleTestMcp('mcp1')` 注入 `mcpOverrides['mcp1']`：点击删除图标 -> 断言 `[data-mcp-remove-dialog="true"]` 具 `data-presentation="page"` 且非 `role="dialog"`、`0` 个 `role="dialog"`、`mobile-bot-save-bar` 隐藏、标题为 `t('bot.mcpRemoveConfirmTitle')`；<br>断言 `flex-col-reverse` 按钮组 `button[0]` 为 Cancel、`button[1]` 为 Destructive（均为 `density="mobile"`）；点 Cancel 无副作用退回并恢复 `mobile-bot-save-bar`；再点删除并挂起 deferred `onRemoveMcpServer` 验证 `backDisabled === true` 及全出口阻塞；resolve `{ ok: true }` 后退回列表、`probeEpochRef` 使迟到旧探活无效且 `mcpOverrides` 被清空；reject/返回 `{ ok: false }` 后发错误通知、解除阻塞并留在确认页；桌面端 `<McpRemoveConfirmDialog>` 仍渲染 `role="dialog"`。 |
| `TC-L2-BOT-03` | `FT-BOT-SKLI-01..02` | 1) 直测 `<SkillInstallDialog presentation="page" />`：首屏自动浏览、加载态/空态/错态、搜索表单（`density="mobile"`）、`totalPages > 1` 时点击下一页/上一页翻页与边界禁用、`seqRef` 丢弃迟到响应、安装失败告警，以及事件序校验 `['busy:true', 'busy:false']`；<br>2) 挂载 `MobileBotSubpagePanel(subpage='skills')` 并置 `dirty=true`：进入前确认 `mobile-bot-save-bar` 存在；点击 `mobile-bot-cap-action` -> 断言 `[data-skill-install-dialog="true"][data-skill-install-scroll="true"][data-presentation="page"]`、`0` 个 `role="dialog"`、`mobile-bot-save-bar` 隐藏、标题为 `t('bot.skillHubTitle')`；<br>3) 安装中验证 `backDisabled === true` 阻塞返回/Cancel/`nestedBack`；安装成功切为已安装、解除阻塞后可点返回恢复列表与 `mobile-bot-save-bar`；桌面端 `<SkillInstallDialog>` 仍渲染 `role="dialog"`。 |
| `TC-L2-BOT-04` | `FT-BOT-SKLD-01..02` | 1) 直测 `<SkillDetailDialog presentation="page" />`：完整徽章（`uses`/`date`/`source`/`category`/`isPreview`/`tags`）、`relatedSkills` 按钮（`density="mobile"`，点击触发切换）、加载骨架、`Copy` 禁用规则与 `density="mobile"`、空内容态、报错重试（`density="mobile"`）与 `seqRef` 防串台；<br>2) 挂载 `MobileBotSubpagePanel(subpage='skills')` 并置 `dirty=true` -> 点击技能行 -> 断言 `[data-skill-detail-dialog="true"][data-skill-detail-scroll="true"][data-presentation="page"]`、`0` 个 `role="dialog"`、`mobile-bot-save-bar` 隐藏、`SegmentedControl` `density="mobile"` 切换 `raw`/`rendered`、点击 `mobile-bot-subpage-back` 及 `nestedBack` 均退回列表并恢复 `mobile-bot-save-bar`；<br>3) 桌面端 `<SkillDetailDialog>` 仍保持 `w-modal-xl`、`max-h-modal-xl` 与 `role="dialog"`。 |
| `TC-L2-BOT-05` | `FT-BOT-MEMD-01..02` | 挂载 `MobileBotSubpagePanel(subpage='memory')` 并置 `dirty=true`（确保跨页进入 `memory` 后先测得 `mobile-bot-save-bar` 存在）：<br>1) 分别验证从图谱画布（`mobile-constellation-open-detail`）及 `CognitiveSkillList` 点击打开：断言 `[data-constellation-detail-dialog="true"][data-variant="mobile"][data-presentation="page"]`、`0` 个 `role="dialog"`、内部 `detail-back` 返回箭头按钮为 `0`、`mobile-bot-memory-open-chat` 锁定卡与 `mobile-bot-save-bar` 均隐藏、`nestedBack` 注册；<br>2) 验证 `memory:*` 节点不调用 `onInspectSkill` vs `skill:*` 节点调用 `onInspectSkill`；<br>3) 验证加载态、报错重试钮（`mobile-constellation-detail-retry`）、`relatedSkills` 跳转、`raw`/`rendered` 切换、编辑取消/保存失败留页、删除取消/失败留页，以及保存/删除异步期间事件序 `['busy:true', 'busy:false', 'close']`、`backDisabled === true` 与删除成功先解 busy 再退回星图并恢复锁定卡与 `mobile-bot-save-bar`；<br>4) 验证无 `presentation="page"` 调用 `<ConstellationNodeDetailDialog open variant="mobile" />` 及 `variant="desktop"` 仍维持既有 `Dialog` 契约。 |
| `TC-L2-BOT-06` | `FT-BOT-WIZ-01..02`, `FT-BOT-NAV-01` | 1) 挂载 `MobileBotWizardSheet`（`wizard.open = true`）：断言 `<aside>` 根带 `m-bot-subpage` 与 `data-presentation="page"`、`role="region"`、无 `role="dialog"` 与 `.m-bottom-sheet`；存在 `mobile-bot-wizard-back`（`aria-label === t('mobile.common.close')`）与 `.m-settings-card.m-settings-card--form`；全宽 `SegmentedControl(density="mobile")` 切换 `blank`/`clone`；`roster.length === 0` 隐藏克隆源/开关；`wizard.error` 显错留页；提交与取消按钮全宽且 `density="mobile"`；`wizard.busy=true` 禁用 `mobile-bot-wizard-back`、取消、提交、全部 `Input`/`Select`/`Switch`；<br>2) 挂载完整 `MobileWorkspaceShell`：派发 `hermes-mobile-back` 校验 `botNestedBack` 先退出嵌套子页；校验 `botWizardOpen=true && wizard.busy=true` 时派发 `hermes-mobile-back` 时 `onCloseBotWizard` Spy 调用次数严格 `=== 0` 且停留在 `homeTab === 'bots'`。 |
| `TC-L2-BOT-07` | `FT-BOT-NAV-02` | 挂载 `MobileBotSubpagePanel` 分别打开 `mcpAdd` / `skillInstall` / `mcpRemove` / `constellationDetail` 并注入 `scrollRef.scrollTop = 240` 与未决 Promise（busy=true）：<br>随后依次测试 1) 切换 `subpage`（`mcp -> soul`）、2) 切换 `activeId`（`default -> qa-bot`）、3) 置 `subpage=null -> 'mcp'`，断言所有嵌套状态归零、`scrollTop === 0`、`onNestedBackStateChange` 末尾收到 `null`、后续迟到 Promise settle 时不会重新触发锁死或错误弹窗。 |

---

## 四、真实 Blink CDP 与 Chromium L3 / 真实 Docker Gateway 用例设计

### 4.1 `packages/mobile/__tests__/cdp-mobile-bridge.test.mjs`（Blink CDP + `jade-white` 实测）
- 更新第 703–723 行（`FT-BOT-WIZ-01,02`），采用确定性轮询等待替代新增固定延时：
  - 确认当前处于 `data-theme="jade-white"`；点击 `mobile-bot-create-trigger`；
  - 断言存在 `[data-testid="mobile-bot-wizard-sheet"][data-presentation="page"]` 与 `[data-testid="mobile-bot-wizard-back"]`，且 `[data-testid="mobile-bot-wizard-sheet"] [role="dialog"], .m-bottom-sheet, body > [role="dialog"]:not(.m-settings-page):not(.m-bot-subpage)` 为 `0`；
  - 读取并断言 3 层表面对比色：`pageBg === 'rgb(248, 249, 250)'`（`--background`）、`cardBg === 'rgb(255, 255, 255)'`（`.m-settings-card` `--card`）、`inputBg === 'rgb(248, 249, 250)'`（`--input`），即 `pageBg !== cardBg && cardBg !== inputBg`；
  - 断言零水平溢出且派发 `hermes-mobile-back` 后关闭向导留在 Bot Hub。

### 4.2 `e2e/l3/18b-mobile-bot-and-provider-pages.spec.mjs`（Playwright Mobile `390×844`, `320×740`, `430×932`）

| 用例编号 | 覆盖功能树节点 | 执行步骤与防假绿硬断言 |
| :--- | :--- | :--- |
| `18bA · Mobile Providers SwitchDefaultProvider Full-Page Flow` | `FT-PRV-SW-01..05`, `FT-PRV-RG-01` | 启动双端点网关（主 `fn` + 备 `alt` 共 8+ 候选模型 + `alt-expensive` 触发 `confirmRequired`）：<br>1) 进入「设置 -> 模型提供商」，点击 `default` Bot 已激活头像 -> 断言 `switch-default-dialog` 具 `data-presentation="page"` 且自身非 `role="dialog"`、`.m-settings-page [role="dialog"]` 计数 `=== 0`、`settings-gateway-scope-bar` 计数 `=== 0`、`provider-row-fn` 不可见；<br>2) 在 `390×844`、`320×740`、`430×932` 分别断言 `assertLayoutIntegrity(page, '.m-settings-page__scroll')` 且可见交互按钮（含清空搜索按钮）高度均 `>= 44px`；<br>3) 测试滚动位置进入时归零、`HorizontalSourceRail` 分组切换 + 搜索框过滤 `alt-expensive` + 清空搜索；<br>4) 选 `alt-expensive` 点确认 -> 捕获 `/__gw/proxy` 内 `path === '/api/model/set'`（`req.postDataJSON()`）后页面不关闭且显告警、按钮切为「仍然切换并关闭」；二次点击确认 -> 校验网关 `httpRequests` 含 `confirm_expensive_model` 落盘、退回列表、`settings-gateway-scope-bar` 恢复、`fn` 上 `default` 脱离激活态，且 `page.reload()` 后重进提供商页确认 `alt` 仍为默认（真持久化）；<br>5) 再测打开切换页后派发 `hermes-mobile-back` 仅退出至列表而保持 `mobile-settings-providers` 可见。 |
| `18bB · Mobile Bot Wizard Full-Page & Hardware Back` | `FT-BOT-WIZ-01..02` | 进入 Bot Hub -> 点击 `mobile-bot-create-trigger`：<br>1) 断言 `mobile-bot-wizard-sheet` 具 `data-presentation="page"`、自身非 `role="dialog"`、内部与外部悬浮均无 `[role="dialog"]` / `.m-bottom-sheet`、`mobile-bot-wizard-back` 可见；<br>2) 在 `390×844`、`320×740`、`430×932` 断言 `assertLayoutIntegrity(page, '[data-testid="mobile-bot-wizard-sheet"]')` 及取消/提交按钮均 `>= 44px`；<br>3) 切换「克隆」与「空白」模式，先测点击取消/`hermes-mobile-back` 退出回 Bot Hub；再重新打开分别提交新 Bot（含空白创建 `ops-mob` 与克隆创建 `ops-clone`），断言网关 `rpcCalls` 含 `profiles.create`、向导关闭且新 Bot 出现在花名册中。 |
| `18bC · Mobile Bot Skills (Detail & Install) + MCP (Add & Remove) Full-Page Flows` | `FT-BOT-MCPA-01..03`, `FT-BOT-MCPR-01..02`, `FT-BOT-SKLI-01..02`, `FT-BOT-SKLD-01..02`, `FT-BOT-NAV-01..02` | 进入 Bot Hub -> 先在 `skills` 切换任意技能开关制造脏状态，**先断言 `[data-testid="mobile-bot-save-bar"]` 计数 `=== 1` 且可见**：<br>1) **Skills 详情全屏页**：点击 `set-bot-skill` -> 断言 `[data-skill-detail-dialog="true"]` 具 `data-presentation="page"` 且非 `role="dialog"`、`.m-bot-subpage [role="dialog"]` 为 `0`、`mobile-bot-save-bar` 计数 `=== 0`、`mobile-bot-cap-action` 为 `0`、计算样式 `translate === 'none'` 且 `maxHeight === 'none'`、在 `390×844`/`320×740`/`430×932` 均满足 `boundingBox().x >= 0 && x + width <= vw` 与 `assertLayoutIntegrity`；切 `raw`/`rendered`；派发 `hermes-mobile-back` 退回 Skills 列表并验证 `mobile-bot-save-bar` 恢复可见（随后重置草稿）；<br>2) **Skills 安装全屏页**：点 `mobile-bot-cap-action` -> 断言 `[data-skill-install-dialog="true"][data-presentation="page"]`、`0` 个弹窗、`mobile-bot-save-bar` 隐藏（设脏后验证）、`assertLayoutIntegrity`；搜索 `git` 安装 `git-changelog` -> 断言变为已安装、点 `mobile-bot-subpage-back` 返回列表且 `git-changelog` 行持久化存在；<br>3) **MCP 添加与删除确认全屏页**：切至 `mcp` 并制造脏状态验证 `mobile-bot-save-bar` 先显后隐 -> 点 `mobile-bot-cap-action` -> 断言 `[data-mcp-add-dialog="true"][data-presentation="page"]`、`0` 弹窗、`assertLayoutIntegrity`；切自定义验证校验错误留页 -> 切预设点安装 `github` -> 退回列表且 `github` 行出现；点击 `github` 删除图标 -> 断言 `[data-mcp-remove-dialog="true"][data-presentation="page"]`、`0` 弹窗、先点取消留存行并恢复 `mobile-bot-save-bar`、再点删除并确认（`mcp.servers.remove`）-> 退回列表且 `github` 行消失。 |
| `18bD · Mobile Bot Memory Constellation Node Detail Full-Page Flow` | `FT-BOT-MEMD-01..02`, `FT-BOT-NAV-01` | 先在其他子页改动制造脏草稿，切换至 `memory` 子页并**断言 `[data-testid="mobile-bot-save-bar"]` 计数 `=== 1`**：<br>1) 点击 `mobile-constellation-skill-item-skill:deploy-check` -> 断言 `[data-constellation-detail-dialog="true"]` 具 `data-presentation="page"` 且非 `role="dialog"`、`.m-bot-subpage [role="dialog"]` 为 `0`、内置 `mobile-constellation-detail-back` 为 `0`、`mobile-bot-memory-open-chat` 与 `mobile-bot-save-bar` 均隐藏、计算样式 `translate === 'none'` 且 `maxHeight === 'none'`、在 `390×844`/`320×740`/`430×932` 下 `box.x >= 0 && box.x + box.width <= vw` 且 `assertLayoutIntegrity` 通过；<br>2) 测 `raw`/`rendered`、编辑保存（`PUT /api/learning/node`）回显新文本；<br>3) 测 `hermes-mobile-back` 返回星图列表并恢复 `mobile-bot-save-bar` 与锁定卡；再通过画布预览/节点打开另一节点执行两步删除（`DELETE /api/learning/node`）退回列表且节点消失。 |

### 4.3 `e2e/l3/05b-real-hermes-gateway-crud.spec.mjs`（真实 Docker Hermes Gateway `390×844`）
- 在 `Mobile 390x844 · Real Gateway ConfirmModal Provider Delete & Automation Edit Overlay Clean Close` 中**零条件分支**执行真网关全屏化验收：
  1. Mobile Settings -> Providers -> Add Provider (`[data-testid="provider-add-dialog"]`) 具 `data-presentation="page"`，且 `.m-settings-page [role="dialog"]` 计数 `=== 0`（保持已有真实端点增删验证）；
  2. Mobile Bot Hub -> 点击 `mobile-bot-create-trigger` -> 断言 `[data-testid="mobile-bot-wizard-sheet"][data-presentation="page"]` 且自身及内部与浮层均无 `[role="dialog"]` / `.m-bottom-sheet`，零水平溢出，点击 `mobile-bot-wizard-back` 返回；
  3. 进入 Bot `skills` 子页 -> **无条件断言** `page.locator('[data-bot-capability-row="e2e-echo-skill"]')` 可见（对应 `prepare-real-gateway-config.mjs` 预置真技能）-> 点击该行 -> 断言 `[data-skill-detail-dialog="true"][data-presentation="page"]`、`.m-bot-subpage [role="dialog"]` 为 `0`、`translate === 'none'`、`maxHeight === 'none'`、`boundingBox().x >= 0 && x + width <= 390`，且内容包含真实文本 `SKILL_MARKER_E2E_ECHO_9421` -> 点 `mobile-bot-subpage-back` 返回；再点 `mobile-bot-cap-action` -> 断言 `[data-skill-install-dialog="true"][data-presentation="page"]`、`0` 个弹窗，等待加载状态收敛后执行 `assertLayoutIntegrity`，点 `mobile-bot-subpage-back` 返回；
  4. 进入 Bot `mcp` 子页 -> 点 `mobile-bot-cap-action` -> 断言 `[data-mcp-add-dialog="true"][data-presentation="page"]`、`0` 个弹窗，等待目录加载收敛 -> 切至自定义配置填写 `real-mob-mcp-${runTag}`（`stdio`, `echo`, `l3-real-mcp`）提交 -> 断言新 MCP 行落盘出现 -> 点击其删除按钮 -> 断言 `[data-mcp-remove-dialog="true"][data-presentation="page"]`、`0` 个弹窗 -> 确认删除 -> 断言该 MCP 行消失（既验证真实网关全链路闭环，又自带清理零残留）。

### 4.4 桌面端零回归校验
- 保持并运行 `e2e/l3/11-settings-general-projects-bots-crud.spec.mjs` 与 `12b-settings-providers-full-matrix.spec.mjs`，确保桌面端全部对应窗口仍为 `ModalShell` 居中弹窗且行为零回归。

### 4.5 `constellation.css` CSS 静态守卫检查
- 保留 `settings-modal.test.mjs:3485-3488` 正则契约；并补充断言验证 `constellation.css` 中第 701–703 行所有 3 个 `translate: -50%` / `100dvh` 选择器均带 `:not([data-presentation="page"])`，而按钮 44px 热区规则保持覆盖全屏页与弹窗。
