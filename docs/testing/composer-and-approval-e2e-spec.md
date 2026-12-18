# 测试用例设计规格：桌面/移动端提示词输入框 & 审批弹框（双审定稿版）

> 对应功能树：[`docs/feature-trees/composer-and-approvals.md`](../feature-trees/composer-and-approvals.md)
> 遵循工作流：[`docs/development-workflow.md`](../development-workflow.md)（已完成阶段 3 双独立只读子 Agent 审查，全部 P0/P1 风险与遗漏已闭环修订）

---

## 一、测试分层、Playwright 项目路由与 CI 门禁矩阵

| 套件文件 | Playwright Project | 运行环境 / 中间件 | CI 固化位置与防跳过门禁 |
| :--- | :--- | :--- | :--- |
| `e2e/l3/05c-real-hermes-gateway-composer-and-approvals.spec.mjs` | `real-gateway`（`test.setTimeout(240_000)`） | **真实 Docker `nousresearch/hermes-agent:stable`** (`127.0.0.1:9119`, `-w /opt/data/workspace`) + 真实 git 仓库工作区 + 真实预置 `SKILL.md` + 确定性 `mock-openai-server.mjs`（支持真实 `terminal` `tool_calls`、nonce 防假绿、未截断 `lastFullPrompt`） | `.github/workflows/e2e-common.yml` -> `real-hermes-gateway-l3`：`FLUX_L3_MIN_PASSED=8`、`FLUX_L3_MAX_SKIPPED=0`；缺 `E2E_REAL_GATEWAY_URL` 立即抛错 |
| `e2e/l3/16-desktop-composer-slash-skills-mentions.spec.mjs` | `desktop` (`1280×800`) | Chromium Desktop + `ephemeral-gateway-harness.mjs`（含 `complete.slash` 延迟乱序/故障注入、`command.dispatch`、`complete.path` 关键词与子目录过滤/故障注入） | `.github/workflows/e2e-common.yml` -> `playwright-l3`（提升 `FLUX_L3_MIN_PASSED` 至含全部新用例） |
| `e2e/l3/16b-mobile-composer-slash-skills-mentions.spec.mjs` | `mobile` (`390×844`, `isMobile: true`) | Chromium Mobile `?shell=mobile` + `ephemeral-gateway-harness.mjs` | 加入 `playwright.config.mjs` `mobile` allowlist + `e2e-common.yml` `playwright-l3` |
| `e2e/l3/17-desktop-approval-dialog.spec.mjs` | `desktop` (`1280×800`) | Chromium Desktop + `ephemeral-gateway-harness.mjs`（支持 `config.set` `confirm_required`、`groups.state` `pending_actions` + `groups.{approve,retry,discard}`、`dropAllSockets` + `approval.respond` 瞬时 `-32000` 注入、`approval.cancelled` & `request.cancel`） | `.github/workflows/e2e-common.yml` -> `playwright-l3` |
| `e2e/l3/17b-mobile-approval-dialog.spec.mjs` | `mobile` (`390×844`, `isMobile: true`) | Chromium Mobile `?shell=mobile` + `ephemeral-gateway-harness.mjs` | 加入 `playwright.config.mjs` `mobile` allowlist + `e2e-common.yml` `playwright-l3` |
| L2 单测：`packages/ui/__tests__/mobile-composer-completion.test.mjs`、`packages/desktop/__tests__/unit/mobile-composer-completion.test.mjs`，并扩充 `interactiveService.test.mjs`、`slash-command-runner.test.mjs`、`slash-visibility.test.mjs`、`completion-domain.test.mjs`、`dropdown-keybind-controller.test.mjs`、`inputDockController.test.mjs`、`turnExecutionService.core.test.mjs`（叠加既有 `interactive-cards-behavior.test.mjs`） | Node 24 `node --test` | 纯单测 + DOM/React 组件测试 | `.github/workflows/ci-gates-and-unit.yml`（`census-check` + `coverage:new >= 90%` + `pr-mutation`） |

---

## 二、真实 Docker Hermes Gateway 零 Mock 基础设施改造

1. **`e2e/l3/harness/prepare-real-gateway-config.mjs`**：
   - 在 `<targetDir>/workspace/` 创建真实文件：`README-e2e.md`、`src/alpha-notes.txt`；初始化真实 git 仓库（`git init` + 配置 user + 初始 commit + 追加未暂存修改，使 `/diff` 真实返回有效 git diff）；
   - 在 `<targetDir>/skills/e2e-echo-skill/SKILL.md` 写入含唯一标记 `SKILL_MARKER_E2E_ECHO_9421` 的真实 Hermes 技能。
