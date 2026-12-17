#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { parseOptionalInt, verifyL3Summary } from './run-l3-guard.mjs';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(import.meta.dirname, '../..');

function resolvePlaywrightCli() {
  const localCli = path.join(repoRoot, 'node_modules', '@playwright', 'test', 'cli.js');
  if (fs.existsSync(localCli)) return localCli;
  try {
    return require.resolve('playwright/cli');
  } catch {}
  if (process.env.APPDATA) {
    const globalCli = path.join(process.env.APPDATA, 'npm', 'node_modules', 'playwright', 'cli.js');
    if (fs.existsSync(globalCli)) return globalCli;
  }
  throw new Error('Playwright CLI not found. Install @playwright/test before running test:e2e:l3.');
}

const cliPath = resolvePlaywrightCli();
const minPassed = parseOptionalInt(process.env.FLUX_L3_MIN_PASSED, 'FLUX_L3_MIN_PASSED');
const maxSkipped = parseOptionalInt(process.env.FLUX_L3_MAX_SKIPPED, 'FLUX_L3_MAX_SKIPPED');
const shouldGuardSummary = minPassed !== null || maxSkipped !== null;
const reportDir = shouldGuardSummary ? fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-l3-report-')) : null;
const reportFile = reportDir ? path.join(reportDir, 'summary.json') : '';

const childEnv = {
  ...process.env,
  ...(reportFile ? { FLUX_L3_JSON_REPORT: reportFile } : {}),
};

let exitCode = 1;
try {
  const res = spawnSync(
    process.execPath,
    [cliPath, 'test', '--config=e2e/l3/playwright.config.mjs', ...process.argv.slice(2)],
    { cwd: repoRoot, stdio: 'inherit', env: childEnv },
  );
  exitCode = res.status ?? 1;
  if (exitCode === 0 && shouldGuardSummary) {
    if (!fs.existsSync(reportFile)) {
      console.error(`[run-l3] L3 guard failed: expected JSON report not generated at ${reportFile}`);
      exitCode = 1;
    } else {
      const summary = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
      const check = verifyL3Summary(summary, { minPassed, maxSkipped });
      if (!check.ok) {
        console.error(`[run-l3] ${check.reason}`);
        exitCode = 1;
      } else {
        console.log(`[run-l3] L3 guard passed (${check.reason})`);
      }
    }
  }
} finally {
  if (reportDir) {
    fs.rmSync(reportDir, { recursive: true, force: true });
  }
}

process.exit(exitCode);
