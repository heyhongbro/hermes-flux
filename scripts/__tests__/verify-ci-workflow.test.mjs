import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SELF_PROOF_SAMPLES,
  auditWorkflow,
  findBashOnlySyntax,
  findMaskedCommands,
  parseSteps,
} from '../gates/verify-ci-workflow.mjs';

/**
 * CI workflow 可移植性探针的单元测试
 *
 * 【设计意图 (Why)】
 *   探针自身的价值在于「修复前三类真实缺陷都能被捕获，而合法写法不被误报」。
 *   本测试用修复前的真实 workflow 片段作为回归夹具，确保这三类缺陷不会再次溜进 CI：
 *   P-01 构建前 require 产物、P-02 bash 专有语法进 pwsh、P-03 多行 run 命令掩盖。
 *
 * 【防范的历史坑 (Pitfall)】
 *   前一版解析器把 step 缩进算错，解析出 0 个 step；若测试只断言
 *   「auditWorkflow 返回 failures 数组」，这个 bug 会完全隐形。
 *   因此每个用例都必须同时断言「解析出的 step 数量」与「命中的规则 id」。
 *
 * 【约束与规则 (Rules)】
 *   断言落在结构字段（steps 数、rule id、step 名）上，不断言中文文案，
 *   避免措辞调整导致假红；坏样本与好样本必须成对出现。
 */

const WORKFLOW_OK = `name: CI
permissions:
  contents: read
jobs:
  gates:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v4
      - name: Install
        run: npm ci --ignore-scripts
      - name: Build
        run: npm run build
      - name: Smoke
        run: node -e "require.resolve('@hermes-flux/core')"
`;

test('解析器必须真正切出 step，而不是返回空数组', () => {
  const steps = parseSteps(WORKFLOW_OK);
  assert.equal(steps.length, 4, `应解析出 4 个 step，实际 ${steps.length}`);
  assert.deepEqual(
    steps.map((s) => s.name),
    ['', 'Install', 'Build', 'Smoke'],
    '每个 step 的名称必须被正确抽取',
  );
  assert.equal(steps[0].uses, 'actions/checkout@v4', 'uses 字段必须被抽取');
  assert.equal(steps[1].run, 'npm ci --ignore-scripts', '单行 run 必须被抽取');
});

test('作业归属必须正确：步骤要落回它所在的 job', () => {
  const steps = parseSteps(WORKFLOW_OK);
  assert.ok(steps.every((s) => s.job === 'gates'), '全部 step 都应归属 job=gates');
});

test('构建之后 require 产物属于合法写法，不得误报', () => {
  const { failures, steps } = auditWorkflow(WORKFLOW_OK);
  assert.equal(steps, 4);
  assert.deepEqual(failures, [], `合法 workflow 不得报错，实际：${JSON.stringify(failures)}`);
});

test('P-01：构建前 require workspace 产物必须被捕获', () => {
  const bad = `permissions: {}
jobs:
  gates:
    timeout-minutes: 10
    steps:
      - name: links
        run: node -e "require.resolve('@hermes-flux/core')"
      - name: Build
        run: npm run build
`;
  const { failures } = auditWorkflow(bad);
  const hit = failures.find((f) => f.rule === 'ci/no-prebuild-artifact-read');
  assert.ok(hit, `必须命中 ci/no-prebuild-artifact-read，实际：${JSON.stringify(failures)}`);
  assert.equal(hit.step, 'links');
});

test('P-02：bash 专有语法在多行 run 中必须被捕获', () => {
  const bad = `permissions: {}
jobs:
  gates:
    timeout-minutes: 10
    steps:
      - name: links
        run: |
          for p in core ui; do
            test -d "node_modules/@hermes-flux/$p" || exit 1
          done
`;
  const { failures } = auditWorkflow(bad);
  const hit = failures.find((f) => f.rule === 'ci/no-bash-only-syntax');
  assert.ok(hit, `必须命中 ci/no-bash-only-syntax，实际：${JSON.stringify(failures)}`);
});

test('P-02 反向：显式 shell: bash 的 step 不构成缺陷', () => {
  const ok = `permissions: {}
jobs:
  gates:
    timeout-minutes: 10
    steps:
      - name: links
        shell: bash
        run: |
          for p in core ui; do
            test -d "node_modules/@hermes-flux/$p" || exit 1
          done
`;
  const step = parseSteps(ok)[0];
  assert.deepEqual(findBashOnlySyntax(step), [], '显式 bash 时不得报 bash 语法');
});

test('P-03：多行 run 连写多条命令（含 docker/curl/gradlew 等）必须被捕获', () => {
  const bad = `permissions: {}
jobs:
  gates:
    timeout-minutes: 10
    steps:
      - name: contract
        run: |
          docker pull img:latest
          curl -fsS http://127.0.0.1:8080/health
`;
  const { failures } = auditWorkflow(bad);
  const hit = failures.find((f) => f.rule === 'ci/no-masked-command');
  assert.ok(hit, `必须命中 ci/no-masked-command，实际：${JSON.stringify(failures)}`);
  assert.match(hit.detail, /2/, '原因必须给出连写的命令条数');
});

test('P-03 反向：拆成独立 step 后不得报错', () => {
  const ok = `permissions: {}
jobs:
  gates:
    timeout-minutes: 10
    steps:
      - name: a
        run: npm run contract:verify
      - name: b
        run: npm run contract:coverage
`;
  const { failures } = auditWorkflow(ok);
  assert.deepEqual(failures, []);
});

