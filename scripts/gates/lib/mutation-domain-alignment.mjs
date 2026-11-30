/**
 * 变异域区间指纹与对齐校验（Mutation Domain Range Fingerprints）
 *
 * 【设计意图 (Why)】
 *   Stryker 的 `mutate` 只接受 `path` 或 `path:startLine-endLine`，没有符号级 API。
 *   域注册表因此把行号写死，而源码一旦插入/删除行，行号就会整体漂移，
 *   Stryker 会在**错误的代码区间**上做变异，产出看似正常但完全误导的分数。
 *
 *   本模块为每个区间固化「内容指纹 + 首末锚点行序列」：
 *     1. 指纹不符 → 立即失败（fail-closed），绝不静默测错代码；
 *     2. 锚点序列在新文件中唯一时，给出可直接采纳的新区间，降低人工修复成本。
 *
 * 【规则 (Rules)】
 *   - 指纹覆盖区间**全部行的规范化文本**，域内任何逻辑改动都会触发重新验证；
 *   - 规范化只折叠空白（trim + 连续空白压成单空格），格式化工具重排不误报；
 *   - 自动定位优先「同长度同哈希唯一命中」：命中即逐行一致，连区间开头的空行也在覆盖内；
 *   - 哈希无唯一解时才退回首末锚点序列（首尾各 ≥2 行唯一匹配），单行锚点只作提示；
 *   - 两种方式都无唯一解即放弃定位，交给人工，绝不猜错区间。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LIB_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(LIB_DIR, '../../..');
export const FINGERPRINT_FILE = path.join(LIB_DIR, 'mutation-domain-fingerprints.json');

export const FINGERPRINT_VERSION = 1;
export const FINGERPRINT_ALGORITHM = 'sha256-16/trim-collapse';
export const ANCHOR_SEQ_MAX = 3;
export const ANCHOR_SEQ_MIN_AUTO = 2;

const RANGE_SPEC_RE = /^([^:]+?):(\d+)(?::\d+)?(?:-(\d+)(?::\d+)?)?$/;

/** 解析 `path:start[:col]-end[:col]`，非行号区间（整文件/glob）返回 null */
export function parseRangeSpec(spec) {
  if (typeof spec !== 'string') return null;
  const trimmed = spec.trim();
  const m = RANGE_SPEC_RE.exec(trimmed.replace(/\\/g, '/'));
  if (!m) return null;
  const startLine = Number(m[2]);
  const endLine = m[3] ? Number(m[3]) : startLine;
  return {
    file: m[1],
    startLine: Math.min(startLine, endLine),
    endLine: Math.max(startLine, endLine),
  };
}

