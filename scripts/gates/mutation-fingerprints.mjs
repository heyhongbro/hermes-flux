#!/usr/bin/env node
/**
 * 变异域区间指纹维护 CLI（Mutation Domain Fingerprint CLI）
 *
 * 【用途】
 *   1. 校验：`node scripts/gates/mutation-fingerprints.mjs [--domain=<name>|--all] [--json]`
 *   2. 重算：`node scripts/gates/mutation-fingerprints.mjs --write --domain=<name>`
 *   3. 自愈：`node scripts/gates/mutation-fingerprints.mjs --fix --all`
 *
 * 【为什么需要 (Why)】
 *   Stryker 只支持 `path:startLine-endLine`，域注册表的行号一旦漂移，
 *   变异测试就会静默地在错误区间上运行并产出误导分数。
 *   本 CLI 让「行号漂移」变成一次显式、可修复的失败事件。
 *
 * 【安全边界 (Rules)】
 *   - 默认只校验，不改任何文件；
 *   - `--write` 必须显式指定作用域（`--domain=` 或 `--all`），避免顺手把未确认的漂移合法化；
 *   - 定位优先「同长度同哈希唯一命中」，找不到才退回首末锚点；`--fix` 只采纳唯一解，
 *     多义区间一律保留并报错，绝不猜测；
 *   - 写入指纹前校验「当前区间内容哈希必须能在已登记指纹中找到」：行号平移放行，
 *     新增/删除/改写行则拒绝并报人工确认；确认语义无误后才可用 `--accept-content-change` 覆盖。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MUTATION_DOMAINS } from './lib/mutation-domains.mjs';
import {
  FINGERPRINT_FILE,
  REPO_ROOT,
  buildDomainFingerprints,
  checkDomainAlignment,
  formatDriftReport,
  formatWriteGuardReport,
  loadFingerprintDoc,
  readRepoFile,
  verifyWritePreservesContent,
} from './lib/mutation-domain-alignment.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export { FINGERPRINT_FILE, REPO_ROOT, readRepoFile };
export const DOMAIN_REGISTRY_FILE = path.join(HERE, 'lib/mutation-domains.mjs');

const C = {
  reset: '\u001b[0m',
  bold: '\u001b[1m',
  red: '\u001b[31m',
  green: '\u001b[32m',
  yellow: '\u001b[33m',
  cyan: '\u001b[36m',
};

export function loadFingerprints(file = FINGERPRINT_FILE) {
  return loadFingerprintDoc(file);
}

function emptyDoc() {
  return { version: 1, algorithm: 'sha256-16/trim-collapse', domains: {} };
}

/** 解析 CLI，未知/重复/空值一律拒绝 */
export function parseCli(argv = process.argv.slice(2), domains = MUTATION_DOMAINS) {
  let write = false;
  let fix = false;
  let json = false;
  let all = false;
  let acceptContentChange = false;
  let domain = null;

  for (const arg of argv) {
    if (arg === '--write') {
      if (write) return { ok: false, error: '--write 重复' };
      write = true;
      continue;
    }
    if (arg === '--fix') {
      if (fix) return { ok: false, error: '--fix 重复' };
      fix = true;
      continue;
    }
    if (arg === '--accept-content-change') {
      if (acceptContentChange) return { ok: false, error: '--accept-content-change 重复' };
      acceptContentChange = true;
      continue;
    }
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
      if (!Object.prototype.hasOwnProperty.call(domains, value)) {
        return { ok: false, error: `未知域: ${value}` };
      }
      domain = value;
      continue;
    }
    return { ok: false, error: `未知参数: ${arg}` };
  }

  if (all && domain !== null) return { ok: false, error: '--all 与 --domain 互斥' };
  if ((write || fix) && !all && domain === null) {
    return { ok: false, error: '--write / --fix 必须显式指定 --domain=<name> 或 --all' };
  }
  if (fix && write) return { ok: false, error: '--fix 已包含写入，禁止与 --write 并用' };
  if (acceptContentChange && !write && !fix) {
    return { ok: false, error: '--accept-content-change 只能与 --write / --fix 并用' };
  }

  return { ok: true, write, fix, json, all, domain, acceptContentChange };
}

function resolveTargets(req, domains) {
  return req.domain ? [req.domain] : Object.keys(domains);
}

