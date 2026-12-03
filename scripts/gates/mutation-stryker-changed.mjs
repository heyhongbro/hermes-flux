#!/usr/bin/env node
/**
 * 基于 PR / 分支 Git Diff 的真增量 Stryker 变异测试调度器
 *
 * 【设计意图 (Why)】
 *   不再依赖域注册表里脆弱的硬编码 `path:startLine-endLine`：
 *   1. PR / 分支改动了哪个源码文件的哪些行（`git diff --unified=0`），就只针对这些
 *      `file:hunkStart-hunkEnd` 增量行跑 Stryker 变异测试；
 *   2. 已登记域的源码直接复用其权威 `testFiles` 与 `buildCommand`；未登记域的源码
 *      自动按包发现关联单测并生成增量变异目标，彻底覆盖新增/未注册文件；
 *   3. 若 PR **只改测试文件不改源码**，仍拉起对应域防"删断言/弱测试"绕过门禁。
 *
 * 【约束与规则 (Rules)】
 *   - 选域前先对 `MUTATION_DOMAINS` 做零行号完整性校验（禁硬编码行号、禁失效路径），fail-closed；
 *   - `git diff` 失败或参数非法时必须显式非零退出，禁止静默降级为 0 命中；
 *   - 若变更行全部为类型/注释/导入（0 可执行变异体），允许 `allowZeroMutants` 放行，
 *     但只改测试文件场景绝不允许 0 变异放行。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MUTATION_DOMAINS } from './lib/mutation-domains.mjs';
import { assertMutationRegistryValid } from './lib/mutation-domain-alignment.mjs';
import { resolveDomainTierPolicy, resolveMutationPolicy } from './lib/mutation-tiers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '../..');

const POSITIVE_INT_RE = /^[1-9]\d*$/;
const MUTATE_SPEC_RE = /^([^:]+?):(\d+)(?::\d+)?(?:-(\d+)(?::\d+)?)?$/;
const HUNK_HEADER_RE = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;
const PRODUCT_SOURCE_RE =
  /^(?:packages\/(?:core|ui|desktop|mobile)\/src\/.+\.(?:ts|tsx|mjs|js)|packages\/(?:desktop|mobile)\/scripts\/[^/]+\.mjs|scripts\/signing\/[^/]+\.mjs)$/;
const NON_MUTABLE_ENTRYPOINTS = new Set([
  'packages/desktop/src/renderer/index.ts',
  'packages/desktop/src/main/index.ts',
  'packages/desktop/src/preload/index.ts',
]);
const MAX_DISCOVERED_TESTS = 6;

const toPosix = (p) => String(p).replace(/\\/g, '/');

function unquoteGitPath(raw) {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return trimmed;
}

/**
 * 解析一条 Stryker `mutate` 规则为 `{ file, startLine, endLine }`。
 * 忽略 `!` 排除项与含通配符路径，统一 POSIX 分隔符。
 */
export function parseMutateSpec(spec) {
  if (!spec || typeof spec !== 'string') return null;
  const trimmed = spec.trim();
  if (!trimmed || trimmed.startsWith('!')) return null;

  const normalized = toPosix(trimmed);
  const m = MUTATE_SPEC_RE.exec(normalized);
  if (m) {
    const file = m[1];
    if (/[*?[\]]/.test(file)) return null;
    const startLine = Number(m[2]);
    const endLine = m[3] ? Number(m[3]) : startLine;
    return {
      file,
      startLine: Math.min(startLine, endLine),
      endLine: Math.max(startLine, endLine),
    };
  }

  if (/[*?[\]]/.test(normalized)) return null;
  return { file: normalized, startLine: null, endLine: null };
}

/**
 * 解析 `git diff --unified=0` 文本，产出 `Map<file, Array<[startLine, endLine]>>`。
 * 对纯删除 hunk（`newCount === 0`）记录邻接区间 `[Math.max(1, newStart), Math.max(1, newStart + 1)]`，
 * 确保删除守卫行同样触发包含该行的增量变异。
 */
export function parseUnifiedDiffHunks(diffText) {
  const rangesByFile = new Map();
  if (!diffText || typeof diffText !== 'string') return rangesByFile;

  let currentFile = null;
  for (const rawLine of diffText.split(/\r?\n/)) {
    if (rawLine.startsWith('+++ ')) {
      const target = rawLine.slice(4).trim();
      if (target === '/dev/null') {
        currentFile = null;
        continue;
      }
      const unquoted = toPosix(unquoteGitPath(target));
      currentFile = unquoted.startsWith('b/') ? unquoted.slice(2) : unquoted;
      if (!rangesByFile.has(currentFile)) rangesByFile.set(currentFile, []);
      continue;
    }

    if (!currentFile || !rawLine.startsWith('@@ ')) continue;
    const hm = HUNK_HEADER_RE.exec(rawLine);
    if (!hm) continue;
    const newStart = Number(hm[1]);
    const newCount = hm[2] !== undefined ? Number(hm[2]) : 1;
    const range =
      newCount === 0
        ? [Math.max(1, newStart), Math.max(1, newStart + 1)]
        : [Math.max(1, newStart), Math.max(1, newStart + newCount - 1)];
    rangesByFile.get(currentFile).push(range);
  }

  return rangesByFile;
}

