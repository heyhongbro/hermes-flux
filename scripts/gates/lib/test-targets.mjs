/**
 * 测试目标清单（单一真值源）。
 *
 * 设计意图 (Why):
 *   `npm test`、`verify:formal`、执行量统计层与 CI 必须枚举同一批文件。
 *   若各自写一份 glob，就会出现「本地跑 156 个、CI 跑 126 个、统计层按第三份
 *   口径断言」的分裂，而这正是历史漏跑的成因。
 *
 * 防范的历史坑 (Pitfall):
 *   1. 脚本里写裸 glob（`packages/ui/__tests__/**\/*.test.mjs`）时，不带引号会被
 *      shell 展开。bash 默认关闭 globstar，`**` 退化成 `*`，只能命中一层子目录，
 *      于是 `packages/ui/__tests__` 根级 30 个文件在 ubuntu 上静默不跑。
 *      本模块用 Node 自己枚举文件，彻底绕开 shell 的 glob 语义差异。
 *   2. 目录改名后旧 glob 命中 0 个文件，`node --test` 仍退出 0。因此枚举结果
 *      必须交给 census 与声明下限比对，而不是"没报错就算过"。
 *
 * 约束与规则 (Rules):
 *   - 只做文件枚举，不执行任何测试，不产生副作用。
 *   - 返回 POSIX 风格仓库相对路径，跨平台一致。
 *   - 新增测试目录必须登记到 SUITES，禁止在脚本里另写 glob。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** 仓库根目录（scripts/gates/lib -> repo root 共 3 层） */
export const REPO_ROOT = path.resolve(HERE, '../../..');

/**
 * 测试套件登记表。
 *
 * `roots` 为要递归枚举的目录；`pattern` 为文件名判定；
 * `minFiles` 是文件数下限，用于拦截「目录改名导致静默漏跑」。
 * 下限只允许调高，调低必须在提交信息里给出理由。
 */
export const SUITES = {
  unit: {
    label: '单元与集成测试',
    roots: [
      'packages/core/__tests__',
      'packages/ui/__tests__',
      'packages/desktop/__tests__/unit',
      'packages/mobile/__tests__/unit',
      'scripts/__tests__',
    ],
    pattern: /\.test\.mjs$/,
    excludeDirs: ['formal'],
    // 实测 392 个（core + ui + desktop/unit + mobile/unit + scripts）。
    // 下限只允许调高：删测试或目录改名会让枚举变少，本层随即失败。
    minFiles: 390,
  },
  formal: {
    label: '形式化不变量',
    roots: ['packages/core/__tests__/formal'],
    pattern: /\.test\.mjs$/,
    excludeDirs: [],
    minFiles: 25,
  },
  windowsOs: {
    label: 'Windows OS 敏感测试集',
    roots: ['scripts/__tests__', 'packages/core/__tests__/fs'],
    files: [
      'packages/core/__tests__/session/deliverables.test.mjs',
      'packages/core/__tests__/session/message-attachments.test.mjs',
      'packages/core/__tests__/project/sessionProjectMatcher.test.mjs',
      'packages/core/__tests__/telemetry/scrubber-and-client.test.mjs',
      'packages/core/__tests__/formal/file-tree-formal.test.mjs',
      'packages/core/__tests__/formal/preview-resources-formal.test.mjs',
      'packages/mobile/__tests__/unit/adb-mobile-runner-onboarding.test.mjs',
      'packages/mobile/__tests__/unit/compat-1b-round28-android-telemetry-reload.test.mjs',
      'packages/mobile/__tests__/unit/android-signing-config.test.mjs',
      'packages/mobile/__tests__/unit/ios-signing-config.test.mjs',
      'packages/mobile/__tests__/unit/capacitor-bridge.test.mjs',
      'packages/ui/__tests__/debt-progress-reporter.test.mjs',
      'packages/ui/__tests__/gates-freeze-dry.test.mjs',
      'packages/ui/__tests__/skins-sot.test.mjs',
      'packages/ui/__tests__/activity-ink-polarity.test.mjs',
      'packages/ui/__tests__/layout.test.mjs',
      'packages/ui/__tests__/components/vendor-icon.test.mjs',
      'packages/ui/__tests__/pr3a-review-payoff.test.mjs',
      'packages/ui/__tests__/primitives-consumption.test.mjs',
      'packages/ui/__tests__/markdown-deliverables.test.mjs',
      'packages/desktop/__tests__/unit/mediaStreamProtocol.test.mjs',
      'packages/desktop/__tests__/unit/state-backup-store.test.mjs',
      'packages/desktop/__tests__/unit/power-events.test.mjs',
      'packages/desktop/__tests__/unit/previewProtocol.test.mjs',
      'packages/desktop/__tests__/unit/workspaceFs.test.mjs',
      'packages/desktop/__tests__/unit/m1-1-security-and-cookie-pool.test.mjs',
      'packages/desktop/__tests__/unit/app-updater.test.mjs',
      'packages/desktop/__tests__/unit/telemetry-store-and-service.test.mjs',
      'packages/desktop/__tests__/unit/telemetry-service-store-branches.test.mjs',
      'packages/desktop/__tests__/unit/desktop-signing-config.test.mjs',
      'packages/desktop/__tests__/unit/gateway-proxy-timeout.test.mjs',
      'packages/desktop/__tests__/unit/otp-challenge-window.test.mjs',
      'packages/desktop/__tests__/unit/system-locale.test.mjs',
      'packages/core/__tests__/relay/relay-review-risks-red.test.mjs',
      'packages/core/__tests__/relay/relay-transport-profile-compat.test.mjs',
      'packages/mobile/__tests__/unit/relay-review-risks-mobile-red.test.mjs',
      'packages/desktop/__tests__/unit/relay-account-resilience.test.mjs',
      'packages/desktop/__tests__/unit/control-plane-fetch.test.mjs',
      'packages/desktop/__tests__/unit/relay-account-service.test.mjs',
      'packages/desktop/__tests__/unit/relay-host-bridge.test.mjs',
      'packages/desktop/__tests__/unit/relay-review-risks-desktop-red.test.mjs',
      'packages/desktop/__tests__/unit/relay-wave3-runtime-resilience.test.mjs',
      'packages/desktop/__tests__/unit/window-control.test.mjs',
      'packages/desktop/__tests__/unit/window-state-broadcast.test.mjs',
      'packages/desktop/__tests__/unit/ws-reconnect-ticket-wiring.test.mjs',
      'packages/desktop/__tests__/unit/agent-switch-performance.test.mjs',
      'packages/desktop/__tests__/unit/file-viewer-transfer.test.mjs',
      'packages/desktop/__tests__/unit/zip-and-batch-download.test.mjs',
      'packages/desktop/__tests__/unit/mediaResolver.test.mjs',
      'packages/desktop/__tests__/unit/mediaResolver.multi-gateway.test.mjs',
      'packages/desktop/__tests__/unit/fileViewerPreviewAssets.test.mjs',
    ],
    pattern: /\.test\.mjs$/,
    excludeDirs: [],
    minFiles: 68,
  },
};

