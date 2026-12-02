#!/usr/bin/env node
/**
 * 变异域注册表完整性门禁 CLI（Gate 0e · Mutation Domain Registry Check）
 *
 * 【用途】
 *   校验 `MUTATION_DOMAINS` 不含任何硬编码行号区间且全部路径真实存在：
 *   `node scripts/gates/mutation-fingerprints.mjs [--domain=<name>|--all] [--json]`
 *
 * 【为什么保留此命令入口 (Why)】
 *   保持 `npm run mutation:fingerprints` 作为 Gate 0e 统一入口，
 *   但把过去脆弱的「行号指纹对账」升级为「零行号注册表完整性守卫」：
 *   阻止任何人再把易漂移的 `:startLine-endLine` 写回注册表，同时提前拦截失效路径。
 */

import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { MUTATION_DOMAINS } from './lib/mutation-domains.mjs';
import {
  REPO_ROOT,
  assertMutationRegistryValid,
} from './lib/mutation-domain-alignment.mjs';

export { REPO_ROOT };

const C = {
  reset: '\u001b[0m',
  red: '\u001b[31m',
  green: '\u001b[32m',
  cyan: '\u001b[36m',
};

/** 解析 CLI 参数，拒绝未知、重复或互斥参数 */
export function parseCli(argv = process.argv.slice(2), domains = MUTATION_DOMAINS) {
  let json = false;
  let all = false;
  let domain = null;

  for (const arg of argv) {
    if (arg === '--json') {
      if (json) return { ok: false, error: '--json 重复' };
      json = true;
      continue;
    }
    if (arg === '--all') {
      if (all) return { ok: false, error: '--all 重复' };
      all = true;
      continue;
    }
    if (arg.startsWith('--domain=')) {
      if (domain !== null) return { ok: false, error: '--domain 重复' };
      const value = arg.slice('--domain='.length).trim();
      if (!value) return { ok: false, error: '--domain 不能为空' };
      if (!Object.hasOwn(domains, value)) {
        return { ok: false, error: `未知域: ${value}` };
      }
      domain = value;
      continue;
    }
    return { ok: false, error: `未知参数: ${arg}` };
  }

  if (all && domain !== null) return { ok: false, error: '--all 与 --domain 互斥' };
  return { ok: true, json, all, domain };
}

function main() {
  const req = parseCli();
  if (!req.ok) {
    console.error(`${C.red}✗ ${req.error}${C.reset}`);
    console.error('用法: node scripts/gates/mutation-fingerprints.mjs [--domain=<name>|--all] [--json]');
    process.exitCode = 1;
    return;
  }

  const targets = req.domain ? [req.domain] : Object.keys(MUTATION_DOMAINS);
  const res = assertMutationRegistryValid(targets, MUTATION_DOMAINS, { repoRoot: REPO_ROOT });

  if (req.json) {
    console.log(
      JSON.stringify(
        {
          ok: res.ok,
          checkedDomains: targets.length,
          hardcodedLineRanges: res.problems.filter((p) => p.reason === 'hardcoded-line-range').length,
          missingPaths: res.problems.filter((p) => p.reason === 'missing-mutate-file' || p.reason === 'missing-test-file').length,
          problems: res.problems,
        },
        null,
        2,
      ),
    );
    if (!res.ok) process.exitCode = 1;
    return;
  }

  if (!res.ok) {
    console.error(`${C.red}✗ 变异域注册表完整性校验失败:${C.reset}`);
    console.error(res.message);
    process.exitCode = 1;
    return;
  }

  console.log(
    `${C.green}✓ 变异域注册表完整性校验通过（${targets.length} 个域，0 处硬编码行号，0 处失效路径）${C.reset}`,
  );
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
