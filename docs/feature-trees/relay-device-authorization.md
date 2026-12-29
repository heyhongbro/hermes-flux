# 功能树：Relay `UNAUTHORIZED_CLIENT` 识别、吊销设备身份自动轮换与重授权闭环（穷尽叶子清单）

> 关联测试设计：[`docs/testing/relay-device-authorization-spec.md`](../testing/relay-device-authorization-spec.md)。
> 关联视觉规范：[`DESIGN.md`](../../DESIGN.md)。
> 仓库边界说明：本次代码修复限定在 `hermes-flux` 仓库内；`hermes-flux-relay-plugin` 与 `flux-cloud-platform` 侧的核查结论见第五节（只读基线审计，不在本分支跨仓改动）。

---

## 零、改动点与关联影响面枚举（阶段 1）

1. **Core 错误分类、WS 终止重连守卫、Tunnel/Socket 关闭原因透传与 Pool 槽位状态传播**
   - 直接改动：
     - `packages/core/src/rpc/connectionPhase.ts`：在 `RELAY_DEVICE_IDENTITY_ERROR_PATTERN` 中补入 `UNAUTHORIZED_CLIENT`，使 `isRelayDeviceIdentityError()` 识别 `CONNECT_FAILED: UNAUTHORIZED_CLIENT`，同时使 `classifyConnectionError()` 将其归类为不可自动重连的 `'auth'`；在 `RELAY_TRANSIENT_AUTH_PATTERN` 中补入 `DEVICE_SYNC_FAILED`，使上游按需同步设备列表失败时保持 `'transient'` 可重试（即使附带 `401`/`403` 状态码）。
     - `packages/core/src/rpc/client.ts`：`HermesGatewayClient` 的 `onclose` 守卫在 `terminalRelayClose` 判定中补充 `isRelayDeviceIdentityError(closeEvent?.reason, closeEvent?.code)`，阻断 `openRpcSocket` 延迟建连失败触发的无限 WS 重连自旋。
     - `packages/core/src/gateway/GatewayConnectionPool.ts`：`onSocketClosed` 捕获终态 Relay 关闭时：
       - 若命中 `4003 DEVICE_REVOKED` 或 `isRelayDeviceIdentityError(closeInfo.reason, closeInfo.code)`：清理冷启动定时器、置 `slot.authError = true`、`slot.phase = 'offline'`、`slot.reconnectAttempt = 0` 并保留 `slot.reason`（使 UI 立即显现 `auth_error` 与「重新授权本设备」按钮）；
       - 若命中 `4009` / `SESSION_DISPLACED`：清理冷启动定时器、置 `slot.phase = 'offline'`、`slot.reconnectAttempt = 0`、`slot.reason = closeInfo.reason || 'SESSION_DISPLACED'`，**保持 `slot.authError = false`**（单活挤下线引导重连而非弹出网关密码框）。
     - `packages/core/src/relay/tunnelManager.ts`：`fail()` 在 `AuthAck` / `ConnectAck` 拒绝路径主动调用 `ws.close(1000, 'AUTH_FAILED' | 'CONNECT_FAILED')` 防止底层 socket 泄漏；`openRpcSocket` 在 `this.connect()` `.catch` 中保留原始拒绝原因并传入 `socket.onerror({ message: reason })` 与 `emitClose(1006, reason)`，避免将 `CONNECT_FAILED: UNAUTHORIZED_CLIENT` 抹为空关闭原因。
   - 传递影响面：
     - `packages/desktop/src/main/ipc.ts`（`gateway:authenticate` 中 Relay 隧道连接失败分支，当 `classifyConnectionError(errMsg) === 'auth'` 时返回 `authError: true`，瞬态网络/超时保持 `authError` 未置位；可选测试注入 `RegisterIpcOptions.relayBridge` / `relayAccountService`）。
     - `packages/desktop/src/renderer/gateway/relayRpcSocket.ts`（`.catch` 保留拒因并传递 `{ code: 1006, reason }` 给 `sock.onclose`，修复 Mobile/Desktop 延迟 `openRpcSocket` 失败回传 `undefined` 丢失 `UNAUTHORIZED_CLIENT`）。
     - `packages/mobile/src/capacitor-bridge.ts`（`authenticateGateway` 中 `relayRuntime.ensureRelayConnected(baseUrl)` 失败分支，同样按 `classifyConnectionError(errMsg) === 'auth'` 透传 `authError: true`）。
     - `scripts/lib/relay-browser-bridge.mjs`（Browser Live `/__gw/ws` 桥接：在 `ev.kind === 'error'` 暂存错误消息且不抢先发空关帧，在 `ev.kind === 'close'` 按 RFC 6455 下发合法 wire close code 与 UTF-8 reason，确保 `UNAUTHORIZED_CLIENT` 与 `4003`/`4009` 完整送达浏览器 `WebSocket.onclose`）。
     - `scripts/start-browser-live.mjs`（`/__gw/auth` 外层 catch 当前使用 `classifyConnectionError(msg) === 'auth' || /40[13]|安全拦截|用户名|密码|认证失败|Cookie|ticket|请先填写网关地址/i.test(msg)` 判定 `authError: true`；注意既有的 `/40[13]/` 兜底正则在消息同时包含 `DEVICE_SYNC_FAILED` 与 `401`/`403` 时会绕过 `'transient'` 分类，后续可单独收口）。

