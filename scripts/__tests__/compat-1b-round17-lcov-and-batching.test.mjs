/**
 * Subtask 1B Round 17 Census LCOV Merger & Path-Independent Batching regression tests (`R16-P1-1`, `R16-P1-2`) —
 * R16-P1-1 (exit-code batching test uses deterministic 1-file-per-batch forcing independent of TEMP path length),
 * R16-P1-2 (multi-batch LCOV merges per-SF DA/FN/FNDA/BRDA hits and matches 1-batch output under the real CI reader).
 * (scripts/__tests__/compat-1b-round17-lcov-and-batching.test.mjs)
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

test('R16-P1-1 (Census): batching exit-code test is path-length independent and passes under a short TEMP path', (t) => {
  const r16Path = path.join(REPO_ROOT, 'scripts/__tests__/compat-1b-round16-census-batching.test.mjs');
  const r16Source = fs.readFileSync(r16Path, 'utf8');
  assert.ok(
    !r16Source.includes('maxCmdChars: 240'),
    'compat-1b-round16-census-batching.test.mjs must NOT rely on path-length-dependent maxCmdChars: 240',
  );
  assert.ok(
    /assert\.equal\(\s*call\s*,\s*[12]\b/.test(r16Source),
    'compat-1b-round16-census-batching.test.mjs must assert exact spawn count before exit-code check',
  );

  // Replay compat-1b-round16-census-batching.test.mjs under a short TEMP/TMP directory (parent of REPO_ROOT when writable)
  const parentDir = path.dirname(REPO_ROOT);
  const shortBase = fs.mkdtempSync(path.join(parentDir, 'r17t-'));
  t.after(() => fs.rmSync(shortBase, { recursive: true, force: true }));

  const env = { ...process.env, TEMP: shortBase, TMP: shortBase, TMPDIR: shortBase };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(
    process.execPath,
    ['--test', 'scripts/__tests__/compat-1b-round16-census-batching.test.mjs'],
    { cwd: REPO_ROOT, encoding: 'utf8', timeout: 60_000, env },
  );
  assert.equal(
    run.status,
    0,
    `compat-1b-round16-census-batching.test.mjs must pass under short TEMP (${shortBase}); stdout=${run.stdout}\nstderr=${run.stderr}`,
  );
});

test('R16-P1-2 (Census): multi-batch LCOV merges per-SF line, branch, and function hits identically to 1-batch under real CI parseLcov', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r17-lcov-merge-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const sharedPath = path.join(dir, 'shared-branch.mjs');
  fs.writeFileSync(
    sharedPath,
    [
      'export function chooseArm(flag) {',
      '  if (flag) {',
      '    return "arm-true";',
      '  } else {',
      '    return "arm-false";',
      '  }',
      '}',
      'export function onlyBatchOne(x) {',
      '  return x > 0 ? x + 1 : 0;',
      '}',
      'export function onlyBatchTwo(y) {',
      '  return y < 0 ? y - 1 : 1;',
      '}',
      '',
    ].join('\n'),
    'utf8',
  );

  const testAPath = path.join(dir, 'batch-a.test.mjs');
  fs.writeFileSync(
    testAPath,
    [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { chooseArm, onlyBatchOne } from './shared-branch.mjs';",
      "test('arm true + batch one', () => {",
      "  assert.equal(chooseArm(true), 'arm-true');",
      '  assert.equal(onlyBatchOne(5), 6);',
      '});',
      '',
    ].join('\n'),
    'utf8',
  );

  const testBPath = path.join(dir, 'batch-b.test.mjs');
  fs.writeFileSync(
    testBPath,
    [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { chooseArm, onlyBatchTwo } from './shared-branch.mjs';",
      "test('arm false + batch two', () => {",
      "  assert.equal(chooseArm(false), 'arm-false');",
      '  assert.equal(onlyBatchTwo(-3), -4);',
      '});',
      '',
    ].join('\n'),
    'utf8',
  );

  const relFiles = [testAPath, testBPath].map((p) => path.relative(REPO_ROOT, p).split(path.sep).join('/'));
  const singleLcovPath = path.join(dir, 'single.lcov');
  const mergedLcovPath = path.join(dir, 'merged.lcov');

  const key = '__r17_lcov_merge_probe__';
  SUITES[key] = { label: 'R17 LCOV Merge Probe', roots: [], files: relFiles, minFiles: 2 };
  try {
    const singleRes = runCensus(key, { concurrency: 1, maxCmdChars: 100_000, lcovOut: singleLcovPath });
    assert.equal(singleRes.ok, true, `direct census failed: ${JSON.stringify(singleRes.problems)}`);
    assert.equal(singleRes.usedManifest, false);

    const mergedRes = runCensus(key, { concurrency: 1, maxCmdChars: 1, lcovOut: mergedLcovPath });
    assert.equal(mergedRes.ok, true, `manifest census failed: ${JSON.stringify(mergedRes.problems)}`);
    assert.equal(mergedRes.usedManifest, true);
  } finally {
    delete SUITES[key];
  }

  const singleText = fs.readFileSync(singleLcovPath, 'utf8');
  const mergedText = fs.readFileSync(mergedLcovPath, 'utf8');

  // Shared source file MUST appear as exactly ONE SF: record in merged LCOV (zero duplicate SF overwrite)
  const sharedKeySuffix = 'shared-branch.mjs';
  const mergedSfCount = mergedText
    .split(/\r?\n/)
    .filter((line) => line.startsWith('SF:') && line.replace(/\\/g, '/').endsWith(sharedKeySuffix)).length;
  assert.equal(mergedSfCount, 1, `merged LCOV must emit exactly 1 SF record for ${sharedKeySuffix}, got ${mergedSfCount}`);

  // Parse BOTH with the REAL CI reader from scripts/verify/new-code-coverage.mjs
  const parseLcov = loadRealCiParseLcov();
  const singleRecords = parseLcov(singleLcovPath);
  const mergedRecords = parseLcov(mergedLcovPath);

  const findShared = (map) => {
    for (const [sf, rec] of map.entries()) {
      if (sf.endsWith(sharedKeySuffix)) return rec;
    }
    return null;
  };
  const singleRec = findShared(singleRecords);
  const mergedRec = findShared(mergedRecords);
  assert.ok(singleRec, '1-batch LCOV must contain shared-branch.mjs');
  assert.ok(mergedRec, '2-batch merged LCOV must contain shared-branch.mjs');

  // Every line hit in 1-batch MUST stay covered (>0) in 2-batch merged LCOV (line 3 & onlyBatchOne preserved!)
  const singleCoveredLines = [...singleRec.da.entries()].filter(([, hits]) => hits > 0).map(([ln]) => ln).sort((a, b) => a - b);
  const mergedCoveredLines = [...mergedRec.da.entries()].filter(([, hits]) => hits > 0).map(([ln]) => ln).sort((a, b) => a - b);
  assert.deepEqual(
    mergedCoveredLines,
    singleCoveredLines,
    `real CI parseLcov lost covered lines in 2-batch merge: single=${JSON.stringify(singleCoveredLines)}, merged=${JSON.stringify(mergedCoveredLines)}`,
  );
  assert.equal(mergedRec.da.size, singleRec.da.size, 'total tracked DA lines must match');
  assert.ok((mergedRec.da.get(3) ?? 0) > 0, 'line 3 (arm-true from batch 1) must stay covered (>0)');
  assert.ok((mergedRec.da.get(5) ?? 0) > 0, 'line 5 (arm-false from batch 2) must stay covered (>0)');
  assert.ok((mergedRec.da.get(9) ?? 0) > 0, 'line 9 (onlyBatchOne from batch 1) must stay covered (>0)');
  assert.ok((mergedRec.da.get(12) ?? 0) > 0, 'line 12 (onlyBatchTwo from batch 2) must stay covered (>0)');

  // Branch totals & per-line branch hit/uncovered status MUST match 1-batch identically
  assert.equal(mergedRec.brf, singleRec.brf, `BRF mismatch: single=${singleRec.brf}, merged=${mergedRec.brf}`);
  assert.equal(mergedRec.brh, singleRec.brh, `BRH mismatch: single=${singleRec.brh}, merged=${mergedRec.brh}`);
  const summarizeBranchesByLine = (arr) => {
    const map = new Map();
    for (const b of arr) {
      const cur = map.get(b.distLine) ?? { total: 0, hit: 0 };
      cur.total += 1;
      if (b.taken > 0) cur.hit += 1;
      map.set(b.distLine, cur);
    }
    return [...map.entries()].sort((a, b) => a[0] - b[0]);
  };
  assert.deepEqual(
    summarizeBranchesByLine(mergedRec.brda),
    summarizeBranchesByLine(singleRec.brda),
    'per-line branch hit/uncovered summary must match 1-batch identically',
  );

  // Function totals (FNF / FNH / FNDA) and line totals (LF / LH) in shared record MUST match 1-batch
  const extractSharedBlock = (txt) =>
    txt.split('end_of_record').find((b) => b.replace(/\\/g, '/').includes(sharedKeySuffix)) ?? '';
  const singleBlock = extractSharedBlock(singleText);
  const mergedBlock = extractSharedBlock(mergedText);
  const grabCount = (blk, keyName) => Number(new RegExp(`^${keyName}:(\\d+)$`, 'm').exec(blk)?.[1] ?? -1);
  const grabFnda = (blk) =>
    [...blk.matchAll(/^FNDA:(\d+),(.*)$/gm)].map((m) => `${m[2]}=${m[1]}`).sort();
  assert.equal(grabCount(mergedBlock, 'FNF'), grabCount(singleBlock, 'FNF'), 'FNF mismatch');
  assert.equal(grabCount(mergedBlock, 'FNH'), grabCount(singleBlock, 'FNH'), 'FNH mismatch');
  assert.deepEqual(grabFnda(mergedBlock), grabFnda(singleBlock), 'FNDA hit counts per function must match 1-batch');
  assert.equal(grabCount(mergedBlock, 'LF'), grabCount(singleBlock, 'LF'), 'LF mismatch');
  assert.equal(grabCount(mergedBlock, 'LH'), grabCount(singleBlock, 'LH'), 'LH mismatch');
});
