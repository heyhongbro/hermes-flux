#!/usr/bin/env node
/**
 * 网关接口文档生成器（Gateway API Docs Generator）
 *
 * 设计意图 (Why):
 *   接口文档如果是手写的，就必然与契约漂移——这正是本次踩坑的根因之一。
 *   因此文档必须由「契约快照 + 探针结果 + 源码调用点」三者自动生成，
 *   人只读生成物，不维护生成物。
 *
 * 结构约定：
 *   docs/gateway/README.md   —— 索引（模块一览 + 全局规则）
 *   docs/gateway/<module>.md —— 一个模块一个小文档
 *
 * 防范的历史坑 (Pitfall):
 *   把 257 个方法塞进一个巨型文档，没人会读，最终被忽略。
 *   因此按模块拆分，索引只做导航。
 *
 * 用法：
 *   node scripts/contract/doc.mjs          # 生成文档
 *   node scripts/contract/doc.mjs --check  # 只校验文档是否与数据一致（CI 用）
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');

const TABLE_PATH = path.join(REPO_ROOT, 'packages/core/src/rpc/contracts/contractTable.generated.ts');
const FIXTURE_INDEX = path.join(REPO_ROOT, 'packages/core/__tests__/fixtures/gateway/index.json');
const EVENT_REDUCER = path.join(REPO_ROOT, 'packages/core/src/session/eventReducer.ts');
const OUT_DIR = path.join(REPO_ROOT, 'docs/gateway');

const CHECK_ONLY = process.argv.includes('--check');
const SCAN_DIRS = ['packages/core/src', 'packages/ui/src', 'packages/desktop/src'];
const SKIP_DIRS = new Set(['node_modules', 'dist', '__tests__', 'contracts']);

/**
 * 纯码点比较。
 *
 * 【设计意图 (Why)】`localeCompare` 依赖运行环境的 ICU/locale：
 * CI runner（C / en_US）与本地中文 Windows 对大小写混排的排序结果不同，
 * 生成物字节随之漂移，`--check` 只在其中一个平台红。文档生成必须与 locale 无关。
 *
 * 【约束与规则 (Rules)】本文件所有排序一律走此函数，禁止再用 `localeCompare` 或裸 `sort()`。
 */
function codePointCompare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/* ---------------- 数据采集 ---------------- */

function parseContractTable() {
  const text = fs.readFileSync(TABLE_PATH, 'utf8');
  const methods = {};
  const mRe =
    /'([\w.]+)':\s*\{\s*paramsType:\s*'([^']+)',\s*resultType:\s*'([^']+)',\s*params:\s*(\[[^\]]*\]),\s*result:\s*(\[[^\]]*\])\s*\}/g;
  let m;
  while ((m = mRe.exec(text)) !== null) {
    methods[m[1]] = {
      paramsType: m[2],
      resultType: m[3],
      params: JSON.parse(m[4]),
      result: JSON.parse(m[5]),
    };
  }

  const events = {};
  const eRe = /'([\w.]+)':\s*\{\s*payloadType:\s*'([^']+)',\s*payload:\s*(\[[^\]]*\])\s*\}/g;
  let e;
  while ((e = eRe.exec(text)) !== null) {
    events[e[1]] = { payloadType: e[2], payload: JSON.parse(e[3]) };
  }

  const src = /sha256:\s*'([0-9a-f]{64})'/.exec(text);
  const syncedAt = /syncedAt:\s*'([^']+)'/.exec(text);
  return { methods, events, sha: src ? src[1] : '', syncedAt: syncedAt ? syncedAt[1] : '' };
}