2. **`.github/workflows/e2e-common.yml`**：
   - `docker run` 启动 `hermes-real-gw` 时附加 `-w /opt/data/workspace`（工作区同时由 `05c` 创建 Project 指向 `/opt/data/workspace` 双重保障 `cwd` 绑定）；
   - `REAL_GATEWAY_PATTERNS`（`scripts/gates/detect-ci-scope.mjs`）补全 `completion/`、`slashVisibility.ts`、`slashCommandRunner.ts`、`inputDockController.ts`、`interactivePromptService.ts`、`core/src/interactive/`、`ui/src/components-react/{interactive,input-dock}/`。
3. **`e2e/l3/harness/mock-openai-server.mjs`**：
   - 修复 `isStream = body.stream === true`（符合 OpenAI 协议）；
   - `/stats` 暴露未截断的 `lastFullPrompt` 与 `recentPrompts` 数组；
   - 危险工具触发协议：仅当 `Array.isArray(body.tools) && body.tools.some(t => t?.function?.name === 'terminal')` 且最后一条 `role: 'user'` 之后**尚无** `role: 'tool'` 消息时，识别 `[TRIGGER_APPROVAL_(DENY|ONCE|OFF):([A-Za-z0-9_-]+)]` 并返回标准 OpenAI `tool_calls`（SSE 3 块增量 + 非流式 `message.tool_calls`），调用 `terminal` 执行 `rm -rf /tmp/hermes-e2e-approval-sentinel && echo APPROVAL_RAN_<nonce>`；
   - 当最后一条 `role: 'user'` 之后已出现 `role: 'tool'` 消息时，检验 tool 输出：含 `APPROVAL_RAN_<nonce>` 返回 `REAL_GW_APPROVAL_RESULT: EXECUTED_<nonce>`，含拒绝语义（`denied|rejected|cancel|not approved|declined`）返回 `REAL_GW_APPROVAL_RESULT: DENIED_<nonce>`。

---

## 三、真实 Docker Hermes Gateway 用例明细（`05c-real-hermes-gateway-composer-and-approvals.spec.mjs`）

