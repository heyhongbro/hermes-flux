#!/usr/bin/env node
/**
 * Commit Message 规范门禁（Conventional Commits 1.0.0）。
 *
 * 【设计意图 (Why)】
 *   统一的 Conventional Commits 提交规范能让 PR 变更分类、自动生成 CHANGELOG、
 *   以及语义化发版一目了然；同时避免无意义的 `wip`、`update`、`fix` 等低信息提交污染历史。
 *
 * 【规则 (Rules)】
 *   1. 允许类型：`feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`；
 *   2. 格式：`<type>[([scope[,scope2]])][!]: <subject>`，冒号后必须有 1 个空格；
 *   3. 主题长度 <= 160 字符（建议 <= 72 字符），`<subject>` 非空白字符 >= 3，且末尾不得带 `.` 或 `。`；
 *   4. 若存在正文（body），标题行与正文之间必须保留 1 个空行；
 *   5. 自动剔除 Git 注释行（`# ...`）与裁剪线（`# ---- >8 ----` 及之后内容）；
 *   6. 自动放行 Git 原生自动生成的标题：`Merge `、`Revert "`、`fixup! `、`squash! `、`amend! `。
 */

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ALLOWED_TYPES = Object.freeze([
  'feat',
  'fix',
  'docs',
  'style',
  'refactor',
  'perf',
  'test',
  'build',
  'ci',
  'chore',
  'revert',
]);

export const MAX_HEADER_LENGTH = 160;
const TYPE_PATTERN = ALLOWED_TYPES.join('|');
const SCOPE_PATTERN = '[a-z0-9][a-z0-9._/-]*(?:,[a-z0-9][a-z0-9._/-]*)*';
const HEADER_RE = new RegExp(`^(${TYPE_PATTERN})(?:\\((${SCOPE_PATTERN})\\))?!?: (\\S.*)$`);
const EXEMPT_HEADER_RE = /^(?:Merge |Revert "|fixup! |squash! |amend! )/;
const SCISSORS_LINE = '# ------------------------ >8 ------------------------';

/**
 * 去除 Git 剪刀线及 `#` 注释行并保留原始文本结构。
 */
export function cleanCommitMessage(raw) {
  const normalized = String(raw || '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const kept = [];
  for (const line of lines) {
    if (line.startsWith(SCISSORS_LINE)) break;
    if (line.startsWith('#')) continue;
    kept.push(line);
  }
  while (kept.length > 0 && kept[0].trim() === '') kept.shift();
  while (kept.length > 0 && kept[kept.length - 1].trim() === '') kept.pop();
  return kept.join('\n');
}

/**
 * 校验单条 Commit Message 是否符合 Conventional Commits 规范。
 */
export function validateCommitMessage(raw) {
  const cleaned = cleanCommitMessage(raw);
  if (!cleaned) {
    return { ok: false, header: '', errors: ['Commit message 不能为空'] };
  }

  const lines = cleaned.split('\n');
  const header = lines[0];
  if (EXEMPT_HEADER_RE.test(header)) {
    return { ok: true, header, errors: [] };
  }

  const errors = [];
  if (header.length > MAX_HEADER_LENGTH) {
    errors.push(`标题长度 ${header.length} 超过上限 ${MAX_HEADER_LENGTH} 字符（建议 <= 72 字符）`);
  }

  const match = HEADER_RE.exec(header);
  if (!match) {
    errors.push(
      `标题必须符合 "<type>(<scope>): <subject>"（允许 type: ${ALLOWED_TYPES.join(', ')}；scope 仅允许小写字母/数字/._/- 及逗号）`,
    );
  } else {
    const subject = match[3].trim();
    if (subject.replace(/\s+/g, '').length < 3) {
      errors.push('冒号后的 <subject> 有效非空白字符不能少于 3 个');
    }
    if (/[.。]$/.test(subject)) {
      errors.push('<subject> 末尾不要加句号 `.` 或 `。`');
    }
  }

  if (lines.length > 1 && lines[1].trim() !== '') {
    errors.push('标题行与正文（body）之间必须保留一个空行');
  }

  return { ok: errors.length === 0, header, errors };
}

/**
 * 使用 git log 校验指定提交范围内的全部非合并提交。
 */
export function verifyCommitRange(range, opts = {}) {
  const cwd = opts.cwd || process.cwd();
  const raw = execFileSync(
    'git',
    ['log', '--no-merges', '--format=%H%x1f%B%x1e', range],
    { cwd, encoding: 'utf8' },
  );

  const records = raw.split('\x1e').filter((entry) => entry.trim().length > 0);
  const failures = [];
  for (const record of records) {
    const sep = record.indexOf('\x1f');
    const sha = (sep >= 0 ? record.slice(0, sep) : '').trim();
    const message = sep >= 0 ? record.slice(sep + 1) : record;
    const res = validateCommitMessage(message);
    if (!res.ok) {
      failures.push({ sha: sha.slice(0, 8), header: res.header, errors: res.errors });
    }
  }
  return { total: records.length, failures };
}

function canResolveRef(ref, cwd) {
  const res = spawnSync('git', ['rev-parse', '--verify', '--quiet', ref], { cwd, stdio: 'ignore' });
  return res.status === 0;
}

function resolveCiRange(cwd) {
  const baseRef = (process.env.PR_BASE_REF || process.env.GITHUB_BASE_REF || '').trim();
  if (baseRef) {
    if (canResolveRef(`origin/${baseRef}`, cwd)) return `origin/${baseRef}..HEAD`;
    if (canResolveRef(baseRef, cwd)) return `${baseRef}..HEAD`;
  }
  if (canResolveRef('HEAD~1', cwd)) return 'HEAD~1..HEAD';
  return 'HEAD^@..HEAD';
}

function printFailureExamples() {
  console.error('\n示例（Conventional Commits）：');
  console.error('  feat(ui): add dark contrast token for modal header');
  console.error('  fix(ci,tests): guard windows path separator in gate script');
  console.error('  docs(feature-trees): update E2E coverage inventory');
}

function main() {
  const args = process.argv.slice(2);
  const cwd = process.cwd();

  const fileIdx = args.indexOf('--file');
  const msgIdx = args.indexOf('--message');
  const rangeIdx = args.indexOf('--range');

  if (fileIdx >= 0 || msgIdx >= 0) {
    const raw = fileIdx >= 0 ? fs.readFileSync(args[fileIdx + 1], 'utf8') : String(args[msgIdx + 1] ?? '');
    const res = validateCommitMessage(raw);
    if (!res.ok) {
      console.error(`✘ Commit message 校验失败: "${res.header}"`);
      for (const err of res.errors) console.error(`  - ${err}`);
      printFailureExamples();
      process.exitCode = 1;
      return;
    }
    console.log(`✔ Commit message 规范通过: ${res.header}`);
    return;
  }

  const range = rangeIdx >= 0 ? args[rangeIdx + 1] : resolveCiRange(cwd);
  const result = verifyCommitRange(range, { cwd });
  if (result.failures.length > 0) {
    console.error(`✘ 在范围 ${range} 中发现 ${result.failures.length} 个不符合规范的提交（共检查 ${result.total} 个）：`);
    for (const f of result.failures) {
      console.error(`  - ${f.sha}: "${f.header}"`);
      for (const err of f.errors) console.error(`      · ${err}`);
    }
    printFailureExamples();
    process.exitCode = 1;
    return;
  }
  console.log(`✔ Commit message 门禁通过（范围 ${range}，共校验 ${result.total} 个非合并提交）`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