test('P-03 反向：bash + set -e 的多行 run 合法', () => {
  const ok = `permissions: {}
jobs:
  gates:
    timeout-minutes: 10
    steps:
      - name: a
        shell: bash
        run: |
          set -e
          npm run contract:verify
          npm run contract:coverage
`;
  assert.deepEqual(auditWorkflow(ok).failures, [], 'bash + set -e 时前一条失败会中止，不应报掩盖');
  assert.deepEqual(findMaskedCommands(parseSteps(ok)[0]), []);
});

test('注释中的 bash 关键字不得引发误报', () => {
  const ok = `permissions: {}
jobs:
  gates:
    timeout-minutes: 10
    steps:
      - name: a
        run: |
          # 历史坑：曾写 for p in a b; do ... done
          npm run build
`;
  const { failures } = auditWorkflow(ok);
  assert.deepEqual(failures, [], '注释里的 bash 片段不是可执行代码，不得计入');
});

test('规则自证样本必须齐全且成对（坏样本命中 / 好样本放行）', () => {
  for (const [key, pair] of Object.entries(SELF_PROOF_SAMPLES)) {
    const badFailures = auditWorkflow(pair.bad, pair.badOpts ?? pair.opts).failures;
    const goodFailures = auditWorkflow(pair.good, pair.goodOpts ?? pair.opts).failures;
    const badHit = pair.expectedRule
      ? badFailures.some((f) => f.rule === pair.expectedRule)
      : badFailures.length > 0;
    assert.equal(badHit, true, `${key}.bad 必须命中 ${pair.expectedRule ?? '规则'}`);
    assert.equal(goodFailures.length, 0, `${key}.good 必须被规则放行，实际：${JSON.stringify(goodFailures)}`);
  }
});

test('多 job 解析与隔离：后续 job 的步骤归属与三类缺陷不得因首个 job 而漏检', () => {
  const multi = `permissions: {}
jobs:
  gates:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - name: Build
        run: npm run build
  pr-mutation:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - name: Masked
        run: |
          npm run a
          npm run b
      - name: LinkBeforeBuild
        run: node -e "require.resolve('@hermes-flux/core')"
      - name: BashSyntax
        run: |
          for x in 1 2; do
            echo $x
          done
`;
  const steps = parseSteps(multi);
  assert.equal(steps.length, 4, `应解析出 2 个 job 共 4 个 step，实际 ${steps.length}`);
  assert.deepEqual(
    steps.map((s) => s.job),
    ['gates', 'pr-mutation', 'pr-mutation', 'pr-mutation'],
    '每个 step 必须正确归属所在 job，job1 末步不得吞入 job2 字段',
  );

  const { failures } = auditWorkflow(multi);
  const rules = failures.map((f) => f.rule);
  assert.ok(rules.includes('ci/no-masked-command'), '第二个 job 的多行掩盖命令必须命中');
  assert.ok(rules.includes('ci/no-prebuild-artifact-read'), '第二个 job 未构建前的 require.resolve 不得被第一个 job 的 build 掩盖');
  assert.ok(rules.includes('ci/no-bash-only-syntax'), '第二个 job 的 bash 语法必须命中');
});

test('新增安全与治理规则：timeout-minutes / permissions / pwn-request / safe-concurrency / feat push / docs sync', () => {
  const missingTimeout = `permissions: {}
jobs:
  g:
    steps:
      - run: npm run gates
`;
  assert.ok(auditWorkflow(missingTimeout).failures.some((f) => f.rule === 'ci/require-timeout-minutes'));

  const missingPerms = `jobs:
  g:
    timeout-minutes: 5
    steps:
      - run: npm run gates
`;
  assert.ok(auditWorkflow(missingPerms).failures.some((f) => f.rule === 'ci/require-permissions'));

  const pwnReq = `on:
  pull_request_target:
    types: [opened]
permissions: {}
jobs:
  g:
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@v4
        with:
          ref: \${{ needs.meta.outputs.sha }}
`;
  assert.ok(auditWorkflow(pwnReq).failures.some((f) => f.rule === 'ci/no-pwn-request'));

  const unsafeConc = `on:
  schedule:
    - cron: '0 19 * * *'
permissions: {}
concurrency:
  group: nightly
  cancel-in-progress: true
jobs:
  g:
    timeout-minutes: 5
    steps:
      - run: npm run gates
`;
  assert.ok(auditWorkflow(unsafeConc).failures.some((f) => f.rule === 'ci/safe-concurrency'));

  const safeNonMainConc = `on:
  push:
    branches: [main, 'feat/relay']
  pull_request:
    branches: [main, 'feat/relay']
permissions: {}
concurrency:
  group: e2e-\${{ github.head_ref || github.ref }}
  cancel-in-progress: \${{ github.event_name == 'pull_request' || github.ref != 'refs/heads/main' }}
jobs:
  g:
    timeout-minutes: 5
    steps:
      - run: npm run gates
`;
  assert.ok(!auditWorkflow(safeNonMainConc).failures.some((f) => f.rule === 'ci/safe-concurrency'));

  const dupFeatPush = `on:
  push:
    branches:
      - main
      - 'feat/**'
  pull_request:
    branches: [main]
permissions: {}
jobs:
  g:
    timeout-minutes: 5
    steps:
      - run: npm run gates
`;
  assert.ok(auditWorkflow(dupFeatPush).failures.some((f) => f.rule === 'ci/no-duplicate-feat-push'));

  const docsSyncFail = auditWorkflow(WORKFLOW_OK, {
    filename: '.github/workflows/unlisted.yml',
    docsContent: '# Inventory\n- ci-gates-and-unit.yml\n',
  });
  assert.ok(docsSyncFail.failures.some((f) => f.rule === 'ci/docs-inventory-sync'));
});