| 用例编号 | 覆盖功能树节点 | 视口 / 端 | 执行步骤与防假绿硬断言 |
| :--- | :--- | :--- | :--- |
| `TC-REAL-01` | `FT-CMP-SL-01..05,08..11` | Desktop `1280×800` | 登录真实 Gateway -> 创建指向 `/opt/data/workspace` 的项目并开启绑定该项目的新会话 -> 发送热身对话确保至少 1 轮历史完成 -> 1) 输入 `/` 弹出 `.composer-slash-popper`，动态读取全部 `[data-is-skill="false"]` 命令列表，断言 `>= 8` 条、包含核心命令（`/compress`, `/btw`, `/diff`, `/usage`, `/plan`, `/goal`, `/insights`）、零交集于 `UNIVERSAL_DESKTOP_EXCLUDED`；2) 按依赖顺序（`/goal` 先于 `/subgoal`、只读 `/loop status`、无破坏参数表）**逐一遍历执行菜单里的每一个可见斜杠命令**，每条均等待 `正在执行|Executing` 结束且流式收敛，断言零页面报错、零错误文案（`命令执行失败|Unknown command|Traceback|AttributeError|not a git repository`）、每条均产生有效成功信号（通知结果 / 流式新回复计数递增 / `prefill` 回填且 `#dock-send-btn` 可用）；3) 验证选中徽章插入与 `×` / `Backspace` 删除、`/compact --preview` 归一执行成功，以及普通 `/compress` 执行成功且无报错。 |
| `TC-REAL-02` | `FT-CMP-SK-01..03`, `FT-CMP-AT-01..05` | Desktop `1280×800` | 复用 `/opt/data/workspace` 绑定会话 -> 1) **真实斜杠技能**：记录 Mock OpenAI `/stats.chatCompletionsCount` 基线 `before` -> 输入 `/e2e-echo` -> 断言 `[data-command="/e2e-echo-skill"][data-is-skill="true"]` 可见 -> 点击生成 `.composer-badge-pill--skill` -> 追加 `desktop-skill-arg` 发送 -> 断言 `#conversation-stream` 出现流式回复、`/stats.chatCompletionsCount > before` 且 `recentPrompts` 中命中 `SKILL_MARKER_E2E_ECHO_9421` 与 `desktop-skill-arg`；2) **真实 `@` 文件引用**：输入 `@README` -> 断言 `[data-type="file"]` 含 `README-e2e.md` -> 点击生成 `.composer-badge-pill--file`；再输入 `@src/` -> 断言仅显示文件且含 `alpha-notes.txt` -> 点击生成第 2 枚文件徽章并断言其 `title` 包含 `src/alpha-notes.txt` -> 追加 `inspect both files` 发送 -> 断言 `/stats.lastFullPrompt` 同时包含 `README-e2e.md` 与 `alpha-notes.txt` 且回复到达；3) 再测手输 `@README-e2e.md direct ref` 同样送达。 |
| `TC-REAL-03` | `FT-APR-MD-01`, `FT-APR-CD-01,02,04` | Desktop `1280×800` | 1) `#dock-approval-toggle-btn` 切换为 `manual` -> 验证 `aria-checked="true"`；2) **真实 Deny**：发送 `[TRIGGER_APPROVAL_DENY:D1] clean sentinel` -> 等待真实 `ApprovalCard` 出现，断言含命令 `rm -rf /tmp/hermes-e2e-approval-sentinel`、`terminal` 徽章、`interactive-approval-deny` 与 `interactive-approval-once` -> 点击 `deny` -> 卡片消失，流式出现 `REAL_GW_APPROVAL_RESULT: DENIED_D1`；3) **真实 Once**：发送 `[TRIGGER_APPROVAL_ONCE:D2] clean sentinel` -> 真实 `ApprovalCard` 出现 -> 点击 `once` -> 卡片消失，流式出现 `REAL_GW_APPROVAL_RESULT: EXECUTED_D2`；4) **真实 YOLO `off` 对照**：切换模式为 `off` -> 挂接 DOM 监听器记录审批卡出现次数 -> 发送 `[TRIGGER_APPROVAL_OFF:D3]` -> 流式出现 `REAL_GW_APPROVAL_RESULT: EXECUTED_D3` 且断言审批卡出现次数严格 `=== 0`。 |
| `TC-REAL-04` | `FT-CMP-SL-01..05,08..11`, `FT-CMP-SK-01..03`, `FT-CMP-AT-01..05,07` | Mobile `390×844` (`?shell=mobile`) | 移动端登录真实 Gateway -> 进入绑定 `/opt/data/workspace` 的会话舞台并跑 1 轮热身 -> 1) 聚焦 `#mobile-stage-prompt-input` 键入 `/` 弹出移动端斜杠补全浮层（断言 `assertNoHorizontalOverflow` 且浮层 `boundingBox` 在 `[0..390]` 内）-> 动态提取全部可见非技能斜杠命令并**逐一执行验证**（无错误、等待 `.m-stage__notice` 离开执行态或流式新回复），另测 `/compact --preview`、普通 `/compress`、徽章插删；2) 键入 `/e2e-echo` 轻触技能项生成技能芯片 + 追加 `mobile-skill-arg` 发送 -> 断言 `/stats` 命中 `SKILL_MARKER_E2E_ECHO_9421` 与 `mobile-skill-arg`；3) 键入 `@README` 与 `@src/` 分别选中 `README-e2e.md` 与 `src/alpha-notes.txt` 芯片并发送 -> 断言 `/stats.lastFullPrompt` 包含两文件路径；全程零溢出零异常。 |
| `TC-REAL-05` | `FT-APR-MD-02`, `FT-APR-CD-01,02,04`, `FT-APR-LC-06` | Mobile `390×844` (`?shell=mobile`) | 移动端舞台 -> 1) 展开输入舱点击 `mobile-composer-approval-pill` -> 打开 `mobile-approval-picker-sheet` -> 选择 `[data-approval-mode="manual"]` -> 抽屉关闭且零溢出；2) **移动端真实 Deny**：发送 `[TRIGGER_APPROVAL_DENY:M1]` -> 等待真实 `ApprovalCard` (`data-surface="mobile-dock"`) -> 断言容器带 `m-no-swipe` & `data-gesture-ignore="pan-x"`、每个决策按钮 `boundingBox` 完整位于 `[0..390]×[0..844]` -> 点击 `deny` -> 输出 `REAL_GW_APPROVAL_RESULT: DENIED_M1`；3) **移动端真实 Once**：发送 `[TRIGGER_APPROVAL_ONCE:M2]` -> 审批卡出现 -> 点击 `once` -> 输出 `REAL_GW_APPROVAL_RESULT: EXECUTED_M2`；4) **移动端 YOLO `off` 对照**：切 `off` + 挂 DOM 监听 -> 发送 `[TRIGGER_APPROVAL_OFF:M3]` -> 审批卡出现次数 `=== 0` 且输出 `REAL_GW_APPROVAL_RESULT: EXECUTED_M3`。 |

