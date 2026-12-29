/**
 * Subtask 1B Round 16 Census Batching regression tests (`R15-P1-1`) —
 * Verifies `scripts/gates/census-check.mjs` batches test file lists by safe command-line length
 * so Windows `npm test` (>32,767 chars) never hits `ENAMETOOLONG`, aggregates TAP counts & failures
 * across sequential batches, reports spawn errors and non-zero exits, and enforces existing census
 * minimums and skip budgets on aggregated totals.
 * (scripts/__tests__/compat-1b-round16-census-batching.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { runCensus } from '../gates/census-check.mjs';
import { REPO_ROOT, SUITES } from '../gates/lib/test-targets.mjs';

function makeTempSuiteFiles(t, prefix, specs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const files = [];
  for (const spec of specs) {
    const abs = path.join(dir, spec.name);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, spec.body, 'utf8');
    files.push(path.relative(REPO_ROOT, abs).split(path.sep).join('/'));
  }
  return { dir, files };
}

test('R15-P1-1 (Census): >35,000-char test file list batches safely without ENAMETOOLONG and aggregates exact TAP totals', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r16-census-long-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const relDir = path.relative(REPO_ROOT, dir).split(path.sep).join('/');
  // Keep every absolute path safely below Windows MAX_PATH (240 chars) while pushing total argv > 35,000 chars
  const maxNameLen = Math.max(40, Math.min(180, 235 - dir.length));
  const suffix = '_000.test.mjs';
  const padLen = Math.max(10, maxNameLen - suffix.length);
  const perFileArgLen = relDir.length + 1 + padLen + suffix.length + 3;
  const fileCount = Math.ceil(35_500 / perFileArgLen);

  const files = [];
  const tinyBody = "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('ok', () => assert.equal(1, 1));\n";
  for (let i = 0; i < fileCount; i += 1) {
    const idx = String(i).padStart(3, '0');
    const name = `${'p'.repeat(padLen)}_${idx}.test.mjs`;
    const abs = path.join(dir, name);
    fs.writeFileSync(abs, tinyBody, 'utf8');
    files.push(path.relative(REPO_ROOT, abs).split(path.sep).join('/'));
  }

  const totalRawArgChars = files.reduce((acc, f) => acc + f.length + 1, 0);
  assert.ok(totalRawArgChars > 34_000, `fixture command line must exceed Windows 32767 limit (got ${totalRawArgChars})`);

  const suiteKey = '__r16_long_cmd_probe__';
  SUITES[suiteKey] = {
    label: 'R16 Long Command Line Probe',
    roots: [],
    files,
    minFiles: fileCount,
  };
  t.after(() => {
    delete SUITES[suiteKey];
  });

  const res = runCensus(suiteKey, { concurrency: 8 });
  assert.equal(res.ok, true, `runCensus must succeed via manifest runner without ENAMETOOLONG; problems=${JSON.stringify(res.problems)}`);
  assert.equal(res.usedManifest, true, 'expected >35,000-char command line to route through single-process manifest runner');
  assert.equal(res.files, fileCount);
  assert.equal(res.summary?.tests, fileCount);
  assert.equal(res.summary?.pass, fileCount);
  assert.equal(res.summary?.fail, 0);
  assert.equal(res.summary?.skipped, 0);
  assert.deepEqual(res.problems, []);
});

test('R15-P1-1 (Census): manifest runner reports failures, skip budget breaches, spawn errors, and non-zero exits accurately', (t) => {
  const passBody = "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('pass-case', () => assert.equal(2, 2));\n";
  const failBody = "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('boom-case', () => assert.equal(1, 2));\n";
  const skipBody = "import test from 'node:test';\ntest('skip-case', (ctx) => ctx.skip('budget check'));\n";

  // 1. All pass via manifest mode (forced via maxCmdChars: 1) + native single-process LCOV check
  {
    const { dir, files } = makeTempSuiteFiles(t, 'r16-batch-pass-', [
      { name: 'batch_alpha_one.test.mjs', body: passBody },
      { name: 'batch_beta_two.test.mjs', body: passBody },
      { name: 'batch_gamma_three.test.mjs', body: passBody },
      { name: 'batch_delta_four.test.mjs', body: passBody },
    ]);
    const lcovFile = path.join(dir, 'merged.lcov');
    const key = '__r16_batch_pass__';
    SUITES[key] = { label: 'R16 Batch Pass', roots: [], files, minFiles: 4 };
    try {
      const res = runCensus(key, { concurrency: 2, maxCmdChars: 1, lcovOut: lcovFile });
      assert.equal(res.ok, true, `manifest pass failed: ${JSON.stringify(res.problems)}`);
      assert.equal(res.usedManifest, true, 'tight maxCmdChars must activate manifest runner');
      assert.equal(res.summary?.tests, 4);
      assert.equal(res.summary?.pass, 4);
      assert.equal(res.summary?.fail, 0);
      assert.ok(fs.existsSync(lcovFile), 'manifest lcovOut must produce native lcov file');
    } finally {
      delete SUITES[key];
    }
  }

  // 2. Failure in manifest run must be reported with exact failure name
  {
    const { files } = makeTempSuiteFiles(t, 'r16-batch-fail-', [
      { name: 'batch_ok_1.test.mjs', body: passBody },
      { name: 'batch_ok_2.test.mjs', body: passBody },
      { name: 'batch_ok_3.test.mjs', body: passBody },
      { name: 'batch_z_fail.test.mjs', body: failBody },
    ]);
    const key = '__r16_batch_fail__';
    SUITES[key] = { label: 'R16 Batch Fail', roots: [], files, minFiles: 4 };
    try {
      const res = runCensus(key, { concurrency: 2, maxCmdChars: 1 });
      assert.equal(res.ok, false);
      assert.equal(res.usedManifest, true);
      assert.equal(res.summary?.tests, 4);
      assert.equal(res.summary?.pass, 3);
      assert.equal(res.summary?.fail, 1);
      assert.ok(
        res.failures.some((f) => f.name.includes('boom-case')),
        `expected failure boom-case, got ${JSON.stringify(res.failures)}`,
      );
      assert.ok(
        res.problems.some((p) => p.includes('失败 1 个用例')),
        `expected fail count problem, got ${JSON.stringify(res.problems)}`,
      );
    } finally {
      delete SUITES[key];
    }
  }

  // 3. Skipped tests exceed skip budget (0 for custom suite)
  {
    const { files } = makeTempSuiteFiles(t, 'r16-batch-skip-', [
      { name: 'batch_skip_1.test.mjs', body: skipBody },
      { name: 'batch_skip_2.test.mjs', body: passBody },
      { name: 'batch_skip_3.test.mjs', body: skipBody },
    ]);
    const key = '__r16_batch_skip__';
    SUITES[key] = { label: 'R16 Batch Skip', roots: [], files, minFiles: 3 };
    try {
      const res = runCensus(key, { concurrency: 2, maxCmdChars: 1 });
      assert.equal(res.ok, false);
      assert.equal(res.usedManifest, true);
      assert.equal(res.summary?.tests, 3);
      assert.equal(res.summary?.pass, 1);
      assert.equal(res.summary?.skipped, 2);
      assert.ok(
        res.problems.some((p) => p.includes('跳过 2 个用例')),
        `expected skip budget breach, got ${JSON.stringify(res.problems)}`,
      );
    } finally {
      delete SUITES[key];
    }
  }

  // 4. Spawn error (ENAMETOOLONG) and non-zero exit mismatch are captured explicitly with short manifest argv
  {
    const { files } = makeTempSuiteFiles(t, 'r16-batch-err-', [
      { name: 'batch_err_1.test.mjs', body: passBody },
      { name: 'batch_err_2.test.mjs', body: passBody },
    ]);
    const key = '__r16_batch_err__';
    SUITES[key] = { label: 'R16 Batch SpawnErr', roots: [], files, minFiles: 2 };
    try {
      const spawnErr = Object.assign(new Error('spawnSync node ENAMETOOLONG'), { code: 'ENAMETOOLONG' });
      const resErr = runCensus(key, {
        maxCmdChars: 1,
        spawnImpl: () => ({ status: null, stdout: '', stderr: '', error: spawnErr }),
      });
      assert.equal(resErr.ok, false);
      assert.ok(
        resErr.problems.some((p) => p.includes('ENAMETOOLONG')),
        `expected ENAMETOOLONG in problems, got ${JSON.stringify(resErr.problems)}`,
      );

      let call = 0;
      let capturedArgs = [];
      const resExit = runCensus(key, {
        maxCmdChars: 1,
        spawnImpl: (_exec, args) => {
          call += 1;
          capturedArgs = args;
          return {
            status: 1,
            stdout: '# tests 2\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n',
            stderr: '',
          };
        },
      });
      assert.equal(call, 1, `expected single manifest spawn with maxCmdChars: 1, got ${call}`);
      assert.equal(resExit.usedManifest, true);
      assert.ok(
        capturedArgs.some((a) => a.startsWith('--run-manifest=')),
        `expected --run-manifest= arg, got ${JSON.stringify(capturedArgs)}`,
      );
      assert.equal(resExit.ok, false);
      assert.ok(
        resExit.problems.some((p) => p.includes('退出码')),
        `expected non-zero exit mismatch problem, got ${JSON.stringify(resExit.problems)}`,
      );
    } finally {
      delete SUITES[key];
    }
  }
});
