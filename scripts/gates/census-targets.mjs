#!/usr/bin/env node
/**
 * 测试目标枚举自检（CI 前置，不执行测试）。
 *
 * 设计意图 (Why):
 *   在跑任何测试之前先证明「该跑的文件都被枚举到了」。把这一步与真正的执行
 *   分开，是因为两类失败的定位成本差一个量级：枚举少了是 glob 写错或目录改了，
 *   跑失败了是代码有问题。混在一起时，前者会伪装成后者。
 *
 * 防范的历史坑 (Pitfall):
 *   bash 默认关闭 globstar 时 `**` 退化为 `*`，只能命中一层子目录。
 *   本项目 `packages/ui/__tests__` 有 30 个根级测试文件，在 ubuntu runner 上
 *   曾整套静默不跑而退出码仍为 0。因此这里显式断言根级文件数。
 *
 * 约束与规则 (Rules):
 *   只读枚举，不执行测试，不产生产物。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listSuiteFiles, SUITES, REPO_ROOT } from './lib/test-targets.mjs';

const OS_SENSITIVE_PATTERN =
  /node:child_process|mkdtempSync|writeFileSync|rmSync|symlink|process\.platform|packages\/desktop\/dist\/main\//;

/**
 * 显式豁免登记：非 windowsOs 套件成员的 OS-API 命中（必须逐条注明正当理由）。
 */
export const WINDOWS_OS_DRIFT_ALLOWLIST = new Set([
  // 需外部真实 Python 网关（HERMES_GATEWAY_PYTHON + HERMES_GATEWAY_REPO）；无凭据时整文件 skip，不兼容 windowsOs 的 SKIP_BUDGET=0
  'packages/core/__tests__/rpc/live-gateway-real.test.mjs',
]);

/**
 * 检查所有 unit/formal 中命中 OS 敏感特征的文件是否均已登记到 SUITES.windowsOs，防止新增跨平台测试遗漏 Windows 回归。
 */
export function checkWindowsOsDrift(repoRoot = REPO_ROOT) {
  const windowsSet = new Set(listSuiteFiles('windowsOs'));
  const candidateSet = new Set([...listSuiteFiles('unit'), ...listSuiteFiles('formal')]);
  const unregistered = [];

  for (const rel of [...candidateSet].sort()) {
    if (windowsSet.has(rel) || WINDOWS_OS_DRIFT_ALLOWLIST.has(rel)) continue;
    const abs = path.join(repoRoot, rel);
    if (!fs.existsSync(abs)) continue;
    const content = fs.readFileSync(abs, 'utf8');
    if (OS_SENSITIVE_PATTERN.test(content)) {
      unregistered.push(rel);
    }
  }

  return { ok: unregistered.length === 0, unregistered };
}

function main() {
  let failed = 0;

  for (const [name, suite] of Object.entries(SUITES)) {
    const files = listSuiteFiles(name);
    const problems = [];

    if (files.length < suite.minFiles) {
      problems.push(`枚举到 ${files.length} 个文件，低于登记下限 ${suite.minFiles}`);
    }

    /**
     * 根级文件回归守卫：这是 glob 退化的最直接症状。
     * 只在 unit 套件上断言，因为只有它含 `packages/ui/__tests__` 这种大根级目录。
     */
    if (name === 'unit') {
      const uiRoot = files.filter((f) => /^packages\/ui\/__tests__\/[^/]+\.test\.mjs$/.test(f));
      if (uiRoot.length < 25) {
        problems.push(`packages/ui/__tests__ 根级只枚举到 ${uiRoot.length} 个文件（应 >= 25，疑似 globstar 退化）`);
      }
    }

    /** 枚举出的文件必须真实存在，防止把已删除路径算进下限 */
    const missing = files.filter((f) => !fs.existsSync(path.join(REPO_ROOT, f)));
    if (missing.length > 0) {
      problems.push(`枚举结果含 ${missing.length} 个不存在的文件: ${missing.slice(0, 3).join(', ')}`);
    }

    if (problems.length > 0) {
      failed += 1;
      console.error(`✘ [${suite.label}] ${files.length} 个文件`);
      for (const p of problems) console.error(`   · ${p}`);
    } else {
      console.log(`✔ [${suite.label}] ${files.length} 个文件（下限 ${suite.minFiles}）`);
    }
  }

  const drift = checkWindowsOsDrift(REPO_ROOT);
  if (!drift.ok) {
    failed += 1;
    console.error(`✘ [Windows OS 漂移守卫] 发现 ${drift.unregistered.length} 个 OS 敏感测试未登记到 SUITES.windowsOs：`);
    for (const f of drift.unregistered) console.error(`   · ${f}`);
  } else {
    console.log('✔ [Windows OS 漂移守卫] 所有 OS 敏感测试已登记到 SUITES.windowsOs');
  }

  if (failed > 0) {
    console.error('\n测试目标枚举自检失败：这不是测试失败，而是「目标集合本身不完整」。');
    process.exitCode = 1;
  } else {
    console.log('\n✔ 测试目标枚举自检通过');
    process.exitCode = 0;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
