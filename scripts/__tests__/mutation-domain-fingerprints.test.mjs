/**
 * 变异域注册表完整性与 Gate 0e / Gate 5 前置守卫单测
 *
 * 覆盖：零硬编码行号校验、路径存在性校验、minScore/buildCommand 校验、
 * 真实 MUTATION_DOMAINS 注册表全量巡检、CLI 参数校验，以及
 * runChangedMutationGate「选域前 fail-closed」行为。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MUTATION_DOMAINS } from '../gates/lib/mutation-domains.mjs';
import {
  REPO_ROOT,
  assertMutationRegistryValid,
  formatRegistryValidationReport,
  hasLineRangeSpec,
  validateDomainRegistryEntry,
  validateMutationRegistry,
} from '../gates/lib/mutation-domain-alignment.mjs';
import { parseCli } from '../gates/mutation-fingerprints.mjs';
import {
  runChangedMutationGate,
  verifyMutationRegistry,
} from '../gates/mutation-stryker-changed.mjs';

function makeTmpRepo(t) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flux-mut-reg-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const srcFile = path.join(tmpDir, 'packages/demo/src/sample.ts');
  const testFile = path.join(tmpDir, 'packages/demo/__tests__/sample.test.mjs');
  fs.mkdirSync(path.dirname(srcFile), { recursive: true });
  fs.mkdirSync(path.dirname(testFile), { recursive: true });
  fs.writeFileSync(srcFile, 'export const a = 1;\n', 'utf8');
  fs.writeFileSync(testFile, 'import "node:test";\n', 'utf8');
  return tmpDir;
}

test('hasLineRangeSpec: 精准识别硬编码行/列区间，放行整文件与排除规则', () => {
  assert.equal(hasLineRangeSpec('packages/demo/src/sample.ts:10-20'), true);
  assert.equal(hasLineRangeSpec('packages/demo/src/sample.ts:5:2-9:8'), true);
  assert.equal(hasLineRangeSpec('packages/demo/src/sample.ts:7'), true);
  assert.equal(hasLineRangeSpec('packages/demo/src/sample.ts'), false);
  assert.equal(hasLineRangeSpec('!packages/demo/src/sample.ts:1-2'), false);
  assert.equal(hasLineRangeSpec(''), false);
  assert.equal(hasLineRangeSpec(null), false);
});

test('validateDomainRegistryEntry: 拦截硬编码行号、缺失文件、非法 minScore 与空 buildCommand', (t) => {
  const tmpDir = makeTmpRepo(t);
  const valid = validateDomainRegistryEntry(
    'demo',
    {
      mutate: ['packages/demo/src/sample.ts'],
      testFiles: ['packages/demo/__tests__/sample.test.mjs'],
      buildCommand: 'npm run build:core',
      minScore: 80,
    },
    tmpDir,
  );
  assert.equal(valid.ok, true);
  assert.equal(valid.problems.length, 0);

  const hardcoded = validateDomainRegistryEntry(
    'demo',
    {
      mutate: ['packages/demo/src/sample.ts:1-10'],
      testFiles: ['packages/demo/__tests__/sample.test.mjs'],
      buildCommand: 'npm run build:core',
      minScore: 80,
    },
    tmpDir,
  );
  assert.equal(hardcoded.ok, false);
  assert.equal(hardcoded.problems[0].reason, 'hardcoded-line-range');

  const missingFiles = validateDomainRegistryEntry(
    'demo',
    {
      mutate: ['packages/demo/src/missing.ts'],
      testFiles: ['packages/demo/__tests__/missing.test.mjs'],
      buildCommand: '',
      minScore: 150,
    },
    tmpDir,
  );
  assert.equal(missingFiles.ok, false);
  assert.deepEqual(
    missingFiles.problems.map((p) => p.reason),
    ['missing-mutate-file', 'missing-test-file', 'invalid-min-score', 'invalid-config'],
  );
  assert.match(formatRegistryValidationReport(missingFiles.problems), /missing-mutate-file/);

  const badTierAndExcludes = validateDomainRegistryEntry(
    'demo',
    {
      mutate: ['packages/demo/src/sample.ts'],
      testFiles: ['packages/demo/__tests__/sample.test.mjs'],
      buildCommand: 'npm run build:core',
      minScore: 80,
      tier: 'tier3',
      excludedMutations: ['StringLiteral', 123, ''],
    },
    tmpDir,
  );
  assert.equal(badTierAndExcludes.ok, false);
  assert.equal(badTierAndExcludes.problems.length, 2);
  assert.ok(badTierAndExcludes.problems.every((p) => p.reason === 'invalid-config'));
});

test('validateMutationRegistry: 真实 MUTATION_DOMAINS 零硬编码行号且全部路径存在', () => {
  const res = validateMutationRegistry(MUTATION_DOMAINS, REPO_ROOT);
  assert.equal(res.ok, true, `真实注册表校验失败:\n${formatRegistryValidationReport(res.problems)}`);
  assert.equal(res.problems.length, 0);

  const checkAll = assertMutationRegistryValid(Object.keys(MUTATION_DOMAINS), MUTATION_DOMAINS, {
    repoRoot: REPO_ROOT,
  });
  assert.equal(checkAll.ok, true);

  const unknown = assertMutationRegistryValid(['nonexistentDomain'], MUTATION_DOMAINS, {
    repoRoot: REPO_ROOT,
  });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.problems[0].reason, 'unknown-domain');
});

test('parseCli: 支持 --all / --domain / --json，拒绝重复、空值与未知参数', () => {
  const domains = { demo: { mutate: [] }, other: { mutate: [] } };
  assert.deepEqual(parseCli([], domains), { ok: true, json: false, all: false, domain: null });
  assert.deepEqual(parseCli(['--all', '--json'], domains), { ok: true, json: true, all: true, domain: null });
  assert.deepEqual(parseCli(['--domain=demo'], domains), { ok: true, json: false, all: false, domain: 'demo' });

  for (const bad of [
    ['--all', '--domain=demo'],
    ['--domain=ghost'],
    ['--domain='],
    ['--domain=demo', '--domain=other'],
    ['--all', '--all'],
    ['--json', '--json'],
    ['--write'],
    ['--fix'],
    ['--unknown'],
  ]) {
    assert.equal(parseCli(bad, domains).ok, false, `必须拒绝参数: ${JSON.stringify(bad)}`);
  }
});

test('verifyMutationRegistry & runChangedMutationGate: 注册表违法（含硬编码行号/缺文件）时在选域前 fail-closed 且不触碰 git', (t) => {
  const tmpDir = makeTmpRepo(t);
  const badDomains = {
    badRange: {
      title: 'Bad hardcoded range',
      mutate: ['packages/demo/src/sample.ts:1-2'],
      testFiles: ['packages/demo/__tests__/sample.test.mjs'],
      buildCommand: 'npm run build:core',
      minScore: 80,
    },
  };

  const verifyBad = verifyMutationRegistry(badDomains, { repoRoot: tmpDir });
  assert.equal(verifyBad.ok, false);
  assert.equal(verifyBad.problems[0].reason, 'hardcoded-line-range');

  for (const argv of [['--base=origin/main', '--dry-run'], ['--ci', '--dry-run']]) {
    let gitCalls = 0;
    const summaries = [];
    const errors = [];
    const res = runChangedMutationGate({
      argv,
      env: {},
      domains: badDomains,
      registry: { repoRoot: tmpDir },
      git: () => {
        gitCalls += 1;
        throw new Error('注册表校验必须先于 git 执行');
      },
      summary: (md) => summaries.push(md),
      log: () => {},
      logError: (line) => errors.push(line),
    });
    assert.equal(res.exitCode, 1);
    assert.equal(res.reason, 'registry-invalid');
    assert.equal(gitCalls, 0);
    assert.match(errors.join('\n'), /hardcoded-line-range/);
    assert.ok(summaries.some((md) => /fail-closed/.test(md)));
  }
});

test('runChangedMutationGate: 0 命中 dry-run 正常放行，且非法参数仍优先拦截', (t) => {
  const tmpDir = makeTmpRepo(t);
  const goodDomains = {
    demo: {
      title: 'Demo',
      mutate: ['packages/demo/src/sample.ts'],
      testFiles: ['packages/demo/__tests__/sample.test.mjs'],
      buildCommand: 'npm run build:core',
      minScore: 80,
    },
  };

  let gitCalls = 0;
  const summaries = [];
  const noopRes = runChangedMutationGate({
    argv: ['--ci', '--dry-run'],
    env: { PR_BASE_REF: 'main' },
    domains: goodDomains,
    registry: { repoRoot: tmpDir },
    git: (args) => {
      gitCalls += 1;
      if (args[0] === 'merge-base') return { status: 0, stdout: 'abc123\n' };
      return { status: 0, stdout: '' };
    },
    summary: (md) => summaries.push(md),
    log: () => {},
    logError: () => {},
  });
  assert.equal(noopRes.exitCode, 0);
  assert.equal(noopRes.reason, 'no-op');
  assert.equal(gitCalls, 2);
  assert.ok(summaries.some((md) => /已跳过/.test(md)));

  const badArgRes = runChangedMutationGate({
    argv: ['--unknown-flag'],
    env: {},
    domains: goodDomains,
    registry: { repoRoot: tmpDir },
    git: () => {
      throw new Error('不应调用 git');
    },
    summary: () => {},
    log: () => {},
    logError: () => {},
  });
  assert.equal(badArgRes.exitCode, 1);
  assert.equal(badArgRes.reason, 'invalid-args');
});
