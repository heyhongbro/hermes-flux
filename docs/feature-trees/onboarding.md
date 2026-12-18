# 功能树：桌面全屏引导页与直连完整地址输入（穷尽叶子清单 · 双审修订版）

> 关联工作流：[`docs/development-workflow.md`](../development-workflow.md)（阶段 1 改动点枚举 + 阶段 2 叶子功能树）。
> 关联测试设计：[`docs/testing/onboarding-fullscreen-direct-url-spec.md`](../testing/onboarding-fullscreen-direct-url-spec.md)。
> 关联视觉规范：[`docs/design-system/README.md`](../design-system/README.md) & `flux-cloud-platform/design.md`。
> 审阅状态：已完成阶段 3 与阶段 6 双独立只读子 Agent 审查闭环与事实口径对齐。

---

## 零、改动点与关联影响面枚举（阶段 1）

1. **桌面端全屏引导外壳（`DesktopOnboardingScreen`）**
   - 直接能力：
     - 将桌面端首次接入/未连接引导从对话流卡片提升为 `position: fixed; inset: 0; z-index: 45` 全屏独占视口，完整覆盖并强隐藏桌面工作区（顶栏 `#react-titlebar-host`、`.flux-body-container` 及后代含左栏 `#flux-left-rail`、中间对话画布及右侧图标轨 `#flux-inspector-pod` / `.inspector-vertical-rail`，并同步设置 `inert` 与 `aria-hidden="true"`）；
     - 保留无视觉边界的透明 `48px` 顶栏拖拽区（`.hf-onboard-desktop-chrome`，`-webkit-app-region: drag`）、左栏透明拖拽占位（`.hf-onboard-desktop-chrome__spacer`）配合内容顶部 `64px` 净空（及 `.hf-onboard-desktop-body` `scroll-padding-top: 64px`）避让 macOS 原生交通灯，以及 Windows（`platform === 'windows'`，同 `Titlebar.tsx` 口径）右上角最小化/最大化还原/关闭三键；
     - 右上角提供低调设置按钮（`data-testid="desktop-onboarding-settings-btn"`，`<Button variant="ghost" size="icon-xs">` + `<SettingsGlyph />` + `<Tooltip>`），打开 `SettingsModal`（`z-50` 压在 `z-45` 引导页上方，允许在连接前切换语言与主题）；引导激活期间屏蔽 `Cmd/Ctrl+B` 与 `Cmd/Ctrl+\` 工作区折叠热键（保留 `Cmd/Ctrl+,`）。
   - 传递影响面：
     - `packages/ui/src/components-react/onboarding/FullscreenOnboardingScreen.tsx`（独立桌面全屏引导壳，导出 `DesktopOnboardingScreen`）；
     - `packages/ui/src/components-react/onboarding/GatewayOnboardingFlow.tsx`（桌面 `connect` 左右 50/50 通栏铺满全屏分栏 + `.hf-onboard-pane-inner` 居中；`cloud-auth` / `plugin-wizard` / `gateway-login` 由 `.hf-onboard-center-stage` 包裹 `.hf-onboard-center-card` 全屏居中）；
     - `packages/ui/src/components-react/onboarding/mount.tsx` & `packages/ui/src/index.ts`（扩展 `MountGatewayOnboardingOptions` 与幂等 `unmount()` 清理句柄，并导出 `DesktopOnboardingScreen` / `GatewayOnboardingMountHandle` 及类型）；
     - `packages/desktop/src/renderer/renderCoordinator.ts` & `renderCoordinatorTypes.ts` & `dropdownKeybindController.ts` & `index.ts` & `services/settingsDataService.ts`（新增 `#react-desktop-onboarding-host` 先于 `#react-settings-host`、同步 `html[data-desktop-onboarding="true"]` + `inert`/`aria-hidden`、`dispose()` 与切壳自动调用 `unmount()`、保留 `#react-onboarding-host` 作为 `MiddlePod` 存在性标记并设 `data-react-mounted="true"`、在连接成功/所有网关禁用/`preserveStage`/删除末网关重入/切换至移动端壳时精确开关全屏引导）；
     - `packages/ui/src/styles/conversation.css` & `packages/desktop/src/renderer/styles.css`（全屏覆盖、50/50 均分铺满、5 套皮肤自适应、`<= 820px` 响应式纵向堆叠、`[data-desktop-onboarding="true"]` 对 `#react-titlebar-host *` 与 `.flux-body-container *` 使用 `visibility: hidden !important; pointer-events: none !important;` 阻断 `<= 768px` 固定左栏等 `visibility: visible` 后代透出，并保留 `@media (max-width: 768px)` `.gateway-onboarding-card` 既有约束）；
     - `packages/ui/__tests__/primitives-consumption.test.mjs`（更新 `Select` / `Button` / `Tooltip` 消费登记表）。

