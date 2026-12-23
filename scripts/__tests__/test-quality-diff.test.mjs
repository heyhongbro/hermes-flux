import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  analyzeTestFileSource,
  auditDiff,
  findModifiedBranchLines,
  isAnyTestTouchPath,
  isProdBranchPath,
  isTestPath,
  main,
  parseGitDiffAddedLines,
  resolveBase,
} from '../verify/test-quality-diff.mjs';

const SCRIPT_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../verify/test-quality-diff.mjs');

function cleanGitEnv(base = process.env) {
  const env = { ...base };
  for (const k of Object.keys(env)) {
    if (k.startsWith('GIT_')) delete env[k];
  }
  return env;
}

function makeTempGitRepo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flux-tqd-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = cleanGitEnv();
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: dir,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  git('init', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test User');
  const write = (rel, content) => {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
    return abs;
  };
  write('README.md', '# fixture\n');
  git('add', 'README.md');
  git('commit', '-m', 'init');
  return { dir, git, write };
}

test('path matchers classify root-level ui tests, excluded dirs, and prod sources accurately', () => {
  assert.equal(isTestPath('packages/ui/__tests__/settings-modal.test.mjs'), true);
  assert.equal(isTestPath('packages/core/__tests__/formal/ws-fsm.test.mjs'), true);
  assert.equal(isTestPath('scripts/__tests__/test-quality-diff.test.mjs'), true);
  assert.equal(isTestPath('packages/desktop/__tests__/e2e/app.test.mjs'), false);
  assert.equal(isTestPath('packages/core/src/a.ts'), false);

  assert.equal(isAnyTestTouchPath('e2e/l3/01.spec.mjs'), true);
  assert.equal(isAnyTestTouchPath('packages/ui/__tests__/foo.test.mjs'), true);
  assert.equal(isAnyTestTouchPath('packages/ui/src/tokens/skins.ts'), false);

  assert.equal(isProdBranchPath('packages/core/src/relay/access.ts'), true);
  assert.equal(isProdBranchPath('packages/ui/src/components-react/Foo.tsx'), true);
  assert.equal(isProdBranchPath('packages/core/src/rpc/contracts/x.generated.ts'), false);
  assert.equal(isProdBranchPath('packages/core/src/index.d.ts'), false);
  assert.equal(isProdBranchPath('packages/ui/src/i18n/messages/zh.ts'), false);
  assert.equal(isProdBranchPath('packages/ui/src/tokens/skins.ts'), false);
  assert.equal(isProdBranchPath('scripts/verify/foo.mjs'), false);
});

test('parseGitDiffAddedLines handles adds, pure deletes, /dev/null, and CRLF', () => {
  const diff = [
    '+++ b/packages/core/src/a.ts',
    '@@ -10,0 +11,2 @@',
    '+if (x) {',
    '+  return 1;',
    '@@ -20,2 +22,0 @@',
    '-removed',
    '+++ /dev/null',
    '@@ -1,2 +0,0 @@',
    '-gone',
    '+++ b/packages/ui/__tests__/a.test.mjs',
    '@@ -1 +1 @@',
    '+assert.equal(a, b);',
  ].join('\r\n');

  const parsed = parseGitDiffAddedLines(diff);
  assert.deepEqual([...parsed.get('packages/core/src/a.ts')], [11, 12]);
  assert.deepEqual([...parsed.get('packages/ui/__tests__/a.test.mjs')], [1]);
  assert.equal(parsed.size, 2);
});

