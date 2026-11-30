/**
 * 变异域区间指纹与对齐校验单测
 *
 * 覆盖：区间解析、内容指纹、漂移分类、锚点定位、fail-closed 行为、CLI 参数与字面量替换，
 * 以及 PR 变更域调度器「选域前全量指纹校验」的绕过防护（0 命中 / --dry-run 也必须失败）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDomainFingerprints,
  checkDomainAlignment,
  findSequenceHits,
  hashRangeLines,
  locateRangeByAnchors,
  locateRangeByHash,
  normalizeLine,
  parseRangeSpec,
  assertDomainFingerprint,
  verifyWritePreservesContent,
} from '../gates/lib/mutation-domain-alignment.mjs';
import { parseCli, rewriteSpecLiteral } from '../gates/mutation-fingerprints.mjs';
import {
  runChangedMutationGate,
  selectAffectedDomains,
  verifyAllDomainFingerprints,
} from '../gates/mutation-stryker-changed.mjs';

const FILE = 'packages/demo/src/sample.ts';

function makeReader(lines) {
  return (rel) => {
    assert.equal(rel, FILE, `只应读取 ${FILE}`);
    return lines.join('\n');
  };
}

const BASE_LINES = [
  'import x from "x";',
  'function alpha() {',
  '  const a = 1;',
  '  return a;',
  '}',
  'function beta() {',
  '  return 2;',
  '}',
];

test('parseRangeSpec: 支持行号/行列区间并规范化顺序，非区间返回 null', () => {
  assert.deepEqual(parseRangeSpec(`${FILE}:2-4`), { file: FILE, startLine: 2, endLine: 4 });
  assert.deepEqual(parseRangeSpec(`${FILE}:4-2`), { file: FILE, startLine: 2, endLine: 4 });
  assert.deepEqual(parseRangeSpec(`${FILE}:7`), { file: FILE, startLine: 7, endLine: 7 });
  assert.deepEqual(parseRangeSpec(`${FILE}:2:5-4:9`), { file: FILE, startLine: 2, endLine: 4 });
  assert.equal(parseRangeSpec(FILE), null);
  assert.equal(parseRangeSpec('packages/**/*.ts'), null);
  assert.equal(parseRangeSpec(''), null);
  assert.equal(parseRangeSpec(undefined), null);
});

test('normalizeLine / hashRangeLines: 只对空白折叠钝感，对逻辑变化敏感', () => {
  assert.equal(normalizeLine('   const   a =   1;  '), 'const a = 1;');
  assert.equal(normalizeLine(undefined), '');

  const a = ['  const a = 1;', '  return a;'];
  const b = ['const a = 1;', 'return   a;'];
  assert.equal(hashRangeLines(a, 1, 2), hashRangeLines(b, 1, 2), '格式化重排不得改变指纹');

  const c = ['  const a = 2;', '  return a;'];
  assert.notEqual(hashRangeLines(a, 1, 2), hashRangeLines(c, 1, 2), '逻辑变化必须改变指纹');
});

test('buildDomainFingerprints: 只登记行号区间，附带首末锚点序列', () => {
  const doc = buildDomainFingerprints(
    { demo: { mutate: [`${FILE}:2-5`, FILE] } },
    makeReader(BASE_LINES),
  );
  assert.equal(doc.domains.demo.length, 1);
  const entry = doc.domains.demo[0];
  assert.equal(entry.spec, `${FILE}:2-5`);
  assert.equal(entry.head, 'function alpha() {');
  assert.equal(entry.tail, '}');
  assert.ok(Array.isArray(entry.headSeq));
  assert.ok(entry.headSeq.length >= 1);
  assert.equal(entry.hash.length, 16);
});

test('checkDomainAlignment: 一致时通过，行号漂移时给出可采纳区间', () => {
  const doc = buildDomainFingerprints({ demo: { mutate: [`${FILE}:2-5`] } }, makeReader(BASE_LINES));
  const cfg = { mutate: [`${FILE}:2-5`] };

  const ok = checkDomainAlignment('demo', cfg, doc, makeReader(BASE_LINES));
  assert.equal(ok.ok, true);

  const shifted = ['// probe1', '// probe2', ...BASE_LINES];
  const drift = checkDomainAlignment('demo', cfg, doc, makeReader(shifted));
  assert.equal(drift.ok, false);
  assert.equal(drift.drifts.length, 1);
  assert.equal(drift.drifts[0].reason, 'content-drift');
  assert.equal(drift.drifts[0].suggestion.spec, `${FILE}:4-7`);
});

