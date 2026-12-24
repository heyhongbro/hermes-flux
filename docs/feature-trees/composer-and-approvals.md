# 功能树：桌面端与移动端提示词输入框 & 审批弹框（穷尽叶子清单 · 双审修订版）

> 关联测试设计：[`docs/testing/composer-and-approval-e2e-spec.md`](../testing/composer-and-approval-e2e-spec.md)。
> 审阅状态：已通过阶段 3 双独立只读子 Agent 审查（测试设计）与阶段 6 双独立只读子 Agent 审查（代码质量 & 需求对齐），所有 P0/P1 缺陷已闭环修复。
> 覆盖状态口径：表内「桌面端状态」「移动端状态」已更新为实装并经 L2/L3 与 CI Action 固化的当前状态（`✅ 已测`）。

---

## 零、改动点与关联影响面枚举（阶段 1）

1. **提示词输入框域（Desktop `InputDock` + Mobile `MobileMorphingComposer`）**
   - 直接能力：斜杠命令（`/`，覆盖真实 Gateway 菜单内**每一个**可见可执行斜杠命令）、斜杠技能（`/<skill>`）、`@` 文件引用（`@<path>`）；
   - 传递影响面：
     - `packages/desktop/src/renderer/completion/inputCompletion.ts`（`commands.catalog`、`complete.slash`、`complete.path`、多网关缓存隔离、断线降级按 `sessionKind` 过滤、序列号乱序守卫、双端 `inputText()`）；
     - `packages/desktop/src/renderer/events/slashCommandRunner.ts`（`exec`/`send`/`skill`/`prefill`/`alias` 五类分派、移动端 `prefillComposer` 回调与桌面端 `prefill` 发送按钮同步、`/compress --dry-run`/`--preview` 刷新分支）；
     - `packages/desktop/src/renderer/slashVisibility.ts`（普通/Bot/群聊三层黑名单、`'group'` 简写一致化、`canon` 动态别名归一与折叠、与真实 Docker Hermes Gateway 目录对齐）；
     - `packages/desktop/src/renderer/services/turnExecutionService.ts`（群聊提交 `/` 命令被拦截提示 `dock.cmdNotSupportedInGroup`，严禁泄露进 `groups.send`）；
     - `packages/desktop/src/renderer/events/inputDockController.ts` & `dropdownKeybindController.ts`（桌面 `#dock-approval-dropdown` `Escape` 收起与点击外部重置 `aria-expanded="false"`）；
     - `packages/ui/src/components-react/mobile/{MobileMorphingComposer,MobileConversationScreen,MobileWorkspaceShell,MobileNewChatSheet,types}.tsx` + `packages/desktop/src/renderer/mobile/mobileShellCoordinator.ts` + `packages/ui/src/styles/mobile-shell.css`（补齐移动端 `/` 斜杠命令、`/` 技能、`@` 文件/智能体补全浮层、芯片徽章增删与 `prefill` 联动）。
2. **审批策略与审批弹框域（Desktop + Mobile）**
   - 直接能力：真实 Docker Hermes Gateway 触发的危险命令审批弹框（拒绝与批准闭环 + YOLO `off` 对照）、全部 `ApprovalCard` 变体（`approval` / `group_action` / `rpc_confirm`）、审批策略三态切换（`manual` / `smart` / `off`）、多审批队列、折叠/展开、IME 保护、`hermes-mobile-back`、`BackgroundPromptTopPill` 与移动端 `mobile-home-waiting-banner`；
   - 传递影响面：
     - `e2e/l3/harness/mock-openai-server.mjs`（精准 OpenAI SSE & 非流式 `tool_calls` 协议、仅在 `tools` 含 `terminal` 且最后一条 `user` 后无 `tool` 时触发、每轮唯一 nonce 防假绿、暴露未截断 `lastFullPrompt`）；
     - `e2e/l3/harness/prepare-real-gateway-config.mjs`（预置真实 git 仓库工作区 `/opt/data/workspace/` 含 `README-e2e.md` / `src/alpha-notes.txt` / 已跟踪差异，及真实技能 `/opt/data/skills/e2e-echo-skill/SKILL.md`）；
     - `e2e/l3/playwright.config.mjs`、`.github/workflows/e2e-common.yml`、`scripts/gates/detect-ci-scope.mjs`（明确拆分 Desktop/Mobile 套件路由、提升 `FLUX_L3_MIN_PASSED` 与 `FLUX_L3_MAX_SKIPPED=0`、补齐 `REAL_GATEWAY_PATTERNS`）。