test('analyzeTestFileSource flags tautological assertions and accepts real comparisons', () => {
  const src = [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "test('taut', () => {",
    '  assert.ok(true);',
    '  assert(1);',
    '  assert.equal(x, x);',
    "  assert.strictEqual('a', 'a');",
    '  assert.deepEqual(obj.a, obj.a);',
    '  expect(true).toBe(true);',
    '  expect(val).toStrictEqual(val);',
    '  assert.ok(result);',
    '  assert.equal(actual, expected);',
    '  assert.equal(obj.a, obj.b);',
    '  assert.ok(false);',
    '  expect(a).toEqual(b);',
    '});',
  ].join('\n');
  const added = new Set([4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  const violations = analyzeTestFileSource('packages/core/__tests__/x.test.mjs', src, added);
  assert.deepEqual(
    violations.map((v) => [v.ruleId, v.line]),
    [
      ['test-quality/no-tautological-assert', 4],
      ['test-quality/no-tautological-assert', 5],
      ['test-quality/no-tautological-assert', 6],
      ['test-quality/no-tautological-assert', 7],
      ['test-quality/no-tautological-assert', 8],
      ['test-quality/no-tautological-assert', 9],
      ['test-quality/no-tautological-assert', 10],
    ],
  );
});

test('analyzeTestFileSource checks leaf tests across full body, 2-hop helpers, skip, and subtests', () => {
  const src = [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    'const innerHelper = (a, b) => assert.equal(a, b);',
    'function outerHelper(x) { return innerHelper(x, 42); }',
    "test('empty', () => {",
    '  const x = 1;',
    '});',
    "test('uses-2hop-helper', () => {",
    '  outerHelper(42);',
    '});',
    "test('uses-named-verify', () => {",
    '  verifyState(1);',
    '});',
    "test('uses-throw', () => {",
    "  throw new Error('fail');",
    '});',
    "test('skipped-inner', (t) => {",
    "  t.skip('not applicable');",
    '});',
    "test('empty-with-items-skip', () => {",
    '  items.skip();',
    '});',
    "test('options-and-only', { timeout: 10 }, () => {",
    '  assert.ok(result);',
    '});',
    "test.skip('skipped-outer', () => {",
    '  const y = 1;',
    '});',
    "test('container-with-subtests', async (t) => {",
    "  await t.test('empty-leaf', () => {",
    '    const z = 2;',
    '  });',
    "  await t.test('good-leaf', () => {",
    '    assert.equal(actual, 2);',
    '  });',
    '});',
    "test('edited-non-assert-line', () => {",
    '  const mock = { ok: true };',
    '  const out = mock.ok;',
    '  assert.equal(out, true);',
    '});',
  ].join('\n');

  const added = new Set([6, 9, 12, 15, 18, 21, 24, 27, 31, 34, 38]);
  const violations = analyzeTestFileSource('packages/core/__tests__/y.test.mjs', src, added);
  assert.deepEqual(
    violations.map((v) => [v.ruleId, v.line]),
    [
      ['test-quality/no-empty-test', 5],
      ['test-quality/no-empty-test', 20],
      ['test-quality/no-empty-test', 30],
    ],
  );
});

test('findModifiedBranchLines detects decision headers only and ignores block body edits', () => {
  const src = [
    'export function f(a, b, c) {',
    '  if (a > 0) {',
    '    console.log(a);',
    '  } else {',
    '    return b ?? c;',
    '  }',
    '  const x = a ? 1 : 2;',
    '  switch (b) {',
    '    case 1:',
    '      return a && c;',
    '    default:',
    '      break;',
    '  }',
    '  try {',
    '    return x;',
    '  } catch (err) {',
    '    return err ? -1 : 0;',
    '  }',
    '}',
  ].join('\n');

  assert.deepEqual(findModifiedBranchLines('packages/core/src/f.ts', src, new Set([3, 12, 15])), []);
  assert.deepEqual(
    findModifiedBranchLines('packages/core/src/f.ts', src, new Set([2, 4, 5, 7, 8, 9, 10, 16, 17])),
    [2, 4, 5, 7, 8, 9, 10, 16, 17],
  );
});

test('auditDiff and CLI honor --staged partial staging via git show and untracked files', (t) => {
  const { dir, git, write } = makeTempGitRepo(t);
  assert.equal(resolveBase({ repoRoot: dir, argv: ['--staged'] }), 'STAGED');
  assert.equal(resolveBase({ repoRoot: dir, argv: ['--base=HEAD'] }), 'HEAD');
  assert.throws(() => resolveBase({ repoRoot: dir, argv: ['--base='] }), /empty/);

  // Zero-diff repo passes
  const emptyRes = auditDiff({ repoRoot: dir, base: 'HEAD' });
  assert.equal(emptyRes.violations.length, 0);
  assert.equal(main([`--repo-root=${dir}`, '--base=HEAD']), 0);

  // Untracked prod file with branch and no test fails
  write('packages/core/src/newMod.ts', 'export const fn = (x: number) => (x > 0 ? 1 : 0);\n');
  const untrackedFail = auditDiff({ repoRoot: dir, base: 'HEAD' });
  assert.equal(untrackedFail.violations.length, 1);
  assert.equal(untrackedFail.violations[0].ruleId, 'test-quality/branch-change-needs-test');

  // Adding a root-level UI test file satisfies branch-change check
  write(
    'packages/ui/__tests__/new-mod.test.mjs',
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('ok', () => { assert.equal(actual, 1); });\n",
  );
  const withTest = auditDiff({ repoRoot: dir, base: 'HEAD' });
  assert.equal(withTest.violations.length, 0);

  // Partial staging: stage bad tautological assertion, then overwrite working tree with valid assertion.
  // --staged MUST inspect the staged index blob and FAIL.
  write(
    'packages/ui/__tests__/staged-check.test.mjs',
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('bad', () => { assert.ok(true); });\n",
  );
  git('add', 'packages/ui/__tests__/staged-check.test.mjs');
  write(
    'packages/ui/__tests__/staged-check.test.mjs',
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('good', () => { assert.equal(val, 1); });\n",
  );
  const stagedRes = auditDiff({ repoRoot: dir, base: 'STAGED' });
  assert.equal(stagedRes.violations.length, 1);
  assert.equal(stagedRes.violations[0].ruleId, 'test-quality/no-tautological-assert');

  const cliFail = spawnSync(process.execPath, [SCRIPT_PATH, `--repo-root=${dir}`, '--staged'], {
    env: cleanGitEnv(),
    encoding: 'utf8',
  });
  assert.equal(cliFail.status, 1);
  assert.match(cliFail.stderr, /test-quality\/no-tautological-assert/);

  // Non-staged diff sees working-tree valid version
  const worktreeRes = auditDiff({ repoRoot: dir, base: 'HEAD' });
  assert.equal(worktreeRes.violations.length, 0);
});
