#!/usr/bin/env node
/**
 * CI workflow 跨平台可移植性探针。
 *
 * 【设计意图 (Why)】
 *   本仓的 CI 跑 `ubuntu-latest + windows-latest` 矩阵，但 workflow 里的 shell
 *   语义差异不会在本地暴露：本地开发在 Windows 上用 PowerShell、在 CI 的 Windows
 *   上却是 pwsh，而 ubuntu 上是 bash。历史上已经出现过三次同类事故，
 *   都表现为「本地门禁全绿、CI 稳定红」，而红的原因与被测代码毫无关系：
 *
 *   P-01 `require.resolve('@hermes-flux/core')` 被写在 `npm run build` 之前。
 *        core 的 main 指向被 .gitignore 忽略的 dist/index.js，于是两个平台
 *        稳定 MODULE_NOT_FOUND——门禁自己造了一处假红。
 *   P-02 workflow 里内联 bash 的 `for p in ...; do ... done`。windows runner
 *        默认 shell 是 pwsh，同一段脚本直接 ParserError。
 *   P-03 多行 `run: |` 里连写多条命令。pwsh 的 step 结果取自**最后一条**原生命令
 *        的退出码，前面某条失败会被后面某条成功掩盖（实测：先 exit 1 再 exit 0，
 *        整步判定为成功）——这是假绿，比假红更危险。
 *
 * 【约束与规则 (Rules)】
 *   1. 只做静态解析与规则判定，不执行 workflow，不联网；
 *   2. 每条规则都必须同时给出「会命中的样本」与「不该命中的样本」，
 *      否则一个见谁都报的实现也能通过（与 gate-self-proof 同口径）；
 *   3. 判定只看结构（缩进块、shell 字段、命令序列），不对注释做模糊匹配，
 *      避免注释里出现 `for ... do` 就误报；
 *   4. 命中任何一条即非零退出，并逐条打印文件与行号。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');

/**
 * bash 专有语法特征。出现即意味着该 step 在 pwsh 下会解析失败。
 * 刻意只收「bash 有、pwsh 没有」的构造，避免把两种 shell 都支持的写法误报。
 */
const BASH_ONLY_PATTERNS = [
  { re: /^\s*for\s+\w+\s+in\s+.*;\s*do\b/m, label: 'bash for ... in ...; do', hint: '改用 Node 脚本承载循环逻辑' },
  { re: /^\s*done\s*$/m, label: 'bash done', hint: '改用 Node 脚本承载循环逻辑' },
  { re: /^\s*(?:if|elif|while)\s+\[\[?[^\]]*\]\]?\s*;\s*then\b/m, label: 'bash if [[ ... ]]; then', hint: '改用 Node 脚本承载条件逻辑' },
  { re: /^\s*fi\s*$/m, label: 'bash fi', hint: '改用 Node 脚本承载条件逻辑' },
  { re: /\btest\s+-[defrsx]\s+/m, label: 'bash test -d/-f 等', hint: '改用 fs.existsSync 等 Node API' },
  { re: /\{\s*echo\s+"[^"]*"\s*;\s*exit\s+1\s*;\s*\}/m, label: 'bash { ...; exit 1; } 分组', hint: '改用 Node 脚本并以 process.exit(1) 退出' },
  { re: /^\s*export\s+[A-Z_][A-Z0-9_]*=/m, label: 'bash export VAR=', hint: '改用 step 级 env: 或 Node 脚本' },
];

const MASKED_CMD_RE = /^(?:npm|npx|node|tsc|git|gh|xvfb-run|docker|curl|xcodebuild|\.\/gradlew)(?:\s|$)/;

/**
 * 列出仓库内全部 `.github/workflows/*.{yml,yaml}` 文件（POSIX 相对路径，已排序）。
 */
export function listWorkflowFiles(repoRoot = REPO_ROOT) {
  const dir = path.join(repoRoot, '.github/workflows');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.(?:yml|yaml)$/i.test(e.name))
    .map((e) => `.github/workflows/${e.name}`)
    .sort();
}

function stripYamlComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function unquoteScalar(val) {
  const t = stripYamlComment(val).trim();
  if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) {
    return t.slice(1, -1).trim();
  }
  return t;
}

