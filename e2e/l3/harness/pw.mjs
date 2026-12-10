import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);

let pwMod;
try {
  pwMod = await import('@playwright/test');
} catch {
  const candidates = [];
  if (process.env.APPDATA) {
    candidates.push(path.join(process.env.APPDATA, 'npm', 'node_modules', 'playwright', 'test.mjs'));
  }
  try {
    candidates.push(require.resolve('playwright/test'));
  } catch {}
  const hit = candidates.find((p) => fs.existsSync(p));
  if (!hit) {
    throw new Error('Could not resolve @playwright/test or playwright/test. Run `npm install` first.');
  }
  pwMod = await import(pathToFileURL(hit).href);
}

export const test = pwMod.test;
export const expect = pwMod.expect;
export const chromium = pwMod.chromium;
export const defineConfig = pwMod.defineConfig;
