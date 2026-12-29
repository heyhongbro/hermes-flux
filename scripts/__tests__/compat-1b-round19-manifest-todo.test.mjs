/**
 * Subtask 1B Round 19 Manifest Runner TODO-Exit-Parity regression test (`R18-P2-3`) —
 * Verifies that `scripts/gates/census-check.mjs` matches direct `node --test` exit status
 * in forced manifest mode (`maxCmdChars: 1`) for expected throwing TODO tests (`test.todo`,
 * `t.todo()`, `t.todo('')`, `{ todo: '' }`, nested `{ todo: true }`), while still exiting 1
 * and preserving failure names for genuine test failures and uncaught top-level throws.
 * (scripts/__tests__/compat-1b-round19-manifest-todo.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { runCensus } from '../gates/census-check.mjs';
import { REPO_ROOT, SUITES } from '../gates/lib/test-targets.mjs';

test('R18-P2-3 (Census): direct and forced manifest modes both exit 0 on expected throwing TODOs while propagating real failures and top-level throws', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r19-todo-parity-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const todoFile = path.join(dir, 'expected-todos.test.mjs');
  fs.writeFileSync(
    todoFile,
    [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "test('passing baseline', () => { assert.equal(1 + 1, 2); });",
      "test.todo('throwing test.todo', () => { throw new Error('wip-fn'); });",
      "test('throwing t.todo with reason', (ctx) => { ctx.todo('tracked-later'); throw new Error('wip-ctx'); });",
      "test('throwing t.todo empty string', (ctx) => { ctx.todo(''); throw new Error('wip-empty-ctx'); });",
      "test('throwing option empty string todo', { todo: '' }, () => { throw new Error('wip-empty-opt'); });",
      "test('nested todo inside passing parent', async (ctx) => {",
      "  await ctx.test('nested throwing todo', { todo: true }, () => { throw new Error('wip-nested'); });",
      '});',
    ].join('\n') + '\n',
    'utf8',
  );

  const mixedFailFile = path.join(dir, 'mixed-todo-and-real-fail.test.mjs');
  fs.writeFileSync(
    mixedFailFile,
    [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "test.todo('expected wip alongside real fail', () => { throw new Error('wip'); });",
      "test('genuine failure must fail census', () => { assert.equal(2 + 2, 5); });",
    ].join('\n') + '\n',
    'utf8',
  );

  const topLevelThrowFile = path.join(dir, 'uncaught-top-level.test.mjs');
  fs.writeFileSync(
    topLevelThrowFile,
    "throw new Error('top-level module boom');\n",
    'utf8',
  );

  const toRel = (p) => path.relative(REPO_ROOT, p).split(path.sep).join('/');
  const runSuiteBothModes = (suiteKey, relFiles) => {
    SUITES[suiteKey] = { label: suiteKey, roots: [], files: relFiles, minFiles: relFiles.length };
    try {
      const direct = runCensus(suiteKey, { concurrency: 1, maxCmdChars: 100_000 });
      const manifest = runCensus(suiteKey, { concurrency: 1, maxCmdChars: 1 });
      return { direct, manifest };
    } finally {
      delete SUITES[suiteKey];
    }
  };

  // 1. Expected throwing TODOs: BOTH direct and forced manifest modes MUST exit 0 (ok: true, fail: 0)
  const todoPair = runSuiteBothModes('__r19_todo_only__', [toRel(todoFile)]);
  assert.equal(todoPair.direct.usedManifest, false, 'direct mode should not use manifest');
  assert.equal(todoPair.manifest.usedManifest, true, 'maxCmdChars: 1 must force manifest mode');
  assert.equal(todoPair.direct.ok, true, `direct mode must pass on throwing TODOs: ${JSON.stringify(todoPair.direct.problems)}`);
  assert.equal(todoPair.manifest.ok, true, `manifest mode must exit 0 on throwing TODOs: ${JSON.stringify(todoPair.manifest.problems)}`);
  assert.equal(todoPair.direct.summary?.fail, 0);
  assert.equal(todoPair.manifest.summary?.fail, 0);
  assert.equal(todoPair.manifest.summary?.todo, todoPair.direct.summary?.todo);
  assert.ok((todoPair.manifest.summary?.todo ?? 0) >= 5, `expected >= 5 todo tests, got ${todoPair.manifest.summary?.todo}`);
  assert.deepEqual(todoPair.manifest.failures, []);

  // 2. Mixed TODO + genuine assertion failure: BOTH modes MUST exit non-zero and preserve failure name
  const mixedPair = runSuiteBothModes('__r19_mixed_fail__', [toRel(mixedFailFile)]);
  assert.equal(mixedPair.direct.ok, false, 'direct mode must fail on genuine failure');
  assert.equal(mixedPair.manifest.ok, false, 'manifest mode must fail on genuine failure');
  assert.ok((mixedPair.manifest.summary?.fail ?? 0) >= 1, 'manifest summary must record real failure count');
  assert.ok(
    mixedPair.manifest.failures.some((f) => f.name.includes('genuine failure must fail census')),
    `manifest failures must retain real failure name: ${JSON.stringify(mixedPair.manifest.failures)}`,
  );

  // 3. Uncaught top-level throw: BOTH modes MUST exit non-zero
  const topPair = runSuiteBothModes('__r19_top_throw__', [toRel(topLevelThrowFile)]);
  assert.equal(topPair.direct.ok, false, 'direct mode must fail on uncaught top-level throw');
  assert.equal(topPair.manifest.ok, false, 'manifest mode must fail on uncaught top-level throw');
});
