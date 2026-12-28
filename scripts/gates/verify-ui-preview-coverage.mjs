#!/usr/bin/env node
/**
 * 确定性 UI 预览防漏覆盖门禁（只扫本次 diff，零历史迁移成本）
 *
 * 规则：
 *   1. 模块覆盖：diff 中改动/新增的视觉目录、CSS 或 i18n 词典未在 `scene-map.mjs` 映射 → EXIT 1；
 *   2a. diff 浮层标签：diff hunk 触及的浮层开标签（<ModalShell / <DialogContent / <ConfirmModal /
 *       <ContextMenu / role="dialog" / role="alertdialog" / data-preview-view，排除 primitives/ 与
 *       patterns/ModalShell.tsx）必须写字面量 data-testid="..." 且被 scenes/*.mjs 或
 *       verify/flux-{gallery,settings}.mjs 引用 → EXIT 1；
 *   2b. 新增深层文件（--diff-filter=A）：新增 *Modal|*Dialog|*Sheet|*Drawer|*Detail|*Screen|
 *       *Popover|*Subpage|*Lightbox|*Picker|*Editor.tsx（排除 primitives/、patterns/）必须带
 *       根字面量 data-testid="..." 且被 scenes/gallery 引用 → EXIT 1。
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyPreviewPath, normalizeRepoPath } from '../preview/scene-map.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(HERE, '../..');

const OVERLAY_TAG_NAMES = new Set(['ModalShell', 'DialogContent', 'ConfirmModal', 'ContextMenu']);
const DEEP_UI_FILE_RE =
  /^packages\/ui\/src\/components-react\/.*(?:Modal|Dialog|Sheet|Drawer|Detail|Screen|Popover|Subpage|Lightbox|Picker|Editor)\.tsx$/;

function runGit(repoRoot, args, allowFailure = false) {
  const isExternalRepo = path.resolve(repoRoot) !== path.resolve(DEFAULT_REPO_ROOT);
  const env = isExternalRepo
    ? Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
    : process.env;
  const res = spawnSync('git', args, {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (res.status !== 0 && !allowFailure) {
    throw new Error(`git ${args.join(' ')} failed: ${(res.stderr || res.stdout || '').trim()}`);
  }
  return res;
}

function tryMergeBase(repoRoot, ref) {
  const mb = runGit(repoRoot, ['merge-base', 'HEAD', ref], true);
  if (mb.status === 0 && mb.stdout.trim()) return mb.stdout.trim();
  const rev = runGit(repoRoot, ['rev-parse', '--verify', ref], true);
  if (rev.status === 0 && rev.stdout.trim()) return ref;
  return null;
}

export function resolveCoverageBase({ repoRoot = DEFAULT_REPO_ROOT, argv = process.argv.slice(2), env = process.env } = {}) {
  if (argv.includes('--staged')) return { mode: 'staged', base: 'STAGED' };
  const baseArg = argv.find((a) => a.startsWith('--base='));
  const isCiFlag = argv.includes('--ci');
  if (baseArg) {
    const val = baseArg.slice('--base='.length).trim();
    if (!val) throw new Error('--base value cannot be empty');
    return { mode: isCiFlag ? 'ci' : 'local', base: val };
  }
  const envBase = (env.GITHUB_BASE_REF || env.PR_BASE_REF || '').trim();
  if (envBase) {
    const remoteRef = envBase.startsWith('origin/') ? envBase : `origin/${envBase}`;
    const resolved = tryMergeBase(repoRoot, remoteRef) ?? tryMergeBase(repoRoot, envBase) ?? remoteRef;
    return { mode: isCiFlag ? 'ci' : 'local', base: resolved };
  }
  for (const ref of ['origin/main', 'main', 'origin/dev/v0.1']) {
    const mb = tryMergeBase(repoRoot, ref);
    if (mb) return { mode: isCiFlag ? 'ci' : 'local', base: mb };
  }
  const hasPrev = runGit(repoRoot, ['rev-parse', '--verify', 'HEAD~1'], true);
  return { mode: isCiFlag ? 'ci' : 'local', base: hasPrev.status === 0 ? 'HEAD~1' : 'HEAD' };
}

export function parseAddedLinesFromDiff(diffText) {
  const files = new Map();
  let current = null;
  for (const rawLine of String(diffText ?? '').split(/\r?\n/)) {
    if (rawLine.startsWith('+++ b/')) {
      current = normalizeRepoPath(rawLine.slice('+++ b/'.length));
      if (!files.has(current)) files.set(current, new Set());
      continue;
    }
    if (rawLine.startsWith('+++ /dev/null')) {
      current = null;
      continue;
    }
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(rawLine);
    if (!m || !current) continue;
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    const set = files.get(current);
    if (count === 0) {
      set.add(start);
      continue;
    }
    for (let i = 0; i < count; i += 1) set.add(start + i);
  }
  return files;
}

export function collectCoverageDiff(repoRoot, { mode, base }) {
  let diffRange;
  if (mode === 'ci') {
    diffRange = [`${base}...HEAD`];
  } else if (mode === 'staged') {
    const mergeHead = runGit(repoRoot, ['rev-parse', '--verify', '-q', 'MERGE_HEAD'], true);
    diffRange = mergeHead.status === 0 && mergeHead.stdout.trim() ? ['--cached', 'MERGE_HEAD'] : ['--cached'];
  } else {
    diffRange = [base];
  }
  const diffRes = runGit(repoRoot, ['diff', '--unified=0', '--diff-filter=ACMR', '--no-color', ...diffRange]);
  const changedLines = parseAddedLinesFromDiff(diffRes.stdout);

  const addedRes = runGit(repoRoot, ['diff', '--name-only', '--diff-filter=A', ...diffRange]);
  const addedFiles = new Set(
    addedRes.stdout
      .split(/\r?\n/)
      .map(normalizeRepoPath)
      .filter(Boolean),
  );

  if (mode === 'local') {
    const untracked = runGit(repoRoot, ['ls-files', '--others', '--exclude-standard']);
    for (const raw of untracked.stdout.split(/\r?\n/)) {
      const rel = normalizeRepoPath(raw);
      if (!rel) continue;
      const abs = path.join(repoRoot, rel);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
      const count = fs.readFileSync(abs, 'utf8').split(/\r?\n/).length;
      const set = new Set();
      for (let i = 1; i <= count; i += 1) set.add(i);
      changedLines.set(rel, set);
      addedFiles.add(rel);
    }
  }

  return { changedLines, addedFiles };
}

function readDiffSource(repoRoot, mode, rel) {
  if (mode === 'staged') {
    const res = runGit(repoRoot, ['show', `:${rel}`], true);
    return res.status === 0 ? res.stdout : null;
  }
  const abs = path.join(repoRoot, rel);
  if (!fs.existsSync(abs)) return null;
  return fs.readFileSync(abs, 'utf8');
}

/**
 * 扫描 JSX 源码中的所有开标签，剥离 `{...}` 表达式块以精确抽取顶层字面量属性。
 */