2. **直连 Gateway 完整地址单框输入（`GatewayOnboardingDirectForm` · Desktop + Mobile 共用）**
   - 直接能力：
     - 彻底移除 `http://` / `https://` 协议下拉选择框（删除 `Select`、`onboard-direct-proto`、拆拼逻辑与 `.hf-onboard-url-combo` 样式）；
     - 改为单个完整地址 `<Input>`（`data-testid="onboard-direct-host"`），未预配置时默认值为空字符串 `''`，通过 `placeholder` 与说明提示用户填写以 `http://` 或 `https://` 开头的完整地址；
     - 提交校验（`parseDirectGatewayUrl`）：为空或纯空白报错 `gateway.urlRequired`；缺少 `http://`/`https://`、使用 `ftp://` 等非支持协议、含内部空格、端口非法或缺少主机名（`http://` / `https://` / `http:///path` / `http://:9119`）时，明确报错 `settings.onboardDirectUrlSchemeError`、`aria-invalid="true"` 并阻止发起连接请求；认证失败等 `serverError` 不置 URL `aria-invalid`，修改密码/用户名/别名/地址即清空旧 `serverError`；以 i18n 键存储校验错（切语言实时更新）、保留 `ws://`/`wss://` 提醒与一键转 `http://`/`https://`（及直接提交合法 `ws://`/`wss://` 自动转换，残缺 `ws://` 按协议错拒绝）；捕获提交 Promise 异常并全量控件统一 `density={compact ? 'mobile' : 'desktop'}`。
   - 传递影响面：
     - `packages/ui/src/components-react/onboarding/GatewayOnboardingDirectForm.tsx`；
     - `packages/ui/src/i18n/messages/settings.ts`（中英文更新 `settings.onboardDirectHostPlaceholder`、`settings.onboardDirectUrlHint`，新增 `settings.onboardDirectUrlSchemeError`）；
     - `packages/ui/src/components-react/mobile/MobileOnboardingScreen.tsx` & `GatewayOnboardingFlow.tsx`（移动端「直连 Gateway」Tab 共用同一单框表单并启用全控件 `density="mobile"` `min-h-11`）；
     - 全仓 14 个下游 E2E / 冒烟 / 预览脚本与 3 个单测/门禁文件统一对齐完整 `http://`/`https://` URL 与单框结构。

---

## 一、功能树 A：桌面全屏引导外壳与页面布局（Desktop + Mobile 对照）

