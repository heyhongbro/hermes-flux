#!/usr/bin/env node
/**
 * CI 变更范围分级探针（docs-only 快速通道分流器）
 *
 * 【设计意图 (Why)】
 *   纯文档 / 开源声明 / 示例模板 PR（如只改 README、LICENSE、docs/*.md）无需拉起
 *   Windows Runner 与全量 286+ 测试及 Stryker 变异回归，在保证合规与门禁前提下节省 CI 等待。
 *   任何源码、单测、构建配置、脚本或 workflow 本身改动一律安全落回 `full` 全量矩阵。
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvePreviewRouting } from '../preview/scene-map.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '../..');

export function isDocsOnlyPath(rel) {
  const p = String(rel || '').replace(/\\/g, '/').trim();
  if (!p) return false;
  if (/^README(?:\.[A-Za-z0-9-]+)?\.md$/.test(p)) return true;
  if (
    p === 'AGENTS.md' ||
    p === 'LESSONS.md' ||
    p === 'CONTRIBUTING.md' ||
    p === '.github/PULL_REQUEST_TEMPLATE.md' ||
    p === 'LICENSE' ||
    p === '.env.example'
  ) {
    return true;
  }
  if (/^packages\/mobile\/.*\.example$/.test(p)) return true;
  if (/^docs\/.*\.md$/.test(p)) return true;
  if (p === 'docs/invariants.json') return true;
  return false;
}

const normalizeRelPath = (rel) => String(rel || '').replace(/\\/g, '/').trim();

const matchesAnyPattern = (file, patterns) => patterns.some((p) => (p instanceof RegExp ? p.test(file) : file === p));

const SHARED_BUILD_AND_LINK_PATTERNS = [
  'package.json',
  'package-lock.json',
  /^tsconfig[^/]*\.json$/,
  /^packages\/[^/]+\/package\.json$/,
  /^packages\/[^/]+\/tsconfig[^/]*\.json$/,
  'scripts/gates/verify-workspace-links.mjs',
];

const GATE_SELF_TRIGGER_PATTERNS = [
  'scripts/gates/detect-ci-scope.mjs',
  'scripts/gates/lib/test-targets.mjs',
];

export const REAL_GATEWAY_PATTERNS = [
  /^packages\/core\/src\/(?:gateway|rpc|relay|models|profile|session|turn|cache|coalesce|agent|interactive)\//,
  'packages/core/src/index.ts',
  'scripts/start-browser-live.mjs',
  /^scripts\/lib\//,
  /^packages\/desktop\/src\/renderer\/(?:stream|gateway|completion|mobile)\//,
  'packages/desktop/src/renderer/index.ts',
  'packages/desktop/src/renderer/renderCoordinator.ts',
  'packages/desktop/src/renderer/slashVisibility.ts',
  'packages/desktop/src/renderer/slashCatalog.ts',
  'packages/desktop/src/renderer/mentionToken.ts',
  'packages/desktop/src/renderer/interactiveWiring.ts',
  'packages/desktop/src/renderer/state/appState.ts',
  'packages/desktop/src/renderer/bootstrap/appBootstrap.ts',
  'packages/desktop/src/renderer/services/automationService.ts',
  'packages/desktop/src/renderer/services/automationMount.ts',
  'packages/desktop/src/renderer/services/interactivePromptService.ts',
  'packages/desktop/src/renderer/services/turnExecutionService.ts',
  'packages/desktop/src/renderer/services/messageLoadingService.ts',
  'packages/desktop/src/renderer/services/profileManagementService.ts',
  'packages/desktop/src/renderer/services/sessionOperationService.ts',
  'packages/desktop/src/renderer/services/settingsDataService.ts',
  'packages/desktop/src/renderer/services/settingsGatewayActions.ts',
  'packages/desktop/src/renderer/services/messageResolver.ts',
  /^packages\/desktop\/src\/renderer\/providerAdmin[^/]*\.ts$/,
  'packages/desktop/src/renderer/events/conversationStreamController.ts',
  'packages/desktop/src/renderer/events/inputDockController.ts',
  'packages/desktop/src/renderer/events/slashCommandRunner.ts',
  'packages/ui/src/components-react/onboarding/GatewayOnboardingDirectForm.tsx',
  'packages/desktop/scripts/build.mjs',
  /^packages\/ui\/src\/components-react\/(?:onboarding|settings|automation|mobile|learning|interactive|input-dock)\//,
  /^packages\/ui\/src\/components-react\/LeftRail/,
  'packages/ui/src/index.ts',
  /^e2e\/l3\//,
  ...SHARED_BUILD_AND_LINK_PATTERNS,
  ...GATE_SELF_TRIGGER_PATTERNS,
  '.github/workflows/e2e-common.yml',
  '.github/workflows/nightly.yml',
];

const DESKTOP_E2E_PATTERNS = [
  /^packages\/desktop\//,
  /^packages\/core\/src\/(?:relay|rpc|fs|update|gateway|pal|telemetry)\//,
  'packages/core/src/index.ts',
  /^packages\/ui\/src\//,
  /^scripts\/e2e\/run-electron-[^/]+\.mjs$/,
  /^e2e\/l3\/harness\//,
  ...SHARED_BUILD_AND_LINK_PATTERNS,
  ...GATE_SELF_TRIGGER_PATTERNS,
  '.github/workflows/e2e-os-shells.yml',
  '.github/workflows/nightly.yml',
];

const MACOS_E2E_PATTERNS = [
  /^packages\/desktop\/src\/main\/(?:index|window|windowControl|systemLocale|ipc|secretStore|tray|powerEvents|appUpdater|controlPlaneFetch|relayHostBridge|relayAccountService|nodeBinaryWsTransport|gatewayCookiePool|stateBackupStore|otpChallengeWindow|telemetryStore|logFile|mediaStreamProtocol|previewProtocol|workspaceFs)\.ts$/,
  /^packages\/desktop\/src\/preload\//,
  /^packages\/desktop\/build\//,
  'packages/desktop/electron-builder.json',
  /^packages\/desktop\/scripts\/(?:package-mac|desktop-signing-config)\.mjs$/,
  'packages/desktop/src/renderer/state/appState.ts',
  'packages/desktop/src/renderer/bootstrap/appBootstrap.ts',
  /^packages\/core\/src\/(?:relay|rpc|i18n)\//,
  /^packages\/ui\/src\/i18n\//,
  /^packages\/ui\/src\/components-react\/onboarding\//,
  /^scripts\/e2e\/run-electron-[^/]+\.mjs$/,
  'package.json',
  'package-lock.json',
  ...GATE_SELF_TRIGGER_PATTERNS,
  '.github/workflows/e2e-os-shells.yml',
  '.github/workflows/nightly.yml',
];

const ANDROID_E2E_PATTERNS = [
  /^packages\/mobile\//,
  /^packages\/ui\/src\/components-react\/(?:mobile|onboarding|settings)\//,
  /^packages\/ui\/src\/(?:i18n|styles)\//,
  'packages/ui/src/index.ts',
  'packages/desktop/src/renderer/index.ts',
  'packages/desktop/src/renderer/index.html',
  'packages/desktop/src/renderer/styles.css',
  /^packages\/desktop\/src\/renderer\/(?:mobile|gateway|bootstrap)\//,
  'packages/desktop/src/renderer/state/appState.ts',
  'packages/desktop/src/renderer/services/settingsGatewayActions.ts',
  'packages/ui/src/components-react/onboarding/GatewayOnboardingDirectForm.tsx',
  /^packages\/desktop\/src\/renderer\/services\/settings[^/]*Actions\.ts$/,
  'packages/desktop/scripts/build.mjs',
  /^packages\/core\/src\/(?:relay|rpc|gateway|pal|i18n)\//,
  'packages/core/src/index.ts',
  'e2e/l3/harness/relay-e2e-stack.mjs',
  'e2e/l3/harness/ephemeral-gateway-harness.mjs',
  'e2e/l3/harness/wan-shaper-proxy.mjs',
  ...SHARED_BUILD_AND_LINK_PATTERNS,
  ...GATE_SELF_TRIGGER_PATTERNS,
  '.github/workflows/e2e-os-shells.yml',
  '.github/workflows/nightly.yml',
];

const IOS_E2E_PATTERNS = [
  /^packages\/mobile\/ios\//,
  /^packages\/mobile\/capacitor\.config\.[^/]+$/,
  'packages/mobile/package.json',
  /^packages\/mobile\/scripts\/(?:prepare-assets|build-ios|ios-signing-config)\.mjs$/,
  /^packages\/mobile\/src\//,
  /^packages\/core\/src\/i18n\//,
  /^packages\/ui\/src\/i18n\//,
  'packages/ui/src/index.ts',
  'packages/core/src/index.ts',
  'packages/desktop/src/renderer/state/appState.ts',
  'packages/desktop/src/renderer/bootstrap/appBootstrap.ts',
  'packages/desktop/src/renderer/index.ts',
  'packages/desktop/scripts/build.mjs',
  'package.json',
  'package-lock.json',
  'scripts/e2e/run-ios-sim-locale-e2e.mjs',
  'scripts/e2e/run-ios-sim-relay-e2e.mjs',
  'e2e/l3/harness/relay-e2e-stack.mjs',
  'e2e/l3/harness/ephemeral-gateway-harness.mjs',
  'e2e/l3/harness/wan-shaper-proxy.mjs',
  ...GATE_SELF_TRIGGER_PATTERNS,
  '.github/workflows/e2e-os-shells.yml',
  '.github/workflows/nightly.yml',
];

const UI_PREVIEW_SELF_TRIGGER_PATTERNS = [
  ...GATE_SELF_TRIGGER_PATTERNS,
  'scripts/preview/scene-map.mjs',
  'scripts/gates/verify-ui-preview-coverage.mjs',
  '.github/workflows/pr-ui-preview.yml',
];

/**
 * 纯函数：根据改动文件列表与事件类型，计算全部分流输出（fail-closed：非 PR 或空列表一律全开）。
 */
