# 功能树：客户端插件版本提醒、一键更新与原生网关重启（v2 · 原生协议与设计系统复用版）

> 关联测试设计：[`docs/testing/plugin-update-spec.md`](../testing/plugin-update-spec.md)。
> 关联视觉规范：[`docs/design-system/README.md`](../design-system/README.md) & `flux-cloud-platform/design.md`。

---

## 零、改动点与关联影响面枚举（阶段 1）

1. **客户端直连 / 中继统一的原生网关插件更新域模型（`@hermes-flux/core`）**
   - 直接能力：
     - 纯函数模型 [`pluginUpdate.ts`](file:///home/antigravity/heyhongbro/hermes-flux/packages/core/src/gateway/pluginUpdate.ts)：完全解耦于 Cloud 登录态与 `hasRelay`，仅以 `gatewayId` 为键，直接基于 Hermes Gateway 原生 RPC（`plugins.manage` `list`/`check`/`update` 与降级 `plugins.list`）及只读 `latest.json`（仅用于 `manual` / `legacy` 兜底提示）推导各网关 `hermes-flux-relay` 安装与升级状态；
     - 精确区分安装来源（`provenanceClass`: `'git' | 'catalog' | 'manual' | 'self_cloned' | 'pinned' | 'legacy' | 'unknown'`）：区分 SemVer (`vX.Y.Z`) 与 40 位 Git 提交 SHA（短 SHA 如 `a1b2c3d`，**严禁**对 SHA 拼接 `v` 前缀）；
     - 给出精准的分类 CLI 迁移与手动命令（`git`/`catalog`: `hermes plugins update hermes-flux-relay && hermes gateway restart`；`manual`: 一次性迁移 `hermes plugins install https://github.com/heyhongbro/hermes-flux-relay-plugin --force && hermes gateway restart`；`self_cloned`: 区分 `linked to` 保留网关 `reason` 或 `hermes plugins adopt hermes-flux-relay && ...`；`pinned` / `min_hermes` / `needs_fixing`）；
     - `HermesGatewayClient.LONG_RUNNING_METHOD_TIMEOUT_MS['plugins.manage'] = 120_000`（对齐 GitHub pull + pip + 安全扫描最长耗时）；
     - 新增 `noRetry?: boolean` 到 `GatewayRestProxyRequest` 与 `IPlatformBridge['httpProxy']` 并在 `GatewayConnectionPool.restProxy` 透传，避免非幂等 `POST /api/gateway/restart` 在中继断线时重复重放。

2. **非幂等代理禁重放与原生编排服务（`packages/desktop` & `packages/mobile`）**
   - 直接能力：
     - 桌面主进程 [`ipc.ts`](file:///home/antigravity/heyhongbro/hermes-flux/packages/desktop/src/main/ipc.ts) 与移动端桥 [`capacitor-bridge.ts`](file:///home/antigravity/heyhongbro/hermes-flux/packages/mobile/src/capacitor-bridge.ts) 的 `httpProxy`：非幂等方法（`POST`/`PUT`/`PATCH`/`DELETE`）及显式 `noRetry: true` 请求在 Relay 传输错误（`4011`/`4012`/disconnect）时**禁止自动重放**（保留 `GET`/`HEAD`/`OPTIONS` 重试）；移动端同时补齐非 2xx JSON `detail`/`error` 提取与桌面一致；
     - 网关级编排服务 [`gatewayPluginUpdateService.ts`](file:///home/antigravity/heyhongbro/hermes-flux/packages/desktop/src/renderer/services/gatewayPluginUpdateService.ts)：支持全部已连接网关（Direct + Relay + Hybrid）：
       1. 连接就绪与打开网关设置页时执行 `plugins.manage { action: 'list' }`（`-32601` 降级 `plugins.list` -> `legacy`）；仅在检测到 `hermes-flux-relay` 已安装且超出 30 分钟 TTL 时加单飞锁执行 `plugins.manage { action: 'check' }`（未安装插件的直连网关绝不盲调 `check`）；
       2. 一键更新执行 `plugins.manage { action: 'update', name: 'hermes-flux-relay' }`，原生处理 `consent_required`（展示 `delta_lines` 确认弹窗 -> 重试 `accept_capabilities: true`）、`scan_blocked`（`caution` 弹窗确认 `force: true`；`dangerous` 硬拦截）；
       3. Relay 更新中若 `reload-plugins` 触发 Sidecar 替换导致在途 WS 断开，进入 `reconnecting` 等待池重连重认证（最多 120s），恢复后二次查 `list` 核验版本与 `/api/status`；
       4. 当版本实际变化（`unchanged !== true`）且（`restart_required === true` 或 `/api/status` 中 `gateway_platforms.flux_relay.state !== 'connected'`）时，按需调用原生 `POST /api/gateway/restart`（不带 `?profile=`，`noRetry: true`）；Direct 模式并发轮询 `GET /api/actions/gateway-restart/status` + `/api/status` + `plugins.manage list`（不要求直连 WS 断开），遇 `401`/`403`/systemd linger 拒收时优雅进入 `restart_manual_required` 部分成功态；
       5. 全量定时器随网关移除/禁用/销毁干净释放，首次发现新版按 `(gatewayId, targetRef)` 会话去重弹出提醒 Toast。
     - 全局 `showToast` 与 `.flux-floating-toast`（[`index.ts`](file:///home/antigravity/heyhongbro/hermes-flux/packages/desktop/src/renderer/index.ts) + [`styles.css`](file:///home/antigravity/heyhongbro/hermes-flux/packages/desktop/src/renderer/styles.css)）：迁移至 L3 `--popover` + `var(--radius-window, 12px)`（告别 `9999px` 多行大药丸）、`width: max-content; max-width: min(calc(100vw - 32px), 360px)`、`align-items: flex-start`、移动端安全底距与语义图标（仅成功态显示 `✓`）。

3. **严格设计系统复用与多端 UI 入口（`packages/ui`）**
   - 直接能力：
     - **严禁**新建重复大卡组件 `GatewayPluginUpdateCard.tsx`；在 [`GatewayManageSubpage.tsx`](file:///home/antigravity/heyhongbro/hermes-flux/packages/ui/src/components-react/settings/GatewayManageSubpage.tsx) 内部直接复用现有共享组件：`SettingSection`、`SettingsSectionHeading`、`SettingRow`（移动端分组卡内包 `px-4`）、`InlineStrip`、`ModalShell`、`Button size="xs"`（在 `.m-settings-embedded-panel` 内**不传** `density="mobile"`）、`Badge`（零颜色类覆写）；
     - 升级 [`mobile-shell.css`](file:///home/antigravity/heyhongbro/hermes-flux/packages/ui/src/styles/mobile-shell.css) 嵌入设置面板紧凑按钮：`32px` 视觉高度配合 `::after { content: ''; position: absolute; inset: -6px; }` 达成真实 `44px` 触控热区，相邻紧凑按钮保持 `gap-3`（12px）防热区碰撞；
     - 在 [`GatewaySettingsPanel.tsx`](file:///home/antigravity/heyhongbro/hermes-flux/packages/ui/src/components-react/settings/GatewaySettingsPanel.tsx)、[`SettingsModal.tsx`](file:///home/antigravity/heyhongbro/hermes-flux/packages/ui/src/components-react/settings/SettingsModal.tsx)、[`RailBrandFooter.tsx`](file:///home/antigravity/heyhongbro/hermes-flux/packages/ui/src/components-react/RailBrandFooter.tsx)、[`Titlebar.tsx`](file:///home/antigravity/heyhongbro/hermes-flux/packages/ui/src/components-react/Titlebar.tsx)、[`GatewayHealthPopover.tsx`](file:///home/antigravity/heyhongbro/hermes-flux/packages/ui/src/components-react/GatewayHealthPopover.tsx)、[`MobileHomeScreen.tsx`](file:///home/antigravity/heyhongbro/hermes-flux/packages/ui/src/components-react/mobile/MobileHomeScreen.tsx) 与 [`MobileSettingsPage.tsx`](file:///home/antigravity/heyhongbro/hermes-flux/packages/ui/src/components-react/mobile/MobileSettingsPage.tsx) 统一挂载插件更新提醒，且彻底解除 `hasRelay` / `cloudSignedIn` 限制；
     - 更新 [`CloudBindGatewaySection.tsx`](file:///home/antigravity/heyhongbro/hermes-flux/packages/ui/src/components-react/settings/CloudBindGatewaySection.tsx) 的 Agent 提示及 [`i18n/messages/{settings,mobile}.ts`](file:///home/antigravity/heyhongbro/hermes-flux/packages/ui/src/i18n/messages/settings.ts) 中英文全量对齐。

---

## 一、功能树 A：发现、版本检查与多拓扑状态派生

| 节点编号 | 层级路径（入口 -> 交互 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-PU-DISC-01` | 统一发现（Direct + Relay + Hybrid）：网关就绪或打开设置时调用 `plugins.manage { action: 'list' }`（`-32601` 降级 `plugins.list` 标为 `legacy`），不检查 `cloudSignedIn` 与 `hasRelay`；仅在存在 `hermes-flux-relay` 行时触发 `check` | P0 | ✅ 已测 | ✅ 已测 | Live Docker `hermes-agent:stable` + L2 |
| `FT-PU-DISC-02` | 无插件直连网关静默守卫：若 `list` 结果不含 `hermes-flux-relay`，记 `installed: false`，**零次**调用 `plugins.manage { action: 'check' }`，详情页不展示插件升级分节 | P0 | ✅ 已测 | ✅ 已测 | L2 服务单测 |
| `FT-PU-DISC-03` | TTL 30 分钟 + 单飞去重 + 资源清理：同 `gatewayId` 并发 `checkGateway` 复用同一 Promise；30 分钟内非强制检查命中缓存；移除/禁用/销毁时取消全部定时器 | P1 | ✅ 已测 | ✅ 已测 | L2 服务单测 |
| `FT-PU-DISC-04` | Git SHA vs SemVer 格式化：`catalog` 版本（如 `0.1.9`）显示 `v0.1.9`；Git 安装 40 位 SHA（`a1b2c3d4...`）显示 7 位短 SHA `a1b2c3d`，**严禁**出现 `va1b2c3d...` | P0 | ✅ 已测 | ✅ 已测 | L2 域模型单测 |
| `FT-PU-DISC-05` | 全 provenance 来源分支：`git`/`catalog` 展示一键更新；`manual` 展示迁移条 `hermes plugins install https://github.com/heyhongbro/hermes-flux-relay-plugin --force && hermes gateway restart`（配合只读 `latest.json` 提示新版）；`self_cloned` 若 `reason` 含 `linked to` 显示网关原话，否则引导 `hermes plugins adopt hermes-flux-relay`；`pinned` / `needs_fixing` / `min_hermes` / `legacy` 分别展示对应提示与命令行 | P0 | ✅ 已测 | ✅ 已测 | L2 + L3 UI 单测 |
| `FT-PU-DISC-06` | 会话去重发现 Toast：同一 `(gatewayId, targetRef)` 新版首次检出时弹出 `.flux-floating-toast` 提醒一次，刷新/重查不重复轰炸 | P1 | ✅ 已测 | ✅ 已测 | L2 + Playwright L3 |
| `FT-PU-DISC-07` | 云端中继准入锁定与一键安装单一真值源：双端网关设置（`GatewayRouteSection` / `GatewayManageSubpage` / `GatewayPluginSection` / `GatewayMobileViews` / `MobileRoutePickerSheet`）统一委托 `@hermes-flux/core` 的 `evaluateGatewayRelayAccess`；即使残留 `hasRelay: true`，只要插件确认未安装（`isPluginConfirmedNotInstalled`）即锁定云端中继并开放一键安装/登录引导，且当账号级中继接入已暂停（`relayEnabled === false`）时返回 `unavailableReason: 'relay_paused'` 锁定仅中继路由并引导开启/切换中继接入（`GatewayRelayAccessSubpage`），同时在 `checking`/`failed`/`undefined` 态保持 PR #67 防误弹守卫 | P0 | ✅ 已测 | ✅ 已测 | L2 + 形式化 `INV-RELAY-01/02` + `relayInstallAccess` 变异域 |

---

## 二、功能树 B：原生更新、安全扫描确认、断线重连与原生重启

| 节点编号 | 层级路径（入口 -> 交互 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-PU-EXEC-01` | 原生 `plugins.manage update`（`120s` 超时）：Direct 直发网关；Relay 经既有 E2EE 隧道直透网关 `/api/ws`，零 Control Plane 参与 | P0 | ✅ 已测 | ✅ 已测 | Live Docker `hermes-agent:stable` + Playwright L3 |
| `FT-PU-EXEC-02` | `consent_required` 权限扩散确认：收到 `consent_required: true` 弹出复用 `ModalShell`（`mobileSheet={mobileSheet}`），可滚动展示 `delta_lines` 权限增量；点击确认后携 `accept_capabilities: true` 重试，取消恢复 `available` | P0 | ✅ 已测 | ✅ 已测 | L2 + L3 Playwright |
| `FT-PU-EXEC-03` | `scan_blocked` 安全扫描分流：`scan_verdict === 'caution'` 弹出 `ModalShell` 展示 `scan_findings` 供用户确认携 `force: true` 继续；`scan_verdict === 'dangerous'` 硬拦截仅允许关闭，禁止传 `force` | P0 | ✅ 已测 | ✅ 已测 | L2 + L3 Playwright |
| `FT-PU-EXEC-04` | Relay 更新中 `reload-plugins` 断线接管：当 `plugins.manage update` 期间因 Sidecar 热重载触发 WS 关闭/`4011`/`4012`，进入 `reconnecting` 等待（至多 120s，等 `GatewayConnectionPool` 重连 + cookie 认证就绪），重连后查 `plugins.manage list` 与 `/api/status` 核验版本落地 | P0 | ✅ 已测 | ✅ 已测 | L2 + Sidecar `hermes-flux-relay-plugin` 防变砖测试 |
| `FT-PU-EXEC-05` | 条件化原生 `POST /api/gateway/restart` 与非幂等 `noRetry`：仅在 `unchanged !== true` 且（`restart_required === true` 或 `/api/status` 显示 `flux_relay.state !== 'connected'`）时调用 `POST /api/gateway/restart`（无 `?profile=`，`noRetry: true`）；桌面 `ipc.ts` 与移动 `capacitor-bridge.ts` 对 `POST` 与 `noRetry: true` 严禁自动重放 | P0 | ✅ 已测 | ✅ 已测 | Live Docker `POST /api/gateway/restart` + L2 Bridge 测试 |
| `FT-PU-EXEC-06` | 多拓扑重启收敛：`Direct` 模式同时轮询 `GET /api/actions/gateway-restart/status` + `/api/status` + `plugins.manage list`（**不等待 Direct WS 断开**），识别非零退出或 `linger is not enabled`；遇 `HTTP 401/403`（无密码回环网关）或系统服务拒绝时优雅降级 `restart_manual_required`（提示插件已落盘，复制 `hermes gateway restart`） | P0 | ✅ 已测 | ✅ 已测 | L2 + Live Docker 验证 |

---

## 三、功能树 C：多端提醒入口与严格设计系统规范（Desktop + Mobile）

| 节点编号 | 层级路径（入口 -> 交互 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-PU-UI-01` | 零重复大卡 + 共享组件复用：无 `GatewayPluginUpdateCard.tsx`；[`GatewayManageSubpage.tsx`](file:///home/antigravity/heyhongbro/hermes-flux/packages/ui/src/components-react/settings/GatewayManageSubpage.tsx) 复用 `SettingSection` + `SettingsSectionHeading` + `SettingRow`（Mobile 分组卡 `px-4`）+ `InlineStrip` + `ModalShell` + `Button size="xs"` + `Badge`（零原语配色类名覆写） | P0 | ✅ 已测 | ✅ 已测 | L2 + `primitives-consumption` 门禁 |
| `FT-PU-UI-02` | 紧凑按钮视觉尺寸 + 真实 44px 触控热区：`.m-settings-embedded-panel` 内更新/检查/复制按钮统一 `Button size="xs"`（**不传** `density="mobile"`），Desktop 高度 `28px`，Mobile 视觉高度 `32px` 且 `mobile-shell.css` 以 `::after { inset: -6px }` 实现 `44px × 44px` 触控热区，相邻紧凑按钮 `gap-3` 防碰撞 | P0 | ✅ 已测 | ✅ 已测 | Playwright L3 几何像素实测 + 真实截图 |
| `FT-PU-UI-03` | 全局 `.flux-floating-toast` 设计系统重构：替换内联药丸样式为 `.flux-floating-toast`（`var(--popover)`, `var(--border-strong)`, `var(--shadow-window)`, `border-radius: var(--radius-window, 12px)`, `width: max-content; max-width: min(calc(100vw - 32px), 360px)`, `padding: 8px 12px; gap: 8px; line-height: 18px; align-items: flex-start`, 安全底距），非成功态不硬编码 `✓` | P0 | ✅ 已测 | ✅ 已测 | Playwright L3 几何像素实测 + 真实截图 |
| `FT-PU-UI-04` | 多端全量提醒入口（Direct + Relay 通用）：`RailBrandFooter`（状态钮插件更新微标）+ `GatewayHealthPopover`（行内版本号/提示点击直达网关管理）+ `SettingsModal` 导航红点及搜索直达（放开直连网关）+ `GatewaySettingsPanel` 列表行 `Badge` 与 `size="xs"` 按钮 + `MobileHomeScreen` 齿轮点 + `MobileSettingsPage` 网关行微标（含直连网关计数） | P0 | ✅ 已测 | ✅ 已测 | L2 UI + Playwright L3 |
| `FT-PU-UI-05` | `hermes plugins install` 原生绑定指引与对称 i18n：`CloudBindGatewaySection.tsx` Agent 提示更新为 `hermes plugins install https://github.com/heyhongbro/hermes-flux-relay-plugin --enable` + `hermes relay up --auth-key-stdin`；`zh` / `en` 全量键值对对称且零孤立键 | P1 | ✅ 已测 | ✅ 已测 | `gates` i18n 检查 + UI 单测 |