| 节点编号 | 层级路径（入口 -> 交互 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-ONB-FS-01` | 触发与抑制矩阵：首次启动/未配置网关（`!gatewayConnected && !gatewayConnecting && connectionPhase !== 'disabled' && !preserveStage`）-> `MiddlePod` 输出 `#react-onboarding-host` -> 挂载 `DesktopOnboardingScreen`（`visible=true`, `.hf-onboard-desktop-page` `fixed inset:0 z-index:45`）占满 `100%` 视口；**抑制守卫**：全部网关禁用（`disabled`）、断连保活对话舞台（`preserveStage=true`）与连接中（`gatewayConnecting=true`）均**不得**弹出全屏引导或写入 `data-desktop-onboarding`；删除最后一个网关或 `?reset=1` 时从工作区干净重入全屏引导 | P0 | ✅ 已测 | ✅ 已测 (`MobileOnboardingScreen`) | Playwright L3 + L2 壳单测 |
| `FT-ONB-FS-02` | 全屏隔离工作区：激活态置 `html[data-desktop-onboarding="true"]` 与 `#react-titlebar-host` / `.flux-body-container` `inert` + `aria-hidden="true"`，CSS 对 `#react-titlebar-host *` 与 `.flux-body-container *` 强制 `visibility: hidden !important; pointer-events: none !important;` -> 视口内任意点及 `<= 768px` 固定左栏/分组展开体均不可见、不可点击，`elementFromPoint` 命中引导页 | P0 | ✅ 已测 | ✅ 已测 | 真实浏览器计算样式与 `elementFromPoint` |
| `FT-ONB-FS-03` | 屏幕 1（`data-screen="connect"`）50/50 全屏铺满：`.hf-onboard-split-card` 零外框/零圆角/零阴影铺满全屏（`leftBox.x=0, y=0, height=viewport.h`，`rightBox.x+width=viewport.w`，两栏等宽）；左栏（直连，保留本地凭据安全提示）与右栏（Cloud 价值卡 + `border-left` 发丝线 + `signed_in` 续接按钮分支；Cloud 主 CTA 使用原生 `Button variant="default"` / `btn-tint-primary`，无自定义蓝紫渐变或发光 CSS 覆写，保留箭头微移 3px）各自通过 `.hf-onboard-pane-inner` 限宽居中；5 套深浅皮肤自适应；桌面宽 `<= 820px` 自动退化为上下堆叠且支持垂直滚动（`.hf-onboard-desktop-body` 含 `scroll-padding-top: 64px`、零水平溢出） | P0 | ✅ 已测 | N/A（Mobile 使用 Cloud / Direct 双 Tab 切换） | Playwright `1280×800` + `800×800` / `760×800` 窄屏 + 换肤 |
| `FT-ONB-FS-04` | 桌面顶部隐形拖拽与窗控区（`.hf-onboard-desktop-chrome`）：全宽 `48px` 透明条（`-webkit-app-region: drag`），左侧 `.hf-onboard-desktop-chrome__spacer` 空置与内容 `64px` 顶部净空避让 macOS 原生交通灯，操作按钮挂 `-webkit-app-region: no-drag`；`platform === 'windows'`（同 `Titlebar.tsx`）右上角渲染 `desktop-onboarding-win-controls`（最小化/最大化-还原随 `isMaximized` 切图标与文案/关闭回调）；macOS / Linux / Web 不渲染 Windows 三键 | P1 | ✅ 已测 (L2 组件/样式) | N/A | L2 组件/样式单测 |
| `FT-ONB-FS-05` | 右上角低调设置入口与 `SettingsModal` 叠层：`desktop-onboarding-settings-btn`（`Button variant="ghost" size="icon-xs"` + `SettingsGlyph` + `Tooltip`）或全局 `Cmd/Ctrl+,` 打开 `SettingsModal`（`z-50` 压在 `z-45` 引导页上，遮罩 `(16,16)` 与弹窗中心均命中弹窗层）；支持连接前切换中/英文与深浅色皮肤并实时刷新引导页；`Escape`/点遮罩/关闭后保留当前引导子屏与已输入内容；引导期 `Cmd/Ctrl+B` 与 `Cmd/Ctrl+\` 不穿透改动面板折叠状态 | P0 | ✅ 已测 | ✅ 已测 (`mobile-onboarding-settings-btn`) | 真实浏览器 L3 + L2 单测 |
| `FT-ONB-FS-06` | 子屏流程与居中舞台（`cloud-auth` / `plugin-wizard` / `gateway-login`）：桌面下 `.hf-onboard-center-stage` 居中承载 `.hf-onboard-center-card`（仍全屏覆盖工作区）；涵盖 `cloud-auth` 验证码 <-> 密码切换与返回 Screen 1、`plugin-wizard` 绑定码与发现横幅（主 CTA 均直接使用原生 `Button variant="default"` / `btn-tint-primary`，无自定义渐变/发光 CSS 覆写）、Desktop 点跳过（`onboard-wizard-skip-btn`）触发 `onDismissOnboarding` 打开 Gateway 设置页（不连接关闭设置仍回引导；Mobile 无 `onDismissOnboarding` 时退回 Screen 1）、`gateway-login` 多实例切换/免密跳过/`Bind New` 跳转；卸载或切壳时调用 `unmount()` 清理全部轮询/倒计时定时器 | P1 | ✅ 已测 | ✅ 已测 | 真实 Cloud Plane L3 + L2 |
| `FT-ONB-FS-07` | 接入完成退场：直连或云端网关登录成功 -> `#react-onboarding-host` 从 `MiddlePod` 消失 -> `syncReactOnboarding` 清除 `html[data-desktop-onboarding]`、`inert`、`aria-hidden` 并设 `visible=false` -> `desktop-onboarding-page` 卸载，`#react-titlebar-host`、`#flux-left-rail`、`#flux-inspector-pod`（可见）、`.inspector-vertical-rail` 与 `#dock-prompt-input` 完整恢复可见及可点击 | P0 | ✅ 已测 | ✅ 已测 | **真实 Gateway + 真实浏览器 L3** |
| `FT-ONB-FS-08` | 运行时壳模式切换与窄屏区分：明确 `resolveWorkspaceShellMode` 由 `?shell=mobile`/移动桥/移动平台驱动（不受单纯桌面窄窗口触发）；桌面窄屏（`<= 820px` / `<= 768px`）保持全屏引导纵向堆叠且隐藏工作区；当 `isMobileShellActive()` 切换为移动端壳或 `dispose()` 时触发 `unmount()` 卸载桌面引导根并清除 `html[data-desktop-onboarding]`/`inert`/`aria-hidden` 交由 `MobileOnboardingScreen` 接管，切回桌面壳干净重挂不重复挂载 | P1 | ✅ 已测 | ✅ 已测 | L2 壳生命周期单测 + L3 `800×800`/`760×800` |