/** 规范化单行：去首尾空白并把连续空白压成单空格，抵消格式化重排 */
export function normalizeLine(raw) {
  return String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 对区间内全部行的规范化文本取 sha256 前 16 位 */
export function hashRangeLines(lines, startLine, endLine) {
  const body = lines
    .slice(Math.max(0, startLine - 1), Math.max(0, endLine))
    .map(normalizeLine)
    .join('\n');
  return crypto.createHash('sha256').update(body, 'utf8').digest('hex').slice(0, 16);
}

function collectHeadSeq(lines, startLine, endLine, limit = ANCHOR_SEQ_MAX) {
  const seq = [];
  for (let i = startLine - 1; i < Math.min(endLine, lines.length) && seq.length < limit; i += 1) {
    const text = normalizeLine(lines[i]);
    if (text) seq.push(text);
  }
  return seq;
}

function collectTailSeq(lines, startLine, endLine, limit = ANCHOR_SEQ_MAX) {
  const seq = [];
  for (let i = Math.min(endLine, lines.length) - 1; i >= startLine - 1 && seq.length < limit; i -= 1) {
    const text = normalizeLine(lines[i]);
    if (text) seq.push(text);
  }
  return seq.reverse();
}

/** 在规范化行数组中查找连续子序列的全部起始索引 */
export function findSequenceHits(normalizedLines, seq) {
  if (!Array.isArray(seq) || seq.length === 0) return [];
  const hits = [];
  const last = normalizedLines.length - seq.length;
  for (let i = 0; i <= last; i += 1) {
    let ok = true;
    for (let j = 0; j < seq.length; j += 1) {
      if (normalizedLines[i + j] !== seq[j]) {
        ok = false;
        break;
      }
    }
    if (ok) hits.push(i);
  }
  return hits;
}

function locateOneSide(normalizedLines, seq, resolveStart) {
  const maxK = Math.min(ANCHOR_SEQ_MAX, seq.length);
  for (let k = maxK; k >= 1; k -= 1) {
    const sub = resolveStart ? seq.slice(0, k) : seq.slice(seq.length - k);
    const hits = findSequenceHits(normalizedLines, sub);
    if (hits.length === 1) {
      return { line: resolveStart ? hits[0] + 1 : hits[0] + k, matchedLines: k };
    }
  }
  return null;
}

/**
 * 用「同长度同哈希」在当前文件中定位区间。
 *
 * 指纹覆盖区间**全部行**（含空行与注释），因此唯一命中即证明新旧区间逐行一致，
 * 只是行号平移。相比锚点定位，它不会因为区间开头的空行而把起点推后一行，
 * 也不会因为首末锚点序列在文件中重复而放弃定位。
 *
 * 多处命中视为多义，返回 null，绝不猜测。
 * @returns {{ startLine: number, endLine: number, matchedLines: number, autoFixable: boolean } | null}
 */
export function locateRangeByHash(lines, expectedHash, rangeLength) {
  if (typeof expectedHash !== 'string' || expectedHash.length === 0) return null;
  if (!Number.isInteger(rangeLength) || rangeLength < 1) return null;
  if (!Array.isArray(lines) || rangeLength > lines.length) return null;

  let hit = null;
  for (let startLine = 1; startLine + rangeLength - 1 <= lines.length; startLine += 1) {
    if (hashRangeLines(lines, startLine, startLine + rangeLength - 1) !== expectedHash) continue;
    if (hit !== null) return null;
    hit = startLine;
  }
  if (hit === null) return null;
  return {
    startLine: hit,
    endLine: hit + rangeLength - 1,
    matchedLines: rangeLength,
    autoFixable: true,
  };
}

/**
 * 用首末锚点序列在当前文件中定位区间。
 * 只有首尾在同一档位（≥2 行）唯一匹配时才标记为可自动采纳。
 * @returns {{ startLine: number, endLine: number, matchedLines: number, autoFixable: boolean } | null}
 */
export function locateRangeByAnchors(lines, headSeq, tailSeq) {
  const head = (Array.isArray(headSeq) ? headSeq : []).map(normalizeLine).filter(Boolean);
  const tail = (Array.isArray(tailSeq) ? tailSeq : []).map(normalizeLine).filter(Boolean);
  if (head.length === 0 || tail.length === 0) return null;

  const normalized = lines.map(normalizeLine);
  const headHit = locateOneSide(normalized, head, true);
  const tailHit = locateOneSide(normalized, tail, false);
  if (!headHit || !tailHit) return null;
  if (tailHit.line < headHit.line) return null;

  const paired = Math.min(headHit.matchedLines, tailHit.matchedLines);
  return {
    startLine: headHit.line,
    endLine: tailHit.line,
    matchedLines: paired,
    autoFixable: paired >= ANCHOR_SEQ_MIN_AUTO,
  };
}

/**
 * 为一组域构建指纹表。
 * @param {Record<string, { mutate?: string[] }>} domains
 * @param {(file: string) => string} readFile 读取仓库内文件全文
 */
export function buildDomainFingerprints(domains, readFile) {
  const out = { version: FINGERPRINT_VERSION, algorithm: FINGERPRINT_ALGORITHM, domains: {} };
  const cache = new Map();

  for (const [name, cfg] of Object.entries(domains)) {
    const entries = [];
    for (const spec of cfg?.mutate ?? []) {
      const parsed = parseRangeSpec(spec);
      if (!parsed) continue;
      if (!cache.has(parsed.file)) cache.set(parsed.file, readFile(parsed.file).split(/\r?\n/));
      const lines = cache.get(parsed.file);
      const headSeq = collectHeadSeq(lines, parsed.startLine, parsed.endLine);
      const tailSeq = collectTailSeq(lines, parsed.startLine, parsed.endLine);
      entries.push({
        spec,
        hash: hashRangeLines(lines, parsed.startLine, parsed.endLine),
        head: headSeq[0] ?? '',
        tail: tailSeq[tailSeq.length - 1] ?? '',
        headSeq,
        tailSeq,
      });
    }
    if (entries.length > 0) out.domains[name] = entries;
  }

  return out;
}

function classifyDrift(entry, lines, parsed) {
  if (parsed.startLine < 1 || parsed.endLine > lines.length) {
    return { reason: 'out-of-bounds', detail: `区间越界（文件仅 ${lines.length} 行）` };
  }
  const actual = hashRangeLines(lines, parsed.startLine, parsed.endLine);
  if (actual === entry.hash) return null;
  return { reason: 'content-drift', detail: '区间内容或行号已漂移', actual };
}

/**
 * 校验单个域当前配置与指纹是否一致。
 * @returns {{ ok: boolean, drifts: Array<object> }}
 */
export function checkDomainAlignment(domainName, domainConfig, fingerprintDoc, readFile) {
  const drifts = [];
  const entries = fingerprintDoc?.domains?.[domainName];
  const currentSpecs = (domainConfig?.mutate ?? []).filter((spec) => parseRangeSpec(spec) !== null);

  if (!Array.isArray(entries) || entries.length === 0) {
    if (currentSpecs.length > 0) {
      drifts.push({
        domain: domainName,
        spec: null,
        reason: 'unregistered',
        detail: '该域存在行号区间但未登记指纹',
      });
    }
    return { ok: drifts.length === 0, drifts };
  }

  const entryBySpec = new Map(entries.map((e) => [e.spec, e]));
  const currentSet = new Set(currentSpecs);

  for (const entry of entries) {
    if (!currentSet.has(entry.spec)) {
      drifts.push({
        domain: domainName,
        spec: entry.spec,
        reason: 'spec-mismatch',
        detail: '指纹中的区间已不在当前域配置里（行号被改但未重算指纹）',
      });
    }
  }

  const cache = new Map();
  for (const spec of currentSpecs) {
    const entry = entryBySpec.get(spec);
    if (!entry) {
      drifts.push({
        domain: domainName,
        spec,
        reason: 'unregistered',
        detail: '当前配置新增了区间但未登记指纹',
      });
      continue;
    }
    const parsed = parseRangeSpec(spec);
    if (!cache.has(parsed.file)) cache.set(parsed.file, readFile(parsed.file).split(/\r?\n/));
    const lines = cache.get(parsed.file);

    const drift = classifyDrift(entry, lines, parsed);
    if (!drift) continue;

    /**
     * 定位优先级：同长度同哈希 → 首末锚点。
     * 哈希命中即证明区间逐行一致，连区间开头的空行都在覆盖范围内；
     * 锚点以首个非空行起步，遇到首行空行会整体偏 +1，只作兜底。
     */
    const rangeLength = parsed.endLine - parsed.startLine + 1;
    const located =
      locateRangeByHash(lines, entry.hash, rangeLength)
      ?? locateRangeByAnchors(lines, entry.headSeq ?? [], entry.tailSeq ?? []);
    drifts.push({
      domain: domainName,
      spec,
      reason: drift.reason,
      detail: drift.detail,
      actual: drift.actual ?? null,
      expected: entry.hash,
      head: entry.head,
      tail: entry.tail,
      suggestion:
        located && located.autoFixable
          ? { spec: `${parsed.file}:${located.startLine}-${located.endLine}`, matchedLines: located.matchedLines }
          : null,
      weakSuggestion:
        located && !located.autoFixable
          ? { spec: `${parsed.file}:${located.startLine}-${located.endLine}`, matchedLines: located.matchedLines }
          : null,
    });
  }

  return { ok: drifts.length === 0, drifts };
}

/** 校验多个域，返回聚合结果 */
export function checkDomainsAlignment(domainNames, domains, fingerprintDoc, readFile) {
  const drifts = [];
  for (const name of domainNames) {
    const cfg = domains[name];
    if (!cfg) continue;
    const res = checkDomainAlignment(name, cfg, fingerprintDoc, readFile);
    drifts.push(...res.drifts);
  }
  return { ok: drifts.length === 0, drifts };
}

/**
 * `--write` / `--fix` 落盘前的语义保护。
 *
 * 【为什么 (Why)】行号漂移与语义改写都会让指纹失配，但两者后果相反：
 *   平移只需把区间挪过去，改写却意味着 Stryker 即将在一段**没被验证过**的新逻辑上变异。
 *   如果 `--write` 无条件按当前 spec 重算哈希，一次命令就能把「测错代码」永久合法化。
 *
 * 【规则 (Rules)】当前每个区间的内容哈希必须能在该域已登记指纹中找到（同文件同哈希）。
 *   命中 = 逐行一致，允许登记；未命中 = 新增行/删行/改行，拒绝写入并要求人工确认语义。
 *   该域从未登记过（首次接入）时放行。
 */
export function verifyWritePreservesContent(domainNames, domains, fingerprintDoc, readFile) {
  const problems = [];
  for (const name of domainNames) {
    const cfg = domains[name];
    const entries = fingerprintDoc?.domains?.[name];
    if (!cfg || !Array.isArray(entries) || entries.length === 0) continue;

    const registered = new Set();
    for (const entry of entries) {
      const parsed = parseRangeSpec(entry.spec);
      if (parsed) registered.add(`${parsed.file}#${entry.hash}`);
    }
    if (registered.size === 0) continue;

    const cache = new Map();
    for (const spec of cfg.mutate ?? []) {
      const parsed = parseRangeSpec(spec);
      if (!parsed) continue;
      if (!cache.has(parsed.file)) cache.set(parsed.file, readFile(parsed.file).split(/\r?\n/));
      const lines = cache.get(parsed.file);
      if (parsed.startLine < 1 || parsed.endLine > lines.length) {
        problems.push({
          domain: name,
          spec,
          reason: 'out-of-bounds',
          detail: `区间越界（文件仅 ${lines.length} 行）`,
        });
        continue;
      }
      const hash = hashRangeLines(lines, parsed.startLine, parsed.endLine);
      if (registered.has(`${parsed.file}#${hash}`)) continue;
      problems.push({
        domain: name,
        spec,
        reason: 'content-changed',
        detail: '当前区间内容与已登记指纹不一致：行被新增/删除/改写，语义可能已变化',
        hash,
      });
    }
  }
  return { ok: problems.length === 0, problems };
}

/** 把写入门禁问题渲染成人类可读文本 */
export function formatWriteGuardReport(problems) {
  const lines = [];
  for (const p of problems) {
    lines.push(`  ✗ [${p.domain}] ${p.spec}`);
    lines.push(`      原因: ${p.reason} — ${p.detail}`);
    if (p.hash) lines.push(`      当前区间哈希: ${p.hash}`);
  }
  return lines.join('\n');
}

/** 把漂移明细渲染成人类可读的多行文本 */
export function formatDriftReport(drifts) {
  const lines = [];
  for (const d of drifts) {
    lines.push(`  ✗ [${d.domain}] ${d.spec ?? '(未登记区间)'}`);
    lines.push(`      原因: ${d.reason} — ${d.detail}`);
    if (d.head) lines.push(`      锚点首行: ${d.head.slice(0, 110)}`);
    if (d.suggestion) {
      lines.push(`      建议区间: ${d.suggestion.spec}（${d.suggestion.matchedLines} 行锚点唯一）`);
    } else if (d.weakSuggestion) {
      lines.push(
        `      参考区间: ${d.weakSuggestion.spec}（仅 ${d.weakSuggestion.matchedLines} 行锚点，需人工确认）`,
      );
    } else {
      lines.push('      建议区间: 无法自动定位，请人工确认');
    }
  }
  return lines.join('\n');
}

/** 读取仓库内文件全文（默认以仓库根为基准） */
export function readRepoFile(relPath, repoRoot = REPO_ROOT) {
  return fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
}

/** 读取指纹文档；文件不存在返回 null，交由调用方 fail-closed */
export function loadFingerprintDoc(file = FINGERPRINT_FILE) {
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/**
 * 门禁入口：校验单域指纹，返回可直接用于报错的结构。
 * 指纹文件缺失或区间漂移都视为失败，绝不静默放行。
 */
export function assertDomainFingerprint(domain, domainConfig, opts = {}) {
  const doc = 'doc' in opts ? opts.doc : loadFingerprintDoc(opts.fingerprintFile ?? FINGERPRINT_FILE);
  if (!doc) {
    return {
      ok: false,
      drifts: [],
      message: `变异域区间指纹文件缺失（${opts.fingerprintFile ?? FINGERPRINT_FILE}），请执行 --fix --all 重新登记`,
    };
  }
  const readFile = opts.readFile ?? ((rel) => readRepoFile(rel, opts.repoRoot ?? REPO_ROOT));
  const res = checkDomainAlignment(domain, domainConfig, doc, readFile);
  return { ok: res.ok, drifts: res.drifts, message: res.ok ? '' : formatDriftReport(res.drifts) };
}

/** 门禁入口：批量校验多个域 */
export function assertDomainsFingerprint(domainNames, domains, opts = {}) {
  const drifts = [];
  let missingDoc = false;
  for (const name of domainNames) {
    const cfg = domains[name];
    if (!cfg) continue;
    const res = assertDomainFingerprint(name, cfg, opts);
    if (res.drifts.length === 0 && !res.ok) missingDoc = true;
    drifts.push(...res.drifts);
  }
  const message = missingDoc
    ? `变异域区间指纹文件缺失（${opts.fingerprintFile ?? FINGERPRINT_FILE}），请执行 --fix --all 重新登记`
    : drifts.length > 0
      ? formatDriftReport(drifts)
      : '';
  return { ok: !missingDoc && drifts.length === 0, drifts, message };
}