test('checkDomainAlignment: 区间内容本身被改写也算漂移（不得静默放行）', () => {
  const doc = buildDomainFingerprints({ demo: { mutate: [`${FILE}:2-5`] } }, makeReader(BASE_LINES));
  const edited = [...BASE_LINES];
  edited[2] = '  const a = 999;';
  const res = checkDomainAlignment('demo', { mutate: [`${FILE}:2-5`] }, doc, makeReader(edited));
  assert.equal(res.ok, false);
  assert.equal(res.drifts[0].reason, 'content-drift');
});

test('checkDomainAlignment: 越界 / 区间变更 / 未登记三类分别归类', () => {
  const doc = buildDomainFingerprints({ demo: { mutate: [`${FILE}:2-5`] } }, makeReader(BASE_LINES));

  const shortened = makeReader(BASE_LINES.slice(0, 3));
  const outOfBounds = checkDomainAlignment('demo', { mutate: [`${FILE}:2-5`] }, doc, shortened);
  assert.equal(outOfBounds.drifts[0].reason, 'out-of-bounds');

  const specMismatch = checkDomainAlignment('demo', { mutate: [`${FILE}:2-6`] }, doc, makeReader(BASE_LINES));
  assert.ok(specMismatch.drifts.some((d) => d.reason === 'spec-mismatch'));
  assert.ok(specMismatch.drifts.some((d) => d.reason === 'unregistered'));

  const unregistered = checkDomainAlignment('ghost', { mutate: [`${FILE}:2-5`] }, doc, makeReader(BASE_LINES));
  assert.equal(unregistered.ok, false);
  assert.equal(unregistered.drifts[0].reason, 'unregistered');
});

test('checkDomainAlignment: 域只有整文件区间时无需指纹', () => {
  const doc = { version: 1, algorithm: 'x', domains: {} };
  const res = checkDomainAlignment('whole', { mutate: [FILE] }, doc, makeReader(BASE_LINES));
  assert.equal(res.ok, true);
});

test('findSequenceHits / locateRangeByAnchors: 唯一匹配才定位，多义返回 null', () => {  const lines = ['if (x) {', '  a();', '}', 'if (x) {', '  a();', '}'];
  assert.deepEqual(findSequenceHits(lines.map(normalizeLine), ['if (x) {']), [0, 3]);
  assert.equal(locateRangeByAnchors(lines, ['if (x) {'], ['}']), null, '多义锚点必须拒绝定位');

  const unique = ['function a() {', '  return 1;', '}', '', 'function b() {', '  return 2;', '}'];
  const located = locateRangeByAnchors(unique, ['function b() {', '  return 2;'], ['  return 2;', '}']);
  assert.deepEqual(located, { startLine: 5, endLine: 7, matchedLines: 2, autoFixable: true });

  const weak = locateRangeByAnchors(unique, ['function b() {'], ['}']);
  assert.equal(weak, null, '单行锚点即使唯一也不自动采纳');
});

test('locateRangeByHash: 唯一命中才定位，多义 / 未命中 / 越界长度都返回 null', () => {
  const lines = ['function a() {', '  return 1;', '}', '', 'function b() {', '  return 2;', '}'];
  const hash = hashRangeLines(lines, 5, 7);

  assert.deepEqual(locateRangeByHash(lines, hash, 3), {
    startLine: 5,
    endLine: 7,
    matchedLines: 3,
    autoFixable: true,
  });

  const duplicated = [...lines, '', 'function b() {', '  return 2;', '}'];
  assert.equal(locateRangeByHash(duplicated, hash, 3), null, '多处命中必须拒绝');
  assert.equal(locateRangeByHash(lines, 'deadbeefdeadbeef', 3), null, '无命中返回 null');
  assert.equal(locateRangeByHash(lines, hash, 0), null);
  assert.equal(locateRangeByHash(lines, hash, lines.length + 1), null);
  assert.equal(locateRangeByHash(lines, '', 3), null);
});