---

## 二、功能树 B：Gateway 网页版完整地址直连表单（Desktop + Mobile 共用）

| 节点编号 | 层级路径（入口 -> 交互 -> 叶子行为） | 重要度 | 桌面端状态 | 移动端状态 | 真实中间件要求 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `FT-ONB-URL-01` | 单框完整地址输入：彻底移除 `onboard-direct-proto` 与任何 `<select>` / `[data-atom="select"]` / `[role="combobox"]`；仅渲染单个 `<Input data-testid="onboard-direct-host">`（`font-code`, `inputMode="url"`），且表单内全部输入框与按钮（`user` / `pass` / `name` / `onboard-convert-ws-btn` / `onboard-connect-btn`）在 Mobile 均传 `density="mobile"`（触控热区 `>= 44px`） | P0 | ✅ 已测 | ✅ 已测 | L2 单测 + L3 Desktop & Mobile |
| `FT-ONB-URL-02` | 默认值与提示文案：当 `snapshot.gateway.url` 为空时输入框初始 `value === ''`，露出清晰提示包含 `http://` 与 `https://` 的 `placeholder` 与下方 `hint`；若 `snapshot.gateway.url` 非空则保留并去首尾空格回显 | P0 | ✅ 已测 | ✅ 已测 | L2 单测 + L3 Desktop & Mobile |
| `FT-ONB-URL-03` | 空输入拦截：空字符串或纯空白 `'   '` 提交 -> `onboard-direct-feedback`（`role="alert"`）提示 `gateway.urlRequired`、`aria-invalid="true"`、零网络探测且绝不调用 `onAddGateway` / `onConnectGateway` | P0 | ✅ 已测 | ✅ 已测 | L2 单测 + L3 |
| `FT-ONB-URL-04` | 严格 `http://`/`https://` 协议校验与实时反馈：缺协议裸主机（`192.168.1.99:9119`、`localhost:9119`、`gateway.example.com`）、非支持协议（`ftp://gw:9119`）、残缺 URL（`http://`、`https://`、`http:///path`、`http://:9119`、`http://user:pass@`、`http://foo bar:9119`、`http://[invalid`、`http://127.0.0.1:99999`）-> `onboard-direct-feedback` 明确提示必须以 `http://` 或 `https://` 开头（`settings.onboardDirectUrlSchemeError`）、`aria-invalid="true"`、**零网关探测请求**且留在引导页；校验错误按 i18n 键存储支持切语言实时重译，编辑输入框立即清除旧错；认证等服务端错误不标 URL `aria-invalid` 且修改密码/用户名/别名时清除 | P0 | ✅ 已测 | ✅ 已测 | L2 单测 + L3 Desktop & Mobile |
| `FT-ONB-URL-05` | `ws://` / `wss://` 误填引导与转换：输入 `ws://`/`wss://` 弹出 `onboard-ws-warning` 与 `onboard-convert-ws-btn`；点击转换按钮将完整输入框更新为 `http://...` / `https://...` 并清除警告与旧错；直接提交合法 `ws://` / `wss://`（含大小写 `WS://` 与首尾空格）自动转为 `http://` / `https://` 回填输入框并发起连接；残缺 `ws://` / `wss://`（无主机名）拒绝并报 `settings.onboardDirectUrlSchemeError`（绝不转成无效 `'http://'`） | P1 | ✅ 已测 | ✅ 已测 | L2 单测 + L3 Desktop & Mobile |
| `FT-ONB-URL-06` | 合法地址直连全分支：支持大小写 `HTTP://`/`HTTPS://`、首尾空格裁剪、域名无端口（`https://gateway.example.com`）与 IPv6（`http://[::1]:9119`）；优先 `onAddGateway`、缺省回退 `onConnectGateway`；请求中按钮 `disabled` 防重复提交；密码错误/网关失败/Promise 异常均捕获展示错误并留在引导页 | P0 | ✅ 已测 | ✅ 已测 | **真实 Gateway + L3 Desktop & Mobile + L2** |
