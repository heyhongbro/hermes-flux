/**
 * 变异测试领域注册表（Mutation Domains Registry）
 *
 * 【设计意图 (Why)】
 *   全量 Core 包含 15,000+ 变异体，直接全量运行耗时过长。
 *   按业务领域（Domain）划分为可独立执行、独立度量的变异单元，
 *   使老存量代码能够分阶段、分批次推进变异消减，每个领域运行时间控制在 10~60 秒内。
 */

export const MUTATION_DOMAINS = {
  cache: {
    title: '缓存合并状态机 (Cache Merge FSM)',
    mutate: ['packages/core/src/cache/cacheMerge.ts'],
    testFiles: [
      'packages/core/__tests__/cache/cache-merge.test.mjs',
      'packages/core/__tests__/cache/cache-edge-cases.test.mjs',
      'packages/core/__tests__/cache/cache-display-order.test.mjs',
      'packages/core/__tests__/formal/cache-fence-formal.test.mjs',
    ],
    buildCommand: 'npm run build:core',
    minScore: 70,
  },
  coalesce: {
    title: 'Token 流式合流引擎 (Token Coalescing Engine)',
    mutate: ['packages/core/src/coalesce/tokenCoalescer.ts'],
    testFiles: ['packages/core/__tests__/coalesce/tokenCoalescer.test.mjs'],
    buildCommand: 'npm run build:core',
    // 实测 136 mutant / 99 killed / 9 timeout / 28 survived / 0 noCov = 79.41%（2026-11-25），门禁锁 ≥75%
    minScore: 75,
    targetScore: 75,
  },
  session: {
    title: '会话生命周期与截断合并 (Session Merge & Truncate Plan)',
    mutate: [
      'packages/core/src/session/sessionMerge.ts',
      'packages/core/src/session/truncatePlan.ts',
    ],
    testFiles: [
      'packages/core/__tests__/session/sessionMerge.test.mjs',
      'packages/core/__tests__/formal/session-merge-formal.test.mjs',
      'packages/core/__tests__/formal/interactive-stage-formal.test.mjs',
      'packages/core/__tests__/formal/session-lifecycle-formal.test.mjs',
    ],
    buildCommand: 'npm run build:core',
    minScore: 65,
  },
  rpc: {
    title: '网关连接 5 态状态机 (Gateway Connection FSM)',
    mutate: ['packages/core/src/rpc/fsm.ts'],
    testFiles: ['packages/core/__tests__/rpc/fsm.test.mjs'],
    buildCommand: 'npm run build:core',
    minScore: 70,
  },
  viewport: {
    title: '会话视口记忆与基准行高 (Session Viewport Memory & Median)',
    mutate: [
      'packages/core/src/viewport/sessionScrollMemory.ts',
      'packages/core/src/viewport/adaptiveMedianEstimator.ts',
    ],
    testFiles: [
      'packages/core/__tests__/viewport/sessionScrollMemory.test.mjs',
      'packages/core/__tests__/viewport/adaptiveMedianEstimator.test.mjs',
      'packages/core/__tests__/formal/session-scroll-memory-formal.test.mjs',
      'packages/core/__tests__/formal/viewport-estimator-formal.test.mjs',
    ],
    buildCommand: 'npm run build:core',
    // 实测 126 mutant / 123 killed / 3 survived = 97.62%（2026-11-17，本机）。
    // 剩余 3 个经人工核对：maxEntries 恒 ≥1 使 `if (oldestKey)` 为等价守卫；
    // 另两处为三元方向性等价变异，不改变可观测行为。
    minScore: 90,
  },
  codeCopy: {
    title: '代码块复制委托 (Markdown Code Block Copy)',
    mutate: ['packages/ui/src/lib/codeCopy.ts'],
    testFiles: ['packages/ui/__tests__/code-copy.test.mjs'],
    buildCommand: 'npm run build:ui',
    minScore: 80,
  },
  streamWriter: {
    title: '流式 Token 写入与贴底跟随 (Token Stream Writer)',
    mutate: ['packages/desktop/src/renderer/stream/tokenStreamWriter.ts'],
    testFiles: ['packages/desktop/__tests__/unit/tokenStreamWriter.test.mjs'],
    buildCommand: 'node scripts/gates/build-desktop-unit.mjs src/renderer/stream/tokenStreamWriter.ts',
    // 实测 194 mutant / 169 killed / 23 survived / 2 noCov = 87.11%（被测 88.02%，2026-11-25）
    minScore: 80,
  },
  streamViewport: {
    title: '流视口占位高度去重与中性补偿 (Stream Viewport Intrinsic)',
    partialFile: true,
    mutate: ['packages/desktop/src/renderer/viewport/streamViewportManager.ts'],
    testFiles: [
      'packages/desktop/__tests__/unit/stream-viewport-manager.test.mjs',
      'packages/desktop/__tests__/unit/stream-viewport-interactive.test.mjs',
    ],
    buildCommand:
      'node scripts/gates/build-desktop-unit.mjs src/renderer/viewport/streamViewportManager.ts',
    // 实测 249 mutant / 217 killed / 25 survived / 7 noCov = 87.15%（2026-11-18，含 FIFO 淘汰与补偿输入契约）
    minScore: 85,
  },
  renderCoordinatorPin: {
    title: '渲染协调提交后单在途贴底锚定 (Render Coordinator Pin)',
    partialFile: true,
    mutate: ['packages/desktop/src/renderer/renderCoordinator.ts'],
    testFiles: [
      'packages/desktop/__tests__/unit/render-coordinator.test.mjs',
      'packages/desktop/__tests__/unit/render-coordinator.pin.test.mjs',
    ],
    buildCommand:
      'node scripts/gates/build-desktop-unit.mjs src/renderer/renderCoordinator.ts src/renderer/viewport/postCommitPinObservers.ts',
    minScore: 80,
  },
  turnSettlement: {
    title: '流式回合收口与状态收敛 (Turn Settlement)',
    partialFile: true,
    mutate: ['packages/desktop/src/renderer/gateway/gatewayEventDispatcher.ts'],
    testFiles: ['packages/desktop/__tests__/unit/gatewayEventDispatcher.settlement.test.mjs'],
    buildCommand:
      'node scripts/gates/build-desktop-unit.mjs src/renderer/gateway/gatewayEventDispatcher.ts',
    minScore: 85,
  },
  turnExecutionWatchdog: {
    title: '回合看门狗探活续期与离线收敛 (Turn Execution Watchdog)',
    partialFile: true,
    mutate: ['packages/desktop/src/renderer/services/turnExecutionService.ts'],
    testFiles: [
      'packages/desktop/__tests__/unit/turnExecutionService.watchdog.test.mjs',
      'packages/desktop/__tests__/unit/turnExecutionService.watchdog.multigw.test.mjs',
    ],
    buildCommand:
      'node scripts/gates/build-desktop-unit.mjs src/renderer/services/turnExecutionService.ts',
    minScore: 80,
  },
  turnExecutionSubmit: {
    title: '回合并发提交、打断与流式绑定 (Turn Execution Submit & Interrupt)',
    partialFile: true,
    mutate: ['packages/desktop/src/renderer/services/turnExecutionService.ts'],
    testFiles: [
      'packages/desktop/__tests__/unit/turnExecutionService.submit.test.mjs',
      'packages/desktop/__tests__/unit/turnExecutionService.interrupt.test.mjs',
    ],
    buildCommand:
      'node scripts/gates/build-desktop-unit.mjs src/renderer/services/turnExecutionService.ts',
    minScore: 80,
  },
  sessionSelectToolPatch: {
    title: '会话切回流式工具补刷与删除清理 (Session Select & Delete Cleanup)',
    partialFile: true,
    mutate: ['packages/desktop/src/renderer/services/sessionOperationService.ts'],
    testFiles: ['packages/desktop/__tests__/unit/sessionOperationService.test.mjs'],
    buildCommand:
      'node scripts/gates/build-desktop-unit.mjs src/renderer/services/sessionOperationService.ts',
    minScore: 90,
  },
  toolSection: {
    title: '工具区块流式/收口原子交接 (ToolSection Key Swap)',
    tier: 'tier2',
    partialFile: true,
    mutate: ['packages/ui/src/components-react/conversation/ToolCapsule.tsx'],
    testFiles: ['packages/ui/__tests__/streaming-anchor-contract.test.mjs'],
    buildCommand: 'npm run build:ui',
    minScore: 55,
  },
  avatarSize: {
    title: '头像尺寸白名单与回退 (Avatar Size Resolver)',
    // 纯函数：数字/字符串双形态 + 白名单 + 回退值，全部可被单测直接命中。
    // 门槛 98：50/51 = 98.04% 通过，49/51 = 96.08% 会被拦下 —— 只给唯一那个
    // 等价变异体留余量（`typeof size === 'number'` → true 时，后续 Number.isFinite
    // 天然不 coercion 字符串，行为完全一致，不可杀，已人工核对）。
    mutate: ['packages/ui/src/utils/avatarSize.ts'],
    testFiles: ['packages/ui/__tests__/avatar-size.test.mjs'],
    buildCommand: 'npm run build:ui',
    minScore: 98,
  },
  starMapViewport: {
    title: '记忆地图视口缩放与拟合数学 (Star Map Viewport Math)',
    mutate: ['packages/ui/src/components-react/learning/starMapViewport.ts'],
    testFiles: ['packages/ui/__tests__/star-map-viewport.test.mjs'],
    buildCommand: 'npm run build:ui',
    // 实测 94 mutant / 93 killed / 1 equiv survived / 0 noCov = 98.94%（2026-11-24）。
    // 唯一存活变异为 `padding >= 0` -> `padding > 0`（fallback 为 0 时行为等价）。
    minScore: 95,
  },
  constellationLayout: {
    title: '全量力导向星图无重叠布局 (Constellation Full Layout)',
    partialFile: true,
    mutate: ['packages/core/src/learning/constellationLayout.ts'],
    testFiles: ['packages/core/__tests__/learning/learning-constellation.test.mjs'],
    buildCommand: 'npm run build:core',
    minScore: 80,
  },
  learningConstellation: {
    title: '多 Bot 记忆图谱构建与技能清单 (Learning Constellation Graph)',
    partialFile: true,
    mutate: ['packages/core/src/learning/learningConstellation.ts'],
    testFiles: ['packages/core/__tests__/learning/learning-constellation.test.mjs'],
    buildCommand: 'npm run build:core',
    minScore: 80,
  },
  learningService: {
    title: '多 Bot 记忆隔离拉取与降级服务 (Learning Service & REST)',
    // 实测 817 mutant / 654 killed / 12 timeout / 151 survived / 0 noCov = 81.52%（learningRest 91.96%, learningService 78.16%, 2026-11-24）。
    mutate: [
      'packages/desktop/src/renderer/learningRest.ts',
      'packages/desktop/src/renderer/services/learningService.ts',
    ],
    testFiles: [
      'packages/desktop/__tests__/unit/learning-service.test.mjs',
      'packages/desktop/__tests__/unit/learning-service-multigateway.test.mjs',
    ],
    buildCommand:
      'node scripts/gates/build-desktop-unit.mjs src/renderer/learningRest.ts src/renderer/services/learningService.ts',
    minScore: 80,
  },
  deliverables: {
    title: '回合与会话成果物提取与 MEDIA 标签剥离 (Deliverables Engine)',
    partialFile: true,
    mutate: ['packages/core/src/session/deliverables.ts'],
    testFiles: ['packages/core/__tests__/session/deliverables.test.mjs'],
    buildCommand: 'npm run build:core',
    minScore: 75,
  },
  mediaResolver: {
    // 实测 (mediaResolver 全文件): 568 mutant / 458 killed / 101 survived / 9 noCov = 80.63%
    // （2026-11-29，本机，新增 mediaResolver.multi-gateway.test.mjs 补齐路径判定矩阵 /
    //   scope 缓存维度 / 多网关过滤 / knownFiles 唯一匹配 / 核验幂等）。门禁 ≥80 已通过；
    //   剩余 101 个经人工核对多为等价变异（失败分支终态同为 null、可选链在恒有对象上短路、
    //   `?? []` 常量初始化被首帧重算覆盖），不改变可观测行为。
    title: '媒体 URL 代理解析、LRU 缓存与已知文件推导 (Media Resolver)',
    mutate: ['packages/desktop/src/renderer/services/mediaResolver.ts'],
    testFiles: [
      'packages/desktop/__tests__/unit/mediaResolver.test.mjs',
      'packages/desktop/__tests__/unit/mediaResolver.multi-gateway.test.mjs',
    ],
    buildCommand: 'node scripts/gates/build-desktop-unit.mjs src/renderer/services/mediaResolver.ts',
    minScore: 80,
  },
  mediaLightbox: {
    title: '浮动媒体灯箱手势与回合交付物画廊 (MediaLightbox & TurnDeliverables)',
    tier: 'tier2',
    partialFile: true,
    mutate: [
      'packages/ui/src/components-react/conversation/MediaLightbox.tsx',
      'packages/ui/src/components-react/conversation/TurnDeliverables.tsx',
    ],
    testFiles: ['packages/ui/__tests__/media-lightbox.test.mjs'],
    buildCommand: 'npm run build:ui',
    minScore: 55,
  },
  androidSigning: {
    // 实测 (androidSigning): 326 mutant / 284 killed / 1 timeout / 41 survived / 0 noCov = 87.42%
    title: 'Android Release 签名配置解析与密钥隔离守卫 (Android Release Signing)',
    mutate: ['packages/mobile/scripts/android-signing-config.mjs'],
    testFiles: ['packages/mobile/__tests__/unit/android-signing-config.test.mjs'],
    buildCommand: 'node -e ""',
    minScore: 80,
  },
  iosSigning: {
    // 实测 (iosSigning): 620 mutant / 569 killed / 51 survived / 0 noCov = 91.77%
    title: 'iOS Release 签名配置解析与 ExportOptions 生成 (iOS Release Signing)',
    mutate: ['packages/mobile/scripts/ios-signing-config.mjs'],
    testFiles: ['packages/mobile/__tests__/unit/ios-signing-config.test.mjs'],
    buildCommand: 'node -e ""',
    minScore: 80,
  },
  desktopSigning: {
    // 实测 (desktopSigning): 850 mutant / 780 killed / 69 survived / 1 noCov = 91.76%
    title: 'Desktop Win/macOS 签名公证配置与安全参数构造 (Desktop Release Signing)',
    mutate: ['packages/desktop/scripts/desktop-signing-config.mjs'],
    testFiles: ['packages/desktop/__tests__/unit/desktop-signing-config.test.mjs'],
    buildCommand: 'node -e ""',
    minScore: 80,
  },
  releaseSigningCheck: {
    // 实测 (releaseSigningCheck): 203 mutant / 179 killed / 7 survived / 17 noCov = 88.18%
    title: '全平台发行签名诊断聚合器 (Cross-Platform Signing Doctor)',
    mutate: ['scripts/signing/check-signing.mjs'],
    testFiles: ['scripts/__tests__/release-signing-check.test.mjs'],
    buildCommand: 'node -e ""',
    minScore: 80,
  },
  liveStreamSync: {
    title: '多端实时流式同步纯内核 (Live Stream Registry & Sync)',
    mutate: ['packages/core/src/session/liveStreamSync.ts'],
    testFiles: [
      'packages/core/__tests__/session/liveStreamSync.test.mjs',
      'packages/core/__tests__/formal/live-stream-sync-formal.test.mjs',
    ],
    buildCommand: 'npm run build:core',
    // 实测 479 mutant / 433 killed / 46 survived / 0 noCov = 90.40%（2026-11-25）
    minScore: 88,
  },
  slidingWatchdog: {
    title: '滑动流式活跃看门狗 (Sliding Active Watchdog)',
    mutate: ['packages/core/src/turn/slidingWatchdog.ts'],
    testFiles: [
      'packages/core/__tests__/turn/slidingWatchdog.test.mjs',
      'packages/core/__tests__/formal/sliding-watchdog-formal.test.mjs',
    ],
    buildCommand: 'npm run build:core',
    // 实测 115 mutant / 109 killed / 6 survived / 0 noCov = 94.78%（2026-11-25）
    minScore: 90,
  },
  eventReducerStreaming: {
    title: '网关流式事件归约扩展 (Event Reducer Streaming Extension)',
    partialFile: true,
    mutate: ['packages/core/src/session/eventReducer.ts'],
    testFiles: ['packages/core/__tests__/session/eventReducer.test.mjs'],
    buildCommand: 'npm run build:core',
    minScore: 95,
  },
  liveStreamCoordHydration: {
    title: '实时流解析、同步与远端补全协调器 (Live Stream Hydration)',
    partialFile: true,
    mutate: ['packages/desktop/src/renderer/gateway/liveStreamCoordinator.ts'],
    testFiles: [
      'packages/desktop/__tests__/unit/liveStreamCoordinator.test.mjs',
      'packages/desktop/__tests__/unit/liveStreamCoordinator.boundaries.test.mjs',
    ],
    buildCommand:
      'node scripts/gates/build-desktop-unit.mjs src/renderer/gateway/gatewayEventDispatcher.ts',
    minScore: 82,
  },
  liveStreamCoordAttach: {
    title: '实时流恢复挂载与观察者投影协调器 (Live Stream Attach & Observer)',
    partialFile: true,
    mutate: ['packages/desktop/src/renderer/gateway/liveStreamCoordinator.ts'],
    testFiles: [
      'packages/desktop/__tests__/unit/liveStreamCoordinator.test.mjs',
      'packages/desktop/__tests__/unit/liveStreamCoordinator.boundaries.test.mjs',
    ],
    buildCommand:
      'node scripts/gates/build-desktop-unit.mjs src/renderer/gateway/gatewayEventDispatcher.ts',
    minScore: 80,
  },
  messageLoadingStreaming: {
    title: '会话加载权威对账与恢复状态机 (Message Loading Streaming)',
    partialFile: true,
    mutate: ['packages/desktop/src/renderer/services/messageLoadingService.ts'],
    testFiles: ['packages/desktop/__tests__/unit/messageLoadingService.test.mjs'],
    buildCommand:
      'node scripts/gates/build-desktop-unit.mjs src/renderer/services/messageLoadingService.ts',
    minScore: 80,
  },
  multideviceHooks: {
    title: '多端协同状态钩子 (Presence Controller Hooks)',
    partialFile: true,
    mutate: [
      'packages/desktop/src/renderer/events/presenceController.ts',
    ],
    testFiles: [
      'packages/desktop/__tests__/unit/presenceController.test.mjs',
    ],
    buildCommand:
      'node scripts/gates/build-desktop-unit.mjs src/renderer/events/presenceController.ts',
    minScore: 85,
  },
  gatewayStreamingDispatch: {
    title: '网关流式事件动作分发 (Gateway Streaming Dispatch)',
    partialFile: true,
    mutate: ['packages/desktop/src/renderer/gateway/gatewayEventDispatcher.ts'],
    testFiles: [
      'packages/desktop/__tests__/unit/gatewayEventDispatcher.dispatch.test.mjs',
      'packages/desktop/__tests__/unit/liveStreamCoordinator.test.mjs',
    ],
    buildCommand:
      'node scripts/gates/build-desktop-unit.mjs src/renderer/gateway/gatewayEventDispatcher.ts',
    minScore: 82,
  },
  gatewayFrameAndReconnect: {
    title: '网关帧解析与重连续流 (Gateway Frame & Reconnect)',
    partialFile: true,
    mutate: [
      'packages/desktop/src/renderer/gateway/gatewayEventDispatcher.ts',
      'packages/desktop/src/renderer/gateway/liveStreamCoordinator.ts',
    ],
    testFiles: ['packages/desktop/__tests__/unit/gatewayEventDispatcher.reconnect.test.mjs'],
    buildCommand:
      'node scripts/gates/build-desktop-unit.mjs src/renderer/gateway/gatewayEventDispatcher.ts',
    minScore: 82,
  },
  relayNoise: {
    title: 'Relay Noise IK E2EE 握手与密文通道 (Relay Noise IK)',
    tier: 'tier0',
    mutate: ['packages/core/src/relay/noise.ts'],
    testFiles: [
      'packages/core/__tests__/relay/relay-core.test.mjs',
      'packages/core/__tests__/formal/relay-invariants-formal.test.mjs',
    ],
    buildCommand: 'npm run build:core',
    minScore: 80,
  },
  relayProto: {
    title: 'Relay Protobuf 帧编解码与 Varint 边界 (Relay Proto)',
    tier: 'tier0',
    mutate: ['packages/core/src/relay/proto.ts'],
    testFiles: ['packages/core/__tests__/relay/relay-core.test.mjs'],
    buildCommand: 'npm run build:core',
    minScore: 80,
  },
  relayTunnel: {
    title: 'Relay Yamux 隧道会话管理与恢复 (Relay Tunnel Manager)',
    tier: 'tier0',
    mutate: ['packages/core/src/relay/tunnelManager.ts'],
    testFiles: ['packages/core/__tests__/relay/relay-core.test.mjs'],
    buildCommand: 'npm run build:core',
    minScore: 80,
  },
  relayRouteArbitrator: {
    title: 'Relay 质量路由仲裁与健康探针 (Relay Route Arbitrator)',
    tier: 'tier0',
    mutate: ['packages/core/src/relay/routeArbitrator.ts'],
    testFiles: [
      'packages/core/__tests__/relay/route-arbitrator.test.mjs',
      'packages/core/__tests__/formal/relay-invariants-formal.test.mjs',
    ],
    buildCommand: 'npm run build:core',
    minScore: 80,
  },
  relayAccount: {
    title: 'Relay 账号认证、POP 刷新与凭据绑定 (Relay Account Client)',
    tier: 'tier0',
    mutate: ['packages/core/src/relay/accountClient.ts'],
    testFiles: ['packages/core/__tests__/relay/relay-account-client.test.mjs'],
    buildCommand: 'npm run build:core',
    minScore: 80,
  },
  relayInstallAccess: {
    title: 'Relay 准入锁定与直连一键安装判定 (Relay Install & Access Decision)',
    tier: 'tier0',
    mutate: ['packages/core/src/gateway/relayInstall.ts'],
    testFiles: [
      'packages/core/__tests__/gateway/relay-install.test.mjs',
      'packages/core/__tests__/formal/relay-install-access-formal.test.mjs',
    ],
    buildCommand: 'npm run build:core',
    minScore: 85,
  },
  telemetryClient: {
    title: '匿名遥测脱敏器与采样客户端 (Telemetry Client & Scrubber)',
    tier: 'tier1',
    mutate: [
      'packages/core/src/telemetry/client.ts',
      'packages/core/src/telemetry/scrubber.ts',
    ],
    testFiles: ['packages/core/__tests__/telemetry/scrubber-and-client.test.mjs'],
    buildCommand: 'npm run build:core',
    minScore: 80,
  },
  secretStore: {
    title: '桌面端凭据保险库加密与本地密钥隔离 (Desktop SecretStore)',
    tier: 'tier0',
    mutate: ['packages/desktop/src/main/secretStore.ts'],
    testFiles: ['packages/desktop/__tests__/unit/m1-1-security-and-cookie-pool.test.mjs'],
    buildCommand:
      'node scripts/gates/build-desktop-unit.mjs src/main/secretStore.ts src/main/gatewayCookiePool.ts src/main/debugPortPolicy.ts src/main/mediaStreamProtocol.ts src/main/ipc.ts=dist/main/ipc.cjs src/main/index.ts=dist/main/index.js src/preload/index.ts=dist/preload/index.js src/renderer/persistence/secretMigration.ts src/renderer/gateway/gatewayRegistryStore.ts src/renderer/services/settingsStorageHelpers.ts src/renderer/services/settingsGatewayActions.ts src/renderer/gateway/gatewayEventDispatcher.ts src/renderer/bootstrap/appBootstrap.ts',
    minScore: 80,
  },
  workspaceFs: {
    title: '桌面端工作区安全目录边界与 IPC 通道校验 (Workspace FS)',
    tier: 'tier0',
    mutate: ['packages/desktop/src/main/workspaceFs.ts'],
    testFiles: ['packages/desktop/__tests__/unit/workspaceFs.test.mjs'],
    buildCommand:
      'node scripts/gates/build-desktop-unit.mjs src/main/workspaceFs.ts src/main/ipc.ts=dist/main/ipc.cjs src/preload/index.ts=dist/preload/index.js',
    minScore: 80,
  },
  previewProtocol: {
    title: '桌面端安全预览特权协议沙盒与逃逸防护 (Preview Protocol)',
    tier: 'tier0',
    mutate: ['packages/desktop/src/main/previewProtocol.ts'],
    testFiles: ['packages/desktop/__tests__/unit/previewProtocol.test.mjs'],
    buildCommand: 'node scripts/gates/build-desktop-unit.mjs src/main/previewProtocol.ts',
    minScore: 80,
  },
  mediaStreamProtocol: {
    title: '桌面端零缓冲媒体流协议与 Range 206 防护 (Media Stream Protocol)',
    tier: 'tier0',
    mutate: ['packages/desktop/src/main/mediaStreamProtocol.ts'],
    testFiles: ['packages/desktop/__tests__/unit/mediaStreamProtocol.test.mjs'],
    buildCommand: 'node scripts/gates/build-desktop-unit.mjs src/main/mediaStreamProtocol.ts',
    minScore: 80,
  },
};