/** 递归枚举目录，返回仓库相对 POSIX 路径（已排序，保证跨平台稳定） */
export function listTestFiles(root, opts = {}) {
  const absRoot = path.join(REPO_ROOT, root);
  const pattern = opts.pattern ?? /\.test\.mjs$/;
  const excludeDirs = new Set(opts.excludeDirs ?? []);
  const out = [];
  if (!fs.existsSync(absRoot)) return out;

  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || excludeDirs.has(entry.name)) continue;
        walk(abs);
        continue;
      }
      if (!entry.isFile() || !pattern.test(entry.name)) continue;
      out.push(path.relative(REPO_ROOT, abs).split(path.sep).join('/'));
    }
  };
  walk(absRoot);
  return out.sort();
}

/** 按套件名枚举，返回去重后的文件清单 */
export function listSuiteFiles(suiteName) {
  const suite = SUITES[suiteName];
  if (!suite) throw new Error(`未登记的测试套件: ${suiteName}`);
  const set = new Set();
  for (const root of suite.roots ?? []) {
    for (const file of listTestFiles(root, { pattern: suite.pattern, excludeDirs: suite.excludeDirs })) {
      set.add(file);
    }
  }
  for (const file of suite.files ?? []) {
    const normalized = String(file || '').replace(/\\/g, '/').trim();
    if (normalized) set.add(normalized);
  }
  return [...set].sort();
}

/** 枚举全部单元/形式化测试文件及关联单测夹具文件，供门禁 testAware 通道静态巡检 */
export function listAllTestAndHelperFiles() {
  const set = new Set([
    ...listSuiteFiles('unit'),
    ...listSuiteFiles('formal'),
  ]);
  for (const root of SUITES.unit.roots) {
    for (const file of listTestFiles(root, { pattern: /\.mjs$/ })) {
      if (file.includes('/helpers/')) set.add(file);
    }
  }
  return [...set].sort();
}
