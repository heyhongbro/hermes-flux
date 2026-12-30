/**
 * Subtask 1B Round 18 Single-Process Manifest Census & Native V8 LCOV regression tests (`R17-P1-1`, `R17-P2-2`) —
 * R17-P1-1 (verifies real CI parseLcov produces identical 2/3 and 2/2 branch counts on one-line conditional
 *           expressions regardless of file-list command length),
 * R17-P2-2 (verifies distinct same-name methods on separate lines preserve both FN declarations and FNH/FNF=1/2).
 * (scripts/__tests__/compat-1b-round18-manifest-census.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { runCensus } from '../gates/census-check.mjs';
import { REPO_ROOT, SUITES } from '../gates/lib/test-targets.mjs';

function loadRealCiParseLcov() {
  const srcPath = path.join(REPO_ROOT, 'scripts/verify/new-code-coverage.mjs');
  const src = fs.readFileSync(srcPath, 'utf8');
  const start = src.indexOf('function parseLcov(lcovPath)');
  assert.ok(start !== -1, 'scripts/verify/new-code-coverage.mjs must define parseLcov');
  const end = src.indexOf('/* ---------------- 5.', start);
  assert.ok(end > start, 'unable to slice parseLcov from new-code-coverage.mjs');
  const fnSource = src.slice(start, end);
  return new Function('fs', 'path', `${fnSource}\nreturn parseLcov;`)(fs, path);
}

function runDirectSingleNodeLcov(relFiles, lcovOutPath) {
  const env = { ...process.env, FORCE_COLOR: '0' };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(
    process.execPath,
    [
      '--test',
      '--experimental-test-coverage',
      '--test-reporter=lcov',
      `--test-reporter-destination=${lcovOutPath}`,
      '--test-concurrency=2',
      ...relFiles,
    ],
    { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30_000, env },
  );
  assert.equal(r.status, 0, `direct node --test failed: ${r.stderr}`);
}

function findRecordBySuffix(recordsMap, suffix) {
  for (const [sf, rec] of recordsMap.entries()) {
    if (sf.endsWith(suffix)) return rec;
  }
  return null;
}

test('R17-P1-1 (Census): single-process manifest runner preserves exact V8 branch coverage (2/3 partial and 2/2 full) on one-line ternary under real CI parseLcov', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r18-v8-branch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const modPath = path.join(dir, 'one-line-pick.mjs');
  fs.writeFileSync(modPath, 'export function pick(a) { return a ? 1 : 0; }\n', 'utf8');

  const truePath = path.join(dir, 'pick-true.test.mjs');
  fs.writeFileSync(
    truePath,
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { pick } from './one-line-pick.mjs';\ntest('true arm', () => assert.equal(pick(true), 1));\n",
    'utf8',
  );

  const importOnlyPath = path.join(dir, 'pick-import-only.test.mjs');
  fs.writeFileSync(
    importOnlyPath,
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { pick } from './one-line-pick.mjs';\ntest('import only', () => assert.equal(typeof pick, 'function'));\n",
    'utf8',
  );

  const falsePath = path.join(dir, 'pick-false.test.mjs');
  fs.writeFileSync(
    falsePath,
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { pick } from './one-line-pick.mjs';\ntest('false arm', () => assert.equal(pick(false), 0));\n",
    'utf8',
  );

  const parseLcov = loadRealCiParseLcov();
  const toRel = (p) => path.relative(REPO_ROOT, p).split(path.sep).join('/');

  // Case (a): pick(true) + import-only -> MUST keep genuine uncovered branch gap (2/3, never falsely 2/2)
  {
    const relFiles = [toRel(truePath), toRel(importOnlyPath)];
    const directLcov = path.join(dir, 'case-a-direct.lcov');
    const censusLcov = path.join(dir, 'case-a-census.lcov');
    runDirectSingleNodeLcov(relFiles, directLcov);

    const key = '__r18_case_a__';
    SUITES[key] = { label: 'R18 Case A', roots: [], files: relFiles, minFiles: 2 };
    try {
      const res = runCensus(key, { concurrency: 2, maxCmdChars: 1, lcovOut: censusLcov });
      assert.equal(res.ok, true, `case A runCensus failed: ${JSON.stringify(res.problems)}`);
    } finally {
      delete SUITES[key];
    }

    const directRec = findRecordBySuffix(parseLcov(directLcov), 'one-line-pick.mjs');
    const censusRec = findRecordBySuffix(parseLcov(censusLcov), 'one-line-pick.mjs');
    assert.ok(directRec && censusRec, 'both direct and census LCOV must contain one-line-pick.mjs');
    assert.equal(directRec.brh, 2);
    assert.equal(directRec.brf, 3);
    assert.equal(
      censusRec.brh,
      directRec.brh,
      `case A BRH mismatch: direct=${directRec.brh}/${directRec.brf}, census=${censusRec.brh}/${censusRec.brf}`,
    );
    assert.equal(
      censusRec.brf,
      directRec.brf,
      `case A BRF mismatch (erased branch gap): direct=${directRec.brh}/${directRec.brf}, census=${censusRec.brh}/${censusRec.brf}`,
    );
  }

  // Case (b): pick(true) + pick(false) -> MUST preserve exact 2/2 full coverage (never falsely 2/3)
  {
    const relFiles = [toRel(truePath), toRel(falsePath)];
    const directLcov = path.join(dir, 'case-b-direct.lcov');
    const censusLcov = path.join(dir, 'case-b-census.lcov');
    runDirectSingleNodeLcov(relFiles, directLcov);

    const key = '__r18_case_b__';
    SUITES[key] = { label: 'R18 Case B', roots: [], files: relFiles, minFiles: 2 };
    try {
      const res = runCensus(key, { concurrency: 2, maxCmdChars: 1, lcovOut: censusLcov });
      assert.equal(res.ok, true, `case B runCensus failed: ${JSON.stringify(res.problems)}`);
    } finally {
      delete SUITES[key];
    }

    const directRec = findRecordBySuffix(parseLcov(directLcov), 'one-line-pick.mjs');
    const censusRec = findRecordBySuffix(parseLcov(censusLcov), 'one-line-pick.mjs');
    assert.ok(directRec && censusRec, 'both direct and census LCOV must contain one-line-pick.mjs');
    assert.equal(directRec.brh, 2);
    assert.equal(directRec.brf, 2);
    assert.equal(
      censusRec.brh,
      directRec.brh,
      `case B BRH mismatch: direct=${directRec.brh}/${directRec.brf}, census=${censusRec.brh}/${censusRec.brf}`,
    );
    assert.equal(
      censusRec.brf,
      directRec.brf,
      `case B BRF mismatch (phantom uncovered branch): direct=${directRec.brh}/${directRec.brf}, census=${censusRec.brh}/${censusRec.brf}`,
    );
  }
});

test('R17-P2-2 (Census): distinct same-name methods on separate lines preserve both FN declarations and FNH/FNF=1/2', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r18-same-fn-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const modPath = path.join(dir, 'two-classes.mjs');
  fs.writeFileSync(
    modPath,
    [
      'export class Alpha {',
      '  pick() { return 1; }',
      '}',
      'export class Beta {',
      '  pick() { return 2; }',
      '}',
      '',
    ].join('\n'),
    'utf8',
  );

  const t1 = path.join(dir, 'alpha-1.test.mjs');
  const t2 = path.join(dir, 'alpha-2.test.mjs');
  const body =
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { Alpha } from './two-classes.mjs';\ntest('alpha pick', () => assert.equal(new Alpha().pick(), 1));\n";
  fs.writeFileSync(t1, body, 'utf8');
  fs.writeFileSync(t2, body, 'utf8');

  const relFiles = [t1, t2].map((p) => path.relative(REPO_ROOT, p).split(path.sep).join('/'));
  const directLcov = path.join(dir, 'fn-direct.lcov');
  const censusLcov = path.join(dir, 'fn-census.lcov');
  runDirectSingleNodeLcov(relFiles, directLcov);

  const key = '__r18_same_fn__';
  SUITES[key] = { label: 'R18 Same Fn', roots: [], files: relFiles, minFiles: 2 };
  try {
    const res = runCensus(key, { concurrency: 2, maxCmdChars: 1, lcovOut: censusLcov });
    assert.equal(res.ok, true, `same-fn runCensus failed: ${JSON.stringify(res.problems)}`);
  } finally {
    delete SUITES[key];
  }

  const getBlock = (lcovFile) =>
    fs
      .readFileSync(lcovFile, 'utf8')
      .split('end_of_record')
      .find((b) => b.replace(/\\/g, '/').includes('two-classes.mjs')) ?? '';

  const directBlock = getBlock(directLcov);
  const censusBlock = getBlock(censusLcov);
  const grabAll = (blk, re) => [...blk.matchAll(re)].map((m) => m[0]);
  const grabNum = (blk, keyName) => Number(new RegExp(`^${keyName}:(\\d+)$`, 'm').exec(blk)?.[1] ?? -1);

  assert.equal(grabAll(censusBlock, /^FN:\d+,pick$/gm).length, 2, `must preserve both FN declarations for pick:\n${censusBlock}`);
  assert.equal(grabNum(censusBlock, 'FNF'), 2, `FNF must be 2 (got ${grabNum(censusBlock, 'FNF')})`);
  assert.equal(grabNum(censusBlock, 'FNH'), 1, `FNH must be 1 (got ${grabNum(censusBlock, 'FNH')})`);
  assert.deepEqual(
    grabAll(censusBlock, /^FNDA:\d+,pick$/gm).sort(),
    grabAll(directBlock, /^FNDA:\d+,pick$/gm).sort(),
    'FNDA counts for distinct same-name methods must match direct single-process Node LCOV',
  );
});