/**
 * 解析 workflow 的 steps 结构。
 *
 * 实现方式是「按缩进定块」而非写完整 YAML 解析器：
 *   1. 找到 `steps:` 行，记下它的缩进；
 *   2. 其后所有「缩进更深且以 `- ` 开头」的行都是 step 条目起点，
 *      条目的缩进以第一条为准；
 *   3. 每个条目从其起点行到下一个同级条目之间的所有行都是它的正文；
 *   4. 正文里按「键: 值」抽取 name / run / shell / uses，`run: |` 的后续
 *      更深缩进行全部算作 run 内容。
 *
 * 【防范的历史坑 (Pitfall)】
 *   前一版把条目缩进判定写成 `indentOf(group + 'x') - 1 === stepsIndent`，
 *   在 `steps:` 缩进 4、条目缩进 6 的真实结构下算出 5 !== 4，
 *   于是解析出 0 个 step 并让规则自证失败——自证样本正是为此存在。
 *
 * @param {string} source workflow 文本
 * @returns {Array<{ job: string, name: string, run: string, shell: string|null, uses: string, startLine: number }>}
 */
const indentOf = (line) => line.length - line.trimStart().length;

export function parseSteps(source) {
  const lines = source.split(/\r?\n/);
  const steps = [];

  /** 逐个扫描全部 job 的 steps: 块，防止遗漏后续 job 的步骤 */
  const stepBlocks = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!/^\s*steps:\s*$/.test(line)) continue;
    const stepsIndent = indentOf(line);

    const starts = [];
    let itemIndent = -1;
    let sectionEnd = lines.length;
    for (let j = i + 1; j < lines.length; j += 1) {
      const cur = lines[j];
      if (cur.trim() === '' || cur.trim().startsWith('#')) continue;
      const curIndent = indentOf(cur);
      // 回到 steps: 同级或更外层，块结束
      if (curIndent <= stepsIndent) {
        sectionEnd = j;
        break;
      }
      const isItem = /^\s*-\s+\S/.test(cur) || /^\s*-\s*$/.test(cur);
      if (!isItem) continue;
      if (itemIndent === -1) itemIndent = curIndent;
      if (curIndent === itemIndent) starts.push(j);
    }
    stepBlocks.push({ starts, sectionEnd });
    i = sectionEnd - 1;
  }

  for (const { starts, sectionEnd } of stepBlocks) {
    for (let s = 0; s < starts.length; s += 1) {
      const from = starts[s];
      const to = s + 1 < starts.length ? starts[s + 1] : sectionEnd;
      const block = lines.slice(from, to).map((l) => (l === undefined ? '' : l));

      // job 归属：向上找最近的、缩进为 2 且形如 `name:` 的行
      let job = '';
      for (let k = from - 1; k >= 0; k -= 1) {
        const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(lines[k]);
        if (m) { job = m[1]; break; }
      }

      const step = { job, name: '', run: '', shell: null, uses: '', rawBlock: block.join('\n'), startLine: from + 1 };

      // 第一段（`- key: value`）
      const head = block[0].replace(/^\s*-\s*/, '');
      const bodyLines = [head, ...block.slice(1)];

      for (let k = 0; k < bodyLines.length; k += 1) {
        const line = bodyLines[k];
        if (line.trim() === '' || line.trim().startsWith('#')) continue;
        const m = /^(\s*)([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
        if (!m) continue;
        const key = m[2];
        const val = m[3].trim();

        if (key === 'run') {
          if (val === '|' || val === '>' || val.startsWith('|') || val.startsWith('>')) {
            const keyIndent = indentOf(line);
            const collected = [];
            for (let q = k + 1; q < bodyLines.length; q += 1) {
              const inner = bodyLines[q];
              if (inner.trim() === '') { collected.push(''); continue; }
              if (indentOf(inner) <= keyIndent) break;
              collected.push(inner);
            }
            step.run = collected.join('\n');
          } else {
            step.run = val;
          }
          continue;
        }
        if (key === 'name') { step.name = val; continue; }
        if (key === 'shell') { step.shell = val; continue; }
        if (key === 'uses') { step.uses = val; continue; }
      }

      steps.push(step);
    }
  }

  return steps;
}

/**
 * 规则 1：run 内容里不得出现 bash 专有语法。
 *
 * 仅在 step 未显式指定 bash 时检查——显式 `shell: bash` 的 step 在 windows runner
 * 上也可以用 bash（GitHub 提供），那是合法写法，不构成缺陷。
 */
export function findBashOnlySyntax(step) {
  if (step.shell && /bash/.test(step.shell)) return [];
  const hits = [];
  for (const p of BASH_ONLY_PATTERNS) {
    if (p.re.test(step.run)) hits.push(p);
  }
  return hits;
}

/**
 * 规则 2：多行 run 里连写多条可失败命令时，前一条失败会被后一条成功掩盖。
 *
 * 判定：多行 run 中「可失败的原生命令」≥ 2 条。
 * 显式 `shell: bash` 且含 `set -e` 的 step 放行（bash 下失败即中止）。
 */
export function findMaskedCommands(step) {
  const lines = step.run
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  const invocations = lines.filter(
    (l) => MASKED_CMD_RE.test(l) && !l.endsWith('\\') && !l.endsWith('&'),
  );
  if (invocations.length < 2) return [];
  const usesBashSetE = Boolean(step.shell && /bash/.test(step.shell)) && /^\s*set\s+-[a-z]*e/m.test(step.run);
  if (usesBashSetE) return [];
  return invocations;
}

/**
 * 解析顶层 `jobs:` 块，提取每个 job 的声明行及子属性块。
 */
export function parseJobs(source) {
  const lines = source.split(/\r?\n/);
  const jobsIdx = lines.findIndex((l) => /^jobs:\s*(?:#.*)?$/.test(l));
  if (jobsIdx === -1) return [];

  let jobIndent = -1;
  let jobsEnd = lines.length;
  const starts = [];

  for (let i = jobsIdx + 1; i < lines.length; i += 1) {
    const raw = lines[i];
    const clean = stripYamlComment(raw);
    if (!clean.trim()) continue;
    const ind = indentOf(raw);
    if (ind === 0) {
      jobsEnd = i;
      break;
    }
    if (jobIndent === -1) jobIndent = ind;
    if (ind === jobIndent && /^[A-Za-z0-9_-]+:\s*$/.test(clean.trim())) {
      starts.push({ id: clean.trim().slice(0, -1), idx: i });
    }
  }

  return starts.map((s, pos) => {
    const to = pos + 1 < starts.length ? starts[pos + 1].idx : jobsEnd;
    return {
      id: s.id,
      startLine: s.idx + 1,
      indent: jobIndent,
      lines: lines.slice(s.idx + 1, to),
    };
  });
}

function extractOnSection(source) {
  const lines = source.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const clean = stripYamlComment(lines[i]);
    const m = /^on:\s*(.*)$/.exec(clean);
    if (!m) continue;
    const inline = m[1].trim();
    const block = [];
    for (let j = i + 1; j < lines.length; j += 1) {
      const c = stripYamlComment(lines[j]);
      if (!c.trim()) continue;
      if (indentOf(lines[j]) === 0) break;
      block.push({ lineNum: j + 1, raw: lines[j], clean: c });
    }
    return { found: true, startLine: i + 1, inline, block };
  }
  return { found: false, startLine: 0, inline: '', block: [] };
}

function hasOnTrigger(onSec, triggerName) {
  if (!onSec.found) return false;
  if (onSec.inline) {
    const inlineMatch = new RegExp(`\\b${triggerName}\\b`).test(onSec.inline);
    if (inlineMatch) return true;
  }
  const keyRe = new RegExp(`^${triggerName}:`);
  return onSec.block.some((item) => keyRe.test(item.clean.trim()));
}

/**
 * 规则 4：每个 job 必须声明 `timeout-minutes:`。
 */
export function findJobsMissingTimeout(source) {
  const jobs = parseJobs(source);
  const missing = [];
  for (const job of jobs) {
    let hasTimeout = false;
    for (const rawLine of job.lines) {
      const clean = stripYamlComment(rawLine);
      if (!clean.trim()) continue;
      const ind = indentOf(rawLine);
      if (ind > job.indent && /^\s*timeout-minutes:\s*\S/.test(clean)) {
        // 仅认 job 级字段（早于 steps 内部或缩进等于直接子键）
        hasTimeout = true;
        break;
      }
    }
    if (!hasTimeout) {
      missing.push({ job: job.id, line: job.startLine });
    }
  }
  return missing;
}

/**
 * 规则 5：每个 workflow 必须声明顶层 `permissions:`。
 */
export function hasTopLevelPermissions(source) {
  for (const rawLine of source.split(/\r?\n/)) {
    const clean = stripYamlComment(rawLine);
    if (!clean.trim()) continue;
    if (indentOf(rawLine) === 0 && /^permissions:\s*/.test(clean)) {
      return true;
    }
  }
  return false;
}

/**
 * 规则 6：禁止 `pull_request_target` 搭配 `actions/checkout` 检出 PR head ref（pwn request）。
 */
export function findPwnRequestSteps(source, steps) {
  const onSec = extractOnSection(source);
  if (!hasOnTrigger(onSec, 'pull_request_target')) return [];
  const hits = [];
  const refDangerRe = /^\s*ref:\s*.*(?:github\.event\.pull_request\.head|needs\.[A-Za-z0-9_-]+\.outputs\.sha|github\.head_ref)/;
  for (const step of steps) {
    if (!/^actions\/checkout(?:@|$)/.test(step.uses)) continue;
    const blockLines = (step.rawBlock || '').split(/\r?\n/).map(stripYamlComment);
    if (blockLines.some((l) => refDangerRe.test(l))) {
      hits.push(step);
    }
  }
  return hits;
}

/**
 * 规则 7：含 `push:` 或 `schedule:` 的 workflow 不得无条件硬编码 `cancel-in-progress: true`。
 */
export function findUnsafeConcurrency(source) {
  const onSec = extractOnSection(source);
  if (!hasOnTrigger(onSec, 'push') && !hasOnTrigger(onSec, 'schedule')) return [];
  const lines = source.split(/\r?\n/);
  const hits = [];
  for (let i = 0; i < lines.length; i += 1) {
    const clean = stripYamlComment(lines[i]);
    const m = /^\s*cancel-in-progress:\s*(.+)$/.exec(clean);
    if (!m) continue;
    const val = unquoteScalar(m[1]).toLowerCase();
    if (val === 'true') {
      let job = '(workflow)';
      if (indentOf(lines[i]) > 2) {
        for (let k = i - 1; k >= 0; k -= 1) {
          const jm = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(stripYamlComment(lines[k]));
          if (jm) {
            job = jm[1];
            break;
          }
        }
      }
      hits.push({ line: i + 1, job });
    }
  }
  return hits;
}

/**
 * 规则 8：同时存在 `pull_request:` 时，禁止 `on.push.branches` 包含 `'feat/**'`。
 */
export function findDuplicateFeatPush(source) {
  const onSec = extractOnSection(source);
  if (!hasOnTrigger(onSec, 'pull_request') || !hasOnTrigger(onSec, 'push')) return [];

  const hits = [];
  for (let i = 0; i < onSec.block.length; i += 1) {
    const item = onSec.block[i];
    if (!/^push:\s*$/.test(item.clean.trim())) continue;
    const pushIndent = indentOf(item.raw);
    for (let j = i + 1; j < onSec.block.length; j += 1) {
      const sub = onSec.block[j];
      if (indentOf(sub.raw) <= pushIndent) break;
      const branchesMatch = /^\s*branches:\s*(.*)$/.exec(sub.clean);
      if (!branchesMatch) continue;
      const branchesIndent = indentOf(sub.raw);
      const inlineVal = branchesMatch[1].trim();
      if (inlineVal.startsWith('[') && inlineVal.endsWith(']')) {
        const entries = inlineVal
          .slice(1, -1)
          .split(',')
          .map((s) => unquoteScalar(s));
        if (entries.includes('feat/**')) {
          hits.push({ line: sub.lineNum });
        }
        continue;
      }
      for (let k = j + 1; k < onSec.block.length; k += 1) {
        const listItem = onSec.block[k];
        if (indentOf(listItem.raw) <= branchesIndent) break;
        const lm = /^\s*-\s*(.+)$/.exec(listItem.clean);
        if (lm && unquoteScalar(lm[1]) === 'feat/**') {
          hits.push({ line: listItem.lineNum });
        }
      }
    }
  }
  return hits;
}

/**
 * 规则 9：禁止在 job 级 `env:` 中引用 `runner.*` 上下文（GitHub Actions 会在分配 runner 前解析 job.env 并直接报错）。
 */
export function findRunnerContextInJobEnv(source) {
  const jobs = parseJobs(source);
  const hits = [];
  for (const job of jobs) {
    let inJobEnv = false;
    let envIndent = -1;
    for (let idx = 0; idx < job.lines.length; idx += 1) {
      const rawLine = job.lines[idx];
      const clean = stripYamlComment(rawLine);
      if (!clean.trim()) continue;
      const ind = indentOf(rawLine);
      if (/^\s*steps:\s*$/.test(clean) && ind <= job.indent + 4) {
        break;
      }
      if (!inJobEnv) {
        if (/^\s*env:\s*$/.test(clean) && ind > job.indent) {
          inJobEnv = true;
          envIndent = ind;
        }
        continue;
      }
      if (ind <= envIndent) {
        inJobEnv = false;
        if (/^\s*env:\s*$/.test(clean) && ind > job.indent) {
          inJobEnv = true;
          envIndent = ind;
        }
        continue;
      }
      if (/\$\{\{[^}]*\brunner\.[A-Za-z0-9_]+/.test(clean)) {
        hits.push({ job: job.id, line: job.startLine + idx + 1 });
      }
    }
  }
  return hits;
}

/**
 * 规则 3：构建之前不得 require workspace 包的产物（按 job 内部隔离判定，避免 job 1 的构建掩盖 job 2 缺陷）。
 *
 * 判据：run 中出现 `require.resolve('@hermes-flux/...')`，而该 step 位于所在 job 首个构建 step 之前。
 */
export function findPreBuildArtifactRead(steps) {
  const byJob = new Map();
  for (const s of steps) {
    const key = s.job || '';
    if (!byJob.has(key)) byJob.set(key, []);
    byJob.get(key).push(s);
  }

  const problems = [];
  for (const jobSteps of byJob.values()) {
    const buildIdx = jobSteps.findIndex((s) => /npm\s+run\s+build|scripts\/build\.mjs/.test(s.run));
    jobSteps.forEach((s, i) => {
      if (buildIdx !== -1 && i >= buildIdx) return;
      if (/require\.resolve\(\s*['"]@hermes-flux\//.test(s.run)) {
        problems.push({ step: s, pattern: 'require.resolve(@hermes-flux/*)', line: s.startLine });
      }
    });
  }
  return problems;
}

/**
 * 对一份 workflow 源文本做全部规则判定。
 *
 * @param {string} source
 * @returns {{ failures: Array<{ rule: string, job: string, step: string, line: number, detail: string }>, steps: number }}
 */
export function auditWorkflow(source, opts = {}) {
  const steps = parseSteps(source);
  const failures = [];

  for (const step of steps) {
    const bashHits = findBashOnlySyntax(step);
    if (bashHits.length > 0) {
      failures.push({
        rule: 'ci/no-bash-only-syntax',
        job: step.job,
        step: step.name || '(unnamed)',
        line: step.startLine,
        detail: `bash 专有语法 ${bashHits.map((h) => h.label).join('、')}；${bashHits[0].hint}`,
      });
    }

    const masked = findMaskedCommands(step);
    if (masked.length > 0) {
      failures.push({
        rule: 'ci/no-masked-command',
        job: step.job,
        step: step.name || '(unnamed)',
        line: step.startLine,
        detail: `多行 run 连写 ${masked.length} 条命令（${masked.map((c) => c.split(/\s+/)[0]).join(', ')}）：前一条失败会被后一条成功掩盖，请拆成独立 step 或加 set -e（bash）`,
      });
    }
  }

  for (const p of findPreBuildArtifactRead(steps)) {
    failures.push({
      rule: 'ci/no-prebuild-artifact-read',
      job: p.step.job,
      step: p.step.name || '(unnamed)',
      line: p.line,
      detail: `${p.pattern} 在构建之前执行：dist/ 被 .gitignore 忽略，此判定必然失败且与被测代码无关`,
    });
  }

  for (const m of findJobsMissingTimeout(source)) {
    failures.push({
      rule: 'ci/require-timeout-minutes',
      job: m.job,
      step: '(job)',
      line: m.line,
      detail: `job "${m.job}" 未声明 timeout-minutes:，挂死任务可能耗尽 CI 分钟配额`,
    });
  }

  if (!hasTopLevelPermissions(source)) {
    failures.push({
      rule: 'ci/require-permissions',
      job: '(workflow)',
      step: '(top-level)',
      line: 1,
      detail: 'workflow 未声明顶层 permissions:（遵循最小权限原则，例如 permissions: { contents: read } 或 permissions: {}）',
    });
  }

  for (const s of findPwnRequestSteps(source, steps)) {
    failures.push({
      rule: 'ci/no-pwn-request',
      job: s.job,
      step: s.name || '(unnamed)',
      line: s.startLine,
      detail: '禁止 pull_request_target 与 actions/checkout 检出 PR head ref（github.event.pull_request.head / needs.*.outputs.sha）组合，防止不受信任代码窃取 secrets',
    });
  }

  for (const u of findUnsafeConcurrency(source)) {
    failures.push({
      rule: 'ci/safe-concurrency',
      job: u.job,
      step: '(concurrency)',
      line: u.line,
      detail: '含 push/schedule 触发的 workflow 禁止无条件硬编码 cancel-in-progress: true，请改用表达式（如 ${{ github.event_name == \'pull_request\' }}）或 false',
    });
  }

  for (const d of findDuplicateFeatPush(source)) {
    failures.push({
      rule: 'ci/no-duplicate-feat-push',
      job: '(workflow)',
      step: '(on.push.branches)',
      line: d.line,
      detail: '同时存在 pull_request 触发器时禁止在 on.push.branches 中包含 feat/**，避免功能分支重复触发双倍 CI',
    });
  }

  if (opts.filename && typeof opts.docsContent === 'string') {
    const basename = path.posix.basename(opts.filename.replace(/\\/g, '/'));
    if (!opts.docsContent.includes(basename)) {
      failures.push({
        rule: 'ci/docs-inventory-sync',
        job: '(workflow)',
        step: basename,
        line: 1,
        detail: `workflow 文件 "${basename}" 未登记在 docs/ci-architecture.md 清单中，请同步更新 CI 架构单一真值源文档`,
      });
    }
  }

  for (const r of findRunnerContextInJobEnv(source)) {
    failures.push({
      rule: 'ci/no-runner-context-in-job-env',
      job: r.job,
      step: '(job.env)',
      line: r.line,
      detail: '禁止在 job 级 env: 中引用 ${{ runner.* }}（GitHub Actions 解析期无 runner 上下文），请下沉到具体 step 的 env:',
    });
  }

  return { failures, steps: steps.length };
}

/** 规则自证样本：每条规则都必须能命中「坏样本」且放行「好样本」 */
export const SELF_PROOF_SAMPLES = {
  bashOnly: {
    expectedRule: 'ci/no-bash-only-syntax',
    bad: 'permissions:\n  contents: read\njobs:\n  g:\n    timeout-minutes: 10\n    steps:\n      - name: x\n        run: |\n          for p in a b; do\n            test -d "x/$p" || exit 1\n          done\n',
    good: 'permissions:\n  contents: read\njobs:\n  g:\n    timeout-minutes: 10\n    steps:\n      - name: x\n        run: node scripts/gates/verify-workspace-links.mjs\n',
  },
  masked: {
    expectedRule: 'ci/no-masked-command',
    bad: 'permissions:\n  contents: read\njobs:\n  g:\n    timeout-minutes: 10\n    steps:\n      - name: x\n        run: |\n          docker pull foo\n          curl -fsS http://127.0.0.1:8080/health\n',
    good: 'permissions:\n  contents: read\njobs:\n  g:\n    timeout-minutes: 10\n    steps:\n      - name: x\n        run: npm run a\n      - name: y\n        run: npm run b\n',
  },
  prebuild: {
    expectedRule: 'ci/no-prebuild-artifact-read',
    bad: 'permissions:\n  contents: read\njobs:\n  g:\n    timeout-minutes: 10\n    steps:\n      - name: link\n        run: node -e "require.resolve(\'@hermes-flux/core\')"\n      - name: build\n        run: npm run build\n',
    good: 'permissions:\n  contents: read\njobs:\n  g:\n    timeout-minutes: 10\n    steps:\n      - name: build\n        run: npm run build\n      - name: smoke\n        run: node -e "require.resolve(\'@hermes-flux/core\')"\n',
  },
  multiJob: {
    expectedRule: 'ci/no-bash-only-syntax',
    bad: 'permissions:\n  contents: read\njobs:\n  g1:\n    timeout-minutes: 10\n    steps:\n      - name: ok\n        run: npm run gates\n  g2:\n    timeout-minutes: 10\n    steps:\n      - name: bad-second\n        run: |\n          for p in a b; do\n            echo $p\n          done\n',
    good: 'permissions:\n  contents: read\njobs:\n  g1:\n    timeout-minutes: 10\n    steps:\n      - name: ok1\n        run: npm run gates\n  g2:\n    timeout-minutes: 10\n    steps:\n      - name: ok2\n        run: node scripts/gates/mutation-stryker-changed.mjs --ci\n',
  },
  timeoutMinutes: {
    expectedRule: 'ci/require-timeout-minutes',
    bad: 'permissions:\n  contents: read\njobs:\n  g:\n    runs-on: ubuntu-latest\n    steps:\n      - name: ok\n        run: npm run gates\n',
    good: 'permissions:\n  contents: read\njobs:\n  g:\n    runs-on: ubuntu-latest\n    timeout-minutes: 15\n    steps:\n      - name: ok\n        run: npm run gates\n',
  },
  permissions: {
    expectedRule: 'ci/require-permissions',
    bad: 'jobs:\n  g:\n    runs-on: ubuntu-latest\n    timeout-minutes: 15\n    steps:\n      - name: ok\n        run: npm run gates\n',
    good: 'permissions: {}\njobs:\n  g:\n    runs-on: ubuntu-latest\n    timeout-minutes: 15\n    steps:\n      - name: ok\n        run: npm run gates\n',
  },
  noPwnRequest: {
    expectedRule: 'ci/no-pwn-request',
    bad: 'on:\n  pull_request_target:\n    types: [opened]\npermissions:\n  contents: read\njobs:\n  g:\n    timeout-minutes: 10\n    steps:\n      - uses: actions/checkout@v4\n        with:\n          ref: ${{ github.event.pull_request.head.sha }}\n',
    good: 'on:\n  pull_request_target:\n    types: [opened]\npermissions:\n  pull-requests: write\njobs:\n  g:\n    timeout-minutes: 5\n    steps:\n      - uses: actions/github-script@v7\n        with:\n          script: core.info("ok")\n',
  },
  safeConcurrency: {
    expectedRule: 'ci/safe-concurrency',
    bad: 'on:\n  push:\n    branches: [main]\n  pull_request:\n    branches: [main]\npermissions:\n  contents: read\nconcurrency:\n  group: g-${{ github.ref }}\n  cancel-in-progress: true\njobs:\n  g:\n    timeout-minutes: 10\n    steps:\n      - run: npm run gates\n',
    good: 'on:\n  push:\n    branches: [main]\n  pull_request:\n    branches: [main]\npermissions:\n  contents: read\nconcurrency:\n  group: g-${{ github.ref }}\n  cancel-in-progress: ${{ github.event_name == \'pull_request\' }}\njobs:\n  g:\n    timeout-minutes: 10\n    steps:\n      - run: npm run gates\n',
  },
  noDuplicateFeatPush: {
    expectedRule: 'ci/no-duplicate-feat-push',
    bad: "on:\n  push:\n    branches: [main, 'feat/**']\n  pull_request:\n    branches: [main]\npermissions:\n  contents: read\njobs:\n  g:\n    timeout-minutes: 10\n    steps:\n      - run: npm run gates\n",
    good: "on:\n  push:\n    branches: [main, 'dev/**']\n  pull_request:\n    branches: [main]\npermissions:\n  contents: read\njobs:\n  g:\n    timeout-minutes: 10\n    steps:\n      - run: npm run gates\n",
  },
  docsInventorySync: {
    expectedRule: 'ci/docs-inventory-sync',
    bad: 'permissions:\n  contents: read\njobs:\n  g:\n    timeout-minutes: 10\n    steps:\n      - run: npm run gates\n',
    good: 'permissions:\n  contents: read\njobs:\n  g:\n    timeout-minutes: 10\n    steps:\n      - run: npm run gates\n',
    badOpts: { filename: '.github/workflows/unlisted-workflow.yml', docsContent: '# CI Architecture\n- ci-gates-and-unit.yml\n' },
    goodOpts: { filename: '.github/workflows/ci-gates-and-unit.yml', docsContent: '# CI Architecture\n- ci-gates-and-unit.yml\n' },
  },
  noRunnerContextInJobEnv: {
    expectedRule: 'ci/no-runner-context-in-job-env',
    bad: 'permissions:\n  contents: read\njobs:\n  g:\n    timeout-minutes: 10\n    env:\n      ELECTRON_CACHE: ${{ runner.temp }}/electron-cache\n    steps:\n      - run: node install.js\n',
    good: 'permissions:\n  contents: read\njobs:\n  g:\n    timeout-minutes: 10\n    steps:\n      - env:\n          ELECTRON_CACHE: ${{ runner.temp }}/electron-cache\n        run: node install.js\n',
  },
};

function main() {
  const workflowFiles = listWorkflowFiles(REPO_ROOT);
  if (workflowFiles.length === 0) {
    console.error('✖ 未找到任何 .github/workflows/*.{yml,yaml} 文件');
    process.exit(1);
  }

  const docsArchPath = path.join(REPO_ROOT, 'docs/ci-architecture.md');
  const docsContent = fs.existsSync(docsArchPath) ? fs.readFileSync(docsArchPath, 'utf8') : undefined;

  // 规则自证：坏样本必须命中对应规则、好样本必须放行，否则规则本身不可信
  const selfProof = [];
  const check = (label, sample, expectHit, opts, expectedRule) => {
    const { failures: f } = auditWorkflow(sample, opts);
    const hit = expectHit
      ? (expectedRule ? f.some((item) => item.rule === expectedRule) : f.length > 0)
      : f.length > 0;
    selfProof.push({ label, ok: hit === expectHit, detail: `命中=${hit} 期望=${expectHit}` });
  };
  for (const [key, pair] of Object.entries(SELF_PROOF_SAMPLES)) {
    check(`${key}.bad`, pair.bad, true, pair.badOpts ?? pair.opts, pair.expectedRule);
    check(`${key}.good`, pair.good, false, pair.goodOpts ?? pair.opts, null);
  }

  const badProof = selfProof.filter((p) => !p.ok);
  if (badProof.length > 0) {
    console.error('✖ 规则自证失败——探针自身不可信：');
    for (const p of badProof) console.error(`  - ${p.label}: ${p.detail}`);
    process.exit(1);
  }

  let totalSteps = 0;
  const allFailures = [];
  for (const relPath of workflowFiles) {
    const source = fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
    const { failures, steps } = auditWorkflow(source, { filename: relPath, docsContent });
    totalSteps += steps;
    for (const f of failures) {
      allFailures.push({ ...f, file: relPath });
    }
  }

  if (allFailures.length > 0) {
    console.error(`✖ CI workflow 可移植性检查失败：${allFailures.length} 处（已检查 ${workflowFiles.length} 份 workflow，共 ${totalSteps} 个 step）\n`);
    for (const f of allFailures) {
      console.error(`  [${f.rule}] ${f.file}:${f.line}`);
      console.error(`    job=${f.job} step="${f.step}"`);
      console.error(`    ${f.detail}\n`);
    }
    process.exit(1);
  }

  console.log(`✓ CI workflow 可移植性检查通过（${workflowFiles.length} 份 workflow，${totalSteps} 个 step，规则自证 ${selfProof.length}/${selfProof.length}）`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
