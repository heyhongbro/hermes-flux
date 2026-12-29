/**
 * 执行量统计层（Test Census）。
 *
 * 设计意图 (Why):
 *   一个测试命令能不能拦住缺陷，取决于「它真的执行了多少」。
 *   单元测试的断言只能证明「跑到的部分是对的」，无法证明「该跑的都跑了」。
 *   因此门禁必须先自证执行量：文件数、用例数、跳过数、失败数四项同时达标。
 *   这一步的成本是一条正则，却能同时堵住四类假绿。
 *
 * 防范的历史坑 (Pitfall)（全部实测，见 artifacts/tools/census-recheck.mjs）:
 *   1. 空 glob：`node --test "empty/**\/*.test.mjs"` 实测 exit=0 / tests=0。
 *      不加断言时，整个套件消失也算通过。
 *   2. 目录改名：旧 glob 命中 0 文件同样 exit=0，与上一条同形。
 *   3. 顶层 `process.exit(0)`：实测 exit=0 且汇总成 tests=1/pass=1，
 *      报告"一个测试通过"——真实的失败被彻底吞掉。
 *   4. `uncaughtException` 钩子里 `process.exit(0)`：同上，exit=0。
 *   5. 整文件 `t.skip()`：实测 exit=0 / pass=0 / skipped=2，在只判退出码的
 *      门禁眼里与"全部通过"等价（本项目 CI 曾在 ubuntu 上因此零执行仍全绿）。
 *
 * 约束与规则 (Rules):
 *   - 必须实际运行一次测试，不读历史报告，避免用过期产物自证。
 *   - 汇总行缺失即 FAIL（`cancelled` 早退、reporter 崩坏都属此类）。
 *   - skipped 只允许不超过登记上限，新增任何 skip 都会让本层失败。
 *   - 文件数下限来自 lib/test-targets.mjs 的单一真值源，禁止在命令行另写 glob。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { REPO_ROOT, SUITES, listSuiteFiles } from './lib/test-targets.mjs';

/**
 * 允许存在的 skip 数量上限。
 *
 * 现状：3 个 skip 全部来自「真实网关凭据缺失」与「本机无浏览器」两类外部前置，
 * 属于 Failure Is Not Explicit 的可接受降级（脚本会打印可见提示）。
 * 除这些前置外新增任何 skip 都必须先在此登记并说明原因，否则本层失败。
 */
const SKIP_BUDGET = {
  unit: 3,
  formal: 0,
  windowsOs: 0,
};

const SKIP_REASONS = [
  '真实网关凭据缺失（.env 未提供）',
  '本机未安装 Edge/Chrome（GUI 用例）',
];

const C = {
  reset: '\u001b[0m',
  bold: '\u001b[1m',
  dim: '\u001b[2m',
  red: '\u001b[31m',
  green: '\u001b[32m',
  yellow: '\u001b[33m',
  cyan: '\u001b[36m',
};

/** 从 TAP 输出中读取汇总计数 */
export function parseTapSummary(output) {
  const grab = (key) => {
    const m = output.match(new RegExp(`^# ${key} (\\d+)$`, 'm'));
    return m ? Number(m[1]) : null;
  };
  return {
    tests: grab('tests'),
    pass: grab('pass'),
    fail: grab('fail'),
    cancelled: grab('cancelled'),
    skipped: grab('skipped'),
    todo: grab('todo'),
  };
}

