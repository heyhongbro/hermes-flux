#!/usr/bin/env node
/**
 * Real iOS Simulator Build & OS-Locale Auto-Detection E2E Runner (macos-latest).
 * Builds App.app for iphonesimulator, boots an available iPhone simulator, and launches
 * cleanly under both non-Chinese (`(ja)` -> expected `lang=en`) and Chinese (`(zh-Hans)` ->
 * expected `lang=zh`) iOS OS locales while verifying real WKWebView renderer boot logs.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');
const IOS_APP_DIR = path.join(REPO_ROOT, 'packages/mobile/ios/App');
const APP_BUNDLE = path.join(
  IOS_APP_DIR,
  'build/DerivedData/Build/Products/Debug-iphonesimulator/App.app',
);
const BUNDLE_ID = 'com.hermesflux.app';

function run(cmd, args, cwd = REPO_ROOT) {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function findAvailableIphoneUdid() {
  const out = run('xcrun', ['simctl', 'list', 'devices', 'available', '-j']);
  const data = JSON.parse(out);
  const runtimes = Object.values(data.devices || {});
  for (const list of runtimes) {
    for (const dev of list) {
      if (dev.isAvailable && String(dev.name || '').includes('iPhone')) {
        return dev.udid;
      }
    }
  }
  throw new Error('No available iPhone simulator device found');
}

async function runLocaleCase(udid, appleLanguagesArg, expectedLangToken) {
  try {
    run('xcrun', ['simctl', 'terminate', udid, BUNDLE_ID], IOS_APP_DIR);
  } catch {
    // ignore if not running
  }

  const logs = await new Promise((resolve, reject) => {
    const child = spawn(
      'xcrun',
      ['simctl', 'launch', '--console', udid, BUNDLE_ID, '-AppleLanguages', appleLanguagesArg],
      { cwd: IOS_APP_DIR, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let output = '';
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill('SIGTERM'); } catch {}
      if (err) reject(err);
      else resolve(output);
    };
    const onChunk = (chunk) => {
      output += chunk.toString('utf8');
      if (output.includes('renderer boot') && output.includes(expectedLangToken)) {
        finish(null);
      }
    };
    child.stdout.on('data', onChunk);
    child.stderr.on('data', onChunk);
    child.on('error', (err) => finish(err));
    const timer = setTimeout(() => {
      finish(new Error(`Timed out waiting for iOS WKWebView renderer boot (${appleLanguagesArg}, expected ${expectedLangToken}). Captured:\n${output}`));
    }, 45_000);
  });

  assert.ok(logs.includes('renderer boot'), `Missing renderer boot log for ${appleLanguagesArg}`);
  assert.ok(logs.includes(expectedLangToken), `Expected "${expectedLangToken}" in iOS log:\n${logs}`);
  console.log(`✔ iOS Simulator locale check PASSED for ${appleLanguagesArg} -> ${expectedLangToken}`);
}

async function main() {
  console.log('Building Debug iOS Simulator App...');
  execFileSync(
    'xcodebuild',
    [
      '-project', 'App.xcodeproj',
      '-scheme', 'App',
      '-configuration', 'Debug',
      '-sdk', 'iphonesimulator',
      '-derivedDataPath', 'build/DerivedData',
      'CODE_SIGNING_ALLOWED=NO',
      'build',
    ],
    { cwd: IOS_APP_DIR, stdio: 'inherit' },
  );

  const udid = findAvailableIphoneUdid();
  console.log(`Using iPhone simulator UDID: ${udid}`);
  try {
    run('xcrun', ['simctl', 'boot', udid], IOS_APP_DIR);
  } catch {
    // already booted
  }
  run('xcrun', ['simctl', 'bootstatus', udid, '-b'], IOS_APP_DIR);

  try {
    run('xcrun', ['simctl', 'uninstall', udid, BUNDLE_ID], IOS_APP_DIR);
  } catch {
    // clean install once before locale switch + reopen checks
  }
  run('xcrun', ['simctl', 'install', udid, APP_BUNDLE], IOS_APP_DIR);

  await runLocaleCase(udid, '(zh-Hans)', 'lang=zh');
  await runLocaleCase(udid, '(ja)', 'lang=en');
  await runLocaleCase(udid, '(fr)', 'lang=en');
  await runLocaleCase(udid, '(zh-Hans)', 'lang=zh');

  try {
    run('xcrun', ['simctl', 'terminate', udid, BUNDLE_ID], IOS_APP_DIR);
  } catch {
    // ignore
  }
  console.log('✔ iOS Simulator multi-locale E2E suite PASSED.');
}

main().catch((err) => {
  console.error('✖ iOS Simulator locale E2E failed:', err);
  process.exit(1);
});