export function classifyWorkflowScopes(changedFiles = [], { eventName = 'pull_request' } = {}) {
  const files = Array.isArray(changedFiles) ? changedFiles.map(normalizeRelPath).filter(Boolean) : [];
  if (eventName !== 'pull_request' || files.length === 0) {
    return {
      scope: 'full',
      docs_only: false,
      e2e_browser: true,
      e2e_real_gateway: true,
      e2e_desktop: true,
      e2e_macos: true,
      e2e_android: true,
      e2e_ios: true,
      ui_preview: true,
    };
  }

  const docsOnly = files.every(isDocsOnlyPath);
  if (docsOnly) {
    return {
      scope: 'docs',
      docs_only: true,
      e2e_browser: false,
      e2e_real_gateway: false,
      e2e_desktop: false,
      e2e_macos: false,
      e2e_android: false,
      e2e_ios: false,
      ui_preview: false,
    };
  }

  return {
    scope: 'full',
    docs_only: false,
    e2e_browser: true,
    // 非纯文档 PR 一律强制运行真实 Docker Hermes Gateway 闭环 E2E，防止协议漂移或前端写操作回归漏过
    e2e_real_gateway: files.some((f) => matchesAnyPattern(f, REAL_GATEWAY_PATTERNS)) || true,
    e2e_desktop: files.some((f) => matchesAnyPattern(f, DESKTOP_E2E_PATTERNS)),
    e2e_macos: files.some((f) => matchesAnyPattern(f, MACOS_E2E_PATTERNS)),
    e2e_android: files.some((f) => matchesAnyPattern(f, ANDROID_E2E_PATTERNS)),
    e2e_ios: files.some((f) => matchesAnyPattern(f, IOS_E2E_PATTERNS)),
    ui_preview:
      resolvePreviewRouting(files).shouldRunUiPreview ||
      files.some((f) => matchesAnyPattern(f, UI_PREVIEW_SELF_TRIGGER_PATTERNS)),
  };
}