/**
 * 从 TAP 输出中提取失败用例的定位信息。
 *
 * 【设计意图 (Why)】
 *   汇总行只会说"失败 3 个用例"。在本地跑还能往上翻屏，在 CI 里那条日志
 *   早就被挤到几百行之外——排查的人要先下载整份日志、再手工 grep。
 *   断言失败时的第一需求是「哪个用例、哪条断言、期望什么」，必须直接给出。
 *
 * 【约束与规则 (Rules)】
 *   1. 解析 TAP 的 `not ok` 行取用例名（含子测试缩进层级，拼成完整路径）；
 *   2. 紧随其后的 `error:` / `code:` / `expected:` / `actual:` 一并带上，
 *      这是"失败原因对得上"的原始证据；
 *   3. 解析不出名字时返回空数组而不是猜——由上层保留原始汇总行的失败数。
 *
 * @param {string} output TAP 文本
 * @param {number} [limit] 最多返回多少条，避免刷屏
 * @returns {Array<{ name: string, details: string[] }>}
 */
export function parseTapFailures(output, limit = 12) {
  const lines = output.split(/\r?\n/);
  const failures = [];
  /** 子测试缩进栈：depth -> 名字 */
  const stack = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    /**
     * 【防范的历史坑 (Pitfall)】子测试的父级在 TAP 里既可能是 `ok N - name`，
     * 也可能是 `# Subtest: name`（node:test 对含子测试的父级用后者）。
     * 只跟 `ok` 行会让失败名退化成子级单独一行（实测：期望 "outer suite › inner case"，
     * 实际只拿到 "inner case"），父级上下文整个丢失。
     */
    const subtest = /^(\s*)# Subtest:\s*(.*)$/.exec(line);
    if (subtest) {
      const depth = Math.floor(subtest[1].length / 2);
      stack[depth] = subtest[2].trim();
      stack.length = depth + 1;
      continue;
    }

    const notOk = /^(\s*)not ok \d+ - (.*)$/.exec(line);
    if (notOk) {
      const notOkIndent = notOk[1].length;
      const depth = Math.floor(notOkIndent / 2);
      stack[depth] = notOk[2].trim();
      stack.length = depth + 1;
      const name = stack.filter(Boolean).join(' › ');

      const details = [];
      /**
       * 逐行读紧随其后的 YAML 诊断块，收集关键字段并跳过已消费的块体。
       * 【防范的历史坑 (Pitfall)】
       *   1. Node TAP 对含换行符的断言失败文案和调用栈会输出 YAML 块标量
       *      （`error: |-` / `stack: |-`）而非单行字符串；仅取同一行冒号后的文本
       *      会退化成字面量 `error: |-`，把真正失败原因彻底吞掉。
       *   2. 若块标量内嵌了子进程 TAP 文本（含缩进的 `...`、`not ok`、`# Subtest:`），
       *      必须先按缩进 `innerIndent <= keyIndent` 判块结束，并在消费完 `--- ... ...`
       *      块后推进外层游标 `i`，防止块内嵌文本截断后续字段或被二次误解析成幽灵失败。
       */
      const yamlHeader = /^(\s*)---\s*$/.exec(lines[i + 1] ?? '');
      let lastConsumed = i;
      if (yamlHeader) {
        const yamlIndent = yamlHeader[1].length;
        lastConsumed = i + 1;
        for (let j = i + 2; j < lines.length; j += 1) {
          const cur = lines[j];
          if (cur.trim() === '') {
            lastConsumed = j;
            continue;
          }
          const curIndent = cur.search(/\S/);
          if (/^\s*\.\.\.\s*$/.test(cur) && curIndent <= yamlIndent) {
            lastConsumed = j;
            break;
          }
          if (curIndent < yamlIndent) break;
          lastConsumed = j;

          const m = /^(\s*)(error|code|failureType|expected|actual|stack):\s*(.*)$/.exec(cur);
          if (!m) continue;

          const keyIndent = m[1].length;
          const key = m[2];
          const value = m[3].trim();

          if (/^[|>][-+]?$/.test(value)) {
            const maxLines = key === 'stack' ? 2 : 6;
            const maxChars = key === 'stack' ? 240 : 400;
            const collected = [];
            let k = j + 1;
            for (; k < lines.length; k += 1) {
              const inner = lines[k];
              if (inner.trim() === '') {
                lastConsumed = k;
                continue;
              }
              const innerIndent = inner.search(/\S/);
              if (innerIndent <= keyIndent) break;
              lastConsumed = k;
              if (collected.length < maxLines) collected.push(inner.trim());
            }
            if (collected.length > 0) {
              details.push(`${key}: ${collected.join(' | ').slice(0, maxChars)}`);
            }
            j = k - 1;
            continue;
          }

          if (value) details.push(`${key}: ${value.slice(0, 220)}`);
        }
      }

      failures.push({ name, details });
      i = lastConsumed;
      if (failures.length >= limit) break;
      continue;
    }

    const ok = /^(\s*)ok \d+ - (.*)$/.exec(line);
    if (ok) {
      const depth = Math.floor(ok[1].length / 2);
      stack[depth] = ok[2].trim();
      stack.length = depth + 1;
    }
  }

  return failures;
}