---

## 一、功能树 A：提示词输入框（Desktop + Mobile）

### A.1 斜杠命令（Slash Commands `/`）

| 节点编号 | 层级路径（入口 -> 交互 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-CMP-SL-01` | 键入 `/`（仅行首或空白后；词中如 `a/b` 或 URL 不触发）-> 触发 `complete.slash` -> 关闭 `@` 浮层并弹出斜杠补全浮层（标题 `/`、计数、本地化描述、不泄漏 `desktop` 标记） | P0 | ✅ 已测 | ✅ 已测 | 真实 Hermes Gateway `complete.slash` + `commands.catalog` |
| `FT-CMP-SL-02` | 前缀实时过滤（`/comp`、`/bt`、`/di`）-> `slashSeq` 序列号守卫丢弃迟到旧响应 -> 切网关丢弃旧网关响应 -> 过滤后为空（`resolved !== null`）不回退快照 | P1 | ✅ 已测 | ✅ 已测 | 真实 Gateway / 乱序注入 |
| `FT-CMP-SL-03` | 浮层导航与关闭：Desktop `ArrowDown`/`ArrowUp` 循环绕回、`Enter`/`Tab` 选中默认第 0 项或 `.is-active`、`Shift+Enter` 不选不发、`Escape`/点外部关闭、IME 组合态屏蔽；Mobile 轻触选中、输入空格/点外部/关闭按钮收起、硬件 `Ctrl/Cmd+Enter` IME 保护 | P1 | ✅ 已测 | ✅ 已测 | 真实渲染 DOM |
| `FT-CMP-SL-04` | 选中命令生成单例前置命令徽章（`composer-badge-command`，选第二条命令替换前者并始终置顶于技能/文件之前），光标中段替换保留前后文本、清空占位符、保持聚焦，支持追加参数文本；点击输入空白区自动聚焦 | P0 | ✅ 已测 | ✅ 已测 | 真实渲染 DOM |
| `FT-CMP-SL-05` | 徽章删除：点 `×` 移除；光标在 `selectionStart===0 && selectionEnd===0` 按 `Backspace` 移除末枚徽章；同步刷新发送按钮与流式态 `#dock-queue-btn` 可用/显隐；流式态提交走入队 | P1 | ✅ 已测 | ✅ 已测 | 真实渲染 DOM |
| `FT-CMP-SL-06` | `complete.slash` 失败/离线时降级使用 `commands.catalog` 快照，且严格按当前 `sessionKind` 过滤（不泄漏 TUI、Bot 禁令或群聊禁令/技能） | P1 | ✅ 已测 | ✅ 已测 | 降级路径 |
| `FT-CMP-SL-07` | 三层会话可见性与提交拦截：普通会话手输 Tier-1 黑名单提示 `dock.cmdExcludedOnDesktop`；Bot 终身主工位禁 `handoff`/`archive`/`delete` 提示 `dock.cmdNotSupportedInBot`；群聊隐藏全部单会话命令与技能且手输 `/` 提示 `dock.cmdNotSupportedInGroup`（严禁发给 `groups.send` 或 `slash.exec`）；无活跃会话提示 `chat.forkNoLive` | P0 | ✅ 已测 | ✅ 已测 | 真实 Gateway / 会话三态 |
| `FT-CMP-SL-08` | 别名安全归一与折叠：内置 `/compact`（含带参）强制归一 `/compress`，并按网关 `canon` 表（含 `"s "` 等尾随空格项）折叠浮层别名与动态归一分派 | P0 | ✅ 已测 | ✅ 已测 | 真实 Gateway `slash.exec` |
| `FT-CMP-SL-09` | 全部 5 类分派响应：`exec`（先显常驻 `dock.cmdExecuting` -> 结果或 `res.warning`/`(no output)` 兜底通知条，桌面可点 `#dock-notice-close` 关闭）、`send`（清通知并 `sendMessage`）、`skill`（见 A.2）、`prefill`（回填桌面 `#dock-prompt-input` 并解锁发送按钮 / 移动 `#mobile-stage-prompt-input` 并展开输入舱）、`alias`（递归分派 `res.target`） | P0 | ✅ 已测 | ✅ 已测 | 真实 Gateway `slash.exec` |
| `FT-CMP-SL-10` | **真实 Docker Hermes Gateway 全量可见斜杠命令逐一真实执行验收**：从真实 Gateway 补全列表动态提取全部可见非技能命令（校验数量下限与核心命令存在、零黑名单混入），结合真实前置条件（热身回合 + git 差异工作区 + `/goal` 先于 `/subgoal` + 只读 `/loop status` + 等待流式收敛）逐一经真实输入框执行并断言无错误、结果符合协议 | P0 | ✅ 已测 | ✅ 已测 | **强制真实 Docker Hermes Gateway** |
| `FT-CMP-SL-11` | `/compress` 专属语义：`dock.compressExecuting`、120s 超时、`(no output)` -> `dock.compressCompleted`；仅非 `--preview` 且非 `--dry-run` 时触发 `reloadSessionMessages` | P1 | ✅ 已测 | ✅ 已测 | 真实 Docker Hermes Gateway |
| `FT-CMP-SL-12` | 斜杠命令 RPC 报错在通知条明确呈现 `dock.cmdFailed`（绝不误报「网关未连接」） | P1 | ✅ 已测 | ✅ 已测 | RPC 错误注入 |