/** 排序、截断到 `[1, maxLine]` 并合并重叠或相邻的 hunk 区间 */
export function normalizeHunkRanges(ranges, maxLine = Infinity) {
  if (!Array.isArray(ranges) || ranges.length === 0) return [];
  const cap = Number.isFinite(maxLine) && maxLine >= 1 ? maxLine : Infinity;
  const clamped = [];
  for (const pair of ranges) {
    if (!Array.isArray(pair) || pair.length < 2) continue;
    const rawS = Number(pair[0]);
    const rawE = Number(pair[1]);
    if (!Number.isFinite(rawS) || !Number.isFinite(rawE)) continue;
    const lo = Math.max(1, Math.min(rawS, rawE));
    const hi = Math.min(cap, Math.max(rawS, rawE));
    if (lo <= hi) clamped.push([lo, hi]);
  }
  if (clamped.length === 0) return [];
  clamped.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  const merged = [clamped[0]];
  for (let i = 1; i < clamped.length; i += 1) {
    const [s, e] = clamped[i];
    const last = merged[merged.length - 1];
    if (s <= last[1] + 1) {
      last[1] = Math.max(last[1], e);
    } else {
      merged.push([s, e]);
    }
  }
  return merged;
}

function rangesOverlap(aStart, aEnd, bStart, bEnd) {
  return aStart <= bEnd && aEnd >= bStart;
}

/** 判断文件是否属于参与增量变异测试的生产源码（排除类型定义、生成产物、纯字典与入口胶水） */
export function isMutableSourceFile(rawFile) {
  const file = toPosix(rawFile);
  if (!PRODUCT_SOURCE_RE.test(file)) return false;
  if (file.endsWith('.d.ts') || file.endsWith('.generated.ts')) return false;
  if (file.includes('/i18n/messages/')) return false;
  if (file.endsWith('/types.ts') || file.endsWith('/src/index.ts')) return false;
  if (NON_MUTABLE_ENTRYPOINTS.has(file)) return false;
  return true;
}

function listFilesRecursive(dirAbs, pattern, repoRoot) {
  const out = [];
  if (!fs.existsSync(dirAbs)) return out;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules') continue;
        walk(abs);
        continue;
      }
      if (entry.isFile() && pattern.test(entry.name)) {
        out.push(toPosix(path.relative(repoRoot, abs)));
      }
    }
  };
  walk(dirAbs);
  return out.sort();
}