---

## 四、L3 全分支矩阵用例（`16` / `16b` / `17` / `17b`）

### 4.1 `16-desktop-composer-slash-skills-mentions.spec.mjs`（Desktop `1280×800`）
- **`16A` 斜杠命令全分支**：词中 `a/b` 不触发；`/` 触发与乱序延迟 `complete.slash` 序列号守卫；键盘 `ArrowDown`/`ArrowUp` 绕回、`Tab`/`Enter` 选中、`Shift+Enter` 不选不发、`Escape`/点外部关闭；中段光标替换保留前后文；命令单例替换 + 置顶排序；徽章 `×` / `Backspace`(pos 0) 删除同步发送按钮；`exec`（先显执行中提示 -> 结果 -> `#dock-notice-close` 关闭）、`send`、`prefill`（回填并解锁 `#dock-send-btn`）、`alias`、`/compact` -> `/compress`；`/compress --preview`/`--dry-run` 不重载 vs 普通 `/compress` 重载；RPC 报错呈现 `dock.cmdFailed`；`complete.slash` 失败降级 `commands.catalog` 不泄漏黑名单。
- **`16B` 三态会话隔离、技能与 `@` 文件**：普通会话手输 `/mouse` 拦截提示 `dock.cmdExcludedOnDesktop`；Bot 终身主工位拦截 `/handoff` 提示 `dock.cmdNotSupportedInBot` 但允许技能；群聊 `/` 隐藏所有技能且提交 `/compress` 提示 `dock.cmdNotSupportedInGroup`（严格断言 `slash.exec === 0 && groups.send === 0`）；技能芯片 + 手输 `/<skill>`（含无参 `arg: null`）经 `slash.exec` 4018 转接 `command.dispatch` -> `prompt.submit`；`@` 混合浮层严格 Agent 在上文件在下、词中 `foo@bar.com` 不触发、`@src/` 屏蔽 Agent、网关模糊命中不被误过滤、键盘选择与多文件芯片（`.md` 图标 + 嵌套 `title` + `×`/`Backspace` 删除）、不误写 `pickedMention`、以及真实打开文件后注入 `complete.path` 失败降级 `openFiles` 模糊匹配。

### 4.2 `16b-mobile-composer-slash-skills-mentions.spec.mjs`（Mobile `390×844`, `isMobile: true`）
- **`16bA` 移动端斜杠命令与技能全分支**：`/` 弹出浮层（验证 `boundingBox` 位于 `[0..390]` 且无溢出）、前缀过滤与乱序守卫、轻触选中命令芯片 + 追加参数 + `×`/`Backspace` 删除与发送按钮同步、空格/外部点击收起；`exec`/`send`/`prefill`（断言回填 `#mobile-stage-prompt-input` 并解锁发送按钮）/`alias`、`/compact -> /compress`、普通 `/compress` 重载 vs `--preview`、RPC 报错提示 `.m-stage__notice`、`complete.slash` 失败降级（含 Bot 禁 `/handoff` 与群聊禁 `/compress` 且 `groups.send === 0` + 群聊隐藏全部技能）；技能芯片与手输 `/<skill>` 走 `command.dispatch` -> `prompt.submit`。
- **`16bB` 移动端 `@` 文件引用与 `MobileNewChatSheet` 兼容**：`@` 弹出浮层（Agent 在上文件在下）、`@src/` 路径模式隐藏 Agent、多文件芯片（`.md` 图标 vs 普通图标、删除与发送校验）、真实打开文件后注入 `complete.path` 失败降级 `openFiles`；打开 `MobileNewChatSheet` 验证输入舱与弹层几何零溢出且发送首条消息闭环。