2. **客户端设备身份生命周期与重授权共享核心逻辑（Desktop + Browser Live + Mobile）**
   - 直接改动：
     - `packages/core/src/relay/deviceIdentity.ts`（新建平台无关纯模块）与 `packages/core/src/relay/index.ts`（重导出）：
       - 汇总检查 `overview.devices` 与 `overview.instances[*].devices` 全量设备记录；
       - 若本地 `v2` 设备身份（匹配 `deviceId` 或 `clientPubKeyHex`）仅存在已吊销记录（`revokedAtMs !== null`）且**没有任何活跃记录**（`revokedAtMs === null`），在 `resolveStoredRelayIdentityForOverview()` 中自动轮换新 24-hex `deviceId` 与 X25519 密钥对并写回 `relay:client-identity:v2:<userId>`；
       - 若本地 `v2` 在至少一台其他实例仍保持活跃（部分吊销）或尚属未连接任何实例的新设备（overview 无记录），保留原 `v2` 不打断其他在线实例、不误触 `SESSION_DEVICE_MISMATCH`；
       - 迁移 `legacy v1` 时同步跨 `overview.devices` 与 `overview.instances[*].devices` 校验存在活跃记录，严禁采用已吊销的 `v1` 密钥；
       - `connectInstance` 遭遇 `CONNECT_FAILED: UNAUTHORIZED_CLIENT` 时**不**静默自旋自动轮换，保持显式失败回传以便 UI 停止重试并引导用户确认；
       - 提取 `authorizeRotatedRelayIdentity()` 统一重构 Desktop 与 Mobile 的 `reauthorizeThisDevice()`：移除静默 `.catch(() => {})`，逐实例调用 `authorizeDevice`；遇 `401 UNAUTHORIZED` 交由 `handleAuthMutationError` 清空会话并附带 `signedOutStatus`；遇 `403 SESSION_DEVICE_MISMATCH`（控制面强制 1:1 `session.deviceId` 不可变绑定）执行 best-effort 远端 `logout()` + 本地 `clearStoredSession()`（**保留刚生成的新 `v2` 设备身份**供下次登录立即绑定），并返回 `{ ok: false, status: signedOutStatus, error }`；若全部中继实例均授权失败（`authorizedCount === 0 && relayInstances.length > 0`），或刷新后 `status.error || !status.loggedIn`，显式返回 `{ ok: false, status, error }` 而非假成功 `{ ok: true }`。
     - `packages/desktop/src/main/relayAccountService.ts` & `packages/mobile/src/mobileRelayAccountService.ts`：复用核心纯逻辑（同步压低 `mobileRelayAccountService.ts` 行数 `< 1480` 行），并使 `handleAuthMutationError` 在 `401` 清会话时同步返回 `signedOutStatus`。
     - `scripts/lib/relay-browser-bridge.mjs`：Browser Live (`9120`) 复用 `createDesktopRelayAccountService`，自动继承全部身份状态机逻辑。
   - 传递影响面：
     - `packages/desktop/src/renderer/services/settingsRelayActions.ts`（`onRelayReauthorizeDevice` 及认证变更回调：当 `!res.ok` 但携带 `res.status`（例如 `SESSION_DEVICE_MISMATCH` 或 `401` 清理会话后返回 `loggedIn: false`）时，先调用 `applyStatusView(res.status)` 将前端状态平滑迁至 `signed_out` 并渲染提示，避免继续死锁在旧会话）。
     - `packages/desktop/src/renderer/services/settingsGatewayActions.ts`（`buildSettingsGatewayItems` 单网关无 `slotHealth` 兜底分支同步保留 `state.connectionReason` 作为 `item.error`）。

