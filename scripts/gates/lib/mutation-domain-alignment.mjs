/**
 * 变异域注册表完整性校验（Mutation Domain Registry Validator）
 *
 * 【设计意图 (Why)】
 *   历史上域注册表硬编码了 `path:startLine-endLine`，只要源码在区间上方增删几行就会漂移，
 *   需要不断维护 `mutation-domain-fingerprints.json` 来防误测。
 *   切换为「Git Diff 增量行自动计算变异范围」后，注册表只声明整文件与关联测试，
 *   彻底消灭硬编码行号维护税。
 *
 * 【规则 (Rules)】
 *   - 严禁在 `MUTATION_DOMAINS` 中出现硬编码 `:start-end` 行号区间；
 *   - `mutate` 与 `testFiles` 必须非空，且全部非通配符文件路径必须在仓库中真实存在；
 *   - `minScore` 必须为 `[0, 100]` 范围内的有限数字，`buildCommand` 必须非空；
 *   - 校验失败一律 fail-closed，绝不静默跳过。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LIB_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(LIB_DIR, '../../..');

const LINE_RANGE_SUFFIX_RE = /:(\d+)(?::\d+)?(?:-(\d+)(?::\d+)?)?$/;
const GLOB_META_RE = /[*?[\]]/;

const toPosix = (p) => String(p).replace(/\\/g, '/');

/** 判断一条 mutate 声明是否携带了硬编码行/列区间后缀 */
export function hasLineRangeSpec(spec) {
  if (typeof spec !== 'string') return false;
  const trimmed = spec.trim();
  if (!trimmed || trimmed.startsWith('!')) return false;
  return LINE_RANGE_SUFFIX_RE.test(toPosix(trimmed));
}

function stripLeadingNegation(spec) {
  const trimmed = String(spec ?? '').trim();
  return trimmed.startsWith('!') ? trimmed.slice(1).trim() : trimmed;
}

/** 校验单个变异域注册项配置完整性与路径存在性 */
export function validateDomainRegistryEntry(domain, cfg, repoRoot = REPO_ROOT) {
  const problems = [];
  if (!cfg || typeof cfg !== 'object') {
    problems.push({
      domain,
      spec: null,
      reason: 'invalid-config',
      detail: '域配置必须是对象',
    });
    return { ok: false, problems };
  }

  if (!Array.isArray(cfg.mutate) || cfg.mutate.length === 0) {
    problems.push({
      domain,
      spec: null,
      reason: 'invalid-config',
      detail: 'mutate 必须是非空数组',
    });
  } else {
    for (const rawSpec of cfg.mutate) {
      if (typeof rawSpec !== 'string' || !rawSpec.trim()) {
        problems.push({
          domain,
          spec: String(rawSpec ?? ''),
          reason: 'invalid-config',
          detail: 'mutate 条目必须是非空字符串',
        });
        continue;
      }
      if (hasLineRangeSpec(rawSpec)) {
        problems.push({
          domain,
          spec: rawSpec,
          reason: 'hardcoded-line-range',
          detail: '禁止在 MUTATION_DOMAINS 中硬编码行号区间（请改用整文件路径，由 Git Diff 动态计算增量区间）',
        });
        continue;
      }
      if (rawSpec.trim().startsWith('!')) continue;
      const rel = toPosix(stripLeadingNegation(rawSpec));
      if (GLOB_META_RE.test(rel)) continue;
      if (!fs.existsSync(path.join(repoRoot, rel))) {
        problems.push({
          domain,
          spec: rawSpec,
          reason: 'missing-mutate-file',
          detail: `源码文件不存在: ${rel}`,
        });
      }
    }
  }

  if (!Array.isArray(cfg.testFiles) || cfg.testFiles.length === 0) {
    problems.push({
      domain,
      spec: null,
      reason: 'invalid-config',
      detail: 'testFiles 必须是非空数组',
    });
  } else {
    for (const rawTest of cfg.testFiles) {
      if (typeof rawTest !== 'string' || !rawTest.trim()) {
        problems.push({
          domain,
          spec: String(rawTest ?? ''),
          reason: 'invalid-config',
          detail: 'testFiles 条目必须是非空字符串',
        });
        continue;
      }
      const rel = toPosix(rawTest.trim());
      if (GLOB_META_RE.test(rel)) continue;
      if (!fs.existsSync(path.join(repoRoot, rel))) {
        problems.push({
          domain,
          spec: rawTest,
          reason: 'missing-test-file',
          detail: `测试文件不存在: ${rel}`,
        });
      }
    }
  }

  if (typeof cfg.minScore !== 'number' || !Number.isFinite(cfg.minScore) || cfg.minScore < 0 || cfg.minScore > 100) {
    problems.push({
      domain,
      spec: null,
      reason: 'invalid-min-score',
      detail: `minScore 必须是 [0, 100] 内的有限数字，当前值: ${String(cfg.minScore)}`,
    });
  }

  if (typeof cfg.buildCommand !== 'string' || !cfg.buildCommand.trim()) {
    problems.push({
      domain,
      spec: null,
      reason: 'invalid-config',
      detail: 'buildCommand 必须是非空字符串',
    });
  }

  if (cfg.tier !== undefined && cfg.tier !== 'tier0' && cfg.tier !== 'tier1' && cfg.tier !== 'tier2') {
    problems.push({
      domain,
      spec: null,
      reason: 'invalid-config',
      detail: `tier 必须是 'tier0'、'tier1' 或 'tier2'，当前值: ${String(cfg.tier)}`,
    });
  }

  if (
    cfg.excludedMutations !== undefined &&
    (!Array.isArray(cfg.excludedMutations) ||
      cfg.excludedMutations.some((item) => typeof item !== 'string' || !item.trim()))
  ) {
    problems.push({
      domain,
      spec: null,
      reason: 'invalid-config',
      detail: 'excludedMutations 必须是非空字符串数组',
    });
  }

  return { ok: problems.length === 0, problems };
}

/** 校验整份变异域注册表 */
export function validateMutationRegistry(domains, repoRoot = REPO_ROOT) {
  const problems = [];
  if (!domains || typeof domains !== 'object') {
    return {
      ok: false,
      problems: [{ domain: '(registry)', spec: null, reason: 'invalid-config', detail: '注册表对象无效' }],
    };
  }
  for (const [name, cfg] of Object.entries(domains)) {
    const res = validateDomainRegistryEntry(name, cfg, repoRoot);
    problems.push(...res.problems);
  }
  return { ok: problems.length === 0, problems };
}

/** 将注册表校验问题格式化为人类可读的多行诊断文本 */
export function formatRegistryValidationReport(problems) {
  const lines = [];
  for (const p of problems) {
    lines.push(`  ✗ [${p.domain}] ${p.spec ?? '(config)'}`);
    lines.push(`      原因: ${p.reason} — ${p.detail}`);
  }
  return lines.join('\n');
}

/** 门禁入口：校验指定域集合的注册表完整性（fail-closed） */
export function assertMutationRegistryValid(domainNames, domains, opts = {}) {
  const repoRoot = opts.repoRoot ?? REPO_ROOT;
  const problems = [];
  for (const name of domainNames) {
    const cfg = domains?.[name];
    if (!cfg) {
      problems.push({
        domain: name,
        spec: null,
        reason: 'unknown-domain',
        detail: `未知变异域: ${name}`,
      });
      continue;
    }
    const res = validateDomainRegistryEntry(name, cfg, repoRoot);
    problems.push(...res.problems);
  }
  return {
    ok: problems.length === 0,
    problems,
    message: problems.length > 0 ? formatRegistryValidationReport(problems) : '',
  };
}