### 4.3 `17-desktop-approval-dialog.spec.mjs`（Desktop `1280×800`）
- **`17A` 审批模式与 `ApprovalCard` 全变体**：`#dock-approval-toggle-btn` 开关/点击外部重置 `aria-expanded="false"`/`Escape` 关闭、三态 `config.set` + 失败回滚；`ApprovalCard` 5 选项（`once`/`session`/`workspace_session`/`always`/`deny`）逐一校验网关精确 `{ choice }`；`smartDenied=true` 横幅、`edit` `DiffBody` 文件路径与 diff 行。
- **`17B` 群聊审批、`rpc_confirm` 与全生命周期**：`groups.state` 下发 `group_action` 审批（验证成员/工具徽章与 `groups.approve` 载荷）与失败任务（`groups.retry` + 两步内联丢弃 `arm -> cancel -> arm -> confirm` 发出 `groups.discard`）；真实选择高成本模型触发 `rpc_confirm`（`cancel` 回滚 vs `accept` 带 `confirm_expensive_model: true`）；折叠/展开（按钮 + 非 IME `Escape` + IME `isComposing` 阻止折叠）；双审批排队 `1 / 2`（`prev`/`next` 边界禁用 + 审批 #1 自动推进 #2 + 审批 #2 清空）；后台会话 `BackgroundPromptTopPill` 点击跳转并完成审批后双清；`approval.cancelled` 与 `request.cancel` 双撤回通道；`dropAllSockets()` 切代回落 `approval.respond` RPC + 瞬时 `-32000` 错误展示 `interactive-card-error` 后重试成功。

### 4.4 `17b-mobile-approval-dialog.spec.mjs`（Mobile `390×844`, `isMobile: true`）
- **`17bA` 移动端审批模式抽屉与 `ApprovalCard` 全选项/几何**：`mobile-composer-approval-pill` -> `mobile-approval-picker-sheet`（三态、`data-active`、关闭取消、`hermes-mobile-back`、失败回滚、群聊隐藏按钮）；移动端 `ApprovalCard`（`data-surface="mobile-dock"`）全 5 选项精准载荷、`smartDenied` 横幅与 `edit` `DiffBody`，并在展开/折叠/diff/5 按钮全态下断言 `assertNoHorizontalOverflow` + 全部按钮 `boundingBox` 落于 `[0..390]×[0..844]` + `m-no-swipe` & `data-gesture-ignore="pan-x"`。
- **`17bB` 移动端群聊审批、`rpc_confirm`、多队列与跨会话/生命周期**：`group_action` 审批/重试/两步丢弃；高成本模型触发 `rpc_confirm`（`cancel` / `accept`）；折叠/展开 + `hermes-mobile-back` 折叠 + IME `Escape` 保护；双审批 `1 / 2` 排队完整消费；Mobile Home 屏 `mobile-home-waiting-banner` 与 Stage 屏 `BackgroundPromptTopPill` 点击跳至目标会话并完成审批后双清；`approval.cancelled` 与 `request.cancel` 双撤回；`dropAllSockets()` 回落 RPC `-32000` 错误回滚并重试成功。

---

## 五、L2 单元与组件测试覆盖清单（补充边界分支与 >=90% 增量覆盖）

1. `packages/ui/__tests__/mobile-composer-completion.test.mjs`：`MobileMorphingComposer` 补全浮层渲染（斜杠命令/技能/`@` 文件）、徽章插入/删除、`Backspace` 0 位守卫、`pointerdown` 外部收起、`draftOverride` 回填及 `MobileConversationScreen`/`MobileWorkspaceShell` 属性透传。
2. `packages/desktop/__tests__/unit/mobile-composer-completion.test.mjs`：`mobileComposerCompletion` 斜杠/`@` 触发、多网关与 Bot/群聊隔离、`clearOnSend` 重绘及 `cancelPendingCompletions`。
3. 扩充 `packages/core/__tests__/session/interactiveService.test.mjs`、`packages/desktop/__tests__/unit/slash-command-runner.test.mjs`、`slash-visibility.test.mjs`、`completion-domain.test.mjs`、`dropdown-keybind-controller.test.mjs`、`inputDockController.test.mjs`、`turnExecutionService.core.test.mjs`：普通 JSON-RPC 错误对象触发 `command.dispatch`、`prefill` 回调与桌面回退、`isDesktopVisible(..., { sessionKind: 'group' })`、离线降级按 `sessionKind` 过滤、群聊 `/`（含混合 `@成员`）拦截、`#dock-approval-dropdown` `Escape`/外部点击与 `aria-expanded` 重置。
4. 既有 `packages/ui/__tests__/interactive-cards-behavior.test.mjs` 已覆盖 `rpc_confirm` 2/3 按钮变体、`extractEditPreview` 与 `createPromptSubmitGate` 连击防重入。