test('checkDomainAlignment: 区间首行是空行时按哈希定位，不因锚点跳过空行而偏 +1', () => {
  const original = ['function a() {', '  return 1;', '}', '', 'function b() {', '  return 2;', '}'];
  const doc = buildDomainFingerprints({ demo: { mutate: [`${FILE}:4-7`] } }, makeReader(original));
  assert.deepEqual(
    doc.domains.demo[0].headSeq,
    ['function b() {', 'return 2;', '}'],
    '前置条件：锚点序列天然丢掉了区间开头的空行',
  );

  const shifted = ['// i1', '// i2', ...original];
  const res = checkDomainAlignment('demo', { mutate: [`${FILE}:4-7`] }, doc, makeReader(shifted));
  assert.equal(res.ok, false);
  assert.equal(res.drifts[0].suggestion.spec, `${FILE}:6-9`, '必须包含区间开头的空行');
});

test('checkDomainAlignment: 首末锚点序列多义时，仍用哈希唯一定位', () => {
  const original = [
    'function wrap() {',
    '  step();',
    '  const mid = 1;',
    '  return mid;',
    '  step();',
    '  }',
    '',
    'function wrap() {',
    '  step();',
    '  const mid = 1;',
    '  return mid + 1;',
    '  step();',
    '  }',
  ];
  const doc = buildDomainFingerprints({ demo: { mutate: [`${FILE}:1-6`] } }, makeReader(original));
  assert.equal(
    locateRangeByAnchors(original, doc.domains.demo[0].headSeq, doc.domains.demo[0].tailSeq),
    null,
    '前置条件：首末锚点序列在文件中重复，锚点定位必须放弃',
  );

  const shifted = ['// i1', ...original];
  const res = checkDomainAlignment('demo', { mutate: [`${FILE}:1-6`] }, doc, makeReader(shifted));
  assert.equal(res.ok, false);
  assert.equal(res.drifts[0].suggestion.spec, `${FILE}:2-7`);
});

test('verifyWritePreservesContent: 纯平移放行，新增/删除/改写行拒绝，首次登记放行', () => {
  const original = ['function a() {', '  return 1;', '}', '', 'function b() {', '  return 2;', '}'];
  const doc = buildDomainFingerprints({ demo: { mutate: [`${FILE}:5-7`] } }, makeReader(original));

  const shifted = ['// i1', '// i2', ...original];
  const pureShift = verifyWritePreservesContent(
    ['demo'],
    { demo: { mutate: [`${FILE}:7-9`] } },
    doc,
    makeReader(shifted),
  );
  assert.equal(pureShift.ok, true, '行号平移内容哈希不变，必须放行');

  const inserted = [...original];
  inserted.splice(5, 0, '  log();');
  const addedLine = verifyWritePreservesContent(
    ['demo'],
    { demo: { mutate: [`${FILE}:5-8`] } },
    doc,
    makeReader(inserted),
  );
  assert.equal(addedLine.ok, false, '区间内新增行必须拒绝登记');
  assert.equal(addedLine.problems[0].reason, 'content-changed');
  assert.equal(addedLine.problems[0].domain, 'demo');

  const rewritten = [...original];
  rewritten[5] = '  return 999;';
  const changedLine = verifyWritePreservesContent(
    ['demo'],
    { demo: { mutate: [`${FILE}:5-7`] } },
    doc,
    makeReader(rewritten),
  );
  assert.equal(changedLine.ok, false, '区间内改写行必须拒绝登记');

  const deleted = [...original];
  deleted.splice(5, 1);
  const removedLine = verifyWritePreservesContent(
    ['demo'],
    { demo: { mutate: [`${FILE}:5-6`] } },
    doc,
    makeReader(deleted),
  );
  assert.equal(removedLine.ok, false, '区间内删除行必须拒绝登记');

  const firstTime = verifyWritePreservesContent(
    ['demo'],
    { demo: { mutate: [`${FILE}:1-3`] } },
    { version: 1, algorithm: 'x', domains: {} },
    makeReader(original),
  );
  assert.equal(firstTime.ok, true, '该域首次登记没有旧指纹可比，必须放行');
});

test('assertDomainFingerprint: 指纹缺失必须 fail-closed', () => {
  const res = assertDomainFingerprint('demo', { mutate: [`${FILE}:2-5`] }, { doc: null });
  assert.equal(res.ok, false);
  assert.match(res.message, /指纹文件缺失/);
});