/**
 * 纯函数：判断 CI 运行范围应当为 `'docs'`（纯文档快速检查）还是 `'full'`（全量矩阵）。
 */
export function classifyCiScope(changedFiles = [], { eventName = 'pull_request' } = {}) {
  return classifyWorkflowScopes(changedFiles, { eventName }).scope;
}

function main() {
  const eventName = process.env.GITHUB_EVENT_NAME || '';
  const baseRefRaw = (process.env.GITHUB_BASE_REF || '').trim();
  let scopes = classifyWorkflowScopes([], { eventName });
  let reason = `event=${eventName || 'local'}`;

  if (eventName === 'pull_request' && baseRefRaw) {
    const baseRef = baseRefRaw.startsWith('origin/') ? baseRefRaw : `origin/${baseRefRaw}`;
    try {
      const out = execFileSync('git', ['diff', '--name-only', `${baseRef}...HEAD`], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
      });
      const files = out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      scopes = classifyWorkflowScopes(files, { eventName });
      reason = `${files.length} changed file(s) vs ${baseRef}`;
    // gate-degrade: 若 CI 获取 PR diff 失败，必须安全退回到 full 全量门禁，禁止静默降级跳过检验
    } catch (err) {
      scopes = classifyWorkflowScopes([], { eventName: '' });
      reason = `git diff failed (${err.message}); defaulting to full`;
    }
  }

  const outputPath = (process.env.GITHUB_OUTPUT || '').trim();
  if (outputPath) {
    const lines = Object.entries(scopes).map(([k, v]) => `${k}=${v}`).join('\n');
    fs.appendFileSync(outputPath, `${lines}\n`, 'utf8');
  }
  console.log(`[ci-scope] ${Object.entries(scopes).map(([k, v]) => `${k}=${v}`).join(' ')} (${reason})`);
}

function isMainEntry() {
  if (!process.argv[1]) return false;
  const entry = path.resolve(process.argv[1]);
  if (!fs.existsSync(entry)) return false;
  return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
}

if (isMainEntry()) {
  main();
}