function extractExportedSymbols(sourceText, includeConst = false) {
  const symbols = new Set();
  const fnClassRe = /export\s+(?:declare\s+)?(?:async\s+)?(?:function|class)\s+([A-Za-z_]\w*)/g;
  let m;
  while ((m = fnClassRe.exec(sourceText)) !== null) {
    symbols.add(m[1]);
  }
  if (includeConst) {
    const constRe = /export\s+const\s+([A-Za-z_]\w*)/g;
    while ((m = constRe.exec(sourceText)) !== null) {
      symbols.add(m[1]);
    }
  }
  return [...symbols];
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function countWordHits(text, symbol) {
  const re = new RegExp(`\\b${escapeRegExp(symbol)}\\b`, 'g');
  const m = text.match(re);
  return m ? m.length : 0;
}

function normalizeStemForMatch(filePath) {
  return path
    .basename(filePath)
    .replace(/\.(test|spec)\.(mjs|js|ts|tsx)$/i, '')
    .replace(/\.(ts|tsx|mjs|cjs|js)$/i, '')
    .toLowerCase()
    .replace(/[-_.]/g, '');
}

const DESKTOP_DIST_REF_RE = /dist\/((?:main|preload|renderer)\/[A-Za-z0-9_./-]+)\.(mjs|cjs|js)/g;

/**
 * 为未登记域的生产源码自动发现关联单元测试与构建命令。
 * 无法安全定位关联测试时返回 `null`，由外层记入 `unmappedSourceFiles`。
 */
export function discoverUnitTestsForSource(rawFile, repoRoot = REPO_ROOT, opts = {}) {
  const file = toPosix(rawFile);
  const listTests = opts.listTests ?? ((dirRel) => listFilesRecursive(path.join(repoRoot, dirRel), /\.test\.mjs$/, repoRoot));

  const tryRead = (rel) => {
    if (opts.readText) {
      return opts.readText(rel) ?? '';
    }
    const abs = path.join(repoRoot, rel);
    return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
  };

  const srcExists = (rel) => {
    if (opts.readText) {
      return Boolean(opts.readText(rel));
    }
    return fs.existsSync(path.join(repoRoot, rel));
  };

  if (file.startsWith('packages/desktop/src/') && file.endsWith('.ts')) {
    const relFromDesktop = file.slice('packages/desktop/'.length);
    const compiledRel = relFromDesktop.replace(/^src\//, 'dist/').replace(/\.ts$/, '.mjs');
    const candidates = listTests('packages/desktop/__tests__/unit');
    const sourceStem = normalizeStemForMatch(file);
    const matched = [];
    for (const testRel of candidates) {
      const content = tryRead(testRel);
      if (content && content.includes(compiledRel)) {
        const testStem = normalizeStemForMatch(testRel);
        const priority = testStem === sourceStem ? 0 : testStem.startsWith(sourceStem) ? 1 : 2;
        matched.push({ testRel, content, priority });
      }
    }
    if (matched.length === 0) return null;
    matched.sort((a, b) => a.priority - b.priority || a.testRel.localeCompare(b.testRel));
    const selected = matched.slice(0, MAX_DISCOVERED_TESTS);
    const buildArgs = [relFromDesktop];
    for (const item of selected) {
      let m;
      DESKTOP_DIST_REF_RE.lastIndex = 0;
      while ((m = DESKTOP_DIST_REF_RE.exec(item.content)) !== null) {
        const subPath = m[1];
        const ext = m[2];
        const candSrc = `src/${subPath}.ts`;
        const candRepoSrc = `packages/desktop/${candSrc}`;
        if (!srcExists(candRepoSrc)) continue;
        const token = ext === 'mjs' ? candSrc : `${candSrc}=dist/${subPath}.${ext}`;
        if (!buildArgs.includes(token)) {
          buildArgs.push(token);
        }
      }
    }
    const policy = resolveMutationPolicy(file, [], { mode: 'diff' });
    return {
      testFiles: selected.map((item) => item.testRel),
      buildCommand: `node scripts/gates/build-desktop-unit.mjs ${buildArgs.join(' ')}`,
      tier: policy.tier,
      minScore: policy.minScore,
      excludedMutations: policy.excludedMutations,
      source: 'auto-desktop',
    };
  }

  if (file.startsWith('packages/core/src/') && file.endsWith('.ts')) {
    const srcText = tryRead(file);
    const relFromCore = file.slice('packages/core/'.length);
    const compiledRel = relFromCore.replace(/^src\//, 'dist/').replace(/\.ts$/, '.js');
    const symbols = extractExportedSymbols(srcText, false);
    const candidates = listTests('packages/core/__tests__').filter((t) => !t.includes('/architecture/'));
    const scored = [];
    for (const testRel of candidates) {
      const content = tryRead(testRel);
      if (!content) continue;
      let score = content.includes(compiledRel) ? 10 : 0;
      for (const sym of symbols) {
        if (countWordHits(content, sym) > 0) score += 2;
      }
      if (score > 0) scored.push({ testRel, score });
    }
    if (scored.length === 0) return null;
    scored.sort((a, b) => b.score - a.score || a.testRel.localeCompare(b.testRel));
    const policy = resolveMutationPolicy(file, [], { mode: 'diff' });
    return {
      testFiles: scored.slice(0, MAX_DISCOVERED_TESTS).map((s) => s.testRel),
      buildCommand: 'npm run build:core',
      tier: policy.tier,
      minScore: policy.minScore,
      excludedMutations: policy.excludedMutations,
      source: 'auto-core',
    };
  }

  if (file.startsWith('packages/ui/src/') && (file.endsWith('.ts') || file.endsWith('.tsx'))) {
    const srcText = tryRead(file);
    const relFromUi = file.slice('packages/ui/'.length);
    const compiledRel = relFromUi.replace(/^src\//, 'dist/').replace(/\.tsx?$/, '.js');
    const symbols = extractExportedSymbols(srcText, true);
    const candidates = listTests('packages/ui/__tests__');
    const scored = [];
    for (const testRel of candidates) {
      const content = tryRead(testRel);
      if (!content) continue;
      let score = content.includes(compiledRel) ? 10 : 0;
      for (const sym of symbols) {
        if (countWordHits(content, sym) > 0) score += 2;
      }
      if (score > 0) scored.push({ testRel, score });
    }
    if (scored.length === 0) return null;
    scored.sort((a, b) => b.score - a.score || a.testRel.localeCompare(b.testRel));
    const policy = resolveMutationPolicy(file, [], { mode: 'diff' });
    return {
      testFiles: scored.slice(0, MAX_DISCOVERED_TESTS).map((s) => s.testRel),
      buildCommand: 'npm run build:ui',
      tier: policy.tier,
      minScore: policy.minScore,
      excludedMutations: policy.excludedMutations,
      source: 'auto-ui',
    };
  }

  return null;
}

/** 合并同源多域的 `build-desktop-unit.mjs` 构建命令参数，避免沙盒重复/漏编 */
export function mergeDesktopBuildCommands(commands) {
  const cleaned = commands.map((c) => (typeof c === 'string' ? c.trim() : '')).filter(Boolean);
  if (cleaned.length === 0) return 'npm run build:core';
  const prefix = 'node scripts/gates/build-desktop-unit.mjs ';
  const desktopCommands = cleaned.filter((c) => c.startsWith(prefix));
  if (desktopCommands.length === cleaned.length) {
    const args = [];
    for (const cmd of desktopCommands) {
      for (const tok of cmd.slice(prefix.length).trim().split(/\s+/)) {
        if (tok && !args.includes(tok)) args.push(tok);
      }
    }
    return `${prefix}${args.join(' ')}`;
  }
  return cleaned[0];
}

/**
 * 兼容旧测试的领域筛选函数（按文件与测试集匹配）。
 */
export function selectAffectedDomains(
  { changedFiles = [], changedRangesByFile = new Map() },
  domains = MUTATION_DOMAINS,
) {
  const changedSet = new Set(changedFiles.map(toPosix).filter(Boolean));
  const selectedDomains = [];
  const details = [];
  const coveredSourceFiles = new Set();

  for (const [domain, cfg] of Object.entries(domains)) {
    const reasons = [];

    for (const rawSpec of cfg.mutate || []) {
      const parsed = parseMutateSpec(rawSpec);
      if (!parsed || !changedSet.has(parsed.file)) continue;

      if (parsed.startLine === null) {
        reasons.push(`mutate:${rawSpec}`);
        coveredSourceFiles.add(parsed.file);
        continue;
      }

      const hunks = changedRangesByFile.get(parsed.file);
      if (!hunks || hunks.length === 0 || hunks.some(([hs, he]) => rangesOverlap(hs, he, parsed.startLine, parsed.endLine))) {
        reasons.push(`mutate:${rawSpec}`);
        coveredSourceFiles.add(parsed.file);
      }
    }

    for (const rawTest of cfg.testFiles || []) {
      const posixTest = toPosix(rawTest);
      if (changedSet.has(posixTest)) {
        reasons.push(`test:${posixTest}`);
      }
    }

    if (reasons.length > 0) {
      selectedDomains.push(domain);
      details.push({
        domain,
        title: cfg.title || domain,
        reasons,
      });
    }
  }

  const unmappedSourceFiles = [...changedSet]
    .filter((file) => isMutableSourceFile(file) && !coveredSourceFiles.has(file))
    .sort();

  return {
    selectedDomains,
    details,
    unmappedSourceFiles,
  };
}

function countFileLines(file, repoRoot, readText) {
  let content = '';
  if (readText) {
    content = readText(file) ?? '';
  } else {
    const abs = path.join(repoRoot, file);
    if (!fs.existsSync(abs)) return Infinity;
    content = fs.readFileSync(abs, 'utf8');
  }
  if (typeof content !== 'string' || content.length === 0) return Infinity;
  return content.split(/\r?\n/).length;
}

/**
 * 基于 Git Diff 规划增量变异目标：
 *   1. 源码有变更的文件 → 精确产出 `file:hunkStart-hunkEnd`（`allowZeroMutants: true, scoreMode: 'full'`）；
 *   2. 仅测试文件变更（源码未改）的已登记域 → 产出 `test-only` 守卫目标防删断言绕过。
 */
export function planIncrementalMutationTargets(
  { changedFiles = [], changedRangesByFile = new Map() },
  domains = MUTATION_DOMAINS,
  opts = {},
) {
  const repoRoot = opts.repoRoot ?? REPO_ROOT;
  const changedSet = new Set(changedFiles.map(toPosix).filter(Boolean));
  const targets = [];
  const details = [];
  const unmappedSourceFiles = [];
  const coveredDiffFiles = new Set();

  // 1. 为所有变动的生产源码文件生成基于 diff hunk 的精确增量变异目标
  const sortedChangedFiles = [...changedSet].sort();
  for (const file of sortedChangedFiles) {
    if (!isMutableSourceFile(file)) continue;

    const matchedDomains = [];
    for (const [domainName, cfg] of Object.entries(domains)) {
      const filesInDomain = (cfg.mutate || []).map((s) => parseMutateSpec(s)?.file).filter(Boolean);
      if (filesInDomain.includes(file)) {
        matchedDomains.push({ domainName, cfg });
      }
    }

    let testFiles = [];
    let buildCommand = '';
    let tier = 'tier2';
    let minScore = 60;
    let excludedMutations = [];
    let maxWallClockTimeout;
    let ignorePatterns;
    let sourceTag = '';

    if (matchedDomains.length > 0) {
      const testSet = new Set();
      const cmds = [];
      for (const { cfg } of matchedDomains) {
        for (const t of cfg.testFiles || []) testSet.add(toPosix(t));
        if (cfg.buildCommand) cmds.push(cfg.buildCommand);
        if (typeof cfg.maxWallClockTimeout === 'number') {
          maxWallClockTimeout = Math.max(maxWallClockTimeout ?? 0, cfg.maxWallClockTimeout);
        }
        if (Array.isArray(cfg.ignorePatterns)) {
          ignorePatterns = [...(ignorePatterns ?? []), ...cfg.ignorePatterns];
        }
      }
      const discovered = discoverUnitTestsForSource(file, repoRoot, opts);
      if (discovered) {
        for (const t of discovered.testFiles) {
          if (changedSet.has(t)) testSet.add(t);
        }
      }
      const policy = resolveMutationPolicy(file, matchedDomains, { mode: 'diff' });
      testFiles = [...testSet];
      buildCommand = mergeDesktopBuildCommands(cmds);
      tier = policy.tier;
      minScore = policy.minScore;
      excludedMutations = policy.excludedMutations;
      sourceTag = `domain:${matchedDomains.map((d) => d.domainName).join('+')}`;
    } else {
      const discovered = discoverUnitTestsForSource(file, repoRoot, opts);
      if (!discovered || discovered.testFiles.length === 0) {
        unmappedSourceFiles.push(file);
        continue;
      }
      const fallbackPolicy = resolveMutationPolicy(file, [], { mode: 'diff' });
      testFiles = discovered.testFiles;
      buildCommand = discovered.buildCommand;
      tier = discovered.tier ?? fallbackPolicy.tier;
      minScore = discovered.minScore;
      excludedMutations = discovered.excludedMutations ?? fallbackPolicy.excludedMutations;
      sourceTag = discovered.source;
    }

    const maxLine = countFileLines(file, repoRoot, opts.readText);
    const rawRanges = changedRangesByFile.get(file);
    const normalizedRanges = normalizeHunkRanges(rawRanges, maxLine);
    const mutateSpecs =
      normalizedRanges.length > 0
        ? normalizedRanges.map(([s, e]) => `${file}:${s}-${e}`)
        : [file];

    const id = `diff-${path.basename(file, path.extname(file))}-${crypto.createHash('sha1').update(file).digest('hex').slice(0, 6)}`;
    const title = `增量 Diff (${file})`;
    const target = {
      id,
      kind: 'diff',
      domain: id,
      title,
      tier,
      mutate: mutateSpecs,
      testFiles,
      buildCommand,
      minScore,
      excludedMutations,
      allowZeroMutants: true,
      scoreMode: 'full',
      ...(maxWallClockTimeout !== undefined ? { maxWallClockTimeout } : {}),
      ...(ignorePatterns ? { ignorePatterns: [...new Set(ignorePatterns)] } : {}),
    };
    targets.push(target);
    details.push({
      domain: id,
      title,
      kind: 'diff',
      tier,
      minScore,
      reasons: [`${sourceTag}`, ...mutateSpecs],
    });
    coveredDiffFiles.add(file);
  }

  // 2. 仅修改测试文件（源码未改）的已登记域，仍拉起对应域防"删减断言"绕过门禁
  for (const [domainName, cfg] of Object.entries(domains)) {
    const changedTests = (cfg.testFiles || []).map(toPosix).filter((t) => changedSet.has(t));
    if (changedTests.length === 0) continue;

    const domainFiles = (cfg.mutate || []).map((s) => parseMutateSpec(s)?.file).filter(Boolean);
    if (domainFiles.some((f) => coveredDiffFiles.has(f))) {
      continue;
    }

    const scoreMode = cfg.partialFile ? 'covered' : 'full';
    const domainPolicy = resolveDomainTierPolicy(cfg);
    const target = {
      id: domainName,
      kind: 'test-only',
      domain: domainName,
      title: cfg.title || domainName,
      tier: domainPolicy.tier,
      mutate: [...(cfg.mutate || [])],
      testFiles: [...(cfg.testFiles || [])],
      buildCommand: cfg.buildCommand,
      minScore: cfg.minScore,
      excludedMutations: domainPolicy.excludedMutations,
      allowZeroMutants: false,
      scoreMode,
      ...(typeof cfg.maxWallClockTimeout === 'number' ? { maxWallClockTimeout: cfg.maxWallClockTimeout } : {}),
      ...(Array.isArray(cfg.ignorePatterns) ? { ignorePatterns: [...cfg.ignorePatterns] } : {}),
    };
    targets.push(target);
    details.push({
      domain: domainName,
      title: target.title,
      kind: 'test-only',
      tier: domainPolicy.tier,
      minScore: cfg.minScore,
      reasons: changedTests.map((t) => `test:${t}`),
    });
  }

  return {
    targets,
    details,
    unmappedSourceFiles,
  };
}

/** 解析 CLI 参数与 CI 环境变量，严格拒绝重复参数、未知标志及非法域/并发 */
export function parseChangedCliArgs(
  argv = process.argv.slice(2),
  env = process.env,
  domains = MUTATION_DOMAINS,
) {
  let base = null;
  let concurrency = null;
  let dryRun = false;
  let ci = false;

  for (const arg of argv) {
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (arg === '--ci') {
      ci = true;
      continue;
    }
    if (arg.startsWith('--base=')) {
      if (base !== null) {
        return { ok: false, error: `参数 --base 重复出现: ${arg}` };
      }
      const value = arg.slice('--base='.length).trim();
      if (!value) {
        return { ok: false, error: '参数 --base 不能为空' };
      }
      base = value;
      continue;
    }
    if (arg.startsWith('--concurrency=')) {
      if (concurrency !== null) {
        return { ok: false, error: `参数 --concurrency 重复出现: ${arg}` };
      }
      const raw = arg.slice('--concurrency='.length).trim();
      if (!POSITIVE_INT_RE.test(raw)) {
        return { ok: false, error: `非法 --concurrency 值 "${raw}"，必须为正整数（如 2、4、6）` };
      }
      concurrency = Number(raw);
      continue;
    }
    return { ok: false, error: `未知参数: ${arg}` };
  }

  let manualDomain = null;
  if (ci) {
    const rawDomain = typeof env?.MANUAL_MUTATION_DOMAIN === 'string' ? env.MANUAL_MUTATION_DOMAIN.trim() : '';
    if (rawDomain) {
      if (!Object.hasOwn(domains, rawDomain)) {
        return { ok: false, error: `环境变量 MANUAL_MUTATION_DOMAIN 指定了未知领域: ${rawDomain}` };
      }
      manualDomain = rawDomain;
    }

    const prBaseRef = typeof env?.PR_BASE_REF === 'string' ? env.PR_BASE_REF.trim() : '';
    if (!base && prBaseRef) {
      base = prBaseRef.startsWith('origin/') ? prBaseRef : `origin/${prBaseRef}`;
    }
  }

  return {
    ok: true,
    base,
    concurrency,
    dryRun,
    ci,
    manualDomain,
  };
}

function runGit(args) {
  return spawnSync('git', args, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
}

function resolveDiffBase(explicitBase, git = runGit) {
  if (explicitBase) {
    const mb = git(['merge-base', 'HEAD', explicitBase]);
    if (mb.status === 0 && mb.stdout.trim()) return mb.stdout.trim();
    return explicitBase;
  }

  for (const ref of ['origin/main', 'main', 'origin/dev/v0.1']) {
    const mb = git(['merge-base', 'HEAD', ref]);
    if (mb.status === 0 && mb.stdout.trim()) return mb.stdout.trim();
  }
  return null;
}

function mergeRangeMaps(target, source) {
  for (const [file, ranges] of source.entries()) {
    if (!target.has(file)) target.set(file, []);
    target.get(file).push(...ranges);
  }
}

function appendStepSummary(markdown, env = process.env) {
  const summaryPath = typeof env.GITHUB_STEP_SUMMARY === 'string' ? env.GITHUB_STEP_SUMMARY.trim() : '';
  if (!summaryPath) return;
  fs.appendFileSync(summaryPath, `${markdown}\n`, 'utf8');
}

/** 选域前全量校验注册表完整性（零硬编码行号 + 路径存在性） */
export function verifyMutationRegistry(domains = MUTATION_DOMAINS, opts = {}) {
  return assertMutationRegistryValid(Object.keys(domains), domains, opts);
}

/**
 * PR 变更集增量 Stryker 调度器主体（支持依赖注入与 dry-run 规划校验）。
 */
export function runChangedMutationGate(options = {}) {
  const argv = options.argv ?? process.argv.slice(2);
  const env = options.env ?? process.env;
  const domains = options.domains ?? MUTATION_DOMAINS;
  const git = options.git ?? runGit;
  const summary = options.summary ?? ((markdown) => appendStepSummary(markdown, env));
  const registryOpts = options.registry ?? {};
  const log = options.log ?? ((line) => console.log(line));
  const logError = options.logError ?? ((line) => console.error(line));

  const req = parseChangedCliArgs(argv, env, domains);
  if (!req.ok) {
    logError(`✗ ${req.error}`);
    return { ok: false, exitCode: 1, reason: 'invalid-args' };
  }

  const registryCheck = verifyMutationRegistry(domains, registryOpts);
  if (!registryCheck.ok) {
    logError('\n✗ 变异域注册表完整性校验失败，拒绝执行 Stryker（fail-closed）:');
    if (registryCheck.message) logError(registryCheck.message);
    summary(
      [
        '## PR 增量 Diff Stryker 变异测试',
        '',
        '- 状态：变异域注册表校验失败，已拒绝执行（fail-closed）',
        '',
      ].join('\n'),
    );
    return { ok: false, exitCode: 1, reason: 'registry-invalid' };
  }

  let baseLabel = req.manualDomain ? 'manual:workflow_dispatch' : '';
  let targets = [];
  let details = [];
  let unmappedSourceFiles = [];

  if (req.manualDomain) {
    const cfg = domains[req.manualDomain];
    const manualPolicy = resolveDomainTierPolicy(cfg);
    targets = [
      {
        id: req.manualDomain,
        kind: 'manual',
        domain: req.manualDomain,
        title: cfg?.title || req.manualDomain,
        tier: manualPolicy.tier,
        mutate: [...(cfg?.mutate || [])],
        testFiles: [...(cfg?.testFiles || [])],
        buildCommand: cfg?.buildCommand,
        minScore: cfg?.minScore ?? manualPolicy.minScore,
        excludedMutations: manualPolicy.excludedMutations,
        allowZeroMutants: false,
        scoreMode: cfg?.partialFile ? 'covered' : 'full',
      },
    ];
    details = [
      {
        domain: req.manualDomain,
        title: cfg?.title || req.manualDomain,
        kind: 'manual',
        tier: manualPolicy.tier,
        minScore: cfg?.minScore ?? manualPolicy.minScore,
        reasons: ['manual:workflow_dispatch'],
      },
    ];
  } else {
    const resolvedBase = resolveDiffBase(req.base, git);
    if (!resolvedBase) {
      logError('✗ 无法解析 Git 比较基线，请显式传入 --base=<ref>');
      return { ok: false, exitCode: 1, reason: 'missing-base' };
    }
    baseLabel = resolvedBase;

    const changedSet = new Set();
    const changedRangesByFile = new Map();

    const diffArgs = req.ci
      ? ['diff', '--unified=0', '--diff-filter=ACMR', `${resolvedBase}...HEAD`]
      : ['diff', '--unified=0', '--diff-filter=ACMR', resolvedBase];

    const diffRes = git(diffArgs);
    if (diffRes.error || diffRes.signal || diffRes.status !== 0) {
      const reason = diffRes.error?.message || diffRes.signal || diffRes.stderr?.trim() || `exit ${diffRes.status}`;
      logError(`✗ 执行 git diff 失败 (${diffArgs.join(' ')}): ${reason}`);
      return { ok: false, exitCode: 1, reason: 'diff-failed' };
    }
    const baseHunks = parseUnifiedDiffHunks(diffRes.stdout || '');
    for (const file of baseHunks.keys()) changedSet.add(file);
    mergeRangeMaps(changedRangesByFile, baseHunks);

    if (!req.ci) {
      const cachedRes = git(['diff', '--unified=0', '--cached', '--diff-filter=ACMR']);
      if (cachedRes.error || cachedRes.signal || cachedRes.status !== 0) {
        logError(`✗ 读取暂存区 diff 失败: ${cachedRes.stderr || cachedRes.status}`);
        return { ok: false, exitCode: 1, reason: 'cached-diff-failed' };
      }
      const cachedHunks = parseUnifiedDiffHunks(cachedRes.stdout || '');
      for (const file of cachedHunks.keys()) changedSet.add(file);
      mergeRangeMaps(changedRangesByFile, cachedHunks);

      const untrackedRes = git(['ls-files', '--others', '--exclude-standard']);
      if (untrackedRes.error || untrackedRes.signal || untrackedRes.status !== 0) {
        logError(`✗ 枚举未跟踪文件失败: ${untrackedRes.stderr || untrackedRes.status}`);
        return { ok: false, exitCode: 1, reason: 'untracked-enum-failed' };
      }
      for (const line of (untrackedRes.stdout || '').split(/\r?\n/)) {
        const rel = toPosix(line.trim());
        if (rel) changedSet.add(rel);
      }
    }

    const plan = planIncrementalMutationTargets(
      { changedFiles: [...changedSet], changedRangesByFile },
      domains,
      options.planOpts ?? { repoRoot: registryOpts.repoRoot ?? REPO_ROOT },
    );
    targets = plan.targets;
    details = plan.details;
    unmappedSourceFiles = plan.unmappedSourceFiles;
  }

  log(`PR / 变更集增量 Stryker 变异调度 (基线: ${baseLabel}${req.dryRun ? ', dry-run' : ''})`);
  if (details.length === 0) {
    log('  · 未命中任何可变异变更目标，无需运行 Stryker（跳过构建与沙盒）');
  } else {
    log(`  · 规划 ${details.length} 个增量变异目标:`);
    for (const item of details) {
      const tierBadge = item.tier ? ` [${item.tier === 'tier2' ? 'Tier 2' : 'Tier 1'} ≥${item.minScore}%]` : '';
      log(`    - [${item.domain}] (${item.kind})${tierBadge} ${item.title} -> ${item.reasons.join(', ')}`);
    }
  }
  if (unmappedSourceFiles.length > 0) {
    log(`  ! 未发现关联单测的生产源码变更 (${unmappedSourceFiles.length} 个，显式可见):`);
    for (const f of unmappedSourceFiles) log(`    - ${f}`);
  }

  if (req.dryRun || targets.length === 0) {
    summary(
      [
        '## PR 增量 Diff Stryker 变异测试',
        '',
        `- 基线：\`${baseLabel}\``,
        `- 增量目标：${details.length === 0 ? '0（无受影响可变异目标，已跳过）' : details.map((d) => `\`${d.domain}\``).join(', ')}`,
        ...(unmappedSourceFiles.length > 0
          ? [`- 未定位单测的源码变更（${unmappedSourceFiles.length} 个）：${unmappedSourceFiles.map((f) => `\`${f}\``).join(', ')}`]
          : []),
        '',
      ].join('\n'),
    );
    return { ok: true, exitCode: 0, reason: 'no-op', targets, details, unmappedSourceFiles };
  }

  const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const needsShell = process.platform === 'win32' && /\.cmd$/i.test(NPM);
  log('\n正在构建全量产物 (npm run build)...');
  const buildRes = spawnSync(NPM, ['run', 'build'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    shell: needsShell,
  });
  if (buildRes.error || buildRes.signal || buildRes.status !== 0) {
    logError('✗ npm run build 失败，中止增量 Stryker 执行');
    summary('## PR 增量 Diff Stryker 变异测试\n\n- 状态：前置构建 `npm run build` 失败');
    return { ok: false, exitCode: 1, reason: 'build-failed', targets, details, unmappedSourceFiles };
  }

  const strykerRunner = path.join(HERE, 'mutation-stryker.mjs');
  const outcomes = [];
  for (const target of targets) {
    const startedAt = Date.now();
    let res;
    if (target.kind === 'manual') {
      const runArgs = [strykerRunner, `--domain=${target.domain}`];
      if (req.concurrency !== null) runArgs.push(`--concurrency=${req.concurrency}`);
      log(`\n=== 运行手动变异域 [${target.domain}] ===`);
      res = spawnSync(process.execPath, runArgs, { cwd: REPO_ROOT, stdio: 'inherit' });
    } else {
      const tmpTargetPath = path.join(
        os.tmpdir(),
        `hermes-diff-target-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.json`,
      );
      try {
        fs.writeFileSync(tmpTargetPath, JSON.stringify(target, null, 2), 'utf8');
        const runArgs = [strykerRunner, `--target-json=${tmpTargetPath}`];
        if (req.concurrency !== null) runArgs.push(`--concurrency=${req.concurrency}`);
        log(`\n=== 运行增量变异目标 [${target.id}] (${target.kind}) ===`);
        res = spawnSync(process.execPath, runArgs, { cwd: REPO_ROOT, stdio: 'inherit' });
      } finally {
        if (fs.existsSync(tmpTargetPath)) {
          fs.rmSync(tmpTargetPath, { force: true });
        }
      }
    }
    const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    const ok = !res.error && !res.signal && res.status === 0;
    const detail = details.find((d) => d.domain === target.id);
    outcomes.push({
      domain: target.id,
      kind: target.kind,
      tier: target.tier,
      minScore: target.minScore,
      reasons: detail ? detail.reasons : target.mutate,
      ok,
      elapsedSec,
    });
  }

  const failedCount = outcomes.filter((o) => !o.ok).length;
  summary(
    [
      '## PR 增量 Diff Stryker 变异测试',
      '',
      `- 基线：\`${baseLabel}\` · 增量目标 ${outcomes.length} 个 · 失败 ${failedCount} 个`,
      '',
      '| 目标 | 分层 | 门槛 | 模式 | 触发原因 / Diff 范围 | 结果 | 耗时 |',
      '| --- | --- | ---: | --- | --- | --- | ---: |',
      ...outcomes.map(
        (o) =>
          `| \`${o.domain}\` | ${o.tier === 'tier2' ? 'Tier 2' : 'Tier 1'} | ≥${o.minScore}% | ${o.kind} | ${o.reasons.join(', ')} | ${o.ok ? 'PASS' : 'FAIL'} | ${o.elapsedSec}s |`,
      ),
      ...(unmappedSourceFiles.length > 0
        ? ['', `- 未定位单测的源码变更（${unmappedSourceFiles.length} 个）：${unmappedSourceFiles.map((f) => `\`${f}\``).join(', ')}`]
        : []),
      '',
    ].join('\n'),
  );

  if (failedCount > 0) {
    logError(`\n✗ PR 增量 Diff 变异测试失败：${failedCount} / ${outcomes.length} 个目标未通过`);
    return { ok: false, exitCode: 1, reason: 'domain-failed', targets, details, unmappedSourceFiles };
  }
  log(`\n✓ PR 增量 Diff 变异测试全部通过（${outcomes.length} / ${outcomes.length} 个目标）`);
  return { ok: true, exitCode: 0, reason: 'passed', targets, details, unmappedSourceFiles };
}

function main() {
  const result = runChangedMutationGate();
  if (result.exitCode !== 0) process.exitCode = result.exitCode;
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
