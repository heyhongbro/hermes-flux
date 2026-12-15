#!/usr/bin/env node
/**
 * Real iOS Simulator Build & OS-Locale Auto-Detection E2E Runner (macos-latest).
 * Builds App.app for iphonesimulator, boots an available iPhone simulator, and launches
 * cleanly under both Chinese (`(zh-Hans)` -> `docLang === 'zh-CN'` + visible Chinese UI)
 * and non-Chinese (`(ja)`, `(fr)` -> `docLang === 'en-US'` + visible English UI) iOS OS
 * locales while verifying `[flux-dom-ready]` post-mount WKWebView logs.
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
const DOM_READY_RE = /\[flux-dom-ready\]\s*(\{[^\r\n]*\})/;
const LAUNCH_TIMEOUT_MS = 75_000;
const TERMINATE_SETTLE_MS = 2_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

function parseDomReadyPayload(logs) {
  const match = DOM_READY_RE.exec(logs);
  if (!match) return null;
  try {
    return JSON.parse(match[1]);
  } catch {
    return null;
  }
}

async function launchAndAwaitDomReady(udid, appleLanguagesArg) {
  let lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      run('xcrun', ['simctl', 'terminate', udid, BUNDLE_ID], IOS_APP_DIR);
    } catch {
      // ignore if not running
    }
    await sleep(TERMINATE_SETTLE_MS);

    try {
      const result = await new Promise((resolve, reject) => {
        const child = spawn(
          'xcrun',
          ['simctl', 'launch', '--terminate-running-process', '--console-pty', udid, BUNDLE_ID, '-AppleLanguages', appleLanguagesArg],
          {
            cwd: IOS_APP_DIR,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: { ...process.env, SIMCTL_CHILD_NSUnbufferedIO: 'YES' },
          },
        );
        let output = '';
        let settled = false;
        const finish = (err, payload) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          try {
            child.kill('SIGTERM');
          // gate-degrade: simctl child may have already exited
          } catch {}
          if (err) reject(err);
          else resolve({ output, payload });
        };
        const onChunk = (chunk) => {
          output += chunk.toString('utf8');
          const payload = parseDomReadyPayload(output);
          if (payload) {
            finish(null, payload);
          }
        };
        child.stdout.on('data', onChunk);
        child.stderr.on('data', onChunk);
        child.on('error', (err) => finish(err));
        child.on('exit', (code) => {
          if (!settled) {
            finish(new Error(`simctl launch exited early (code=${code}) before [flux-dom-ready] for ${appleLanguagesArg}:\n${output}`));
          }
        });
        const timer = setTimeout(() => {
          finish(new Error(`Timed out after ${LAUNCH_TIMEOUT_MS}ms waiting for [flux-dom-ready] (${appleLanguagesArg}). Captured:\n${output}`));
        }, LAUNCH_TIMEOUT_MS);
      });
      return result;
    } catch (err) {
      lastErr = err;
      if (attempt < 2) {
        console.warn(`  [iOS ${appleLanguagesArg}] attach attempt ${attempt} failed (${err.message}), retrying once...`);
      } else {
        try {
          const osLog = run(
            'xcrun',
            ['simctl', 'spawn', udid, 'log', 'show', '--last', '2m', '--style', 'compact', '--predicate', 'process == "App" OR subsystem CONTAINS "WebKit"'],
            IOS_APP_DIR,
          );
          console.error(`  [iOS ${appleLanguagesArg}] Diagnostic simctl log show tail:\n${osLog.slice(-3000)}`);
        // gate-degrade: best-effort simulator diagnostic log capture on failure
        } catch {}
      }
    }
  }
  throw lastErr;
}

async function runLocaleCase(udid, appleLanguagesArg, expectedDocLang) {
  const { output, payload } = await launchAndAwaitDomReady(udid, appleLanguagesArg);
  assert.ok(payload, `Missing [flux-dom-ready] JSON in iOS log for ${appleLanguagesArg}:\n${output}`);
  assert.equal(payload.mounted, true, `Expected mounted=true in [flux-dom-ready], got ${JSON.stringify(payload)}`);
  assert.equal(
    payload.docLang,
    expectedDocLang,
    `Expected docLang=${expectedDocLang} for ${appleLanguagesArg}, got ${JSON.stringify(payload)}`,
  );
  const expectedShortLang = expectedDocLang === 'zh-CN' ? 'zh' : 'en';
  assert.equal(payload.lang, expectedShortLang, `Expected lang=${expectedShortLang}, got ${JSON.stringify(payload)}`);
  const uiSample = String(payload.uiSample || '').trim();
  assert.ok(uiSample.length > 0, `Expected non-empty visible uiSample for ${appleLanguagesArg}`);

  if (expectedDocLang === 'zh-CN') {
    assert.match(uiSample, /[\u4e00-\u9fff]/, `Expected visible Chinese UI copy under ${appleLanguagesArg}, got: "${uiSample}"`);
  } else {
    assert.match(uiSample, /[A-Za-z]/, `Expected visible English UI copy under ${appleLanguagesArg}, got: "${uiSample}"`);
    assert.doesNotMatch(uiSample, /[\u4e00-\u9fff]/, `Unexpected Chinese copy under ${appleLanguagesArg}: "${uiSample}"`);
  }

  console.log(`✔ iOS Simulator locale check PASSED for ${appleLanguagesArg} -> ${expectedDocLang} (sample="${uiSample}")`);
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

  await runLocaleCase(udid, '(zh-Hans)', 'zh-CN');
  await runLocaleCase(udid, '(ja)', 'en-US');
  await runLocaleCase(udid, '(fr)', 'en-US');
  await runLocaleCase(udid, '(zh-Hans)', 'zh-CN');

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
