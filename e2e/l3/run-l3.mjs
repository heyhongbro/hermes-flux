#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';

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
const res = spawnSync(
  process.execPath,
  [cliPath, 'test', '--config=e2e/l3/playwright.config.mjs', ...process.argv.slice(2)],
  { cwd: repoRoot, stdio: 'inherit', env: process.env },
);
process.exit(res.status ?? 1);