3. **UI 恢复入口（Desktop + Mobile + Onboarding + ScopeGuard）**
   - 直接改动：
     - `packages/ui/src/components-react/settings/GatewayCloudAccountCard.tsx`（注：原独立 `CloudSettingsPanel.tsx` 已在 Flux 2.0 清理中退役并合入 `GatewaySettingsPanel.tsx`）：未登录引导卡 `gateway-cloud-pitch-card` 在存在 `relayAccount?.error` 时直接展示错误文案（`data-testid="gateway-cloud-auth-error"`），确保 `SESSION_DEVICE_MISMATCH` 退登回跳后立即可见提示。
     - `packages/ui/src/components-react/settings/GatewaySettingsPanel.tsx` & `packages/ui/src/components-react/settings/GatewayManageSubpage.tsx`：
       - 列表行 `renderRecoveryAction` 与 `GatewayManageSubpage` 按钮显式传入 `density={isMobileShell / mobileSheet ? 'mobile' : 'desktop'}`，保证移动端触控热区 `>= 44px`；
       - `GatewayManageSubpage` 接收 `relayBusy` 并在重授权进行中禁用按钮与切换忙碌文案。
     - `packages/ui/src/components-react/onboarding/GatewayOnboardingCloudSteps.tsx`（`OnboardingGatewayLoginStep`）& `packages/ui/src/components-react/onboarding/GatewayOnboardingFlow.tsx`：
       - 当 `errorMsg || target.error || relay?.error` 匹配 `isRelayDeviceIdentityError()` 且存在 `actions.onRelayReauthorizeDevice` 时，在 `OnboardingGatewayLoginStep` 渲染合规重授权提示卡（`Surface` / 4px 间距网格 + 原生 `Button` `data-testid="relay-reauthorize-device-btn"`）；
       - 当 `GatewayOnboardingFlow` 处于 `'gateway-login'` 且 `relay?.status === 'signed_out'`（如遭遇 `403 SESSION_DEVICE_MISMATCH` 自动退登），自动回切 `'cloud-auth'` 展示云账号重登页。
     - `packages/ui/src/components-react/patterns/GatewaySwitcher.tsx`（`GatewayScopeGuard`）、`SettingsModal.tsx` & `MobileSettingsPage.tsx`：
       - `GatewayScopeGuard` 在 `selected.status === 'auth_error' && isRelayDeviceIdentityError(selected.error)` 时抑制误导性的「重新连接」按钮，改为渲染 `relay-reauthorize-device-btn`（透传 `density` 与 `relayBusy`）；
       - `MobileSettingsPage.tsx` 的 `statusText` 显式区分 `snapshot.gateway.status === 'auth_error'`（展示 `t('settings.gatewayStatusAuthError')` 而非归入 `statusDisconnected`），并向 `GatewayScopeGuard` 透传 `onRelayReauthorizeDevice` 与 `relayBusy`。

---

## 一、功能树 A：错误分类、防无限重连与状态传播（Core + Main + Mobile Bridge + Live Proxy）