export function scanJsxOpeningTags(source) {
  const tags = [];
  const n = source.length;
  const lineStarts = [0];
  for (let i = 0; i < n; i += 1) {
    if (source[i] === '\n') lineStarts.push(i + 1);
  }
  const lineOf = (offset) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lineStarts[mid] <= offset) lo = mid + 1;
      else hi = mid - 1;
    }
    return hi + 1;
  };

  let i = 0;
  while (i < n) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '/') {
      while (i < n && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    if (ch !== '<') {
      i += 1;
      continue;
    }

    const nameMatch = /^<([A-Za-z][A-Za-z0-9_.-]*)(?=[\s/>])/.exec(source.slice(i, i + 80));
    if (!nameMatch) {
      i += 1;
      continue;
    }

    const tagStart = i;
    const tagName = nameMatch[1];
    let j = i + 1 + tagName.length;
    let braceDepth = 0;
    let quote = null;
    let topAttrs = '';
    let closed = false;

    while (j < n) {
      const c = source[j];
      const next = source[j + 1];
      if (quote) {
        if (c === '\\') {
          if (braceDepth === 0) topAttrs += c + (next || '');
          j += 2;
          continue;
        }
        if (braceDepth === 0) topAttrs += c;
        if (c === quote) quote = null;
        j += 1;
        continue;
      }
      if (c === '/' && next === '/') {
        while (j < n && source[j] !== '\n') j += 1;
        continue;
      }
      if (c === '/' && next === '*') {
        j += 2;
        while (j < n && !(source[j] === '*' && source[j + 1] === '/')) j += 1;
        j += 2;
        continue;
      }
      if (c === '"' || c === "'" || c === '`') {
        quote = c;
        if (braceDepth === 0) topAttrs += c;
        j += 1;
        continue;
      }
      if (c === '{') {
        braceDepth += 1;
        if (braceDepth === 1) topAttrs += '{ }';
        j += 1;
        continue;
      }
      if (c === '}') {
        if (braceDepth > 0) braceDepth -= 1;
        j += 1;
        continue;
      }
      if (braceDepth === 0 && c === '>') {
        closed = true;
        j += 1;
        break;
      }
      if (braceDepth === 0) topAttrs += c;
      j += 1;
    }

    if (closed) {
      tags.push({
        tagName,
        startOffset: tagStart,
        endOffset: j,
        startLine: lineOf(tagStart),
        endLine: lineOf(j - 1),
        topAttrs,
      });
    }
    i = tagStart + 1;
  }
  return tags;
}