### A.2 斜杠使用的技能（Slash Skills `/<skill>`）

| 节点编号 | 层级路径（入口 -> 交互 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-CMP-SK-01` | 键入 `/` 或 `/<前缀>` -> 补全浮层展示真实技能（`data-is-skill="true"`、星形图标、本地化 `slash.skillKind`），非群聊自动去重合并 `commands.catalog.skills`，断线降级仍可用 | P0 | ✅ 已测 | ✅ 已测 | **真实 Docker Hermes Gateway**（预置 `e2e-echo-skill/SKILL.md`） |
| `FT-CMP-SK-02` | 选中技能生成可多枚共存的技能徽章（`composer-badge-pill--skill`，可与 `@file` 并存），支持追加参数与 `×` / `Backspace` 移除 | P0 | ✅ 已测 | ✅ 已测 | 真实渲染 DOM |
| `FT-CMP-SK-03` | 提交技能（徽章+参数、手输 `/<skill> <arg>`、无参 `/<skill>` `arg: null`）-> `slash.exec` 自动转接 `command.dispatch` -> `type: 'skill'` 清空执行提示并 `sendMessage` -> 经真实 Gateway & Mock OpenAI 完成流式对话（验证 `SKILL.md` 唯一标记与参数均真实送达 LLM）；`command.dispatch` 报错呈现 `dock.cmdFailed` | P0 | ✅ 已测 | ✅ 已测 | **强制真实 Docker Hermes Gateway + Mock OpenAI** |
| `FT-CMP-SK-04` | 会话模式隔离：`group_room` 彻底隐藏所有技能；`bot_forever_chat` 允许技能补全与执行 | P1 | ✅ 已测 | ✅ 已测 | 真实渲染 DOM |

### A.3 `@` 文件引用（`@` File Mentions）

| 节点编号 | 层级路径（入口 -> 交互 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-CMP-AT-01` | 键入 `@`（行首或空白后；词中如 `foo@bar.com` 不触发）-> 关闭 `/` 浮层、请求 `complete.path(word, cwd, session_id)`（含 `pathSeq` 乱序守卫）-> 弹出 `composer-mention-popper`，DOM 顺序严格 Agent 在上、文件在下（文件带 `.composer-popper__desc--mono`，Agent 带首字头像） | P0 | ✅ 已测 | ✅ 已测 | **真实 Docker Hermes Gateway `complete.path`** |
| `FT-CMP-AT-02` | 路径特征前缀（`/`、`\`、`~` 或 `.` 开头如 `@src/`、`@./`）-> `isPath=true` 自动屏蔽 Agent 候选，仅展示真实工作区文件 | P1 | ✅ 已测 | ✅ 已测 | **真实 Docker Hermes Gateway `complete.path`** |
| `FT-CMP-AT-03` | 文件关键词检索（如 `@README`、网关模糊命中结果不被前端二次过滤）、键盘导航（Desktop `ArrowDown`/`ArrowUp`/`Tab`/`Enter`/`Escape`、点外部关闭）与触控选择/空格关闭（Mobile），光标中段替换保留前后文本 | P1 | ✅ 已测 | ✅ 已测 | 真实 Gateway `complete.path` |
| `FT-CMP-AT-04` | 选中文件生成文件徽章（`composer-badge-pill--file`，展示 basename、`.md` 专属图标 vs 通用文件图标、嵌套路径 `b.path !== b.name` 展示完整路径 `title`），支持多文件共存及 `×` / `Backspace` 移除；选中文件**绝不**写入 `pickedMention`（防误路由到 `prompt.btw`）；群聊 `@all`/成员与 Bot 主工位排除自身保持隔离 | P0 | ✅ 已测 | ✅ 已测 | 真实渲染 DOM |
| `FT-CMP-AT-05` | 提交带 `@file` 徽章或手输 `@path` 的提示词 -> 拼装 `@<path> <prompt>` -> 经真实 Gateway 发送至 Mock OpenAI -> 断言 `/stats` 未截断 `lastFullPrompt` 包含全部引用文件路径且流式回复呈现 | P0 | ✅ 已测 | ✅ 已测 | **强制真实 Docker Hermes Gateway + Mock OpenAI** |
| `FT-CMP-AT-06` | `complete.path` 失败或断线时降级到本地 `openFiles`（通过真实文件树打开文件填充）并启用分段模糊匹配 `fuzzyPathMatch` | P1 | ✅ 已测 | ✅ 已测 | 降级路径 |
| `FT-CMP-AT-07` | 移动端 `MobileConversationScreen` 与 `MobileNewChatSheet`（支持按选中项目 `cwd` 或保持清晰无溢出）在 `390×844` 下零水平溢出，且补全浮层 `boundingBox` 完整位于 `[0..390]` 视口内不被 `.m-shell__track` / `.m-newchat__track` 裁切 | P0 | N/A | ✅ 已测 | Mobile `390×844` 实测 |

---

## 二、功能树 B：审批策略与审批弹框（Desktop + Mobile）

### B.1 审批策略选择器（Approval Mode Selector）

| 节点编号 | 层级路径（入口 -> 交互 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-APR-MD-01` | Desktop：点击 `#dock-approval-toggle-btn` 切换开关（二击关闭）-> `#dock-approval-dropdown` 展示 `manual`/`smart`/`off`（`role="menuitemradio"`, `aria-checked`）-> 选中发起 `config.set(approval_mode)` 并更新按钮图标与 tooltip；点击外部或按 `Escape` 收起并重置 `aria-expanded="false"` | P0 | ✅ 已测 | N/A | **真实 Docker Hermes Gateway `config.set`** |
| `FT-APR-MD-02` | Mobile：展开输入舱点击 `mobile-composer-approval-pill`（`keepToolbarAlive` 防坍塌）-> 弹出 `mobile-approval-picker-sheet`（锁定横滑 `data-sheet-open="true"`）-> 展示三态 `data-approval-mode`/`data-active`/勾选图标 -> 选择发起 `config.set` 并关闭；点关闭/遮罩或 `hermes-mobile-back` 取消不改策略；群聊隐藏按钮；零水平溢出 | P0 | N/A | ✅ 已测 | **真实 Docker Hermes Gateway `config.set`** |
| `FT-APR-MD-03` | 切换失败（`config.set` RPC 拒收或无活跃 live session）自动回滚 `approvalMode` 并在通知条曝光错误 | P1 | ✅ 已测 | ✅ 已测 | RPC 错误注入 |