test('parseCli: 写入/自愈必须显式指定作用域，且拒绝未知参数', () => {
  const domains = { demo: { mutate: [FILE] }, other: { mutate: [FILE] } };
  assert.equal(parseCli([], domains).ok, true);
  assert.equal(parseCli(['--write'], domains).ok, false);
  assert.equal(parseCli(['--fix'], domains).ok, false);
  assert.equal(parseCli(['--write', '--domain=demo'], domains).ok, true);
  assert.equal(parseCli(['--fix', '--all'], domains).ok, true);
  assert.equal(parseCli(['--fix', '--write', '--all'], domains).ok, false);
  assert.equal(parseCli(['--all', '--domain=demo'], domains).ok, false);
  assert.equal(parseCli(['--domain=ghost'], domains).ok, false);
  assert.equal(parseCli(['--domain='], domains).ok, false);
  assert.equal(parseCli(['--nope'], domains).ok, false);
  assert.equal(parseCli(['--json', '--json'], domains).ok, false);
  assert.equal(parseCli(['--accept-content-change'], domains).ok, false, '覆盖语义变化必须配合写入动作');
  assert.equal(parseCli(['--write', '--all', '--accept-content-change'], domains).ok, true);
  assert.equal(
    parseCli(['--fix', '--all', '--accept-content-change', '--accept-content-change'], domains).ok,
    false,
    '重复的覆盖开关必须拒绝',
  );
});

test('rewriteSpecLiteral: 仅唯一字面量可替换，未找到或多义都拒绝', () => {
  const text = "mutate: ['a.ts:1-2', 'b.ts:3-4'],";
  const ok = rewriteSpecLiteral(text, 'a.ts:1-2', 'a.ts:5-6');
  assert.equal(ok.ok, true);
  assert.match(ok.text, /'a\.ts:5-6'/);

  assert.equal(rewriteSpecLiteral(text, 'c.ts:9-9', 'c.ts:1-1').ok, false);
  const dup = "['a.ts:1-2', 'a.ts:1-2']";
  const res = rewriteSpecLiteral(dup, 'a.ts:1-2', 'z.ts:1-1');
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'ambiguous');
});

// ---------------------------------------------------------------------------
// PR 变更域调度器：选域前全量指纹校验（防“区间上方插行 -> 0 命中 -> 静默跳过”）
// ---------------------------------------------------------------------------

const RANGE_FILE = 'packages/demo/src/sample.ts';
const RANGE_DOMAIN = 'demoRange';
const RANGE_SPEC = `${RANGE_FILE}:3-5`;
const RANGE_DOMAINS = {
  [RANGE_DOMAIN]: {
    title: 'Demo pinned range',
    mutate: [RANGE_SPEC],
    testFiles: ['packages/demo/__tests__/sample.test.mjs'],
  },
};
const ORIGINAL_LINES = [
  '// header',
  'export const a = 1;',
  'export function pinned() {',
  '  return a + 1;',
  '}',
  'export const tail = 2;',
];
/** 在固定区间上方插入两行：hunk [1,2] 与旧区间 [3,5] 不重叠 */
const SHIFTED_LINES = ['// inserted 1', '// inserted 2', ...ORIGINAL_LINES];
const readOriginalRangeFile = () => ORIGINAL_LINES.join('\n');
const readShiftedRangeFile = () => SHIFTED_LINES.join('\n');
const RANGE_DOC = buildDomainFingerprints(RANGE_DOMAINS, readOriginalRangeFile);

function makeSummarySink() {
  const summaries = [];
  return { summaries, summary: (markdown) => summaries.push(markdown) };
}

test('选域前绕过场景前置条件：区间上方插行后 selectAffectedDomains 返回 0 命中', () => {
  const selection = selectAffectedDomains(
    {
      changedFiles: [RANGE_FILE],
      changedRangesByFile: new Map([[RANGE_FILE, [[1, 2]]]]),
    },
    RANGE_DOMAINS,
  );
  assert.deepEqual(selection.selectedDomains, []);
  assert.equal(selection.details.length, 0);
  assert.deepEqual(selection.unmappedSourceFiles, []);
});