export function loadPreviewReferenceCorpus(repoRoot = DEFAULT_REPO_ROOT, mode = 'local') {
  const chunks = [];
  if (mode === 'staged') {
    const listed = runGit(
      repoRoot,
      [
        'ls-files',
        '--cached',
        '--',
        'scripts/preview/scenes',
        'scripts/verify/flux-gallery.mjs',
        'scripts/verify/flux-settings.mjs',
      ],
      true,
    );
    if (listed.status === 0) {
      for (const raw of listed.stdout.split(/\r?\n/)) {
        const rel = normalizeRepoPath(raw);
        if (!rel || !rel.endsWith('.mjs')) continue;
        const show = runGit(repoRoot, ['show', `:${rel}`], true);
        if (show.status === 0) chunks.push(show.stdout);
      }
    }
    return chunks.join('\n');
  }

  const scenesDir = path.join(repoRoot, 'scripts/preview/scenes');
  if (fs.existsSync(scenesDir)) {
    for (const entry of fs.readdirSync(scenesDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.mjs')) {
        chunks.push(fs.readFileSync(path.join(scenesDir, entry.name), 'utf8'));
      }
    }
  }
  for (const rel of ['scripts/verify/flux-gallery.mjs', 'scripts/verify/flux-settings.mjs']) {
    const abs = path.join(repoRoot, rel);
    if (fs.existsSync(abs)) chunks.push(fs.readFileSync(abs, 'utf8'));
  }
  return chunks.join('\n');
}

function isTestIdReferenced(corpus, testId) {
  const escaped = testId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`['"\`=]${escaped}['"\`\\s>]`).test(corpus);
}

function extractLiteralTestId(topAttrs) {
  const m = /\bdata-testid\s*=\s*["']([^"'{}]+)["']/.exec(topAttrs);
  return m ? m[1].trim() : '';
}

function overlapsLines(startLine, endLine, lineSet) {
  for (let line = startLine; line <= endLine; line += 1) {
    if (lineSet.has(line)) return true;
  }
  return false;
}