### B.2 危险命令审批弹框（`ApprovalCard` · `kind: 'approval'`）

| 节点编号 | 层级路径（入口 -> 交互 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-APR-CD-01` | **真实 Docker Hermes Gateway 危险命令拦截 -> 拒绝（Deny）闭环**：切 `manual` -> 发送带唯一 nonce 的 `[TRIGGER_APPROVAL_DENY:<nonce>]` -> 真实 Gateway 暂停 `terminal` 并推送原生 `approval` -> `ApprovalCard` 呈现命令预览、工具徽章、描述与决策按钮 -> 点击 `interactive-approval-deny` -> 卡片消失，真实 Gateway 将拒绝反馈给 LLM -> 输出 `REAL_GW_APPROVAL_RESULT: DENIED_<nonce>`（**Desktop + Mobile**） | P0 | ✅ 已测 | ✅ 已测 | **强制真实 Docker Hermes Gateway + Mock OpenAI** |
| `FT-APR-CD-02` | **真实 Docker Hermes Gateway 危险命令拦截 -> 批准本次（Once）闭环**：发送 `[TRIGGER_APPROVAL_ONCE:<nonce>]` -> 弹出真实 `ApprovalCard` -> 点击 `interactive-approval-once` -> 真实容器执行 `echo APPROVAL_RAN_<nonce>` 并回传 stdout 给 LLM -> 输出 `REAL_GW_APPROVAL_RESULT: EXECUTED_<nonce>`（**Desktop + Mobile**） | P0 | ✅ 已测 | ✅ 已测 | **强制真实 Docker Hermes Gateway + Mock OpenAI** |
| `FT-APR-DOCK-01` | A 版停靠卡展示操作内容、命令复制与文件差异，保留网关原始说明、拦截提示、错误重试及折叠队列。敏感凭据仅在专用输入框填写，收起时清空敏感字段并恢复遮罩。 | P0 | ✅ 已测 | ✅ 已测 | L2 + L3 + Flux Gallery |
| `FT-APR-DOCK-02` | 多题通过下一题、上一题和进度入口切换，未锁定草稿可修改，已锁定答案只读。单选圆形、多选方形，勾选「其他」必须填写内容，锁定请求失败停留原题并允许重试，支持跳过和最终提交。 | P0 | ✅ 已测 | ✅ 已测 | L2 + Flux Gallery |
| `FT-APR-CD-03` | **审批 5 种决策全覆盖**：`once`、`session`、`workspace_session`、`always`、`deny` 仅显示网关提供的决策。桌面菜单、移动端底部抽屉选择授权范围，选择不提交，默认仅本次，永久允许需二次确认，拒绝单独操作，精确断言网关收到 `{ choice }` 载荷；提交期间按钮禁用 + `createPromptSubmitGate` 防连击重复提交（**Desktop + Mobile**） | P0 | ✅ 已测 | ✅ 已测 | L3 Desktop + Mobile |
| `FT-APR-CD-04` | **审批策略 `off`（YOLO）行为对照**：切 `off` 后发送唯一 nonce `[TRIGGER_APPROVAL_OFF:<nonce>]` -> 全程通过监听器确认审批卡**从未出现**，真实容器直接执行并输出 `REAL_GW_APPROVAL_RESULT: EXECUTED_<nonce>`（**Desktop + Mobile**） | P0 | ✅ 已测 | ✅ 已测 | **强制真实 Docker Hermes Gateway + Mock OpenAI** |
| `FT-APR-CD-05` | **`smartDenied` 警告横幅、`edit` DiffBody 与紧凑标题规则**：`smartDenied=true` 显示 `flux-interact__notice-banner`；`edit` 切换为编辑审批标题并支持 `diff`/`patch`/`old_string+new_string` 渲染文件路径与增删行；工具名展示在头部，原始描述在主体完整保留（**Desktop + Mobile**） | P1 | ✅ 已测 | ✅ 已测 | L3 Desktop + Mobile + L2 |

### B.3 群聊审批与确认变体（`group_action` & `rpc_confirm`）

| 节点编号 | 层级路径（入口 -> 交互 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-APR-VAR-01` | `group_action`（`actionKind='approval'`）：经 `groups.state` 下发 `pending_actions` -> 展示成员、任务、工具徽章、命令预览与 `interactive-group-approve-once` / `deny` -> 点击发出精确 `groups.approve` 参数并收敛卡片。支持多范围时复用授权选择和永久允许二次确认，禁止将未知选项映射为同意（**Desktop + Mobile**） | P0 | ✅ 已测 | ✅ 已测 | L3 Desktop + Mobile |
| `FT-APR-VAR-02` | `group_action`（失败任务）：展示错误详情、`interactive-group-retry` 发出 `groups.retry`，以及**两步内联丢弃确认**（`interactive-group-discard-arm` -> 点取消还原 -> 再 `arm` -> `interactive-group-discard-confirm` 发出 `groups.discard`），收起或任务换轮后撤销确认（**Desktop + Mobile**） | P1 | ✅ 已测 | ✅ 已测 | L3 Desktop + Mobile |
| `FT-APR-VAR-03` | `rpc_confirm`（真实高成本模型切换触发 `config.set` 返回 `confirm_required: true`）：展示确认说明与 `interactive-confirm-cancel`（回滚模型不发二次 RPC）/ `interactive-confirm-accept`（带 `confirm_expensive_model: true` 提交）；`secondaryConfirmLabel` 存在与缺省双形态（L2）及断连自动取消（**Desktop + Mobile**） | P1 | ✅ 已测 | ✅ 已测 | L3 Desktop + Mobile + L2 |

