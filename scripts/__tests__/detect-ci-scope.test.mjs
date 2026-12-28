import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyCiScope, classifyWorkflowScopes, isDocsOnlyPath } from '../gates/detect-ci-scope.mjs';

test('docs-only 改动返回 docs 且关闭全部 E2E 开关', () => {
  assert.equal(isDocsOnlyPath('README.md'), true);
  assert.equal(isDocsOnlyPath('docs/ci-architecture.md'), true);
  const res = classifyWorkflowScopes(['README.md', 'docs/ci-architecture.md'], { eventName: 'pull_request' });
  assert.equal(res.scope, 'docs');
  assert.equal(res.docs_only, true);
  assert.equal(res.e2e_browser, false);
  assert.equal(res.e2e_real_gateway, false);
  assert.equal(res.e2e_desktop, false);
  assert.equal(res.e2e_macos, false);
  assert.equal(res.e2e_android, false);
  assert.equal(res.e2e_ios, false);
  assert.equal(res.ui_preview, false);
});

test('非 PR 或空文件列表 fail-closed 返回 full 且开启全部 E2E', () => {
  assert.equal(classifyCiScope([], { eventName: 'pull_request' }), 'full');
  const pushScopes = classifyWorkflowScopes(['README.md'], { eventName: 'push' });
  assert.equal(pushScopes.scope, 'full');
  assert.equal(pushScopes.e2e_real_gateway, true);
  assert.equal(pushScopes.e2e_macos, true);
  assert.equal(pushScopes.e2e_ios, true);
});

test('REAL_GATEWAY_PATTERNS 必须命中网关核心渲染与缓存合流模块', () => {
  const realGatewayFiles = [
    'packages/desktop/src/renderer/gateway/gatewayEventDispatcher.ts',
    'packages/desktop/src/renderer/state/appState.ts',
    'packages/desktop/src/renderer/bootstrap/appBootstrap.ts',
    'packages/desktop/src/renderer/services/profileManagementService.ts',
    'packages/desktop/src/renderer/services/sessionOperationService.ts',
    'packages/desktop/src/renderer/services/settingsDataService.ts',
    'packages/desktop/src/renderer/services/settingsGatewayActions.ts',
    'packages/desktop/src/renderer/services/messageResolver.ts',
    'packages/core/src/cache/cacheMerge.ts',
    'packages/core/src/coalesce/tokenCoalescer.ts',
    'packages/core/src/agent/subagentStore.ts',
  ];
  for (const file of realGatewayFiles) {
    const res = classifyWorkflowScopes([file], { eventName: 'pull_request' });
    assert.equal(res.e2e_real_gateway, true, `Expected e2e_real_gateway=true for ${file}`);
  }
  const unrelated = classifyWorkflowScopes(['packages/desktop/src/renderer/styles.css'], { eventName: 'pull_request' });
  assert.equal(unrelated.e2e_real_gateway, true);
});

test('MACOS_E2E_PATTERNS 必须命中主进程桥接、core relay/rpc、onboarding 与锁文件', () => {
  const macMainFiles = [
    'controlPlaneFetch',
    'relayHostBridge',
    'relayAccountService',
    'nodeBinaryWsTransport',
    'gatewayCookiePool',
    'stateBackupStore',
    'otpChallengeWindow',
    'telemetryStore',
    'logFile',
    'mediaStreamProtocol',
    'previewProtocol',
    'workspaceFs',
  ].map((name) => `packages/desktop/src/main/${name}.ts`);

  const macOtherFiles = [
    'packages/core/src/relay/noise.ts',
    'packages/core/src/rpc/client.ts',
    'packages/desktop/src/renderer/state/appState.ts',
    'packages/desktop/src/renderer/bootstrap/appBootstrap.ts',
    'packages/ui/src/components-react/onboarding/GatewayOnboardingFlow.tsx',
    'package-lock.json',
  ];

  for (const file of [...macMainFiles, ...macOtherFiles]) {
    const res = classifyWorkflowScopes([file], { eventName: 'pull_request' });
    assert.equal(res.e2e_macos, true, `Expected e2e_macos=true for ${file}`);
  }
});

test('IOS_E2E_PATTERNS 必须命中共享状态引导、构建入口与根依赖清单', () => {
  const iosFiles = [
    'packages/desktop/src/renderer/state/appState.ts',
    'packages/desktop/src/renderer/bootstrap/appBootstrap.ts',
    'packages/desktop/src/renderer/index.ts',
    'packages/desktop/scripts/build.mjs',
    'packages/core/src/index.ts',
    'packages/ui/src/index.ts',
    'package.json',
    'package-lock.json',
  ];
  for (const file of iosFiles) {
    const res = classifyWorkflowScopes([file], { eventName: 'pull_request' });
    assert.equal(res.e2e_ios, true, `Expected e2e_ios=true for ${file}`);
  }
});

test('门禁自身与 CI 编排文件改动必须触发对应全量 E2E 范围', () => {
  for (const gateFile of ['scripts/gates/detect-ci-scope.mjs', 'scripts/gates/lib/test-targets.mjs']) {
    const res = classifyWorkflowScopes([gateFile], { eventName: 'pull_request' });
    assert.equal(res.e2e_browser, true, `${gateFile} -> e2e_browser`);
    assert.equal(res.e2e_real_gateway, true, `${gateFile} -> e2e_real_gateway`);
    assert.equal(res.e2e_desktop, true, `${gateFile} -> e2e_desktop`);
    assert.equal(res.e2e_macos, true, `${gateFile} -> e2e_macos`);
    assert.equal(res.e2e_android, true, `${gateFile} -> e2e_android`);
    assert.equal(res.e2e_ios, true, `${gateFile} -> e2e_ios`);
    assert.equal(res.ui_preview, true, `${gateFile} -> ui_preview`);
  }

  const nightlyRes = classifyWorkflowScopes(['.github/workflows/nightly.yml'], { eventName: 'pull_request' });
  assert.equal(nightlyRes.e2e_real_gateway, true);
  assert.equal(nightlyRes.e2e_desktop, true);
  assert.equal(nightlyRes.e2e_macos, true);
  assert.equal(nightlyRes.e2e_android, true);
  assert.equal(nightlyRes.e2e_ios, true);

  // 非视觉 renderer / ui/lib / mobile bridge 改动不应触发 ui_preview（杜绝 0 截图死锁）
  for (const nonVisualFile of [
    'packages/desktop/src/renderer/services/kanbanService.ts',
    'packages/desktop/src/renderer/cache/DesktopCacheStore.ts',
    'packages/ui/src/lib/utils.ts',
    'packages/mobile/src/capacitor-bridge.ts',
  ]) {
    const res = classifyWorkflowScopes([nonVisualFile], { eventName: 'pull_request' });
    assert.equal(res.ui_preview, false, `Expected ui_preview=false for nonVisual ${nonVisualFile}`);
  }

  // scene-map 与 verify-ui-preview-coverage 自触发 ui_preview
  for (const previewSelfFile of [
    'scripts/preview/scene-map.mjs',
    'scripts/gates/verify-ui-preview-coverage.mjs',
    'packages/desktop/src/renderer/index.html',
    'packages/desktop/src/renderer/styles.css',
  ]) {
    const res = classifyWorkflowScopes([previewSelfFile], { eventName: 'pull_request' });
    assert.equal(res.ui_preview, true, `Expected ui_preview=true for ${previewSelfFile}`);
  }
});
