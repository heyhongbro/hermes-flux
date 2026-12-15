#!/usr/bin/env node
/**
 * Hermes Flux Blink CDP 全量测试运行器
 *
 * 【设计意图】
 *   1. 自动扫描 packages/desktop/__tests__/cdp/*.test.mjs 与 packages/mobile/__tests__/cdp-mobile-bridge.test.mjs，
 *      彻底杜绝手工清单遗漏新加测试文件；
 *   2. 按单文件串行隔离执行（避免多 Chromium 实例争抢 CPU/内存导致超时或端口冲突）；
 *   3. 强制解析 TAP 输出检查 skipped 计数与 `# SKIP` 指令：当 CI=true 时出现任何 skip 立即判失败，
 *      阻断“找不到浏览器 / 缺产物”制造的假绿。
 *
 * 用法：
 *   node scripts/gates/run-cdp-suite.mjs                    # 运行全部 CDP 测试
 *   node scripts/gates/run-cdp-suite.mjs settings-center    # 按关键字过滤单跑
 *   node scripts/gates/run-cdp-suite.mjs --list             # 仅列出发现的测试文件
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DESKTOP_CDP_DIR = path.join(REPO_ROOT, 'packages/desktop/__tests__/cdp');
const MOBILE_CDP_TEST = path.join(REPO_ROOT, 'packages/mobile/__tests__/cdp-mobile-bridge.test.mjs');
const FILE_TIMEOUT_MS = 120_000;

export function discoverCdpTestFiles() {
  if (!fs.existsSync(DESKTOP_CDP_DIR)) {
    throw new Error(`桌面 CDP 测试目录不存在: ${DESKTOP_CDP_DIR}`);
  }
  const desktopFiles = fs
    .readdirSync(DESKTOP_CDP_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.test.mjs'))
    .map((entry) => path.join(DESKTOP_CDP_DIR, entry.name))
    .sort((a, b) => a.localeCompare(b));

  if (!fs.existsSync(MOBILE_CDP_TEST)) {
    throw new Error(`移动端 CDP 测试文件不存在: ${MOBILE_CDP_TEST}`);
  }

  return [...desktopFiles, MOBILE_CDP_TEST];
}

export function parseTapSummary(output) {
  const lines = String(output || '').split(/\r?\n/);
  let tests = 0;
  let pass = 0;
  let fail = 0;
  let skipped = 0;
  let skipDirectives = 0;

  for (const line of lines) {
    let m;
    if ((m = /^#\s+tests\s+(\d+)/.exec(line))) tests = Number(m[1]);
    else if ((m = /^#\s+pass\s+(\d+)/.exec(line))) pass = Number(m[1]);
    else if ((m = /^#\s+fail\s+(\d+)/.exec(line))) fail = Number(m[1]);
    else if ((m = /^#\s+skipped\s+(\d+)/.exec(line))) skipped = Number(m[1]);
    else if (/^(?:ok|not ok)\s+\d+.*#\s*SKIP\b/i.test(line)) skipDirectives += 1;
  }

  const effectiveSkipped = Math.max(skipped, skipDirectives);
  return { tests, pass, fail, skipped: effectiveSkipped };
}

function runTestFile(file) {
  return new Promise((resolve) => {
    const rel = path.relative(REPO_ROOT, file).split(path.sep).join('/');
    const startedAt = Date.now();
    const child = spawn(process.execPath, ['--test', '--test-reporter=tap', file], {
      cwd: REPO_ROOT,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      // gate-degrade: child process may already have exited before SIGKILL
      } catch {
        // already exited
      }
    }, FILE_TIMEOUT_MS);

    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });

    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({
        rel,
        code: 1,
        durationMs: Date.now() - startedAt,
        stdout,
        stderr: `${stderr}\n${err.message}`,
        timedOut: false,
      });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        rel,
        code: code ?? 1,
        durationMs: Date.now() - startedAt,
        stdout,
        stderr,
        timedOut,
      });
    });
  });
}

async function main() {
  const args = process.argv.slice(2);
  const listOnly = args.includes('--list');
  const strictNoSkip = args.includes('--no-skip') || process.env.CI === 'true';
  const filters = args
    .filter((arg) => arg !== '--list' && arg !== '--no-skip')
    .map((arg) => arg.replace(/^--filter=/, '').toLowerCase())
    .filter(Boolean);

  const allFiles = discoverCdpTestFiles();
  const targetFiles = filters.length === 0
    ? allFiles
    : allFiles.filter((file) => {
        const norm = path.relative(REPO_ROOT, file).split(path.sep).join('/').toLowerCase();
        return filters.some((f) => norm.includes(f));
      });

  if (targetFiles.length === 0) {
    console.error(`[run-cdp-suite] 未匹配到任何 CDP 测试文件 (filters=${filters.join(',')})`);
    process.exit(1);
  }

  if (listOnly) {
    for (const file of targetFiles) {
      console.log(path.relative(REPO_ROOT, file).split(path.sep).join('/'));
    }
    console.log(`Total: ${targetFiles.length}`);
    return;
  }

  console.log('============================================================');
  console.log(`Hermes Flux Blink CDP Suite Runner (CI=${process.env.CI === 'true'})`);
  console.log(`Discovered ${targetFiles.length} CDP test files (serial isolation)`);
  console.log('============================================================');

  const results = [];
  for (let idx = 0; idx < targetFiles.length; idx += 1) {
    const file = targetFiles[idx];
    const rel = path.relative(REPO_ROOT, file).split(path.sep).join('/');
    process.stdout.write(`[${idx + 1}/${targetFiles.length}] Running ${rel} ... `);

    const run = await runTestFile(file);
    const tap = parseTapSummary(`${run.stdout}\n${run.stderr}`);
    const skipViolation = strictNoSkip && tap.skipped > 0;
    const ok = !run.timedOut && run.code === 0 && tap.fail === 0 && !skipViolation;

    results.push({ ...run, tap, skipViolation, ok });

    if (ok) {
      console.log(`PASS (${tap.pass}/${tap.tests || tap.pass}, skipped=${tap.skipped}, ${run.durationMs}ms)`);
    } else {
      const reasons = [];
      if (run.timedOut) reasons.push(`TIMEOUT>${FILE_TIMEOUT_MS}ms`);
      if (run.code !== 0) reasons.push(`exit=${run.code}`);
      if (tap.fail > 0) reasons.push(`fail=${tap.fail}`);
      if (skipViolation) reasons.push(`skipped=${tap.skipped} forbidden in CI`);
      console.log(`FAIL [${reasons.join(', ')}] (${run.durationMs}ms)`);
      if (run.stdout.trim()) {
        console.log('--- stdout ---');
        console.log(run.stdout.trim());
      }
      if (run.stderr.trim()) {
        console.log('--- stderr ---');
        console.log(run.stderr.trim());
      }
    }
  }

  const passedFiles = results.filter((r) => r.ok).length;
  const failedFiles = results.filter((r) => !r.ok);
  const totalSkipped = results.reduce((acc, r) => acc + r.tap.skipped, 0);
  const totalTests = results.reduce((acc, r) => acc + r.tap.tests, 0);
  const totalPassedTests = results.reduce((acc, r) => acc + r.tap.pass, 0);
  const totalFailedTests = results.reduce((acc, r) => acc + r.tap.fail, 0);

  console.log('\n============================================================');
  console.log(
    `CDP Summary: files ${passedFiles}/${results.length} passed, ${failedFiles.length} failed | tests=${totalTests} pass=${totalPassedTests} fail=${totalFailedTests} skipped=${totalSkipped}`,
  );
  if (failedFiles.length > 0) {
    console.error('Failed files:');
    for (const f of failedFiles) {
      console.error(`  - ${f.rel} (exit=${f.code}, fail=${f.tap.fail}, skipped=${f.tap.skipped})`);
    }
    process.exit(1);
  }
  if (strictNoSkip && totalSkipped > 0) {
    console.error(`CI=true 红线失败: 检测到 ${totalSkipped} 个 skipped 测试`);
    process.exit(1);
  }
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main().catch((err) => {
    console.error('[run-cdp-suite] Fatal error:', err);
    process.exit(1);
  });
}