### B.4 审批弹框生命周期、多队列与跨会话提醒（Desktop + Mobile）

| 节点编号 | 层级路径（入口 -> 交互 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-APR-LC-01` | **折叠与展开 + IME 守卫 + 返回键**：点 `interactive-card-collapse` 或非 IME 态 `Escape` 折叠为 `data-collapsed="true"`（保留 `1/N` 徽章、隐藏草稿与主/次展开按钮），IME 组合态 `Escape` 不折叠；点 `interactive-card-expand` 或次展开按钮恢复；Mobile `hermes-mobile-back` 优先折叠展开的卡片（**Desktop + Mobile**） | P1 | ✅ 已测 | ✅ 已测 | L3 Desktop + Mobile |
| `FT-APR-LC-02` | **多审批排队与完整消费**：同会话连续收到 2 条审批 -> 头部 `1 / 2` 计数、首项 `prev` 禁用、末项 `next` 禁用 -> 切看第 2 条 -> 切回审批第 1 条 -> 自动推进展示第 2 条 -> 审批第 2 条后卡片彻底清空（**Desktop + Mobile**） | P0 | ✅ 已测 | ✅ 已测 | L3 Desktop + Mobile |
| `FT-APR-LC-03` | **跨会话后台提醒（`BackgroundPromptTopPill` & `mobile-home-waiting-banner`）**：非活跃会话收到审批 -> Desktop 顶部或 Mobile Stage 顶部显示 `interactive-background-top-pill`（Mobile Home 屏显示 `mobile-home-waiting-banner`）-> 点击切回目标会话/舞台并自动展开 `ApprovalCard` -> 审批完成后胶囊与卡片同时消失（**Desktop + Mobile**） | P0 | ✅ 已测 | ✅ 已测 | L3 Desktop + Mobile |
| `FT-APR-LC-04` | **服务端主动撤回双通道（`approval.cancelled` 与 `request.cancel`）**：卡片展示期间分别收到 `approval.cancelled` 事件与 `request.cancel` 事件 -> 卡片立即销毁且不发出脏回复（**Desktop + Mobile**） | P0 | ✅ 已测 | ✅ 已测 | L3 Desktop + Mobile |
| `FT-APR-LC-05` | **WS 切代回落 RPC + 传输错误回滚可重试 + 终态协议错误收敛**：`dropAllSockets()` 触发断线重连后点击经 `approval.respond` RPC 路由 -> 首次注入可重试 `-32000` 错误 -> 卡片保持挂载、展示 `interactive-card-error` 并解锁按钮 -> 二次点击成功收敛；不可重试终态协议错误立即收敛并通知（L2）（**Desktop + Mobile**） | P0 | ✅ 已测 | ✅ 已测 | L3 Desktop + Mobile + L2 |
| `FT-APR-LC-06` | **移动端触摸防误滑与几何视口不变量**：`390×844` 视口下展开/折叠/diff/5 按钮全态均满足 `scrollWidth <= clientWidth`、每个决策按钮 `boundingBox` 完全落于 `[0..390] × [0..844]` 内不被裁切、容器携带 `m-no-swipe` 与 `data-gesture-ignore="pan-x"`，且受保护交互岛 `[data-flux-island="true"]` 防偷焦 | P0 | N/A | ✅ 已测 | Mobile `390×844` 实测 |