/** 单引号/双引号都精确替换，出现次数必须恰好为 1 */
export function rewriteSpecLiteral(text, oldSpec, newSpec) {
  const escaped = oldSpec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(['"])${escaped}\\1`, 'g');
  const matches = text.match(re) ?? [];
  if (matches.length === 0) return { ok: false, reason: 'not-found' };
  if (matches.length > 1) return { ok: false, reason: 'ambiguous' };
  return { ok: true, text: text.replace(re, (m, quote) => `${quote}${newSpec}${quote}`) };
}

async function reloadDomains() {
  const url = `${pathToFileURL(DOMAIN_REGISTRY_FILE).href}?v=${Date.now()}`;
  const mod = await import(url);
  return mod.MUTATION_DOMAINS;
}

function writeFingerprintDoc(doc) {
  fs.writeFileSync(FINGERPRINT_FILE, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
}

function mergeDomains(doc, domains, targetNames) {
  const fresh = buildDomainFingerprints(domains, readRepoFile);
  for (const name of targetNames) {
    if (fresh.domains[name]) doc.domains[name] = fresh.domains[name];
    else delete doc.domains[name];
  }
  const ordered = {};
  for (const name of Object.keys(domains)) {
    if (doc.domains[name]) ordered[name] = doc.domains[name];
  }
  for (const name of Object.keys(doc.domains)) {
    if (!ordered[name]) ordered[name] = doc.domains[name];
  }
  doc.domains = ordered;
  doc.version = 1;
  doc.algorithm = 'sha256-16/trim-collapse';
  return doc;
}

async function runFix(req, doc, targets) {
  let registryText = fs.readFileSync(DOMAIN_REGISTRY_FILE, 'utf8');
  const failures = [];
  let fixedCount = 0;
  for (const name of targets) {
    const cfg = MUTATION_DOMAINS[name];
    if (!cfg) continue;
    const res = checkDomainAlignment(name, cfg, doc, readRepoFile);
    for (const drift of res.drifts) {
      if (drift.reason !== 'content-drift' || !drift.suggestion) {
        failures.push(drift);
        continue;
      }
      const rewritten = rewriteSpecLiteral(registryText, drift.spec, drift.suggestion.spec);
      if (!rewritten.ok) {
        failures.push({ ...drift, detail: `${drift.detail}（区间字面量替换失败: ${rewritten.reason}）` });
        continue;
      }
      registryText = rewritten.text;
      fixedCount += 1;
      console.log(`${C.green}  ✔ [${name}] ${drift.spec} → ${drift.suggestion.spec}${C.reset}`);
    }
  }

  if (fixedCount > 0) fs.writeFileSync(DOMAIN_REGISTRY_FILE, registryText, 'utf8');
  if (failures.length > 0) {
    console.error(`\n${C.red}✗ 有 ${failures.length} 个漂移区间无法自动定位，请人工确认：${C.reset}`);
    console.error(formatDriftReport(failures));
    return { ok: false, fixedCount, failures };
  }

  const refreshed = fixedCount > 0 ? await reloadDomains() : MUTATION_DOMAINS;
  if (!req.acceptContentChange) {
    const guard = verifyWritePreservesContent(targets, refreshed, doc, readRepoFile);
    if (!guard.ok) {
      console.error(`\n${C.red}✗ 区间内容与已登记指纹不一致，拒绝写入指纹：${C.reset}`);
      console.error(formatWriteGuardReport(guard.problems));
      console.error(
        `\n请逐条确认区间仍覆盖原语义；确认无误后执行: --fix --all --accept-content-change`,
      );
      return { ok: false, fixedCount, failures: guard.problems };
    }
  }
  const nextDoc = mergeDomains(doc ?? emptyDoc(), refreshed, targets);
  writeFingerprintDoc(nextDoc);
  return { ok: true, fixedCount, failures: [] };
}

function runWrite(doc, targets, acceptContentChange) {
  if (!acceptContentChange) {
    const guard = verifyWritePreservesContent(targets, MUTATION_DOMAINS, doc, readRepoFile);
    if (!guard.ok) {
      console.error(`\n${C.red}✗ 区间内容与已登记指纹不一致，拒绝写入指纹：${C.reset}`);
      console.error(formatWriteGuardReport(guard.problems));
      console.error(
        `\n行号平移应当内容哈希一致；哈希不一致说明行被新增/删除/改写。\n请逐条确认区间仍覆盖原语义；确认无误后执行: --write --all --accept-content-change`,
      );
      return { ok: false, problems: guard.problems };
    }
  }
  const nextDoc = mergeDomains(doc ?? emptyDoc(), MUTATION_DOMAINS, targets);
  writeFingerprintDoc(nextDoc);
  return { ok: true, doc: nextDoc };
}

function runCheck(doc, targets) {
  if (!doc) {
    return {
      ok: false,
      drifts: [
        {
          domain: '(registry)',
          spec: null,
          reason: 'fingerprint-missing',
          detail: `指纹文件不存在: ${path.relative(REPO_ROOT, FINGERPRINT_FILE)}，请执行 --fix --all`,
          suggestion: null,
        },
      ],
    };
  }
  const drifts = [];
  for (const name of targets) {
    const cfg = MUTATION_DOMAINS[name];
    if (!cfg) continue;
    const res = checkDomainAlignment(name, cfg, doc, readRepoFile);
    drifts.push(...res.drifts);
  }
  return { ok: drifts.length === 0, drifts };
}

async function main() {
  const req = parseCli(process.argv.slice(2));
  if (!req.ok) {
    console.error(`${C.red}✗ ${req.error}${C.reset}`);
    console.error(
      '用法: node scripts/gates/mutation-fingerprints.mjs [--domain=<name>|--all] [--write|--fix] [--accept-content-change] [--json]',
    );
    process.exitCode = 1;
    return;
  }

  const doc = loadFingerprints();
  const targets = resolveTargets(req, MUTATION_DOMAINS);

  if (req.fix) {
    const res = await runFix(req, doc, targets);
    if (!res.ok) {
      process.exitCode = 1;
      return;
    }
    console.log(`${C.green}✔ 已修正 ${res.fixedCount} 个区间并重算指纹${C.reset}`);
    return;
  }

  if (req.write) {
    const res = runWrite(doc, targets, req.acceptContentChange);
    if (!res.ok) {
      process.exitCode = 1;
      return;
    }
    console.log(`${C.green}✔ 已为 ${targets.length} 个域重算指纹${C.reset}`);
    return;
  }

  const res = runCheck(doc, targets);
  if (req.json) {
    console.log(JSON.stringify(res, null, 2));
  } else if (res.ok) {
    console.log(`${C.green}✔ 变异域区间指纹一致（${targets.length} 个域）${C.reset}`);
  } else {
    console.error(`${C.red}✗ 变异域区间已漂移，Stryker 会在错误的代码上运行：${C.reset}`);
    console.error(formatDriftReport(res.drifts));
    console.error(
      `\n修复: node scripts/gates/mutation-fingerprints.mjs --fix --all\n然后重跑: node scripts/gates/mutation-fingerprints.mjs --write --all`,
    );
  }
  if (!res.ok) process.exitCode = 1;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await main();
}