test('verifyAllDomainFingerprints: 全量注册表任一域漂移即失败', () => {
  const healthy = verifyAllDomainFingerprints(RANGE_DOMAINS, {
    doc: RANGE_DOC,
    readFile: readOriginalRangeFile,
  });
  assert.equal(healthy.ok, true);
  assert.deepEqual(healthy.drifts, []);

  const drifted = verifyAllDomainFingerprints(RANGE_DOMAINS, {
    doc: RANGE_DOC,
    readFile: readShiftedRangeFile,
  });
  assert.equal(drifted.ok, false);
  assert.equal(drifted.drifts.length, 1);
  assert.equal(drifted.drifts[0].domain, RANGE_DOMAIN);
  assert.equal(drifted.drifts[0].reason, 'content-drift');
  assert.match(drifted.message, /区间内容或行号已漂移/);
});

test('runChangedMutationGate: 0 命中 + --dry-run 仍在选域前 fail-closed，且绝不触碰 git', () => {
  for (const argv of [['--base=origin/main', '--dry-run'], ['--ci', '--dry-run']]) {
    let gitCalls = 0;
    const { summaries, summary } = makeSummarySink();
    const errors = [];
    const result = runChangedMutationGate({
      argv,
      env: {},
      domains: RANGE_DOMAINS,
      git: () => {
        gitCalls += 1;
        throw new Error('指纹校验必须先于 git diff / 选域执行');
      },
      summary,
      fingerprint: { doc: RANGE_DOC, readFile: readShiftedRangeFile },
      log: () => {},
      logError: (line) => errors.push(line),
    });

    assert.equal(result.exitCode, 1, `必须失败: ${argv.join(' ')}`);
    assert.equal(result.reason, 'fingerprint-drift');
    assert.equal(gitCalls, 0, '选域前的指纹校验不得先跑 git');
    assert.match(errors.join('\n'), /选域前全量校验/);
    assert.ok(summaries.some((md) => /fail-closed/.test(md)), 'Step Summary 必须显式标注 fail-closed');
  }
});

test('runChangedMutationGate: 指纹一致时 0 命中 dry-run 正常放行', () => {
  let gitCalls = 0;
  const { summaries, summary } = makeSummarySink();
  const result = runChangedMutationGate({
    argv: ['--ci', '--dry-run'],
    env: { PR_BASE_REF: 'main' },
    domains: RANGE_DOMAINS,
    git: (args) => {
      gitCalls += 1;
      if (args[0] === 'merge-base') return { status: 0, stdout: 'abc123\n' };
      return { status: 0, stdout: '' };
    },
    summary,
    fingerprint: { doc: RANGE_DOC, readFile: readOriginalRangeFile },
    log: () => {},
    logError: () => {},
  });

  assert.equal(result.exitCode, 0);
  assert.equal(result.reason, 'no-op');
  assert.equal(gitCalls, 2, '--ci 路径只允许 merge-base + diff 两次 git 调用');
  assert.equal(result.details.length, 0);
  assert.ok(summaries.some((md) => /无受影响域，已跳过/.test(md)));
});

test('runChangedMutationGate: 指纹文件缺失时 fail-closed（含 --dry-run）', () => {
  const { summaries, summary } = makeSummarySink();
  const errors = [];
  const result = runChangedMutationGate({
    argv: ['--ci', '--dry-run'],
    env: {},
    domains: RANGE_DOMAINS,
    git: () => {
      throw new Error('指纹缺失必须在选域前拦截');
    },
    summary,
    fingerprint: { doc: null, readFile: readOriginalRangeFile },
    log: () => {},
    logError: (line) => errors.push(line),
  });

  assert.equal(result.exitCode, 1);
  assert.equal(result.reason, 'fingerprint-drift');
  assert.match(errors.join('\n'), /指纹文件缺失/);
  assert.ok(summaries.some((md) => /fail-closed/.test(md)));
});

test('runChangedMutationGate: 非法参数仍优先报参数错误（不进入指纹校验）', () => {
  let gitCalls = 0;
  let fingerprintCalls = 0;
  const result = runChangedMutationGate({
    argv: ['--unknown-flag'],
    env: {},
    domains: RANGE_DOMAINS,
    git: () => {
      gitCalls += 1;
      return { status: 0, stdout: '' };
    },
    summary: () => {},
    fingerprint: {
      get doc() {
        fingerprintCalls += 1;
        return RANGE_DOC;
      },
      readFile: readOriginalRangeFile,
    },
    log: () => {},
    logError: () => {},
  });

  assert.equal(result.exitCode, 1);
  assert.equal(result.reason, 'invalid-args');
  assert.equal(gitCalls, 0);
  assert.equal(fingerprintCalls, 0);
});