| 节点编号 | 层级路径（触发源 -> 处理链路 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-RLY-ERR-01` | `isRelayDeviceIdentityError()` & `classifyConnectionError()`：传入 `'CONNECT_FAILED: UNAUTHORIZED_CLIENT'` 或大小写变体 -> `isRelayDeviceIdentityError` 返回 `true` 且 `classifyConnectionError` 返回 `'auth'`；`DEVICE_REVOKED` 返回 `true` / `'auth'`；瞬态错误（`RELAY_TOKEN_EXPIRED`、`POP_DRAINING`、`DEVICE_SYNC_FAILED` 含 `401`/`403`、`ECONNREFUSED`）保持 `false` / `'transient'` | P0 | ✅ 已测 (L2 + Formal) | ✅ 已测 (L2 + Formal) | L2 单测 + Formal `INV-CONN-01` |
| `FT-RLY-ERR-02` | `multiGatewayRuntime.authenticateGateway()` 遇到 Relay 隧道失败（`CONNECT_FAILED: UNAUTHORIZED_CLIENT`）-> `detectAuthFailureFlag` / `classifyConnectionError` 判定为非瞬态 -> `GatewayConnectionPool.handleColdStartAuthFailure` 将 `slot.authError=true`、`slot.phase='offline'`、`slot.reconnectAttempt=0`、`slot.reason='CONNECT_FAILED: UNAUTHORIZED_CLIENT'`，冷启动重试在 `1` 次尝试后立即停止 | P0 | ✅ 已测 (L2 + L3) | ✅ 已测 (L2 + L3) | L2 单测 + Playwright L3 (`09C`) |
| `FT-RLY-ERR-03` | `ipc.ts` (`gateway:authenticate`)、`capacitor-bridge.ts` (`authenticateGateway`) 与 `start-browser-live.mjs` (`/__gw/auth`) 隧道建连/鉴权失败：若 `classifyConnectionError(errMsg) === 'auth'`（含 `UNAUTHORIZED_CLIENT` / `DEVICE_REVOKED` / `DEVICE_ID_CONFLICT`），返回结果显式置 `authError: true`；若为普通超时或网络瞬断则不置 `authError: true` | P0 | ✅ 已测 (L2 + L3) | ✅ 已测 (L2 + L3) | L2 / L3 双端校验 |
| `FT-RLY-ERR-04` | 延迟建连与 Browser Live 关帧原因透传：`RelayTunnelClient.fail()` 在 `AuthAck`/`ConnectAck` 拒绝时主动调用 `ws.close(1000, 'AUTH_FAILED' | 'CONNECT_FAILED')` 防 socket 泄漏 -> `openRpcSocket` `.catch` 保留拒因 -> `relayRpcSocket.ts` `.catch` 传递 `{ code: 1006, reason }`（不传 `undefined`）-> `relay-browser-bridge.mjs` 按 RFC 6455 编码合法 wire close code 与 reason -> `HermesGatewayClient.onclose` 命中 `terminalRelayClose` -> 迁移至 `DISCONNECTED`，`reconnectTimer === null`，零自动重连风暴 | P0 | ✅ 已测 (L2 + L3) | ✅ 已测 (L2 + L3) | L2 `resilience.test.mjs` + `multi-gateway-runtime-branches` + `relay-host-bridge` + L3 (`09C`) |
| `FT-RLY-ERR-05` | `GatewayConnectionPool.onSocketClosed` 收到终态关帧：`4003 DEVICE_REVOKED` / `UNAUTHORIZED_CLIENT` -> `clearColdStartTimer` + `slot.authError = true`、`slot.phase = 'offline'`、`slot.reconnectAttempt = 0`、`slot.reason` 保留并 `emitHealth()`；`4009 SESSION_DISPLACED` -> 停旋并置 `slot.phase = 'offline'`、`slot.reason = 'SESSION_DISPLACED'`，保持 `slot.authError = false` | P0 | ✅ 已测 (L2) | ✅ 已测 (L2) | L2 `m1-3-multi-gateway-pool.test.mjs` |

---

## 二、功能树 B：设备身份持久化、吊销自动轮换与重授权状态机

| 节点编号 | 层级路径（入口 -> 状态分支 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-RLY-DEV-01` | 登出/清理会话：`clearStoredSession()` 仅删除 `relay:account-session:v1` 与 `relay:account-cache:v1`，保留 `relay:client-identity:v2:<userId>`（以及 `relay:pinned-gw-keys:v1`）以保证正常重登设备连续性 | P1 | ✅ 已测 (L2 + L3) | ✅ 已测 (L2) | L2 单测 |
| `FT-RLY-DEV-02` | 显式重新登录（`login()` / `verifyOtp()`，即 `interactiveAuth: true`）-> `ensureClientIdentityForUser(userId, overview)` 检查 **`overview.devices` 与 `overview.instances[*].devices` 合并集**：当本地 `v2`（匹配 `deviceId` 或 `clientPubKeyHex`）存在已吊销记录（`revokedAtMs !== null`）且**零活跃记录**（`revokedAtMs === null`）-> 自动轮换新 24-hex `deviceId` + X25519 密钥对并写回 `relay:client-identity:v2:<userId>`；而被动状态读取（`getStatus()` / `refreshInstances()`）对已有合法 `v2` **绝不**静默轮换，而是将观测到的按实例吊销记录写入 `instanceLock`（仅在缺失 `v2` 时初始化或迁移活跃 `v1`） | P0 | ✅ 已测 (L2 + L3 09C 仅覆盖重登轮换) | ✅ 已测 (L2) | L2 单测 + Playwright L3 (`09C` 覆盖重登轮换) |
| `FT-RLY-DEV-03` | 部分吊销保护：当本地 `v2` 在实例 A 已吊销，但在实例 B（或顶层 `overview.devices`）仍存在 `revokedAtMs === null` 活跃绑定 -> **不得**自动轮换 `v2`，避免挤掉另一台在线实例或污染当前会话设备绑定 | P0 | ✅ 已测 (L2) | ✅ 已测 (L2) | L2 单测 |
| `FT-RLY-DEV-04` | 未见过的全新设备或 `overview` 为空：本地 `v2` 有效但未出现在 `overview` 任何列表 -> 保留现有 `v2`，避免无端频繁轮换 | P1 | ✅ 已测 (L2) | ✅ 已测 (L2) | L2 单测 |
| `FT-RLY-DEV-05` | Legacy `v1` 迁移守卫：`v2` 缺失时仅当 `v1` 在合并设备集存在 `revokedAtMs === null` 活跃绑定才迁移至 `v2`；已吊销 `v1` 绝不迁移，直接生成全新 `v2` | P1 | ✅ 已测 (L2) | ✅ 已测 (L2) | L2 单测 |
| `FT-RLY-DEV-06` | `connectInstance` 遭遇 `CONNECT_FAILED: UNAUTHORIZED_CLIENT` 或 `4003 DEVICE_REVOKED`：保持**不**在隧道连接或被动状态刷新路径静默自旋自动轮换（含未传 `gwPubKeyHex`、传入缓存 `gwPubKeyHex` 及换 pin 刷新 `/v1/me` 观测到的全局/按实例吊销场景），原样返回失败（`DEVICE_REVOKED` / `UNAUTHORIZED_CLIENT`）；收到 `4003` (`onRevoked`) 或观测到吊销后在 Desktop / Browser Live / Mobile 锁闭 `ensureConnected`、`ensureRelayTunnelForUrl`、`connectInstance`、`openRpcSocket`（双端均异步派发 `['error','close']` 终态码 `4003`/`4009`）、`reconnectActiveInstances` 直至显式 `reauthorizeThisDevice()`、`logout()` 或重新 `login()`/`verifyOtp()`（`401` 清会话时同步销毁已追踪/活跃陈旧客户端）；`4009` (`onDisplaced`) 锁闭自动重连、网络变化 `reprobeGateway` 与 `probeOnly` 探测，但保留用户显式 `connectInstance` / `manual-retry` 手动接管 | P0 | ✅ 已测 (`UNAUTHORIZED_CLIENT` 含 L3 `09C`；新 4003/4009 锁矩阵已测 L2) | ✅ 已测 (`UNAUTHORIZED_CLIENT` 含 L3 `09C`；新 4003/4009 锁矩阵已测 L2) | L2 单测矩阵 + Playwright L3 (`09C` 覆盖 `UNAUTHORIZED_CLIENT`) |
| `FT-RLY-DEV-07` | `reauthorizeThisDevice()` 与 `handleAuthMutationError()` 全分支：<br>1) 正常（会话未绑定冲突或新登录）：生成新 `v2` 并落盘 -> 逐个 `hasRelay !== false` 实例调用 `authorizeDevice` -> 至少 1 台成功或 0 台 Relay 实例且 `buildStatusFromSession` 无错已登录时返回 `{ ok: true, status }`；若刷新后 `status.error || !status.loggedIn` 返回 `{ ok: false, status, error }`；<br>2) 全部 Relay 实例 `authorizeDevice` 均非 401/403-mismatch 报错（如 500）-> **不得**吞错返回 `ok: true`，必须返回 `{ ok: false, status, error }`；<br>3) 控制面返回 `401 UNAUTHORIZED` -> `handleAuthMutationError()` 调 `clearStoredSession()` 清理本地失效会话并返回 `{ ok: false, status: signedOutStatus, error }`；<br>4) 控制面返回 `403 SESSION_DEVICE_MISMATCH`（当前 session 已锁定旧 `deviceId`）-> best-effort 调用远端 `logout()` + `clearStoredSession()`（**保留刚写入的新 `v2` 设备身份**），返回 `{ ok: false, status: signedOutStatus, error }` | P0 | ✅ 已测 (L2 + L3) | ✅ 已测 (L2) | L2 + Playwright L3 (`09C`) |
| `FT-RLY-DEV-08` | `settingsRelayActions.onRelayReauthorizeDevice()`（Desktop 与 Mobile `mobileShellCoordinator` 共用）处理 `SESSION_DEVICE_MISMATCH` / `401` 降级回执：当 `!res.ok` 且存在 `res.status`（`loggedIn: false`）时，先执行 `applyStatusView(res.status)` 更新 `snapshot.status = 'signed_out'`，再设置 `snapshot.error = msg` 并重绘，让用户立刻看到 Cloud 重新登录入口（`gateway-cloud-auth-error` / `cloud-auth-error`）而非卡死在 `signed_in` | P0 | ✅ 已测 (L2 + L3) | ✅ 已测 (L2) | L2 `settings-relay-gateway-actions-branches.test.mjs` + L3 (`09C`) |