function isOverlayTag(tag) {
  if (OVERLAY_TAG_NAMES.has(tag.tagName)) return true;
  if (/\brole\s*=\s*["'](?:dialog|alertdialog)["']/.test(tag.topAttrs)) return true;
  if (/\bdata-preview-view\b/.test(tag.topAttrs)) return true;
  return false;
}

function findReturnedRootTags(source, tags) {
  const roots = [];
  for (const tag of tags) {
    const prefix = source.slice(Math.max(0, tag.startOffset - 40), tag.startOffset);
    if (/\breturn\s*\(?\s*$/.test(prefix)) {
      roots.push(tag);
    }
  }
  return roots.length > 0 ? roots : tags.slice(0, 1);
}

export function auditUiPreviewCoverage({ repoRoot = DEFAULT_REPO_ROOT, changedLines, addedFiles, readSource, referenceCorpus }) {
  const corpus = referenceCorpus ?? loadPreviewReferenceCorpus(repoRoot);
  const violations = [];

  for (const [rel, lineSet] of changedLines) {
    const file = normalizeRepoPath(rel);
    if (!file) continue;

    // Rule 1: Unmapped visual module/CSS/dictionary -> fail closed
    const route = classifyPreviewPath(file);
    if (route.bucket === 'unmapped') {
      violations.push({
        rule: 'ui-preview/unmapped-visual-module',
        file,
        line: 1,
        testId: '',
        message: `${route.reason}. Register it in scripts/preview/scene-map.mjs.`,
      });
      continue;
    }

    const isReactComp = file.startsWith('packages/ui/src/components-react/') && /\.(?:tsx|jsx)$/.test(file);
    const isPrimitive = file.startsWith('packages/ui/src/components-react/primitives/');
    const isPattern = file.startsWith('packages/ui/src/components-react/patterns/');
    if (!isReactComp || isPrimitive || file === 'packages/ui/src/components-react/patterns/ModalShell.tsx') {
      continue;
    }

    const src = readSource(file);
    if (src === null) continue;
    const tags = scanJsxOpeningTags(src);
    const reportedLines = new Set();

    // Rule 2a: Overlay opening tags touched in diff hunks
    for (const tag of tags) {
      if (!isOverlayTag(tag)) continue;
      if (!overlapsLines(tag.startLine, tag.endLine, lineSet)) continue;
      const testId = extractLiteralTestId(tag.topAttrs);
      if (!testId) {
        reportedLines.add(tag.startLine);
        violations.push({
          rule: 'ui-preview/overlay-missing-testid',
          file,
          line: tag.startLine,
          testId: '<missing>',
          message: `<${tag.tagName}> overlay touched in diff must declare a literal data-testid="..."`,
        });
      } else if (!isTestIdReferenced(corpus, testId)) {
        reportedLines.add(tag.startLine);
        violations.push({
          rule: 'ui-preview/overlay-unreferenced-testid',
          file,
          line: tag.startLine,
          testId,
          message: `Overlay data-testid="${testId}" is not referenced by scripts/preview/scenes/*.mjs or scripts/verify/flux-{gallery,settings}.mjs`,
        });
      }
    }

    // Rule 2b: Newly added deep UI files (--diff-filter=A)
    if (!isPattern && addedFiles.has(file) && DEEP_UI_FILE_RE.test(file)) {
      const rootTags = findReturnedRootTags(src, tags);
      const rootWithTestId = rootTags
        .map((tag) => ({ tag, testId: extractLiteralTestId(tag.topAttrs) }))
        .filter((item) => Boolean(item.testId));

      if (rootWithTestId.length === 0) {
        const line = rootTags[0]?.startLine ?? 1;
        if (!reportedLines.has(line)) {
          violations.push({
            rule: 'ui-preview/new-deep-file-missing-testid',
            file,
            line,
            testId: '<missing>',
            message: `Newly added deep UI component "${file}" must declare a root literal data-testid="..."`,
          });
        }
      } else if (!rootWithTestId.some((item) => isTestIdReferenced(corpus, item.testId))) {
        const first = rootWithTestId[0];
        if (!reportedLines.has(first.tag.startLine)) {
          violations.push({
            rule: 'ui-preview/new-deep-file-unreferenced-testid',
            file,
            line: first.tag.startLine,
            testId: first.testId,
            message: `Root data-testid="${first.testId}" in new deep UI file is not referenced by scripts/preview/scenes/*.mjs or scripts/verify/flux-{gallery,settings}.mjs`,
          });
        }
      }
    }
  }

  return { ok: violations.length === 0, violations };
}

export function main(argv = process.argv.slice(2)) {
  const rootArg = argv.find((a) => a.startsWith('--repo-root='));
  const repoRoot = rootArg ? path.resolve(rootArg.slice('--repo-root='.length)) : DEFAULT_REPO_ROOT;
  const resolved = resolveCoverageBase({ repoRoot, argv });
  const { changedLines, addedFiles } = collectCoverageDiff(repoRoot, resolved);
  const result = auditUiPreviewCoverage({
    repoRoot,
    changedLines,
    addedFiles,
    readSource: (rel) => readDiffSource(repoRoot, resolved.mode, rel),
    referenceCorpus: loadPreviewReferenceCorpus(repoRoot, resolved.mode),
  });

  if (!result.ok) {
    console.error(`✖ verify-ui-preview-coverage failed (${result.violations.length} violation(s), mode=${resolved.mode}, base=${resolved.base})`);
    for (const v of result.violations) {
      const loc = v.testId ? `${v.file}:${v.line}:${v.testId}` : `${v.file}:${v.line}`;
      console.error(`  [${v.rule}] ${loc}`);
      console.error(`    ${v.message}`);
    }
    return 1;
  }

  console.log(`✓ verify-ui-preview-coverage passed (mode=${resolved.mode}, base=${resolved.base}, files=${changedLines.size})`);
  return 0;
}

function isMainEntry() {
  if (!process.argv[1]) return false;
  const entry = path.resolve(process.argv[1]);
  if (!fs.existsSync(entry)) return false;
  return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
}

if (isMainEntry()) {
  try {
    process.exitCode = main();
  // gate-degrade: 捕获顶层 CLI 参数或 git 调用异常并以非零状态退出
  } catch (err) {
    console.error(`✖ verify-ui-preview-coverage error: ${err?.message || String(err)}`);
    process.exitCode = 1;
  }
}
