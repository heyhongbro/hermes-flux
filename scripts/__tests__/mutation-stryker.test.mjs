/**
 * Stryker 领域执行器 (`mutation-stryker.mjs`) 参数解析、预检与哨兵单测
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_IGNORE_PATTERNS,
  buildStrykerConfig,
  evaluateMutationReport,
  parseCliArgs,
  publishMutationReport,
  resolveDefaultConcurrency,
  validateDomainFiles,
} from '../gates/mutation-stryker.mjs';
import {
  budgetMutationTargets,
  buildMutationShards,
  discoverUnitTestsForSource,
  mergeDesktopBuildCommands,
  normalizeHunkRanges,
  parseChangedCliArgs,
  parseMutateSpec,
  parseUnifiedDiffHunks,
  planIncrementalMutationTargets,
  runChangedMutationGate,
  selectAffectedDomains,
} from '../gates/mutation-stryker-changed.mjs';
import {
  TIER_0_EXCLUDED_MUTATIONS,
  TIER_1_EXCLUDED_MUTATIONS,
  TIER_2_EXCLUDED_MUTATIONS,
  isTier0CorePath,
  isTier1CorePath,
  resolveMutationPolicy,
} from '../gates/lib/mutation-tiers.mjs';

test('parseCliArgs: 支持 --domain 后置 --concurrency 且默认按 CPU 核心数自适应并发', () => {
  assert.equal(resolveDefaultConcurrency(1), 2);
  assert.equal(resolveDefaultConcurrency(2), 2);
  assert.equal(resolveDefaultConcurrency(4), 3);
  assert.equal(resolveDefaultConcurrency(8), 6);
  assert.equal(resolveDefaultConcurrency(16), 6);

  const expectedDefault = resolveDefaultConcurrency(os.availableParallelism());
  const def = parseCliArgs([]);
  assert.deepEqual(def, { ok: true, action: 'run', domain: 'cache', concurrency: expectedDefault });

  const ordered = parseCliArgs(['--domain=coalesce', '--concurrency=4']);
  assert.deepEqual(ordered, { ok: true, action: 'run', domain: 'coalesce', concurrency: 4 });

  const reversed = parseCliArgs(['--concurrency=3', '--domain=cache']);
  assert.deepEqual(reversed, { ok: true, action: 'run', domain: 'cache', concurrency: 3 });

  const list = parseCliArgs(['--list']);
  assert.deepEqual(list, { ok: true, action: 'list' });
});

test('parseCliArgs: 拒绝非法并发、空域名、重复参数、未知标志及原型链属性', () => {
  for (const bad of [
    ['--concurrency=0'],
    ['--concurrency=-1'],
    ['--concurrency=2abc'],
    ['--concurrency=2.5'],
    ['--concurrency='],
    ['--domain='],
    ['--domain=cache', '--domain=coalesce'],
    ['--concurrency=2', '--concurrency=4'],
    ['--unknown-flag'],
    ['positional-arg'],
    ['--list', '--domain=cache'],
    ['--domain=toString'],
    ['--domain=constructor'],
    ['--domain=nonexistentDomain'],
  ]) {
    const res = parseCliArgs(bad);
    assert.equal(res.ok, false, `必须拒绝参数: ${JSON.stringify(bad)}`);
  }
});

test('validateDomainFiles: 正确剥离行/列后缀并拦截缺失文件', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flux-stryker-val-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const srcFile = path.join(tmpDir, 'packages/core/src/a.ts');
  const testFile = path.join(tmpDir, 'packages/core/__tests__/a.test.mjs');
  fs.mkdirSync(path.dirname(srcFile), { recursive: true });
  fs.mkdirSync(path.dirname(testFile), { recursive: true });
  fs.writeFileSync(srcFile, 'export const a = 1;\n', 'utf8');
  fs.writeFileSync(testFile, 'import "node:test";\n', 'utf8');

  const ok = validateDomainFiles(
    {
      mutate: [
        'packages/core/src/a.ts:10-20',
        'packages/core/src/a.ts:5:4-6:4',
        '!packages/core/src/ignored.ts',
        'packages/core/src/*.ts',
      ],
      testFiles: ['packages/core/__tests__/a.test.mjs'],
    },
    tmpDir,
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.missing.length, 0);

  const bad = validateDomainFiles(
    {
      mutate: ['packages/core/src/missing.ts:1-10'],
      testFiles: ['packages/core/__tests__/missing.test.mjs'],
    },
    tmpDir,
  );
  assert.equal(bad.ok, false);
  assert.equal(bad.missing.length, 2);
  assert.deepEqual(
    bad.missing.map((m) => m.kind),
    ['mutate', 'testFile'],
  );
});

test('buildStrykerConfig: 隔离报告路径、保持 .stryker-tmp 与安全忽略白名单', () => {
  const cfg = buildStrykerConfig(
    'turnExecutionWatchdog',
    {
      mutate: ['packages/desktop/src/renderer/services/turnExecutionService.ts:232-486'],
      testFiles: ['packages/desktop/__tests__/unit/turnExecutionService.watchdog.test.mjs'],
      buildCommand: 'node scripts/gates/build-desktop-unit.mjs src/renderer/services/turnExecutionService.ts',
      ignorePatterns: ['!packages/ui/src/icons/brand/brandSpec.ts'],
    },
    { concurrency: 4, reportRelPath: 'reports/mutation/turnExecutionWatchdog.json' },
  );

  assert.equal(cfg.tempDirName, '.stryker-tmp');
  assert.equal(cfg.concurrency, 4);
  assert.equal(cfg.jsonReporter.fileName, 'reports/mutation/turnExecutionWatchdog.json');
  assert.deepEqual(cfg.plugins, ['@stryker-mutator/tap-runner']);
  assert.equal(cfg.mutator, undefined);
  assert.ok(!DEFAULT_IGNORE_PATTERNS.includes('**/dist/**'));
  assert.ok(!DEFAULT_IGNORE_PATTERNS.includes('packages/ui/src/icons/**'));
  assert.ok(!DEFAULT_IGNORE_PATTERNS.includes('packages/mobile/dist/**'));
  assert.ok(!DEFAULT_IGNORE_PATTERNS.includes('packages/desktop/dist/renderer/tailwind.css'));
  assert.ok(!DEFAULT_IGNORE_PATTERNS.includes('packages/desktop/dist/renderer/conversation.css'));
  assert.ok(!DEFAULT_IGNORE_PATTERNS.includes('packages/desktop/dist/renderer/styles.css'));
  assert.ok(DEFAULT_IGNORE_PATTERNS.includes('!packages/mobile/android/app/src/main/AndroidManifest.xml'));
  assert.ok(
    DEFAULT_IGNORE_PATTERNS.includes(
      '!packages/mobile/android/app/src/main/java/com/hermesflux/app/GatewayWsProxyServer.java',
    ),
  );
  assert.ok(
    DEFAULT_IGNORE_PATTERNS.includes(
      '!packages/mobile/android/app/src/main/java/com/hermesflux/app/MainActivity.java',
    ),
  );
  assert.ok(DEFAULT_IGNORE_PATTERNS.includes('!packages/mobile/ios/App/App/Info.plist'));
  assert.ok(cfg.ignorePatterns.includes('!packages/ui/src/icons/brand/brandSpec.ts'));

  const cfgWithExcludes = buildStrykerConfig(
    'cache',
    {
      mutate: ['packages/core/src/cache/cacheMerge.ts'],
      testFiles: ['packages/core/__tests__/cache/cache-merge.test.mjs'],
      excludedMutations: ['StringLiteral', 'Regex', 'StringLiteral'],
    },
    { concurrency: 2 },
  );
  assert.deepEqual(cfgWithExcludes.mutator, {
    excludedMutations: ['StringLiteral', 'Regex'],
  });
});

test('evaluateMutationReport: 对齐官方 8 态公式且堵住 Ignored 绕过与 RuntimeError', () => {
  const domainCfg = { minScore: 80 };

  // 1 个 Ignored + 9 个 NoCoverage -> 有效变异体 100% NoCoverage，必须被哨兵 2 拦下
  const allNoCovWithIgnored = evaluateMutationReport(
    {
      files: {
        'a.ts': {
          mutants: [
            { id: '1', status: 'Ignored' },
            { id: '2', status: 'NoCoverage', location: { start: { line: 10 } } },
            { id: '3', status: 'NoCoverage', location: { start: { line: 12 } } },
          ],
        },
      },
    },
    domainCfg,
  );
  assert.equal(allNoCovWithIgnored.ok, false);
  assert.equal(allNoCovWithIgnored.counts.totalValid, 2);
  assert.equal(allNoCovWithIgnored.counts.ignored, 1);
  assert.ok(allNoCovWithIgnored.failures.some((f) => f.includes('NoCoverage')));

  // CompileError / Ignored 不污染分母：8 Killed + 2 Survived + 5 CompileError + 2 Ignored = 80.00%
  const validPass = evaluateMutationReport(
    {
      files: {
        'a.ts': {
          mutants: [
            ...Array.from({ length: 8 }, (_, i) => ({ id: `k${i}`, status: 'Killed' })),
            ...Array.from({ length: 2 }, (_, i) => ({ id: `s${i}`, status: 'Survived' })),
            ...Array.from({ length: 5 }, (_, i) => ({ id: `c${i}`, status: 'CompileError' })),
            ...Array.from({ length: 2 }, (_, i) => ({ id: `i${i}`, status: 'Ignored' })),
          ],
        },
      },
    },
    domainCfg,
  );
  assert.equal(validPass.ok, true);
  assert.equal(validPass.counts.totalValid, 10);
  assert.equal(validPass.scores.mutationScore, 80);

  // RuntimeError 或 Pending 必须阻断
  const withRuntimeErr = evaluateMutationReport(
    {
      files: {
        'a.ts': {
          mutants: [
            { id: 'k1', status: 'Killed' },
            { id: 'r1', status: 'RuntimeError', location: { start: { line: 5 } }, statusReason: 'crash' },
          ],
        },
      },
    },
    { minScore: 50 },
  );
  assert.equal(withRuntimeErr.ok, false);
  assert.ok(withRuntimeErr.failures.some((f) => f.includes('RuntimeError=1')));
});

test('evaluateMutationReport: 区分 hitLimit 与 wallClockTimeout，拦截高并发假绿通胀', () => {
  // hitLimitTimeout（合法无限循环终止）不误杀
  const hitLimitPass = evaluateMutationReport(
    {
      files: {
        'a.ts': {
          mutants: [
            ...Array.from({ length: 7 }, (_, i) => ({ id: `k${i}`, status: 'Killed' })),
            { id: 'h1', status: 'Timeout', statusReason: 'Hit limit reached (101/100)' },
            { id: 's1', status: 'Survived' },
            { id: 's2', status: 'Survived' },
          ],
        },
      },
    },
    { minScore: 80 },
  );
  assert.equal(hitLimitPass.ok, true);
  assert.equal(hitLimitPass.counts.hitLimitTimeout, 1);
  assert.equal(hitLimitPass.counts.wallClockTimeout, 0);

  // wallClockTimeout 把原本 70% (< 80%) 拉高到 80% -> 必须被哨兵 4 Tier 2 拦截
  const inflated = evaluateMutationReport(
    {
      files: {
        'a.ts': {
          mutants: [
            ...Array.from({ length: 7 }, (_, i) => ({ id: `k${i}`, status: 'Killed' })),
            { id: 'w1', status: 'Timeout', location: { start: { line: 22 } } },
            { id: 's1', status: 'Survived' },
            { id: 's2', status: 'Survived' },
          ],
        },
      },
    },
    { minScore: 80 },
  );
  assert.equal(inflated.ok, false);
  assert.equal(inflated.counts.wallClockTimeout, 1);
  assert.equal(inflated.scores.scoreExcludingWallClock, 70);
  assert.ok(inflated.failures.some((f) => f.includes('通胀假绿')));

  // 若领域显式登记 maxWallClockTimeout 且有合法异步超时，则允许放行（但仍受 Tier 1 25% 上限保护）
  const allowedAsync = evaluateMutationReport(
    {
      files: {
        'a.ts': {
          mutants: [
            ...Array.from({ length: 7 }, (_, i) => ({ id: `k${i}`, status: 'Killed' })),
            { id: 'w1', status: 'Timeout', location: { start: { line: 22 } } },
            { id: 's1', status: 'Survived' },
            { id: 's2', status: 'Survived' },
          ],
        },
      },
    },
    { minScore: 80, maxWallClockTimeout: 1 },
  );
  assert.equal(allowedAsync.ok, true);

  // Tier 1 绝对阈值：零有效杀死仅靠墙钟超时，即使放开 maxWallClockTimeout 也必须拦截
  const zeroKilled = evaluateMutationReport(
    {
      files: {
        'a.ts': {
          mutants: [{ id: 'w1', status: 'Timeout' }],
        },
      },
    },
    { minScore: 80, maxWallClockTimeout: 5 },
  );
  assert.equal(zeroKilled.ok, false);
  assert.ok(zeroKilled.failures.some((f) => f.includes('墙钟超时异常飙升')));
});

test('publishMutationReport: 原子覆盖发布正式报告且清理临时文件，缺失源文件时显式抛错', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flux-stryker-pub-'));
  try {
    const tempReport = path.join(tmpDir, '.tmp-cache-1.json');
    const finalReport = path.join(tmpDir, 'nested', 'cache.json');
    fs.mkdirSync(path.dirname(finalReport), { recursive: true });
    fs.writeFileSync(finalReport, '{"stale":true}', 'utf8');
    fs.writeFileSync(tempReport, '{"fresh":true}', 'utf8');

    publishMutationReport(tempReport, finalReport);
    assert.equal(fs.existsSync(tempReport), false);
    assert.equal(fs.readFileSync(finalReport, 'utf8'), '{"fresh":true}');

    assert.throws(() => publishMutationReport(path.join(tmpDir, 'missing.json'), finalReport));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parseMutateSpec 与 parseUnifiedDiffHunks: 精准解析行号区间与纯删除 hunk', () => {
  assert.equal(parseMutateSpec('!packages/core/src/a.ts'), null);
  assert.equal(parseMutateSpec('packages/core/src/*.ts'), null);
  assert.deepEqual(parseMutateSpec('packages/core/src/a.ts'), {
    file: 'packages/core/src/a.ts',
    startLine: null,
    endLine: null,
  });
  assert.deepEqual(parseMutateSpec('packages/desktop/src/svc.ts:232-486'), {
    file: 'packages/desktop/src/svc.ts',
    startLine: 232,
    endLine: 486,
  });
  assert.deepEqual(parseMutateSpec('packages/core/src/b.ts:10:2-20:8'), {
    file: 'packages/core/src/b.ts',
    startLine: 10,
    endLine: 20,
  });

  const diff = [
    'diff --git a/packages/desktop/src/svc.ts b/packages/desktop/src/svc.ts',
    '+++ b/packages/desktop/src/svc.ts',
    '@@ -240,0 +245,3 @@ fn',
    '@@ -800,2 +800,0 @@ del',
    'diff --git a/deleted.ts b/deleted.ts',
    '+++ /dev/null',
    '@@ -1,5 +0,0 @@ gone',
    'diff --git a/docs/readme.md b/docs/readme.md',
    '+++ b/docs/readme.md',
    '@@ -1 +1 @@',
  ].join('\n');
  const hunks = parseUnifiedDiffHunks(diff);
  assert.deepEqual(hunks.get('packages/desktop/src/svc.ts'), [
    [245, 247],
    [800, 801],
  ]);
  assert.equal(hunks.has('deleted.ts'), false);
  assert.deepEqual(hunks.get('docs/readme.md'), [[1, 1]]);
});

test('selectAffectedDomains: 按行号与测试文件精确命中，隔离无关域并显式上报未映射源码', () => {
  const miniDomains = {
    domFull: {
      title: 'Full File Domain',
      mutate: ['packages/core/src/cache/cacheMerge.ts'],
      testFiles: ['packages/core/__tests__/cache/cache-merge.test.mjs'],
    },
    domWatchdog: {
      title: 'Watchdog Slice',
      mutate: ['packages/desktop/src/renderer/services/turnExecutionService.ts:232-486'],
      testFiles: ['packages/desktop/__tests__/unit/turnExecutionService.watchdog.test.mjs'],
    },
    domSubmit: {
      title: 'Submit Slice',
      mutate: ['packages/desktop/src/renderer/services/turnExecutionService.ts:942-1016'],
      testFiles: ['packages/desktop/__tests__/unit/turnExecutionService.submit.test.mjs'],
    },
  };

  // 1. 同文件只改 L300 -> 仅命中 domWatchdog，绝不拉起 domSubmit
  const sliceHit = selectAffectedDomains(
    {
      changedFiles: ['packages/desktop/src/renderer/services/turnExecutionService.ts'],
      changedRangesByFile: new Map([['packages/desktop/src/renderer/services/turnExecutionService.ts', [[300, 305]]]]),
    },
    miniDomains,
  );
  assert.deepEqual(sliceHit.selectedDomains, ['domWatchdog']);
  assert.deepEqual(sliceHit.unmappedSourceFiles, []);

  // 2. 只改域测试文件 + 未映射源码 -> 命中对应域且 unmappedSourceFiles 可见
  const testAndUnmapped = selectAffectedDomains(
    {
      changedFiles: [
        'packages/core/__tests__/cache/cache-merge.test.mjs',
        'packages/ui/src/newWidget.tsx',
        'packages/core/src/types.d.ts',
      ],
      changedRangesByFile: new Map(),
    },
    miniDomains,
  );
  assert.deepEqual(testAndUnmapped.selectedDomains, ['domFull']);
  assert.deepEqual(testAndUnmapped.unmappedSourceFiles, ['packages/ui/src/newWidget.tsx']);

  // 3. 纯文档/门禁测试改动 -> 0 命中且 0 未映射源码
  const docsOnly = selectAffectedDomains(
    { changedFiles: ['docs/testing-strategy.md', 'scripts/__tests__/verify-ci-workflow.test.mjs'] },
    miniDomains,
  );
  assert.deepEqual(docsOnly.selectedDomains, []);
  assert.deepEqual(docsOnly.unmappedSourceFiles, []);
});

test('parseChangedCliArgs: 校验标志、PR_BASE_REF 与 MANUAL_MUTATION_DOMAIN', () => {
  const ciAuto = parseChangedCliArgs(
    ['--ci'],
    { PR_BASE_REF: 'main', MANUAL_MUTATION_DOMAIN: '' },
    { cache: {} },
  );
  assert.deepEqual(ciAuto, {
    ok: true,
    base: 'origin/main',
    concurrency: null,
    dryRun: false,
    ci: true,
    manualDomain: null,
  });

  const ciManual = parseChangedCliArgs(
    ['--ci', '--concurrency=4'],
    { PR_BASE_REF: 'dev/v0.1', MANUAL_MUTATION_DOMAIN: 'cache' },
    { cache: {} },
  );
  assert.equal(ciManual.ok, true);
  assert.equal(ciManual.manualDomain, 'cache');
  assert.equal(ciManual.concurrency, 4);

  for (const [args, env] of [
    [['--ci'], { MANUAL_MUTATION_DOMAIN: 'toString' }],
    [['--concurrency=0'], {}],
    [['--base='], {}],
    [['--unknown'], {}],
  ]) {
    assert.equal(parseChangedCliArgs(args, env, { cache: {} }).ok, false);
  }
});

test('parseCliArgs: 支持 --target-json 且与 --domain / --list 互斥', () => {
  const targetRun = parseCliArgs(['--target-json=/tmp/t.json', '--concurrency=4']);
  assert.deepEqual(targetRun, {
    ok: true,
    action: 'run-target',
    targetJsonPath: '/tmp/t.json',
    concurrency: 4,
  });

  for (const bad of [
    ['--target-json='],
    ['--target-json=/tmp/a.json', '--target-json=/tmp/b.json'],
    ['--target-json=/tmp/a.json', '--domain=cache'],
    ['--list', '--target-json=/tmp/a.json'],
  ]) {
    assert.equal(parseCliArgs(bad).ok, false, `必须拒绝参数: ${JSON.stringify(bad)}`);
  }
});

test('evaluateMutationReport: 支持 allowZeroMutants 与 covered 计分口径', () => {
  // 1. allowZeroMutants: true 时 0 有效变异体安全放行，但有 CompileError 仍拦截
  const zeroSkipped = evaluateMutationReport(
    { files: { 'a.ts': { mutants: [] } } },
    { minScore: 75, allowZeroMutants: true },
  );
  assert.equal(zeroSkipped.ok, true);
  assert.equal(zeroSkipped.skippedZeroMutants, true);

  const zeroWithCompileErr = evaluateMutationReport(
    { files: { 'a.ts': { mutants: [{ id: 'c1', status: 'CompileError' }] } } },
    { minScore: 75, allowZeroMutants: true },
  );
  assert.equal(zeroWithCompileErr.ok, false);

  // 2. scoreMode: 'covered' 对 partialFile 域按 coveredScore 判定，全 NoCoverage 仍失败
  const coveredPass = evaluateMutationReport(
    {
      files: {
        'a.ts': {
          mutants: [
            ...Array.from({ length: 8 }, (_, i) => ({ id: `k${i}`, status: 'Killed' })),
            ...Array.from({ length: 2 }, (_, i) => ({ id: `s${i}`, status: 'Survived' })),
            ...Array.from({ length: 10 }, (_, i) => ({ id: `n${i}`, status: 'NoCoverage' })),
          ],
        },
      },
    },
    { minScore: 80, scoreMode: 'covered' },
  );
  assert.equal(coveredPass.ok, true);
  assert.equal(coveredPass.scores.mutationScore, 40);
  assert.equal(coveredPass.scores.coveredScore, 80);

  const coveredFailLow = evaluateMutationReport(
    {
      files: {
        'a.ts': {
          mutants: [
            { id: 'k1', status: 'Killed' },
            { id: 's1', status: 'Survived' },
            { id: 'n1', status: 'NoCoverage' },
          ],
        },
      },
    },
    { minScore: 80, scoreMode: 'covered' },
  );
  assert.equal(coveredFailLow.ok, false);
  assert.ok(coveredFailLow.failures.some((f) => f.includes('被测变异得分')));

  const coveredAllNoCov = evaluateMutationReport(
    { files: { 'a.ts': { mutants: [{ id: 'n1', status: 'NoCoverage' }] } } },
    { minScore: 80, scoreMode: 'covered' },
  );
  assert.equal(coveredAllNoCov.ok, false);
});

test('normalizeHunkRanges & mergeDesktopBuildCommands: 排序截断合并区间与合并桌面单测构建参数', () => {
  assert.deepEqual(
    normalizeHunkRanges([[20, 25], [3, 6], [7, 10], [8, 12], [90, 120]], 30),
    [[3, 12], [20, 25]],
  );
  assert.deepEqual(normalizeHunkRanges([], 30), []);
  assert.equal(
    mergeDesktopBuildCommands([
      'node scripts/gates/build-desktop-unit.mjs src/renderer/a.ts',
      'node scripts/gates/build-desktop-unit.mjs src/renderer/a.ts src/renderer/b.ts',
    ]),
    'node scripts/gates/build-desktop-unit.mjs src/renderer/a.ts src/renderer/b.ts',
  );
});

test('discoverUnitTestsForSource: 自动发现 desktop/core/ui 关联单测并跳过入口胶水', () => {
  const files = new Map([
    [
      'packages/desktop/__tests__/unit/demo.test.mjs',
      "import { x } from '../../dist/renderer/services/demoSvc.mjs';\n",
    ],
    [
      'packages/core/src/math/calc.ts',
      'export function addValues(a, b) { return a + b; }\n',
    ],
    [
      'packages/core/__tests__/math/calc.test.mjs',
      'import { addValues } from "../../dist/math/calc.js";\naddValues(1, 2);\n',
    ],
    [
      'packages/ui/src/lib/badge.ts',
      'export const resolveBadge = () => "ok";\n',
    ],
    [
      'packages/ui/__tests__/badge.test.mjs',
      'resolveBadge();\n',
    ],
  ]);
  const opts = {
    readText: (rel) => files.get(rel) ?? '',
    listTests: (dirRel) => [...files.keys()].filter((k) => k.startsWith(dirRel)),
  };

  const desk = discoverUnitTestsForSource('packages/desktop/src/renderer/services/demoSvc.ts', REPO_ROOT, opts);
  assert.deepEqual(desk, {
    testFiles: ['packages/desktop/__tests__/unit/demo.test.mjs'],
    buildCommand: 'node scripts/gates/build-desktop-unit.mjs src/renderer/services/demoSvc.ts',
    tier: 'tier2',
    minScore: 60,
    excludedMutations: [...TIER_2_EXCLUDED_MUTATIONS],
    source: 'auto-desktop',
  });

  const core = discoverUnitTestsForSource('packages/core/src/math/calc.ts', REPO_ROOT, opts);
  assert.equal(core.source, 'auto-core');
  assert.equal(core.tier, 'tier1');
  assert.equal(core.minScore, 80);
  assert.deepEqual(core.excludedMutations, [...TIER_1_EXCLUDED_MUTATIONS]);
  assert.deepEqual(core.testFiles, ['packages/core/__tests__/math/calc.test.mjs']);

  const ui = discoverUnitTestsForSource('packages/ui/src/lib/badge.ts', REPO_ROOT, opts);
  assert.equal(ui.source, 'auto-ui');
  assert.equal(ui.tier, 'tier2');
  assert.equal(ui.minScore, 60);
  assert.deepEqual(ui.excludedMutations, [...TIER_2_EXCLUDED_MUTATIONS]);
  assert.deepEqual(ui.testFiles, ['packages/ui/__tests__/badge.test.mjs']);

  assert.equal(
    discoverUnitTestsForSource('packages/mobile/src/capacitor-bridge.ts', REPO_ROOT, opts),
    null,
  );
});

test('discoverUnitTestsForSource: desktop 同名测试优先排序并提取 .mjs/.cjs/.js 协同构建依赖', () => {
  const files = new Map([
    ['packages/desktop/src/renderer/bootstrap/appBootstrap.ts', 'export const boot = 1;'],
    ['packages/desktop/src/main/gatewayCookiePool.ts', 'export const pool = 1;'],
    ['packages/desktop/src/main/ipc.ts', 'export const ipc = 1;'],
    ['packages/desktop/src/preload/index.ts', 'export const preload = 1;'],
    [
      'packages/desktop/__tests__/unit/aaa-broad.test.mjs',
      [
        "import '../../dist/renderer/bootstrap/appBootstrap.mjs';",
        "import '../../dist/main/gatewayCookiePool.mjs';",
        "import '../../dist/main/ipc.cjs';",
        "req('../../dist/preload/index.js');",
      ].join('\n'),
    ],
    [
      'packages/desktop/__tests__/unit/appBootstrap.test.mjs',
      "import '../../dist/renderer/bootstrap/appBootstrap.mjs';\n",
    ],
    ...Array.from({ length: 6 }, (_, i) => [
      `packages/desktop/__tests__/unit/bbb-extra-${i}.test.mjs`,
      "import '../../dist/renderer/bootstrap/appBootstrap.mjs';\n",
    ]),
  ]);
  const opts = {
    readText: (rel) => files.get(rel) ?? '',
    listTests: (dirRel) => [...files.keys()].filter((k) => k.startsWith(dirRel)).sort(),
  };

  const result = discoverUnitTestsForSource(
    'packages/desktop/src/renderer/bootstrap/appBootstrap.ts',
    REPO_ROOT,
    opts,
  );
  assert.ok(result);
  assert.equal(result.testFiles[0], 'packages/desktop/__tests__/unit/appBootstrap.test.mjs');
  assert.equal(result.testFiles.length, 6);
  assert.equal(
    result.buildCommand,
    'node scripts/gates/build-desktop-unit.mjs src/renderer/bootstrap/appBootstrap.ts src/main/gatewayCookiePool.ts src/main/ipc.ts=dist/main/ipc.cjs src/preload/index.ts=dist/preload/index.js',
  );
});

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

test('planIncrementalMutationTargets: 覆盖已登记增量 diff、未登记自动发现、仅改测试守卫与无测试源码上报', () => {
  const miniDomains = {
    watchdog: {
      title: 'Watchdog',
      partialFile: true,
      mutate: ['packages/desktop/src/renderer/services/turnExecutionService.ts'],
      testFiles: ['packages/desktop/__tests__/unit/turnExecutionService.watchdog.test.mjs'],
      buildCommand: 'node scripts/gates/build-desktop-unit.mjs src/renderer/services/turnExecutionService.ts',
      minScore: 80,
    },
    submit: {
      title: 'Submit',
      partialFile: true,
      mutate: ['packages/desktop/src/renderer/services/turnExecutionService.ts'],
      testFiles: ['packages/desktop/__tests__/unit/turnExecutionService.submit.test.mjs'],
      buildCommand: 'node scripts/gates/build-desktop-unit.mjs src/renderer/services/turnExecutionService.ts',
      minScore: 85,
    },
    cache: {
      title: 'Cache',
      mutate: ['packages/core/src/cache/cacheMerge.ts'],
      testFiles: ['packages/core/__tests__/cache/cache-merge.test.mjs'],
      buildCommand: 'npm run build:core',
      minScore: 70,
    },
  };

  const textMap = new Map([
    ['packages/desktop/src/renderer/services/turnExecutionService.ts', Array(100).fill('line').join('\n')],
    ['packages/desktop/src/renderer/services/newSvc.ts', Array(50).fill('line').join('\n')],
    [
      'packages/desktop/__tests__/unit/newSvc.test.mjs',
      "import { run } from '../../dist/renderer/services/newSvc.mjs';\n",
    ],
    ['packages/desktop/src/renderer/services/orphanSvc.ts', Array(20).fill('line').join('\n')],
  ]);

  const plan = planIncrementalMutationTargets(
    {
      changedFiles: [
        'packages/desktop/src/renderer/services/turnExecutionService.ts',
        'packages/desktop/src/renderer/services/newSvc.ts',
        'packages/desktop/__tests__/unit/newSvc.test.mjs',
        'packages/desktop/src/renderer/services/orphanSvc.ts',
        'packages/core/__tests__/cache/cache-merge.test.mjs',
        'packages/desktop/src/renderer/index.ts',
      ],
      changedRangesByFile: new Map([
        ['packages/desktop/src/renderer/services/turnExecutionService.ts', [[10, 15], [16, 20]]],
        ['packages/desktop/src/renderer/services/newSvc.ts', [[5, 8]]],
      ]),
    },
    miniDomains,
    {
      readText: (rel) => textMap.get(rel) ?? '',
      listTests: (dirRel) => [...textMap.keys()].filter((k) => k.startsWith(dirRel)),
    },
  );

  // 1. 同文件多域合并 + diff hunk 合并为 :10-20
  const turnTarget = plan.targets.find((t) =>
    t.mutate[0].startsWith('packages/desktop/src/renderer/services/turnExecutionService.ts:'),
  );
  assert.ok(turnTarget);
  assert.equal(turnTarget.kind, 'diff');
  assert.equal(turnTarget.tier, 'tier1');
  assert.deepEqual(turnTarget.mutate, ['packages/desktop/src/renderer/services/turnExecutionService.ts:10-20']);
  assert.equal(turnTarget.testFiles.length, 2);
  assert.equal(turnTarget.minScore, 80);
  assert.deepEqual(turnTarget.excludedMutations, [...TIER_1_EXCLUDED_MUTATIONS]);
  assert.equal(turnTarget.allowZeroMutants, true);

  // 2. 未登记源码自动发现单测（desktop/renderer/services 归入 Tier 2 60%）
  const newTarget = plan.targets.find((t) =>
    t.mutate[0].startsWith('packages/desktop/src/renderer/services/newSvc.ts:'),
  );
  assert.ok(newTarget);
  assert.equal(newTarget.tier, 'tier2');
  assert.equal(newTarget.minScore, 60);
  assert.deepEqual(newTarget.excludedMutations, [...TIER_2_EXCLUDED_MUTATIONS]);
  assert.deepEqual(newTarget.mutate, ['packages/desktop/src/renderer/services/newSvc.ts:5-8']);
  assert.deepEqual(newTarget.testFiles, ['packages/desktop/__tests__/unit/newSvc.test.mjs']);

  // 3. 仅改测试文件触发 test-only 防删断言守卫（保留老域原门槛 70）
  const cacheGuard = plan.targets.find((t) => t.id === 'cache');
  assert.ok(cacheGuard);
  assert.equal(cacheGuard.kind, 'test-only');
  assert.equal(cacheGuard.tier, 'tier1');
  assert.equal(cacheGuard.minScore, 70);
  assert.deepEqual(cacheGuard.excludedMutations, [...TIER_1_EXCLUDED_MUTATIONS]);
  assert.equal(cacheGuard.allowZeroMutants, false);

  // 4. 无法定位测试的源码显式进入 unmappedSourceFiles，入口胶水 index.ts 不误报
  assert.deepEqual(plan.unmappedSourceFiles, ['packages/desktop/src/renderer/services/orphanSvc.ts']);
});

test('isTier1CorePath & resolveMutationPolicy: 自动分级 Tier 0 (80%)、Tier 1 (80%) 与 Tier 2 (60% / .tsx 55%)', () => {
  for (const tier0File of [
    'packages/core/src/relay/noise.ts',
    'packages/desktop/src/main/secretStore.ts',
    'scripts/signing/check-signing.mjs',
    'packages/desktop/scripts/desktop-signing-config.mjs',
    'packages/mobile/scripts/android-signing-config.mjs',
    'packages/mobile/src/capacitor-bridge.ts',
    'packages/mobile/src/mobileRelayBridge.ts',
  ]) {
    assert.equal(isTier0CorePath(tier0File), true, `应识别为 Tier 0: ${tier0File}`);
    const policy = resolveMutationPolicy(tier0File, [], { mode: 'diff' });
    assert.equal(policy.tier, 'tier0');
    assert.equal(policy.minScore, 80);
    assert.deepEqual(policy.excludedMutations, [...TIER_0_EXCLUDED_MUTATIONS]);
  }

  for (const tier1File of [
    'packages/core/src/session/newEngine.ts',
    'packages/desktop/src/main/ipcHandlers.ts',
    'packages/desktop/src/renderer/gateway/newGateway.ts',
    'packages/desktop/src/renderer/stream/newStream.ts',
    'packages/desktop/src/renderer/viewport/newViewport.ts',
  ]) {
    assert.equal(isTier0CorePath(tier1File), false, `不应误标为 Tier 0: ${tier1File}`);
    assert.equal(isTier1CorePath(tier1File), true, `应识别为 Tier 1: ${tier1File}`);
    const policy = resolveMutationPolicy(tier1File, [], { mode: 'diff' });
    assert.equal(policy.tier, 'tier1');
    assert.equal(policy.minScore, 80);
    assert.deepEqual(policy.excludedMutations, [...TIER_1_EXCLUDED_MUTATIONS]);
  }

  for (const tier2File of [
    'packages/ui/src/lib/markdown.ts',
    'packages/desktop/src/renderer/mobile/mobileShellCoordinator.ts',
    'packages/mobile/src/mobileUpdater.ts',
  ]) {
    assert.equal(isTier1CorePath(tier2File), false, `不应识别为 Tier 1: ${tier2File}`);
    const policy = resolveMutationPolicy(tier2File, [], { mode: 'diff' });
    assert.equal(policy.tier, 'tier2');
    assert.equal(policy.minScore, 60);
    assert.deepEqual(policy.excludedMutations, [...TIER_2_EXCLUDED_MUTATIONS]);
  }

  const tsxPolicy = resolveMutationPolicy('packages/ui/src/components-react/Gallery.tsx', [], { mode: 'diff' });
  assert.equal(tsxPolicy.tier, 'tier2');
  assert.equal(tsxPolicy.minScore, 55);
  assert.deepEqual(tsxPolicy.excludedMutations, [...TIER_2_EXCLUDED_MUTATIONS]);

  // 已登记老核心域 (<80%) 在 diff 模式强制抬升至 80%，domain/test-only 模式保留原值
  const legacyCoreDiff = resolveMutationPolicy(
    'packages/core/src/cache/cacheMerge.ts',
    [{ domainName: 'cache', cfg: { minScore: 70 } }],
    { mode: 'diff' },
  );
  assert.equal(legacyCoreDiff.tier, 'tier1');
  assert.equal(legacyCoreDiff.minScore, 80);

  const legacyCoreDomain = resolveMutationPolicy(
    'packages/core/src/cache/cacheMerge.ts',
    [{ domainName: 'cache', cfg: { minScore: 70 } }],
    { mode: 'domain' },
  );
  assert.equal(legacyCoreDomain.minScore, 70);

  // 高阈值域 (>80%) 在 diff 模式保留更高阈值
  const highCoreDiff = resolveMutationPolicy(
    'packages/core/src/viewport/sessionScrollMemory.ts',
    [{ domainName: 'viewport', cfg: { minScore: 90 } }],
    { mode: 'diff' },
  );
  assert.equal(highCoreDiff.minScore, 90);

  // 显式标注 tier: 'tier2' 的视图组件域保留 55% 与 Tier 2 降噪列表
  const viewDomainDiff = resolveMutationPolicy(
    'packages/ui/src/components-react/conversation/TurnDeliverables.tsx',
    [{ domainName: 'mediaLightbox', cfg: { tier: 'tier2', minScore: 55 } }],
    { mode: 'diff' },
  );
  assert.equal(viewDomainDiff.tier, 'tier2');
  assert.equal(viewDomainDiff.minScore, 55);
  assert.deepEqual(viewDomainDiff.excludedMutations, [...TIER_2_EXCLUDED_MUTATIONS]);
});

test('discoverUnitTestsForSource: 自动发现 mobile 源码关联单测并生成 --mobile-bridge 构建指令', () => {
  const files = new Map([
    ['packages/mobile/src/mobileRelayBridge.ts', 'export function createMobileRelayBridge() {}\n'],
    ['packages/mobile/__tests__/unit/mobile-relay-bridge.test.mjs', "import { createMobileRelayBridge } from '../../dist/capacitor-bridge.mjs';\ncreateMobileRelayBridge();\n"],
  ]);
  const opts = {
    readText: (rel) => files.get(rel) ?? '',
    listTests: (dirRel) => [...files.keys()].filter((k) => k.startsWith(dirRel)),
  };
  const mob = discoverUnitTestsForSource('packages/mobile/src/mobileRelayBridge.ts', REPO_ROOT, opts);
  assert.ok(mob);
  assert.equal(mob.source, 'auto-mobile');
  assert.equal(mob.tier, 'tier0');
  assert.equal(mob.minScore, 80);
  assert.equal(mob.buildCommand, 'node scripts/gates/build-desktop-unit.mjs --mobile-bridge');
  assert.deepEqual(mob.testFiles, ['packages/mobile/__tests__/unit/mobile-relay-bridge.test.mjs']);
});

test('parseChangedCliArgs & budgetMutationTargets & buildMutationShards & wall-clock 截断守卫', () => {
  const fastArgs = parseChangedCliArgs(
    ['--ci', '--tiers=tier0,tier1', '--max-mutants=60', '--max-wall-ms=720000'],
    { PR_BASE_REF: 'main' },
    { cache: {} },
  );
  assert.deepEqual(fastArgs, {
    ok: true,
    base: 'origin/main',
    concurrency: null,
    dryRun: false,
    ci: true,
    manualDomain: null,
    tiers: ['tier0', 'tier1'],
    maxMutants: 60,
    maxWallMs: 720000,
  });

  assert.deepEqual(parseChangedCliArgs(['--list-shards=4'], {}, { cache: {} }).listShards, 4);

  for (const bad of [
    ['--tiers='],
    ['--tiers=tier9'],
    ['--max-mutants=0'],
    ['--max-wall-ms=-5'],
    ['--list-shards=0'],
    ['--list-shards=4', '--ci'],
  ]) {
    assert.equal(parseChangedCliArgs(bad, {}, { cache: {} }).ok, false, `必须拒绝参数: ${JSON.stringify(bad)}`);
  }

  // 预算分配优先保留 test-only -> tier0 -> tier1，并记录延后目标
  const readText = () => Array(30).fill('const x = 1;').join('\n');
  const budgeted = budgetMutationTargets(
    [
      { id: 't1', kind: 'diff', tier: 'tier1', title: 'T1', mutate: ['packages/core/src/a.ts:1-25'], testFiles: ['a.test.mjs'], buildCommand: 'npm run build:core', minScore: 80, excludedMutations: [] },
      { id: 't0', kind: 'diff', tier: 'tier0', title: 'T0', mutate: ['packages/core/src/relay/noise.ts:1-15'], testFiles: ['b.test.mjs'], buildCommand: 'npm run build:core', minScore: 80, excludedMutations: [] },
      { id: 'guard', kind: 'test-only', tier: 'tier1', title: 'Guard', mutate: ['packages/core/src/c.ts:1-5'], testFiles: ['c.test.mjs'], buildCommand: 'npm run build:core', minScore: 80, excludedMutations: [] },
    ],
    { maxMutants: 20, readText },
  );
  assert.ok(budgeted.selected.some((t) => t.id === 'guard'), 'test-only 守卫必须优先保留');
  assert.ok(budgeted.selected.some((t) => t.id === 't0'), 'tier0 必须优先于 tier1');
  assert.ok(budgeted.deferred.some((d) => d.id === 't1'), '超预算 tier1 必须进 deferred 清单');

  // Nightly 分片按 buildCommand 聚类
  const shards = buildMutationShards(3, {
    a: { buildCommand: 'npm run build:core' },
    b: { buildCommand: 'npm run build:core' },
    c: { buildCommand: 'npm run build:ui' },
    d: { buildCommand: 'node scripts/gates/build-desktop-unit.mjs a.ts' },
  });
  assert.equal(shards.length, 3);
  assert.equal(shards.reduce((n, s) => n + s.domains.length, 0), 4);

  // --list-shards CLI 输出
  const shardLogs = [];
  const shardRes = runChangedMutationGate({
    argv: ['--list-shards=2'],
    domains: {
      cache: {
        title: 'Cache',
        mutate: ['packages/core/src/cache/cacheMerge.ts'],
        testFiles: ['packages/core/__tests__/cache/cache-merge.test.mjs'],
        buildCommand: 'npm run build:core',
        minScore: 70,
      },
    },
    log: (line) => shardLogs.push(line),
    logError: () => {},
  });
  assert.equal(shardRes.exitCode, 0);
  assert.equal(shardRes.reason, 'list-shards');
  assert.equal(JSON.parse(shardLogs.join('\n')).length, 2);
});