export const DEFAULT_MAX_CMD_CHARS = 16_000;

function estimateArgCmdChars(arg) {
  return String(arg).length + 3;
}

/**
 * 按安全命令行长度将测试文件清单切分为一个或多个顺序批次：
 * - 总长度未超阈值时保持单批（零额外进程开销）；
 * - 超过阈值（如 Windows CreateProcess 32,767 字符上限）时按 ≤ maxCmdChars 稳定切分，杜绝 ENAMETOOLONG。
 */
export function partitionTestFilesByCmdLength(
  files,
  { execPath = process.execPath, baseArgs = [], maxCmdChars = DEFAULT_MAX_CMD_CHARS } = {},
) {
  if (!Array.isArray(files) || files.length === 0) return [[]];
  const limit =
    typeof maxCmdChars === 'number' && Number.isFinite(maxCmdChars) && maxCmdChars > 0
      ? maxCmdChars
      : DEFAULT_MAX_CMD_CHARS;
  const baseLen =
    estimateArgCmdChars(execPath) +
    baseArgs.reduce((acc, arg) => acc + estimateArgCmdChars(arg), 0) +
    64;

  const batches = [];
  let current = [];
  let currentLen = baseLen;

  for (const file of files) {
    const cost = estimateArgCmdChars(file);
    if (current.length > 0 && currentLen + cost > limit) {
      batches.push(current);
      current = [file];
      currentLen = baseLen + cost;
    } else {
      current.push(file);
      currentLen += cost;
    }
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/**
 * 按源码路径 (`SF:`) 语义合并多批次 LCOV 文本：
 * 避免原始文本拼接产生重复 `SF:` 块导致下游 `new-code-coverage.mjs` 用后批次覆写前批次命中数。
 * - `DA:<line>,<hits>`: 按行累加命中并重算 `LF`/`LH`；
 * - `FN:` / `FNDA:`: 按函数名并集与命中累加并重算 `FNF`/`FNH`；
 * - `BRDA:<line>,<block>,<branch>,<taken>`: 按三元组累加（`-` 与数字合并取数字）并重算 `BRF`/`BRH`。
 */
export function mergeLcovTexts(texts) {
  const bySource = new Map();

  for (const rawText of texts) {
    if (typeof rawText !== 'string' || !rawText.trim()) continue;
    for (const block of rawText.split('end_of_record')) {
      const sfMatch = /^SF:(.+)$/m.exec(block);
      if (!sfMatch) continue;
      const sfDisplay = sfMatch[1].trim();
      const sfKey = sfDisplay.replace(/\\/g, '/');
      let rec = bySource.get(sfKey);
      if (!rec) {
        rec = {
          sf: sfDisplay,
          fn: new Map(),
          fnda: new Map(),
          da: new Map(),
          brda: new Map(),
          cleanExecutedLines: new Set(),
        };
        bySource.set(sfKey, rec);
      }

      const blockDa = new Map();
      const blockUncoveredBranchLines = new Set();

      for (const rawLine of block.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        if (line.startsWith('DA:')) {
          const m = /^DA:(\d+),(\d+)/.exec(line);
          if (m) {
            const ln = Number(m[1]);
            const hits = Number(m[2]);
            blockDa.set(ln, (blockDa.get(ln) ?? 0) + hits);
            rec.da.set(ln, (rec.da.get(ln) ?? 0) + hits);
          }
        } else if (line.startsWith('FN:')) {
          const m = /^FN:(\d+(?:,\d+)?),(.*)$/.exec(line);
          if (m) {
            const lineSpec = m[1];
            const name = m[2];
            if (!rec.fn.has(name)) rec.fn.set(name, lineSpec);
          }
        } else if (line.startsWith('FNDA:')) {
          const m = /^FNDA:(\d+),(.*)$/.exec(line);
          if (m) {
            const hits = Number(m[1]);
            const name = m[2];
            rec.fnda.set(name, (rec.fnda.get(name) ?? 0) + hits);
          }
        } else if (line.startsWith('BRDA:')) {
          const m = /^BRDA:(\d+),(\d+),(\d+),(\d+|-)/.exec(line);
          if (m) {
            const ln = Number(m[1]);
            const blk = Number(m[2]);
            const br = Number(m[3]);
            const incoming = m[4] === '-' ? null : Number(m[4]);
            if (incoming === null || incoming === 0) {
              blockUncoveredBranchLines.add(ln);
            }
            const key = `${ln}:${blk}:${br}`;
            const prev = rec.brda.get(key);
            if (!prev) {
              rec.brda.set(key, { line: ln, block: blk, branch: br, taken: incoming });
            } else if (incoming !== null) {
              prev.taken = prev.taken === null ? incoming : prev.taken + incoming;
            }
          }
        }
      }

      for (const [ln, hits] of blockDa.entries()) {
        if (hits > 0 && !blockUncoveredBranchLines.has(ln)) {
          rec.cleanExecutedLines.add(ln);
        }
      }
    }
  }

  const outBlocks = [];
  for (const rec of bySource.values()) {
    const lines = ['TN:', `SF:${rec.sf}`];

    const fnNames = [...new Set([...rec.fn.keys(), ...rec.fnda.keys()])];
    for (const [name, lineSpec] of rec.fn.entries()) {
      lines.push(`FN:${lineSpec},${name}`);
    }
    let fnh = 0;
    for (const name of fnNames) {
      const hits = rec.fnda.get(name) ?? 0;
      if (hits > 0) fnh += 1;
      lines.push(`FNDA:${hits},${name}`);
    }
    lines.push(`FNF:${fnNames.length}`);
    lines.push(`FNH:${fnh}`);

    // V8 LCOV 仅在存在未覆盖子区间时输出 0 命中 BRDA：
    // 若某行在另一批次已执行 (DA>0) 且该批次未报告该行任何未覆盖分支，说明该未覆盖子区间已被另一批次闭环。
    const brdaEntries = [...rec.brda.values()]
      .filter((e) => !((e.taken === null || e.taken === 0) && rec.cleanExecutedLines.has(e.line)))
      .sort((a, b) => a.line - b.line || a.block - b.block || a.branch - b.branch);
    let brh = 0;
    for (const e of brdaEntries) {
      if (e.taken !== null && e.taken > 0) brh += 1;
      lines.push(`BRDA:${e.line},${e.block},${e.branch},${e.taken === null ? '-' : e.taken}`);
    }
    lines.push(`BRF:${brdaEntries.length}`);
    lines.push(`BRH:${brh}`);

    const daEntries = [...rec.da.entries()].sort((a, b) => a[0] - b[0]);
    let lh = 0;
    for (const [ln, hits] of daEntries) {
      if (hits > 0) lh += 1;
      lines.push(`DA:${ln},${hits}`);
    }
    lines.push(`LF:${daEntries.length}`);
    lines.push(`LH:${lh}`);
    lines.push('end_of_record');
    outBlocks.push(lines.join('\n'));
  }

  return outBlocks.length > 0 ? `${outBlocks.join('\n')}\n` : '';
}

function buildCensusBaseArgs(concurrency, lcovDestination) {
  const args = lcovDestination
    ? [
        '--test',
        '--experimental-test-coverage',
        '--test-reporter=tap',
        '--test-reporter-destination=stdout',
        '--test-reporter=lcov',
        `--test-reporter-destination=${lcovDestination}`,
      ]
    : ['--test', '--test-reporter=tap'];
  if (concurrency) args.push(`--test-concurrency=${concurrency}`);
  return args;
}

/**
 * 执行一个套件并断言其执行量。
 *
 * @param {string} suiteName SUITES 中的键
 * @param {{concurrency?: number, timeoutMs?: number, lcovOut?: string, maxCmdChars?: number, spawnImpl?: typeof spawnSync}} [opts]
 * @returns {{ok: boolean, suite: string, files: number, batches: number, elapsedMs: number, summary: object|null, problems: string[], failures: Array<{name: string, details: string[]}>}}
 */
export function runCensus(suiteName, opts = {}) {
  const suite = SUITES[suiteName];
  if (!suite) throw new Error(`未登记的测试套件: ${suiteName}`);

  const files = listSuiteFiles(suiteName);
  const problems = [];

  /**
   * 文件数下限是第一道闸。
   * 它拦的是「glob 写错 / 目录被改名 / 文件被误删」——这三种情况下
   * node --test 都会安静地跑更少文件并退出 0。
   */
  if (files.length < suite.minFiles) {
    problems.push(
      `文件数 ${files.length} 低于登记下限 ${suite.minFiles}（目录改名或 glob 失效会让套件静默缩小）`,
    );
  }

  const lcovOut = typeof opts.lcovOut === 'string' && opts.lcovOut.trim() ? opts.lcovOut.trim() : null;
  const resolvedLcov = lcovOut
    ? (path.isAbsolute(lcovOut) ? lcovOut : path.resolve(REPO_ROOT, lcovOut))
    : null;
  if (resolvedLcov) {
    fs.mkdirSync(path.dirname(resolvedLcov), { recursive: true });
  }

  const sizingBaseArgs = buildCensusBaseArgs(
    opts.concurrency,
    resolvedLcov ? `${resolvedLcov}.part-999.lcov` : null,
  );
  const batches = partitionTestFilesByCmdLength(files, {
    execPath: process.execPath,
    baseArgs: sizingBaseArgs,
    maxCmdChars: opts.maxCmdChars,
  });

  const startedAt = Date.now();
  const totalTimeoutMs = opts.timeoutMs ?? 30 * 60 * 1000;
  const spawnImpl = typeof opts.spawnImpl === 'function' ? opts.spawnImpl : spawnSync;

  /**
   * 【防范的历史坑 (Pitfall)】先剥掉 `NODE_TEST_CONTEXT` 再 spawn。
   * 若 census 本身是在 node:test 里被调起（例如自证测试或嵌套 runner），该变量
   * 会被继承，子进程会直接执行测试文件而不产出 TAP 汇总行，汇总解析随即变成
   * 全 null —— 表现为"统计层总是失败"，且原因完全看不出是环境继承。
   */
  const childEnv = { ...process.env, FORCE_COLOR: '0' };
  delete childEnv.NODE_TEST_CONTEXT;

  const aggregated = { tests: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0 };
  const failures = [];
  const spawnErrors = [];
  const nonZeroExits = [];
  const lcovPartFiles = [];
  let missingSummary = false;

  try {
    for (let idx = 0; idx < batches.length; idx += 1) {
      const batchFiles = batches[idx];
      let batchLcovDest = resolvedLcov;
      if (resolvedLcov && batches.length > 1) {
        batchLcovDest = `${resolvedLcov}.part-${process.pid}-${idx}.lcov`;
        lcovPartFiles.push(batchLcovDest);
      }
      const batchArgs = [...buildCensusBaseArgs(opts.concurrency, batchLcovDest), ...batchFiles];
      const elapsedSoFar = Date.now() - startedAt;
      const remainingTimeout = Math.max(1_000, totalTimeoutMs - elapsedSoFar);
      const result = spawnImpl(process.execPath, batchArgs, {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: remainingTimeout,
        maxBuffer: 256 * 1024 * 1024,
        env: childEnv,
      });

      if (result.error) {
        const code = result.error.code ? `${result.error.code}: ` : '';
        spawnErrors.push(
          `批次 ${idx + 1}/${batches.length} 启动失败（${code}${result.error.message}）`,
        );
      }
      if (result.status !== 0) {
        nonZeroExits.push({ batch: idx + 1, status: result.status, signal: result.signal });
      }

      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      const batchSummary = parseTapSummary(output);
      if (batchSummary.tests === null) {
        missingSummary = true;
      } else {
        aggregated.tests += batchSummary.tests;
        aggregated.pass += batchSummary.pass ?? 0;
        aggregated.fail += batchSummary.fail ?? 0;
        aggregated.cancelled += batchSummary.cancelled ?? 0;
        aggregated.skipped += batchSummary.skipped ?? 0;
        aggregated.todo += batchSummary.todo ?? 0;
      }
      if ((batchSummary.fail ?? 0) > 0 && failures.length < 12) {
        const batchFailures = parseTapFailures(output, 12 - failures.length);
        failures.push(...batchFailures);
      }
    }

    if (resolvedLcov && lcovPartFiles.length > 0) {
      const partTexts = [];
      for (const part of lcovPartFiles) {
        if (fs.existsSync(part)) {
          const text = fs.readFileSync(part, 'utf8');
          if (text) partTexts.push(text);
        }
      }
      if (partTexts.length > 0) {
        fs.writeFileSync(resolvedLcov, mergeLcovTexts(partTexts), 'utf8');
      }
    }
  } finally {
    for (const part of lcovPartFiles) {
      try {
        if (fs.existsSync(part)) fs.unlinkSync(part);
      // gate-degrade: 临时 LCOV 分片清理失败不影响主流程结果
      } catch {
        // ignore cleanup error
      }
    }
  }

  const elapsedMs = Date.now() - startedAt;
  const summary = missingSummary
    ? { tests: null, pass: null, fail: null, cancelled: null, skipped: null, todo: null }
    : aggregated;

  for (const errMsg of spawnErrors) {
    problems.push(errMsg);
  }

  /** 汇总行缺失：进程被提前结束、reporter 崩坏、或顶层 exit 抢先退出 */
  if (summary.tests === null) {
    problems.push('未产出 TAP 汇总行（进程被提前终止或 reporter 异常，无法证明执行量）');
  } else {
    if (summary.tests === 0) {
      problems.push('用例总数为 0：空 glob 或目录改名会让 node --test 退出 0，必须显式判失败');
    }
    if (summary.tests !== null && files.length > 0 && summary.tests < files.length) {
      problems.push(
        `用例数 ${summary.tests} 少于文件数 ${files.length}：至少有一个文件没有注册任何用例（顶层 exit 或空文件）`,
      );
    }
    if ((summary.fail ?? 0) > 0) problems.push(`失败 ${summary.fail} 个用例`);
    if (failures.length > 0) {
      /** 直接给出「哪个用例、哪条断言」，避免 CI 里要翻整份日志 */
      problems.push(`失败用例：\n${failures.map((f) => `     - ${f.name}${f.details.length ? `\n       ${f.details.join('\n       ')}` : ''}`).join('\n')}`);
    }
    if ((summary.cancelled ?? 0) > 0) problems.push(`被取消 ${summary.cancelled} 个用例`);
    const skipBudget = SKIP_BUDGET[suiteName] ?? 0;
    if ((summary.skipped ?? 0) > skipBudget) {
      problems.push(
        `跳过 ${summary.skipped} 个用例，超过登记上限 ${skipBudget}（允许的原因：${SKIP_REASONS.join('；')}）`,
      );
    }
  }

  if (nonZeroExits.length > 0 && problems.length === 0) {
    const desc = nonZeroExits
      .map((e) => `批次 ${e.batch} 退出码 ${e.status ?? e.signal ?? 'null'}`)
      .join('，');
    problems.push(`测试进程非零退出（${desc}），但汇总行显示全部通过（退出码与结果不一致）`);
  }

  return {
    ok: problems.length === 0,
    suite: suite.label,
    files: files.length,
    batches: batches.length,
    elapsedMs,
    summary,
    problems,
    failures,
  };
}

/* ---------------- CLI ---------------- */
const SKIP_CLI_FLAGS = new Set(['census-check.mjs']);
const POSITIVE_INT_RE = /^[1-9]\d*$/;

/**
 * 解析 Test Census CLI 参数与并发策略。
 *
 * 【设计意图 (Why)】
 *   260 个 unit 文件彼此走 `node --test` 默认进程隔离且无共享端口/全局文件，
 *   受控并发（2~4）可安全缩短执行时间；同时严格拒绝未知参数与冲突标志。
 */
export function parseCensusArgs(
  argv = process.argv.slice(2),
  cpuCount = os.availableParallelism?.() ?? os.cpus().length,
  env = process.env,
) {
  let serial = false;
  let parallel = false;
  let explicitConcurrency = null;
  let lcovOut = null;
  const explicitSuites = [];

  for (const arg of argv) {
    if (arg === '--serial') {
      serial = true;
      continue;
    }
    if (arg === '--parallel') {
      parallel = true;
      continue;
    }
    if (arg.startsWith('--lcov-out=')) {
      if (lcovOut !== null) {
        return { ok: false, error: `参数 --lcov-out 重复出现: ${arg}` };
      }
      const raw = arg.slice('--lcov-out='.length).trim();
      if (!raw) {
        return { ok: false, error: '--lcov-out 路径不能为空' };
      }
      lcovOut = raw;
      continue;
    }
    if (arg.startsWith('--concurrency=')) {
      if (explicitConcurrency !== null) {
        return { ok: false, error: `参数 --concurrency 重复出现: ${arg}` };
      }
      const raw = arg.slice('--concurrency='.length);
      if (!POSITIVE_INT_RE.test(raw)) {
        return { ok: false, error: `非法 --concurrency 值 "${raw}"，必须为正整数（如 1、2、4）` };
      }
      explicitConcurrency = Number(raw);
      continue;
    }
    if (arg.startsWith('--')) {
      return { ok: false, error: `未知参数: ${arg}` };
    }
    explicitSuites.push(arg);
  }

  if (serial && (parallel || explicitConcurrency !== null)) {
    return { ok: false, error: '--serial 不能与 --parallel 或 --concurrency 混用' };
  }
  if (parallel && explicitConcurrency !== null) {
    return { ok: false, error: '--parallel 不能与 --concurrency 混用' };
  }

  /**
   * 默认只跑 unit 套件：与原 `npm test` 的口径严格一致。
   * formal 由独立的 `verify:formal` 驱动，两者在 `npm run verify` 里串行执行，
   * 这样任一套件失败都能被定位到具体层，而不是混在一个命令里。
   * 需要一次跑全部时显式传 `all`。
   */
  const known = new Set([...Object.keys(SUITES), 'all']);
  const unknown = explicitSuites.filter((a) => !known.has(a));
  if (unknown.length > 0) {
    return { ok: false, unknownSuites: unknown, error: `未知的套件名: ${unknown.map((u) => JSON.stringify(u)).join(', ')}` };
  }

  const targets = explicitSuites.length > 0
    ? (explicitSuites.includes('all') ? ['unit', 'formal'] : explicitSuites)
    : ['unit'];

  if (lcovOut !== null && targets.length > 1) {
    return { ok: false, error: '--lcov-out 仅支持单个测试套件（不可与多套件或 all 混用）' };
  }

  let envConcurrency = null;
  if (!serial && !parallel && explicitConcurrency === null) {
    const rawEnv = env?.CENSUS_CONCURRENCY !== undefined ? String(env.CENSUS_CONCURRENCY).trim() : '';
    if (rawEnv) {
      if (!POSITIVE_INT_RE.test(rawEnv)) {
        return { ok: false, error: `非法 CENSUS_CONCURRENCY 值 "${rawEnv}"，必须为正整数（如 2、4、6、8）` };
      }
      envConcurrency = Number(rawEnv);
    }
  }

  const cpus = Number.isFinite(cpuCount) && cpuCount > 0 ? cpuCount : 2;
  const defaultConcurrency = Math.max(2, Math.min(8, Math.floor(cpus * 0.75)));
  const concurrency = serial
    ? 1
    : parallel
      ? undefined
      : (explicitConcurrency ?? envConcurrency ?? defaultConcurrency);

  return {
    ok: true,
    targets,
    concurrency,
    ...(lcovOut !== null ? { lcovOut } : {}),
  };
}

function main() {
  const parsed = parseCensusArgs(process.argv.slice(2));
  /**
   * 【失败不可静默，也不可用抛栈失败】未登记的套件名或非法参数必须给出可读诊断并退出 1。
   */
  if (!parsed.ok) {
    console.error(`${C.red}${parsed.error}${C.reset}`);
    if (parsed.unknownSuites) {
      console.error(`${C.dim}  已登记: ${Object.keys(SUITES).join(', ')}（或 all 表示全部）${C.reset}`);
    }
    process.exitCode = 1;
    return;
  }

  const { targets, concurrency, lcovOut } = parsed;

  console.log(`${C.cyan}${C.bold}执行量统计层 (Test Census)${C.reset}`);
  console.log(`${C.dim}  目的：证明测试真的执行过，而不是证明命令没报错 · 并发度 ${concurrency ?? 'auto'}${lcovOut ? ` · LCOV=${lcovOut}` : ''}${C.reset}\n`);

  const results = targets.map((name) => runCensus(name, { concurrency, lcovOut }));
  let failed = 0;

  for (const r of results) {
    const s = r.summary ?? {};
    const line = `[${r.suite}] 文件 ${r.files} · 用例 ${s.tests ?? '?'} · 通过 ${s.pass ?? '?'} · 失败 ${s.fail ?? '?'} · 跳过 ${s.skipped ?? '?'} · ${(r.elapsedMs / 1000).toFixed(1)}s`;
    if (r.ok) {
      console.log(`${C.green}✔${C.reset} ${line}`);
    } else {
      failed += 1;
      console.log(`${C.red}✘${C.reset} ${line}`);
      for (const p of r.problems) console.log(`   ${C.red}·${C.reset} ${p}`);
    }
  }

  console.log('');
  if (failed === 0) {
    console.log(`${C.green}${C.bold}✔ 执行量自证通过：套件数量、用例数量与跳过上限均达标${C.reset}`);
    process.exitCode = 0;
    return;
  }
  console.log(`${C.red}${C.bold}✘ 执行量自证失败：${failed} 个套件不满足底线${C.reset}`);
  console.log(`${C.dim}  这不是测试失败，而是"无法证明测试跑过"。禁止用放宽下限的方式消除它。${C.reset}`);
  process.exitCode = 1;
}

if (SKIP_CLI_FLAGS.has(process.argv[1]?.split(/[\\/]/).pop() ?? '')) {
  main();
}