---

## 三、功能树 C：UI 恢复入口覆盖矩阵（Desktop + Browser Live + Mobile）

| 节点编号 | 页面 / 入口 -> 触发条件 -> 叶子交互与反假绿约束 | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-RLY-UI-01` | 设置 -> 网关列表 (`GatewaySettingsPanel` + `settingsGatewayActions` 单网关 reason 兜底 + `GatewayCloudAccountCard` 退登错误提示) & 移动主设置摘要 (`MobileSettingsPage.statusText`)：`item.status === 'auth_error'` 且 `item.error` 含 `UNAUTHORIZED_CLIENT`（或 `409 DEVICE_ID_CONFLICT` 等设备身份错误）-> 渲染 `data-testid="relay-reauthorize-device-btn"`（移动端带 `density="mobile"` 保证 `>= 44px` 热区），**不得**渲染密码重认证按钮 `gateway-reauth-btn-*` 或弹出密码框；点击触发 `onRelayReauthorizeDevice`，完成后恢复连通且保留网关密码；`MobileSettingsPage` 摘要展示认证错误而非「未连接」；未登录云卡片展示 `gateway-cloud-auth-error` | P0 | ✅ 已测 (L2 + L3) | ✅ 已测 (L2 + L3) | L2 `gateway-settings-ux.test.mjs` & `relay-device-reauth-ui.test.mjs` + L3 (`09C` Desktop & Mobile) |
| `FT-RLY-UI-02` | 设置 -> 网关管理二级页 (`GatewayManageSubpage`)：`gateway.status === 'auth_error'` 且 `gateway.error` 含 `UNAUTHORIZED_CLIENT` -> 渲染 `data-testid="relay-reauthorize-device-btn"`（接收 `relayBusy` 控制禁用态及文案，接收 `mobileSheet` 设置 `density="mobile"`），替代「输入凭据」按钮 | P0 | ✅ 已测 (L2 + L3) | ✅ 已测 (L2) | L2 `gateway-settings-ux.test.mjs` + L3 (`09C`) |
| `FT-RLY-UI-03` | 设置 -> 云端账号卡片（已退役独立 `CloudSettingsPanel`，由 `GatewaySettingsPanel` + `GatewayCloudAccountCard` 承接）：设备冲突时在网关列表/管理页与云卡片渲染设备冲突说明与 `data-testid="relay-reauthorize-device-btn"`，且不得误渲网关密码按钮 | P1 | ✅ 已测 (L2) | N/A（Mobile 云设置走 `GatewaySettingsPanel` + 子页） | L2 `cloud-settings-panel.test.mjs` + `relay-device-reauth-ui.test.mjs` |
| `FT-RLY-UI-04` | 引导流 -> 云端网关凭据页 (`OnboardingGatewayLoginStep` & `GatewayOnboardingFlow`)：`errorMsg || target.error || relay?.error` 含 `UNAUTHORIZED_CLIENT` 且存在 `actions.onRelayReauthorizeDevice` -> 渲染合规重授权提示卡（`Surface` / 4px 间距网格 + 原生 `Button` `data-testid="relay-reauthorize-device-btn"`）；点击调用 `onRelayReauthorizeDevice`，失败展示错误文本，成功清空错误；若重授权因 `403 SESSION_DEVICE_MISMATCH` 触发退登 (`relay.status === 'signed_out'`)，`GatewayOnboardingFlow` 自动回切 `'cloud-auth'` 展示云重登页；不含任意 Tailwind 魔数与非标准颜色覆写 | P1 | ✅ 已测 (L2) | ✅ 已测 (L2) | L2 `relay-device-reauth-ui.test.mjs` + 视觉门禁 |
| `FT-RLY-UI-05` | 多网关作用域拦截卫士 (`GatewayScopeGuard` / `SettingsModal` / `MobileSettingsPage` / `MobileBotHubScreen`)：当 `selected.status === 'auth_error'` 且 `isRelayDeviceIdentityError(selected.error)` 时，抑制 `settings-scope-reconnect-btn`，并在传入 `onRelayReauthorizeDevice` 时渲染 `data-testid="relay-reauthorize-device-btn"`（尊重 `density` 与 `relayBusy`） | P1 | ✅ 已测 (L2) | ✅ 已测 (L2) | L2 `relay-device-reauth-ui.test.mjs` |

---

## 四、关联已有文档与 CI 门禁

- 总索引登记：[`docs/feature-trees/README.md`](./README.md)
- L3 Browser E2E 固化：`.github/workflows/e2e-common.yml`（`playwright-l3` 提升 `FLUX_L3_MIN_PASSED` 覆盖 `09C` 新增用例）
- 跨平台与单测门禁：`.github/workflows/ci-gates-and-unit.yml`（`packages/core`、`packages/ui`、`packages/desktop`、`packages/mobile` 全量单元与形式化不变量）

---

## 五、上游核查备忘与跨仓修复进展

- **`hermes-flux-relay-plugin`（`sidecar/src/tunnel.rs` & `plugin-py/`）**：已通过 PR `#5` 合并至 `main`（`30c44684bbd83c105cfdb630ed583b43e9be039e`）——修复 P2 按需同步设备列表失败与吊销归因（返回 `DEVICE_SYNC_FAILED` / `DEVICE_REVOKED` 而非误报 `UNAUTHORIZED_CLIENT`，附 3s 单次超时 / 4s 总预算 / 3s 失败冷却），并接入 P1 单飞 `GatewayTokenProvider` 自动 PoP 续期。
- **`flux-cloud-platform`（`services/control-plane/src/routes/auth.ts`、`routes/me.ts` & `routes/scheduler.ts`）**：已通过 PR `#4` 合并至 `main`（`5d0f4c56368c07812207d9762eadbab2f8cf6155`）——新增 `POST /v1/auth/gateway/token` 短效（3600s）Ed25519 PoP 换发与防重放，放行 `hf_gw_` 调用网关角色调度分配（`routes/scheduler.ts:72-74` `allowGatewayToken: role === 'gateway'`）、网关设备读取与实例作用域吊销；`me.ts` 对普通用户会话仍保留 `sessionToken` 与首个 `deviceId` 的 1:1 不可变绑定（`403 SESSION_DEVICE_MISMATCH`）。
