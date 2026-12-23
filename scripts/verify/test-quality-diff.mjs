#!/usr/bin/env node
/**
 * Fast diff-scoped static test-quality & branch-change guard.
 *
 * Checks only changed/added lines (or untracked files) in a git diff:
 *   1. test-quality/no-tautological-assert — literal truthy / identical-operand assertions
 *   2. test-quality/no-empty-test — leaf test callbacks overlapping added lines with zero assertion signals
 *   3. test-quality/branch-change-needs-test — modified production branch headers with zero test file edits
 *
 * Usage:
 *   node scripts/verify/test-quality-diff.mjs
 *   node scripts/verify/test-quality-diff.mjs --staged
 *   node scripts/verify/test-quality-diff.mjs --base=origin/feat/relay
 *   node scripts/verify/test-quality-diff.mjs --base=HEAD --repo-root=/tmp/repo
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(HERE, '../..');
const require = createRequire(path.join(DEFAULT_REPO_ROOT, 'package.json'));
const ts = require('typescript');

const TEST_PATH_RE = /^(?:packages\/(?:core|ui|desktop|mobile)\/__tests__\/|scripts\/__tests__\/).*\.test\.mjs$/;
const PROD_BRANCH_PATH_RE = /^packages\/(?:core|ui|desktop|mobile)\/src\/.*\.(?:ts|tsx|js|mjs)$/;
const HELPER_NAME_RE = /^_?(?:assert|expect|verify|check|must|ensure)[A-Z_]/;
const ASSERT_EQUAL_METHODS = new Set(['equal', 'strictEqual', 'deepEqual', 'deepStrictEqual']);
const EXPECT_EQUAL_METHODS = new Set(['toBe', 'toEqual', 'toStrictEqual']);
const DECISION_BIN_OPS = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

export function toPosix(p) {
  return String(p ?? '').replace(/\\/g, '/');
}

export function isTestPath(rel) {
  const posix = toPosix(rel);
  if (posix.includes('/e2e/')) return false;
  return TEST_PATH_RE.test(posix);
}

export function isAnyTestTouchPath(rel) {
  const posix = toPosix(rel);
  return isTestPath(posix) || /^e2e\//.test(posix) || /\.test\.(?:mjs|cjs|js|ts)$/.test(posix);
}

export function isProdBranchPath(rel) {
  const posix = toPosix(rel);
  if (!PROD_BRANCH_PATH_RE.test(posix)) return false;
  if (/\.generated\.ts$/.test(posix) || /\.d\.ts$/.test(posix)) return false;
  if (posix.startsWith('packages/ui/src/i18n/messages/')) return false;
  if (posix.startsWith('packages/ui/src/tokens/')) return false;
  return true;
}

function runGit(repoRoot, args, allowFailure = false) {
  const isExternalRepo = path.resolve(repoRoot) !== path.resolve(DEFAULT_REPO_ROOT);
  const env = isExternalRepo
    ? Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
    : process.env;
  const res = spawnSync('git', args, {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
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

export function resolveBase({ repoRoot = DEFAULT_REPO_ROOT, argv = process.argv.slice(2), env = process.env } = {}) {
  if (argv.includes('--staged')) return 'STAGED';
  const baseArg = argv.find((a) => a.startsWith('--base='));
  if (baseArg) {
    const val = baseArg.slice('--base='.length).trim();
    if (!val) throw new Error('--base value cannot be empty');
    return val;
  }

  const envBase = (env.GITHUB_BASE_REF || env.PR_BASE_REF || '').trim();
  if (envBase) {
    const remoteRef = envBase.startsWith('origin/') ? envBase : `origin/${envBase}`;
    return tryMergeBase(repoRoot, remoteRef) ?? tryMergeBase(repoRoot, envBase) ?? remoteRef;
  }

  const headRes = runGit(repoRoot, ['rev-parse', 'HEAD'], true);
  const head = headRes.status === 0 ? headRes.stdout.trim() : '';

  const upstream = runGit(repoRoot, ['rev-parse', '--abbrev-ref', '@{u}'], true);
  if (upstream.status === 0 && upstream.stdout.trim()) {
    const uRef = upstream.stdout.trim();
    const mb = tryMergeBase(repoRoot, uRef);
    if (mb && mb !== head) return mb;
  }

  for (const ref of ['origin/feat/relay', 'origin/dev/v0.1', 'origin/main', 'main']) {
    const mb = runGit(repoRoot, ['merge-base', 'HEAD', ref], true);
    if (mb.status !== 0) continue;
    const sha = mb.stdout.trim();
    if (sha && sha !== head) return sha;
  }

  const dirty = runGit(repoRoot, ['status', '--porcelain'], true);
  if (dirty.status === 0 && dirty.stdout.trim()) return 'HEAD';
  const hasPrev = runGit(repoRoot, ['rev-parse', '--verify', 'HEAD~1'], true);
  return hasPrev.status === 0 ? 'HEAD~1' : 'HEAD';
}

export function parseGitDiffAddedLines(diffText) {
  const files = new Map();
  let current = null;
  for (const rawLine of String(diffText ?? '').split(/\r?\n/)) {
    if (rawLine.startsWith('+++ b/')) {
      current = toPosix(rawLine.slice('+++ b/'.length).trim());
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
    if (count === 0) continue;
    const set = files.get(current);
    for (let i = 0; i < count; i += 1) set.add(start + i);
  }
  return files;
}

export function collectChangedFiles(repoRoot, base) {
  const diffArgs =
    base === 'STAGED'
      ? ['diff', '--cached', '--unified=0', '--diff-filter=ACMR', '--no-color']
      : ['diff', '--unified=0', '--diff-filter=ACMR', '--no-color', base];
  const diffRes = runGit(repoRoot, diffArgs);
  const files = parseGitDiffAddedLines(diffRes.stdout);

  if (base !== 'STAGED') {
    const untracked = runGit(repoRoot, ['ls-files', '--others', '--exclude-standard']);
    for (const raw of untracked.stdout.split(/\r?\n/)) {
      const rel = toPosix(raw.trim());
      if (!rel) continue;
      const abs = path.join(repoRoot, rel);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
      const lineCount = fs.readFileSync(abs, 'utf8').split(/\r?\n/).length;
      const set = new Set();
      for (let i = 1; i <= lineCount; i += 1) set.add(i);
      files.set(rel, set);
    }
  }
  return files;
}

function readChangedFileSource(repoRoot, base, rel) {
  if (base === 'STAGED') {
    const show = runGit(repoRoot, ['show', `:${toPosix(rel)}`], true);
    if (show.status !== 0) return null;
    return show.stdout;
  }
  const abs = path.join(repoRoot, rel);
  if (!fs.existsSync(abs)) return null;
  return fs.readFileSync(abs, 'utf8');
}

function scriptKindFor(filePath) {
  if (filePath.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (filePath.endsWith('.ts')) return ts.ScriptKind.TS;
  if (filePath.endsWith('.jsx')) return ts.ScriptKind.JSX;
  return ts.ScriptKind.JS;
}

function unwrapParens(node) {
  let cur = node;
  while (cur && ts.isParenthesizedExpression(cur)) cur = cur.expression;
  return cur;
}

function lineSpan(sf, node) {
  const start = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const end = sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
  return { start, end };
}

function rangeOverlaps(start, end, lineSet) {
  for (let line = start; line <= end; line += 1) {
    if (lineSet.has(line)) return true;
  }
  return false;
}

function isTruthyLiteral(node) {
  const n = unwrapParens(node);
  if (!n) return false;
  if (n.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (ts.isNumericLiteral(n)) return Number(n.text) !== 0;
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text.length > 0;
  return false;
}

function comparableExprKey(node) {
  const n = unwrapParens(node);
  if (!n) return null;
  if (n.kind === ts.SyntaxKind.TrueKeyword) return 'lit:true';
  if (n.kind === ts.SyntaxKind.FalseKeyword) return 'lit:false';
  if (n.kind === ts.SyntaxKind.NullKeyword) return 'lit:null';
  if (ts.isNumericLiteral(n)) return `num:${Number(n.text)}`;
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return `str:${n.text}`;
  if (ts.isIdentifier(n)) return `id:${n.text}`;
  if (ts.isPropertyAccessExpression(n)) {
    const base = comparableExprKey(n.expression);
    return base && (base.startsWith('id:') || base.startsWith('prop:')) ? `prop:${base.slice(base.indexOf(':') + 1)}.${n.name.text}` : null;
  }
  return null;
}

function isAssertRootName(name) {
  return name === 'assert' || name === 'expect';
}

function isTestCallExpr(expr) {
  if (ts.isIdentifier(expr)) return expr.text === 'test' || expr.text === 'it';
  if (ts.isPropertyAccessExpression(expr)) {
    const obj = expr.expression;
    const prop = expr.name.text;
    if (prop === 'test' && ts.isIdentifier(obj)) return true;
    if ((prop === 'only' || prop === 'concurrent') && ts.isIdentifier(obj) && (obj.text === 'test' || obj.text === 'it')) return true;
  }
  return false;
}

function isSkippedTestCall(expr) {
  if (!ts.isPropertyAccessExpression(expr)) return false;
  const obj = expr.expression;
  const prop = expr.name.text;
  return (prop === 'skip' || prop === 'todo') && ts.isIdentifier(obj) && (obj.text === 'test' || obj.text === 'it');
}

function getTestCallback(callNode) {
  if (!ts.isCallExpression(callNode) || callNode.arguments.length < 2) return null;
  for (let i = callNode.arguments.length - 1; i >= 1; i -= 1) {
    const arg = unwrapParens(callNode.arguments[i]);
    if (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)) return arg;
  }
  return null;
}

function bodyContainsSkipCall(node) {
  let found = false;
  const SKIP_RECEIVERS = new Set(['t', 'ctx', 'context', 'test', 'it']);
  const visit = (cur) => {
    if (found || !cur) return;
    if (
      ts.isCallExpression(cur) &&
      ts.isPropertyAccessExpression(cur.expression) &&
      cur.expression.name.text === 'skip' &&
      ts.isIdentifier(cur.expression.expression) &&
      SKIP_RECEIVERS.has(cur.expression.expression.text)
    ) {
      found = true;
      return;
    }
    ts.forEachChild(cur, visit);
  };
  visit(node);
  return found;
}

function bodyContainsNestedTest(bodyNode) {
  let found = false;
  const visit = (cur) => {
    if (found || !cur) return;
    if (ts.isCallExpression(cur) && isTestCallExpr(cur.expression) && getTestCallback(cur)) {
      found = true;
      return;
    }
    ts.forEachChild(cur, visit);
  };
  visit(bodyNode);
  return found;
}

function collectLocalFunctions(sf) {
  const fnBodies = new Map();
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      fnBodies.set(node.name.text, node.body);
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const init = unwrapParens(node.initializer);
      if ((ts.isArrowFunction(init) || ts.isFunctionExpression(init)) && init.body) {
        fnBodies.set(node.name.text, init.body);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return fnBodies;
}

function extractDirectSignalsAndCalls(bodyNode) {
  let hasDirectAssert = false;
  const calledNames = new Set();
  const visit = (node) => {
    if (!node) return;
    if (ts.isThrowStatement(node)) {
      hasDirectAssert = true;
    }
    if (ts.isCallExpression(node)) {
      const expr = node.expression;
      if (ts.isIdentifier(expr)) {
        if (isAssertRootName(expr.text) || HELPER_NAME_RE.test(expr.text)) hasDirectAssert = true;
        calledNames.add(expr.text);
      } else if (ts.isPropertyAccessExpression(expr)) {
        const obj = expr.expression;
        const method = expr.name.text;
        if (ts.isIdentifier(obj) && (isAssertRootName(obj.text) || (obj.text === 'fc' && method === 'assert'))) {
          hasDirectAssert = true;
        }
        if (HELPER_NAME_RE.test(method)) hasDirectAssert = true;
        calledNames.add(method);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(bodyNode);
  return { hasDirectAssert, calledNames };
}

function buildAssertionHelperSet(sf) {
  const fnBodies = collectLocalFunctions(sf);
  const directInfo = new Map();
  const assertHelpers = new Set();

  for (const [name, body] of fnBodies) {
    const info = extractDirectSignalsAndCalls(body);
    directInfo.set(name, info);
    if (info.hasDirectAssert) assertHelpers.add(name);
  }

  // Propagate assertion signals up to 2 hops through local helper calls.
  for (let hop = 0; hop < 2; hop += 1) {
    let changed = false;
    for (const [name, info] of directInfo) {
      if (assertHelpers.has(name)) continue;
      for (const callee of info.calledNames) {
        if (assertHelpers.has(callee)) {
          assertHelpers.add(name);
          changed = true;
          break;
        }
      }
    }
    if (!changed) break;
  }

  return assertHelpers;
}

function bodyHasAssertionSignal(bodyNode, assertHelpers) {
  const { hasDirectAssert, calledNames } = extractDirectSignalsAndCalls(bodyNode);
  if (hasDirectAssert) return true;
  for (const callee of calledNames) {
    if (assertHelpers.has(callee)) return true;
  }
  return false;
}

function detectTautologicalAssert(callNode) {
  const expr = callNode.expression;
  const args = callNode.arguments;
  if (ts.isIdentifier(expr) && expr.text === 'assert' && args.length >= 1 && isTruthyLiteral(args[0])) {
    return 'assert(<literal truthy>) always passes';
  }
  if (ts.isPropertyAccessExpression(expr)) {
    const obj = expr.expression;
    const method = expr.name.text;
    if (ts.isIdentifier(obj) && obj.text === 'assert') {
      if (method === 'ok' && args.length >= 1 && isTruthyLiteral(args[0])) {
        return 'assert.ok(<literal truthy>) always passes';
      }
      if (ASSERT_EQUAL_METHODS.has(method) && args.length >= 2) {
        const left = comparableExprKey(args[0]);
        const right = comparableExprKey(args[1]);
        if (left && left === right) {
          return `assert.${method}() compares identical operands`;
        }
      }
    }
    if (
      EXPECT_EQUAL_METHODS.has(method) &&
      args.length >= 1 &&
      ts.isCallExpression(obj) &&
      ts.isIdentifier(obj.expression) &&
      obj.expression.text === 'expect' &&
      obj.arguments.length >= 1
    ) {
      const left = comparableExprKey(obj.arguments[0]);
      const right = comparableExprKey(args[0]);
      if (left && left === right) {
        return `expect(x).${method}(x) compares identical operands`;
      }
    }
  }
  return null;
}

export function analyzeTestFileSource(filePath, sourceText, addedLines) {
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, scriptKindFor(filePath));
  const rawLines = sourceText.split(/\r?\n/);
  const assertHelpers = buildAssertionHelperSet(sf);
  const violations = [];

  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const span = lineSpan(sf, node);
      if (rangeOverlaps(span.start, span.end, addedLines)) {
        const tautReason = detectTautologicalAssert(node);
        if (tautReason) {
          violations.push({
            file: toPosix(filePath),
            line: span.start,
            ruleId: 'test-quality/no-tautological-assert',
            message: `Tautological assertion: ${tautReason}`,
            snippet: (rawLines[span.start - 1] ?? '').trim().slice(0, 110),
          });
        }
      }

      if (!isSkippedTestCall(node.expression) && isTestCallExpr(node.expression)) {
        const cb = getTestCallback(node);
        if (cb && cb.body) {
          const cbSpan = lineSpan(sf, cb.body);
          if (rangeOverlaps(cbSpan.start, cbSpan.end, addedLines)) {
            if (!bodyContainsNestedTest(cb.body) && !bodyContainsSkipCall(cb.body)) {
              if (!bodyHasAssertionSignal(cb.body, assertHelpers)) {
                const startLine = lineSpan(sf, node).start;
                violations.push({
                  file: toPosix(filePath),
                  line: startLine,
                  ruleId: 'test-quality/no-empty-test',
                  message: 'Leaf test callback contains no assertion, throw, or assertion helper call',
                  snippet: (rawLines[startLine - 1] ?? '').trim().slice(0, 110),
                });
              }
            }
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return violations;
}

export function findModifiedBranchLines(filePath, sourceText, addedLines) {
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, scriptKindFor(filePath));
  const decisionLines = new Set();

  const markNodeSpan = (node) => {
    if (!node) return;
    const { start, end } = lineSpan(sf, node);
    for (let l = start; l <= end; l += 1) decisionLines.add(l);
  };

  const visit = (node) => {
    if (!node) return;
    if (ts.isIfStatement(node)) {
      markNodeSpan(node.expression);
      if (node.elseStatement) {
        const elseLine = sf.getLineAndCharacterOfPosition(node.thenStatement.getEnd()).line + 1;
        decisionLines.add(elseLine);
        const elseStartLine = sf.getLineAndCharacterOfPosition(node.elseStatement.getStart(sf)).line + 1;
        if (elseStartLine > elseLine) {
          const textBetween = sourceText.slice(node.thenStatement.getEnd(), node.elseStatement.getStart(sf));
          const elseOffset = textBetween.indexOf('else');
          if (elseOffset >= 0) {
            const pos = node.thenStatement.getEnd() + elseOffset;
            decisionLines.add(sf.getLineAndCharacterOfPosition(pos).line + 1);
          }
        }
      }
    } else if (ts.isConditionalExpression(node)) {
      markNodeSpan(node.condition);
    } else if (ts.isSwitchStatement(node)) {
      markNodeSpan(node.expression);
    } else if (ts.isCaseClause(node)) {
      markNodeSpan(node.expression);
    } else if (ts.isBinaryExpression(node) && DECISION_BIN_OPS.has(node.operatorToken.kind)) {
      decisionLines.add(sf.getLineAndCharacterOfPosition(node.operatorToken.getStart(sf)).line + 1);
    } else if (ts.isCatchClause(node)) {
      decisionLines.add(sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  const hitLines = [];
  for (const line of [...decisionLines].sort((a, b) => a - b)) {
    if (addedLines.has(line)) hitLines.push(line);
  }
  return hitLines;
}

export function auditDiff({ repoRoot = DEFAULT_REPO_ROOT, base = 'HEAD' } = {}) {
  const changed = collectChangedFiles(repoRoot, base);
  const violations = [];
  const touchedTestFiles = [...changed.keys()].filter((rel) => isAnyTestTouchPath(rel));
  const branchChanges = [];

  for (const [rel, addedLines] of changed) {
    if (addedLines.size === 0) continue;
    const isTest = isTestPath(rel);
    const isProd = isProdBranchPath(rel);
    if (!isTest && !isProd) continue;
    const src = readChangedFileSource(repoRoot, base, rel);
    if (src === null) continue;

    if (isTest) {
      violations.push(...analyzeTestFileSource(rel, src, addedLines));
    }
    if (isProd) {
      const hitLines = findModifiedBranchLines(rel, src, addedLines);
      if (hitLines.length > 0) {
        branchChanges.push({ file: rel, lines: hitLines });
      }
    }
  }

  if (branchChanges.length > 0 && touchedTestFiles.length === 0) {
    for (const item of branchChanges) {
      const firstLine = item.lines[0];
      violations.push({
        file: item.file,
        line: firstLine,
        ruleId: 'test-quality/branch-change-needs-test',
        message: `Modified branch logic on line(s) ${item.lines.join(', ')} without any test file change in diff`,
        snippet: `lines: ${item.lines.join(', ')}`,
      });
    }
  }

  return {
    base,
    changedFiles: changed.size,
    touchedTestFiles,
    branchChanges,
    violations,
  };
}

export function main(argv = process.argv.slice(2)) {
  const rootArg = argv.find((a) => a.startsWith('--repo-root='));
  const repoRoot = rootArg ? path.resolve(rootArg.slice('--repo-root='.length)) : DEFAULT_REPO_ROOT;
  const base = resolveBase({ repoRoot, argv });
  const result = auditDiff({ repoRoot, base });

  if (result.violations.length > 0) {
    console.error(`✖ test-quality-diff failed (${result.violations.length} violation(s), base=${result.base})`);
    for (const v of result.violations) {
      console.error(`  [${v.ruleId}] ${v.file}:${v.line}`);
      console.error(`    ${v.message}`);
      if (v.snippet) console.error(`    ${v.snippet}`);
    }
    return 1;
  }

  console.log(
    `✓ test-quality-diff passed (base=${result.base}, files=${result.changedFiles}, tests=${result.touchedTestFiles.length}, prodBranchFiles=${result.branchChanges.length})`,
  );
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  try {
    process.exitCode = main();
  } catch (err) {
    console.error(`✖ test-quality-diff error: ${err.message}`);
    process.exitCode = 1;
  }
}