function collectCallSites() {
  const sites = new Map();

  /**
   * 【防范的历史坑 (Pitfall)】目录条目必须显式排序。
   *
   * `fs.readdirSync` 的返回顺序由文件系统决定，**不是**字典序：
   * Linux 按目录项哈希序、NTFS 按插入序、不同 checkout 可能不同。
   * 调用点数组的顺序直接写进 `docs/gateway/*.md`，于是同一份源码
   * 在 ubuntu 与 windows 上生成的文档字节不同，`contract:doc:check` 只在 ubuntu 红。
   *
   * 实测：`session.interrupt` 的调用点顺序在两个平台上相反
   * （`interactiveService.ts` 与 `SessionLifecycleService.ts`，大小写混排时
   * NTFS 让大写 S 排前，ext4 哈希序让 i 排前）。
   *
   * 约束：排序依据必须是纯码点比较（`<` 而非 `localeCompare`），
   * 后者受运行环境 locale 影响，会引入同一类不可复现的跨环境漂移。
   */
  const entries = (dir) => fs.readdirSync(dir, { withFileTypes: true })
    .slice()
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const walk = (dir) => {
    const abs = path.join(REPO_ROOT, dir);
    if (!fs.existsSync(abs)) return;
    for (const entry of entries(abs)) {
      const p = path.join(abs, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(path.relative(REPO_ROOT, p).split(path.sep).join('/'));
        continue;
      }
      if (!/\.(ts|tsx)$/.test(entry.name)) continue;
      const source = fs.readFileSync(p, 'utf8');
      const re = /(?:\.request|\.call)\s*(?:<[^()]*>)?\s*\(\s*(['"])([\w.]+)\1/g;
      let m;
      while ((m = re.exec(source)) !== null) {
        const line = source.slice(0, m.index).split('\n').length;
        const rel = path.relative(REPO_ROOT, p).split(path.sep).join('/');
        if (!sites.has(m[2])) sites.set(m[2], []);
        sites.get(m[2]).push(`${rel}:${line}`);
      }
    }
  };
  for (const dir of SCAN_DIRS) walk(dir);

  // 最终再按码点排一次：即使上层目录顺序变化，输出也稳定
  for (const list of sites.values()) {
    list.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }
  return sites;
}

function loadProbeIndex() {
  if (!fs.existsSync(FIXTURE_INDEX)) return null;
  try {
    return JSON.parse(fs.readFileSync(FIXTURE_INDEX, 'utf8'));
  } catch {
    return null;
  }
}

/** 解析 eventReducer 里实际消费的事件名 */
function collectConsumedEvents() {
  const text = fs.readFileSync(EVENT_REDUCER, 'utf8');
  const names = new Set();
  for (const m of text.matchAll(/case '([\w.]+)':/g)) names.add(m[1]);
  for (const m of text.matchAll(/type === '([\w.]+)'/g)) names.add(m[1]);
  return names;
}

/* ---------------- 渲染 ---------------- */

const MODULE_TITLES = {
  system: 'System & Capabilities',
  profiles: 'Bot Profiles & Assets',
  sessions: 'Session Lifecycle',
  groups: 'Multi-Agent Group Rooms',
  projects: 'Projects & Workspaces',
  rollback: 'Workspace Rollback',
  subagent: 'Subagent Delegation',
  prompt: 'Prompt Submission & Side Channels',
  extensions: 'Extensions (MCP / Skills / Provider Credentials)',
  learning: 'Memory & Learning Graph',
  events: 'Downstream Events',
};

const MODULE_ORDER = ['system', 'profiles', 'sessions', 'groups', 'projects', 'rollback', 'subagent', 'prompt', 'extensions', 'learning', 'events'];

function moduleOf(method, probeModules) {
  if (probeModules.has(method)) return probeModules.get(method);
  const prefix = method.split('.')[0];
  return ['system', 'profiles', 'sessions', 'groups', 'projects', 'rollback', 'subagent', 'prompt', 'extensions', 'learning'].includes(prefix)
    ? prefix
    : 'system';
}

function code(value) {
  return value ? `\`${value}\`` : '—';
}

function fields(list) {
  return list && list.length > 0 ? list.map((f) => `\`${f}\``).join(' ') : '—';
}

function renderModule(mod, methods, ctx) {
  const lines = [];
  lines.push(`# ${MODULE_TITLES[mod] || mod}`);
  lines.push('');
  lines.push(`> Auto-generated by \`npm run contract:doc\` from the gateway contract, probe results, and source call sites. Do not edit manually.`);
  lines.push(`> Contract snapshot: ${ctx.sha.slice(0, 12)}… · Synced at ${ctx.syncedAt}`);
  lines.push('');

  if (mod === 'events') {
    lines.push('The gateway pushes JSON-RPC `event` notification frames whose payload shapes are defined by `BackendGatewayEventMap`.');
    lines.push('');
    lines.push('| Event | Payload Type | Fields | Consumed in Client |');
    lines.push('| --- | --- | --- | --- |');
    for (const [name, spec] of Object.entries(ctx.events).sort((a, b) => codePointCompare(a[0], b[0]))) {
      const consumed = ctx.consumedEvents.has(name) ? '✅' : '';
      lines.push(`| \`${name}\` | ${code(spec.payloadType)} | ${fields(spec.payload)} | ${consumed} |`);
    }
    lines.push('');
    lines.push('## Rules');
    lines.push('');
    lines.push('- Payload fields must fall within the contract allowlist above before consumption;');
    lines.push('- Fields outside the allowlist cause `eventReducer` to log an `event payload has fields outside the gateway contract` warning without halting the stream;');
    lines.push('- Unregistered event names are logged at debug level, indicating either a newly added gateway event or one not handled by this client.');
    lines.push('');
    return `${lines.join('\n')}\n`;
  }

  const entries = Object.entries(methods).sort((a, b) => codePointCompare(a[0], b[0]));
  if (entries.length === 0) {
    lines.push('No active call sites in this module.');
    lines.push('');
    return `${lines.join('\n')}\n`;
  }

  lines.push('| Method | Params (Contract) | Result (Contract) | Call Sites | Live Probe |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const [name, spec] of entries) {
    const sites = ctx.sites.get(name) || [];
    const siteText = sites.length > 0 ? sites.map((s) => `\`${s}\``).join('<br>') : '—';
    const probe = ctx.probe.get(name);
    let probeText = 'Uncovered';
    if (probe?.covered) probeText = `✅ ${probe.gatewayVersion}`;
    else if (probe?.skipped) probeText = `Skipped: ${probe.reason}`;
    lines.push(`| \`${name}\` | ${fields(spec.params)} | ${fields(spec.result)} | ${siteText} | ${probeText} |`);
  }
  lines.push('');

  // Per-method detail block: parameter/result types, probe notes, and call sites
  lines.push('## Details');
  lines.push('');
  for (const [name, spec] of entries) {
    lines.push(`### \`${name}\``);
    lines.push('');
    lines.push(`- Params type: ${code(spec.paramsType)}`);
    lines.push(`- Result type: ${code(spec.resultType)}`);
    const probe = ctx.probe.get(name);
    if (probe?.covered) {
      lines.push(`- Live probe: Passed (Gateway ${probe.gatewayVersion}, recorded at ${probe.recordedAt})`);
      if (probe.expectedGuard) {
        lines.push(`- Expected guard branch exercised: error code \`${probe.expectedGuard}\` (expected behavior, not a failure)`);
      }
      if (probe.note) lines.push(`- Note: ${probe.note}`);
    } else if (probe?.skipped) {
      lines.push(`- Live probe: Skipped — ${probe.reason}`);
    } else {
      lines.push('- Live probe: **Uncovered** (add a probe case)');
    }
    const sites = ctx.sites.get(name) || [];
    if (sites.length > 0) {
      lines.push(`- Call sites:`);
      for (const s of sites) lines.push(`  - \`${s}\``);
    }
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

function renderIndex(ctx) {
  const lines = [];
  lines.push('# Gateway RPC Contract Index');
  lines.push('');
  lines.push('> Auto-generated by `npm run contract:doc`. This index provides navigation only; see module pages for method details.');
  lines.push('');
  lines.push('## Data Sources');
  lines.push('');
  lines.push('| Item | Value |');
  lines.push('| --- | --- |');
  lines.push(`| Contract source | \`apps/shared/src/gateway-contract.generated.ts\` (generated from gateway Pydantic models) |`);
  lines.push(`| Contract fingerprint | \`${ctx.sha.slice(0, 16)}…\` |`);
  lines.push(`| Synced at | ${ctx.syncedAt} |`);
  lines.push(`| Total contract methods | ${Object.keys(ctx.methods).length} (${ctx.usedCount} used in this repo; only used methods are documented) |`);
  lines.push(`| Total contract events | ${Object.keys(ctx.events).length} |`);
  lines.push(`| Probed gateway version | ${ctx.gatewayVersion || 'Not recorded'} |`);
  lines.push(`| Probe recorded at | ${ctx.recordedAt || 'Not recorded'} |`);
  lines.push('');

  lines.push('## Modules');
  lines.push('');
  lines.push('| Module | Methods | Probed | Document |');
  lines.push('| --- | --- | --- | --- |');
  for (const mod of MODULE_ORDER) {
    if (mod === 'events') {
      lines.push(`| ${MODULE_TITLES[mod]} | ${Object.keys(ctx.events).length} events | — | [events.md](./events.md) |`);
      continue;
    }
    const list = Object.entries(ctx.usedMethods).filter(([name]) => moduleOf(name, ctx.probeModules) === mod);
    if (list.length === 0) continue;
    const covered = list.filter(([name]) => ctx.probe.get(name)?.covered).length;
    lines.push(`| ${MODULE_TITLES[mod]} | ${list.length} | ${covered} | [${mod}.md](./${mod}.md) |`);
  }
  lines.push('');

  lines.push('## Usage Rules');
  lines.push('');
  lines.push('1. Before **adding or modifying any RPC call**, verify the method name and parameter fields in the corresponding module doc;');
  lines.push('2. Method names must exist in the contract and parameter keys must fall inside the allowlist, otherwise `npm run contract:verify` fails;');
  lines.push('3. New call sites must include probe evidence so `npm run contract:coverage` confirms every method is backed by real response fixtures or an explicit skip reason;');
  lines.push('4. After upgrading the gateway, run `npm run contract:sync` followed by `npm run probe:gateway`;');
  lines.push('5. Every file in this directory is generated; CI checks that re-running `contract:doc` produces zero diff.');
  lines.push('');

  lines.push('## Related Commands');
  lines.push('');
  lines.push('| Command | Purpose |');
  lines.push('| --- | --- |');
  lines.push('| `npm run contract:sync` | Sync contract snapshot and field allowlist from the gateway repo |');
  lines.push('| `npm run contract:verify` | Statically verify all RPC call sites against the contract |');
  lines.push('| `npm run probe:gateway` | Record live fixtures against a running gateway |');
  lines.push('| `npm run contract:coverage` | Verify every call site has live fixture evidence or a skip reason |');
  lines.push('| `npm run contract:doc` | Regenerate all Markdown files in this directory |');
  lines.push('');
  return `${lines.join('\n')}\n`;
}

/* ---------------- 主流程 ---------------- */

function buildContext() {
  const { methods, events, sha, syncedAt } = parseContractTable();

  // 网关有一批轻量方法（如 ping）不进入生成契约，但确实存在。
  // 它们必须同样被文档化，否则"文档里没有 = 不能用"的误判会逼人去猜。
  const extraPath = path.join(REPO_ROOT, 'packages/core/src/rpc/contracts/extraMethods.ts');
  if (fs.existsSync(extraPath)) {
    const text = fs.readFileSync(extraPath, 'utf8');
    const re = /^ {2}([A-Za-z_$][\w$]*):\s*\{\s*params:\s*\[([^\]]*)\]/gm;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (methods[m[1]]) continue;
      const params = m[2]
        .split(',')
        .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
        .filter(Boolean);
      methods[m[1]] = {
        paramsType: '(extra gateway method)',
        resultType: '(not in generated contract)',
        params,
        result: [],
        extra: true,
      };
    }
  }

  const sites = collectCallSites();
  const index = loadProbeIndex();
  const consumedEvents = collectConsumedEvents();

  const probe = new Map();
  const probeModules = new Map();
  if (index) {
    for (const c of index.cases || []) {
      // 负向探针共用方法名，不能覆盖该方法的模块归属
      if (c.module === 'negative') continue;
      if (c.ok) {
        probe.set(c.method, {
          covered: true,
          // 逐条优先取 case 自带的录制版本：混合基线里不同模块可能录制自不同网关
          gatewayVersion: c.gatewayVersion || index.gatewayVersion,
          recordedAt: c.recordedAt || index.recordedAt,
          expectedGuard: c.expectedGuard,
          note: c.note,
        });
        probeModules.set(c.method, c.module);
      } else if (c.skipped) {
        probe.set(c.method, { covered: false, skipped: true, reason: c.reason });
        probeModules.set(c.method, c.module);
      }
    }
  }

  return {
    methods,
    events,
    sha,
    syncedAt,
    sites,
    probe,
    probeModules,
    consumedEvents,
    gatewayVersion: index?.gatewayVersion,
    recordedAt: index?.recordedAt,
  };
}

function main() {
  const ctx = buildContext();
  // 只文档化"本仓库实际调用的方法"，契约里其余 200+ 个方法不在本文档范围内
  const usedMethods = Object.fromEntries(
    Object.entries(ctx.methods).filter(([name]) => ctx.sites.has(name))
  );
  const usedCount = Object.keys(usedMethods).length;
  if (process.argv.includes('--debug')) {
    console.log('[contract:doc] usedMethods:', Object.keys(usedMethods).join(', '));
    for (const [name] of Object.entries(usedMethods)) {
      console.log(`  ${name} -> ${moduleOf(name, ctx.probeModules)}`);
    }
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });

  const outputs = new Map();
  outputs.set(path.join(OUT_DIR, 'README.md'), renderIndex({ ...ctx, usedMethods, usedCount }));

  for (const mod of MODULE_ORDER) {
    if (mod === 'events') {
      outputs.set(path.join(OUT_DIR, 'events.md'), renderModule('events', {}, ctx));
      continue;
    }
    const subset = Object.fromEntries(
      Object.entries(usedMethods).filter(([name]) => moduleOf(name, ctx.probeModules) === mod)
    );
    if (Object.keys(subset).length === 0) continue;
    outputs.set(path.join(OUT_DIR, `${mod}.md`), renderModule(mod, subset, ctx));
  }

  if (CHECK_ONLY) {
    const stale = [];
    const normalize = (t) => (t ? t.replace(/\r\n/g, '\n') : t);
    for (const [file, content] of outputs) {
      const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
      if (normalize(current) !== normalize(content)) stale.push(path.relative(REPO_ROOT, file));
    }
    if (stale.length > 0) {
      console.error('[contract:doc] 文档与数据不一致，请重新运行 npm run contract:doc：');
      for (const f of stale) console.error(`  ✗ ${f}`);
      process.exit(1);
    }
    console.log(`[contract:doc] 通过：${outputs.size} 个文档与契约/探针数据一致`);
    return;
  }

  for (const [file, content] of outputs) {
    // 【行尾跟随原文件 (Why)】Windows 检出为 CRLF；若生成端恒写 LF，内容未变的文档也会被
    //   git status 标成已修改（纯行尾噪声），评审时无法区分真实契约变化与换行抖动。
    const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    const eol = existing && existing.includes('\r\n') ? '\r\n' : '\n';
    fs.writeFileSync(file, eol === '\n' ? content : content.replace(/\n/g, '\r\n'), 'utf8');
  }
  console.log(`[contract:doc] 已生成 ${outputs.size} 个文档到 docs/gateway/`);
  console.log(`[contract:doc] 索引：docs/gateway/README.md`);
}

main();
