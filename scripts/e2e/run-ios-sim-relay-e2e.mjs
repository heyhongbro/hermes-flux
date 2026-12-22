#!/usr/bin/env node
/**
 * Real iOS Simulator Full Login + Relay + WAN Shaping + Deliverable/File-Tree E2E Runner (macos-latest).
 * Reuses the Debug iphonesimulator App.app bundle (or builds it if missing), boots a booted iPhone
 * simulator, attaches an ephemeral DEBUG-only local JS eval bridge (`FLUX_IOS_E2E_BRIDGE_URL`),
 * drives Cloud password login + Gateway login + concurrent 512 KiB deliverable PNG download +
 * /api/fs/list + live chat over a WAN-shaped Noise_IK Relay tunnel, and checks for 0 JS errors.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startRelayE2EStack } from '../../e2e/l3/harness/relay-e2e-stack.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');
const IOS_APP_DIR = path.join(REPO_ROOT, 'packages/mobile/ios/App');
const APP_BUNDLE = path.join(
  IOS_APP_DIR,
  'build/DerivedData/Build/Products/Debug-iphonesimulator/App.app',
);
const BUNDLE_ID = 'com.hermesflux.app';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function run(cmd, args, cwd = REPO_ROOT) {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function findAvailableIphoneUdid() {
  const out = run('xcrun', ['simctl', 'list', 'devices', 'available', '-j']);
  const data = JSON.parse(out);
  for (const list of Object.values(data.devices || {})) {
    for (const dev of list) {
      if (dev.isAvailable && String(dev.name || '').includes('iPhone')) {
        return dev.udid;
      }
    }
  }
  throw new Error('No available iPhone simulator device found');
}

function ensureBuiltIosApp(udid) {
  if (fs.existsSync(APP_BUNDLE)) {
    return;
  }
  const hostArch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
  console.log(`[iOS Relay E2E] Building Debug iOS Simulator App (arch=${hostArch})...`);
  execFileSync(
    'xcodebuild',
    [
      '-project', 'App.xcodeproj',
      '-scheme', 'App',
      '-configuration', 'Debug',
      '-sdk', 'iphonesimulator',
      '-destination', `platform=iOS Simulator,id=${udid}`,
      '-derivedDataPath', 'build/DerivedData',
      'CODE_SIGNING_ALLOWED=NO',
      'ONLY_ACTIVE_ARCH=YES',
      `ARCHS=${hostArch}`,
      'COMPILER_INDEX_STORE_ENABLE=NO',
      'ENABLE_PREVIEWS=NO',
      'build',
    ],
    { cwd: IOS_APP_DIR, stdio: 'inherit' },
  );
}

async function startIosEvalBridgeServer() {
  const queue = [];
  const pending = new Map();
  let seq = 1;

  const srv = http.createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && u.pathname === '/next') {
      if (queue.length === 0) {
        res.writeHead(204);
        res.end();
        return;
      }
      const nextCmd = queue.shift();
      const payload = Buffer.from(JSON.stringify(nextCmd), 'utf8');
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': payload.length });
      res.end(payload);
      return;
    }
    if (req.method === 'POST' && u.pathname === '/result') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        try {
          const msg = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const waiter = pending.get(msg.id);
          if (waiter) {
            pending.delete(msg.id);
            waiter(msg);
          }
        // gate-degrade: ignore malformed test bridge POST bodies
        } catch {}
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    async evalExpr(expr, timeoutMs = 45_000) {
      const id = `cmd_${seq++}`;
      const script = `const __v = await (${expr}); return __v === undefined ? 'null' : JSON.stringify(__v);`;
      const result = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`iOS WKWebView eval timed out after ${timeoutMs}ms: ${expr.slice(0, 120)}`));
        }, timeoutMs);
        pending.set(id, (msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
        queue.push({ id, script });
      });
      if (!result.ok) {
        throw new Error(`iOS WKWebView eval error: ${result.error || 'unknown error'}`);
      }
      return JSON.parse(result.rawJson || 'null');
    },
    async close() {
      for (const [, fn] of pending) {
        fn({ ok: false, error: 'Bridge closed' });
      }
      pending.clear();
      srv.closeAllConnections?.();
      await new Promise((resolve) => srv.close(() => resolve(undefined)));
    },
  };
}

async function waitForCondition(bridge, expr, desc, timeoutMs = 25_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const val = await bridge.evalExpr(`Boolean(${expr})`, Math.min(timeoutMs, 10_000));
      if (val) return;
    // gate-degrade: polling DOM condition until deadline
    } catch {}
    await sleep(250);
  }
  throw new Error(`Timed out waiting for iOS WKWebView condition: ${desc}`);
}

async function clickSelector(bridge, selector, timeoutMs = 15_000) {
  await waitForCondition(bridge, `Boolean(document.querySelector(${JSON.stringify(selector)}))`, `selector ${selector}`, timeoutMs);
  await bridge.evalExpr(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('Missing element: ' + ${JSON.stringify(selector)});
    el.click();
  })()`);
}

async function fillInputSelector(bridge, selector, value, isTextarea = false) {
  await waitForCondition(bridge, `Boolean(document.querySelector(${JSON.stringify(selector)}))`, `input ${selector}`, 15_000);
  await bridge.evalExpr(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('Missing input: ' + ${JSON.stringify(selector)});
    const proto = ${isTextarea ? 'window.HTMLTextAreaElement.prototype' : 'window.HTMLInputElement.prototype'};
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, ${JSON.stringify(value)});
    else el.value = ${JSON.stringify(value)};
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
}

async function installHooks(bridge, localControlPlaneUrl) {
  await bridge.evalExpr(`(() => {
    if (!window.__fluxE2EErrors) {
      window.__fluxE2EErrors = [];
      window.addEventListener('error', (ev) => {
        window.__fluxE2EErrors.push('error: ' + (ev?.message || String(ev)));
      });
      window.addEventListener('unhandledrejection', (ev) => {
        const msg = ev?.reason?.message || String(ev?.reason || ev);
        if (!/AbortError/i.test(msg)) window.__fluxE2EErrors.push('rejection: ' + msg);
      });
    }
    const desktop = window.hermesDesktop;
    if (!desktop || desktop.__cpRewriteInstalled) return;
    const cpUrl = ${JSON.stringify(localControlPlaneUrl)};
    const rewriteInput = (input) => {
      if (!input || typeof input !== 'object') return input;
      if (!input.controlPlaneUrl || input.controlPlaneUrl === 'https://cloud.hermesflux.com' || input.controlPlaneUrl === 'https://broker.hermesflux.com') {
        return { ...input, controlPlaneUrl: cpUrl };
      }
      return input;
    };
    for (const fnName of ['relayRequestOtp', 'relayLogin', 'relayVerifyOtp', 'relayCreatePreAuthKey', 'relayConnect', 'relayListInstances']) {
      if (typeof desktop[fnName] === 'function') {
        const orig = desktop[fnName].bind(desktop);
        desktop[fnName] = (input) => orig(rewriteInput(input));
      }
    }
    desktop.__cpRewriteInstalled = true;
  })()`);
}

async function main() {
  const wanMbps = Number(process.env.E2E_WAN_MBPS || 4);
  const wanRttMs = Number(process.env.E2E_WAN_RTT_MS || 150);
  const realControlPlaneUrl = (process.env.E2E_REAL_CONTROL_PLANE_URL || '').trim().replace(/\/+$/, '');
  const useRealBackend = Boolean(realControlPlaneUrl);
  const udid = process.env.IOS_SIMULATOR_UDID?.trim() || findAvailableIphoneUdid();

  console.log(`[iOS Relay E2E] Simulator UDID=${udid}, mode=${useRealBackend ? 'real' : 'local-stack'}, wanMbps=${wanMbps}, wanRttMs=${wanRttMs}`);
  ensureBuiltIosApp(udid);

  try {
    run('xcrun', ['simctl', 'boot', udid], IOS_APP_DIR);
  // gate-degrade: simulator may already be booted
  } catch {}
  try {
    run('xcrun', ['simctl', 'install', udid, APP_BUNDLE], IOS_APP_DIR);
  // gate-degrade: ignore install retry if already installed cleanly
  } catch {}

  const stack = useRealBackend
    ? {
        controlPlaneUrl: realControlPlaneUrl,
        email: process.env.E2E_REAL_EMAIL || '',
        password: process.env.E2E_REAL_PASSWORD || '',
        instanceId: process.env.E2E_REAL_INSTANCE_ID || '',
        gatewayUsername: process.env.E2E_REAL_GW_USER || 'admin',
        gatewayPassword: process.env.E2E_REAL_GW_PASSWORD || '',
        mockOpenAiUrl: (process.env.E2E_MOCK_OPENAI_URL || '').trim().replace(/\/+$/, ''),
        deliverablePath: (process.env.E2E_DELIVERABLE_PATH || '/opt/data/deliverables/e2e-deliverable-512k.png').trim(),
        getStats: () => null,
        close: async () => {},
      }
    : await startRelayE2EStack({
        instanceId: `inst_ios_e2e_${Date.now().toString(36)}`,
        wanMbps,
        wanRttMs,
      });

  const bridge = await startIosEvalBridgeServer();
  let appProc = null;

  try {
    // Wipe NSUserDefaults/WebKit state inside simulator container via uninstall/reinstall for clean cold start
    try {
      run('xcrun', ['simctl', 'terminate', udid, BUNDLE_ID], IOS_APP_DIR);
    // gate-degrade: app may not be running
    } catch {}
    run('xcrun', ['simctl', 'uninstall', udid, BUNDLE_ID], IOS_APP_DIR);
    run('xcrun', ['simctl', 'install', udid, APP_BUNDLE], IOS_APP_DIR);

    appProc = spawn(
      'xcrun',
      ['simctl', 'launch', '--terminate-running-process', '--console-pty', udid, BUNDLE_ID],
      {
        cwd: IOS_APP_DIR,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          SIMCTL_CHILD_NSUnbufferedIO: 'YES',
          SIMCTL_CHILD_FLUX_IOS_E2E_BRIDGE_URL: bridge.baseUrl,
        },
      },
    );

    await waitForCondition(
      bridge,
      "Boolean(window.hermesDesktop?.relayLogin && document.readyState === 'complete' && document.getElementById('flux-app-root') && !document.querySelector('[data-boot-splash=\"true\"]') && document.querySelector('[data-testid=\"onboard-cloud-entry-btn\"]'))",
      'iOS WKWebView onboarding readiness',
      45_000,
    );
    await installHooks(bridge, stack.controlPlaneUrl);
    console.log('✔ iOS WKWebView bridge attached & onboarding ready');

    // 1. Real Cloud password login via Mobile UI
    await clickSelector(bridge, '[data-testid="onboard-cloud-entry-btn"]');
    await clickSelector(bridge, '[data-testid="onboard-toggle-auth-mode"], [data-testid="onboard-switch-pass-btn"]');
    await fillInputSelector(bridge, '[data-testid="onboard-cloud-email-input"]', stack.email);
    await fillInputSelector(bridge, '[data-testid="onboard-cloud-password-input"]', stack.password);
    await clickSelector(bridge, '[data-testid="onboard-cloud-login-btn"]');

    await waitForCondition(
      bridge,
      `Boolean(document.querySelector('[data-testid="onboard-gateway-login"]')) || !document.querySelector('[data-testid="mobile-onboarding-page"]')`,
      'iOS gateway login step or home after Cloud login',
      30_000,
    );

    const hasGwLogin = await bridge.evalExpr(`Boolean(document.querySelector('[data-testid="onboard-gateway-login"]'))`);
    const gatewayId = `relay_${stack.instanceId}`;
    if (hasGwLogin) {
      await fillInputSelector(bridge, '[data-testid="onboard-gw-user-input"]', stack.gatewayUsername);
      await fillInputSelector(bridge, '[data-testid="onboard-gw-pass-input"]', stack.gatewayPassword);
      await clickSelector(bridge, '[data-testid="onboard-gw-submit-btn"]');
      await waitForCondition(
        bridge,
        `!document.querySelector('[data-testid="mobile-onboarding-page"]')`,
        'iOS onboarding dismissed after gateway auth',
        30_000,
      );
    } else {
      await clickSelector(bridge, '[data-testid="mobile-settings-trigger"]');
      await waitForCondition(bridge, `document.querySelector('.m-settings-page')?.getAttribute('data-open') === 'true'`, 'iOS settings open', 10_000);
      await clickSelector(bridge, '[data-testid="mobile-settings-row-gateway"]');
      await waitForCondition(bridge, `Boolean(document.querySelector('[data-testid="mobile-settings-gateway"]'))`, 'iOS gateway settings subpage', 10_000);
      await waitForCondition(
        bridge,
        `(() => {
          const reauth = document.querySelector('[data-testid="gateway-reauth-btn-${gatewayId}"]');
          if (reauth) return true;
          const conn = document.querySelector('[data-testid="gateway-connect-btn-${gatewayId}"]');
          if (conn) conn.click();
          return false;
        })()`,
        `iOS gateway reauth button (${gatewayId})`,
        25_000,
      );
      await clickSelector(bridge, `[data-testid="gateway-reauth-btn-${gatewayId}"]`, 25_000);
      await fillInputSelector(bridge, `[data-testid="gateway-reauth-username-${gatewayId}"]`, stack.gatewayUsername);
      await fillInputSelector(bridge, `[data-testid="gateway-reauth-password-${gatewayId}"]`, stack.gatewayPassword);
      await clickSelector(bridge, `[data-testid="gateway-reauth-submit-${gatewayId}"]`);
      await waitForCondition(bridge, `!document.querySelector('[data-testid="gateway-reauth-dialog"]')`, 'iOS gateway reauth dialog close', 20_000);
      await waitForCondition(
        bridge,
        `/中继|Relay/i.test(document.querySelector('[data-testid="gateway-active-route-${gatewayId}"]')?.innerText || '')`,
        'iOS active Relay route badge',
        25_000,
      );
      await clickSelector(bridge, '[data-testid="mobile-settings-back"]');
      await clickSelector(bridge, '[data-testid="mobile-settings-back"]');
    }

    // 2. Enter session stage
    await waitForCondition(
      bridge,
      `Boolean(document.querySelector('button.m-entity-row[data-kind="session"], button.m-entity-row[data-kind="bot"], [data-testid="mobile-new-chat-trigger"]'))`,
      'iOS mobile session row or new chat',
      25_000,
    );
    const hasEntityRow = await bridge.evalExpr(`Boolean(document.querySelector('button.m-entity-row[data-kind="session"], button.m-entity-row[data-kind="bot"]'))`);
    if (hasEntityRow) {
      await clickSelector(bridge, 'button.m-entity-row[data-kind="session"], button.m-entity-row[data-kind="bot"]');
    } else {
      await clickSelector(bridge, '[data-testid="mobile-new-chat-trigger"]');
    }
    await waitForCondition(
      bridge,
      `(() => { const el = document.querySelector('#mobile-stage-prompt-input'); return el && !el.disabled; })()`,
      'enabled iOS #mobile-stage-prompt-input',
      25_000,
    );

    // 3. Concurrent 512 KiB Deliverable PNG + File Tree + Chat under WAN shaping
    const promptText = useRealBackend ? 'Ping iOS Real Relay E2E' : 'Ping iOS WKWebView Relay UI E2E';
    const expectedReply = useRealBackend
      ? (stack.mockOpenAiUrl ? 'REAL_GW_E2E_OK' : '')
      : `L3 Echo [RelayE2E]: ${promptText}`;

    await fillInputSelector(bridge, '#mobile-stage-prompt-input', promptText, true);
    await clickSelector(bridge, '.m-composer__send-btn[data-ready="true"]', 10_000);

    const relayBaseUrl = `https://${stack.instanceId}.relay.hermes.internal`;
    const candidateDeliverables = useRealBackend
      ? [
          stack.deliverablePath,
          '/opt/data/deliverables/e2e-deliverable-512k.png',
          '/opt/data/workspace/deliverables/e2e-deliverable-512k.png',
        ].filter(Boolean)
      : [stack.deliverablePath].filter(Boolean);

    const mediaTransferPromise = bridge.evalExpr(`(async () => {
      const api = window.hermesDesktop;
      const baseUrl = ${JSON.stringify(relayBaseUrl)};
      let cwd = '/opt/data';
      try {
        const dc = await api.httpProxy({ baseUrl, path: '/api/fs/default-cwd' });
        if (dc && typeof dc.cwd === 'string' && dc.cwd.trim()) cwd = dc.cwd.trim();
      // gate-degrade: fallback if default-cwd is omitted
      } catch {}

      let tree = null;
      for (const treePath of ['/api/files', '/api/fs/list']) {
        try {
          const res = await api.httpProxy({ baseUrl, path: treePath, params: { path: cwd } });
          if (res && Array.isArray(res.entries)) { tree = res; break; }
        // gate-degrade: fallback alternate directory listing route
        } catch {}
      }

      const candidates = [
        ...new Set([
          ...${JSON.stringify(candidateDeliverables)},
          ...(cwd ? [cwd.replace(/\\/+$/, '') + '/deliverables/e2e-deliverable-512k.png'] : []),
        ]),
      ];
      let dataUrl = '';
      const errors = [];
      for (const p of candidates) {
        try {
          const out = await api.httpProxy({ baseUrl, path: '/api/fs/download', params: { path: p } });
          if (typeof out === 'string' && out.startsWith('data:image/png;base64,')) {
            dataUrl = out;
            break;
          }
          errors.push(p + ' -> unexpected payload type ' + typeof out);
        } catch (err) {
          const msg = err && err.message ? err.message : String(err);
          errors.push(p + ' -> ' + msg);
        }
      }
      if (!dataUrl) throw new Error('iOS deliverable PNG download failed: ' + errors.join(' | '));

      const imgDims = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
        img.onerror = () => reject(new Error('iOS WKWebView <img> decode failed'));
        img.src = dataUrl;
      });
      const approxBytes = Math.floor(((dataUrl.split(',')[1]?.length || 0) * 3) / 4);
      return { cwd, treeCount: tree ? tree.entries.length : -1, approxBytes, imgDims };
    })()`, 50_000);

    const [mediaRes] = await Promise.all([
      mediaTransferPromise,
      expectedReply
        ? waitForCondition(
            bridge,
            `String(document.querySelector('#conversation-stream')?.innerText || '').includes(${JSON.stringify(expectedReply)})`,
            'iOS WKWebView streaming reply',
            50_000,
          )
        : sleep(1000),
    ]);

    assert.ok(mediaRes.treeCount >= 0, `Expected valid file tree response, got ${JSON.stringify(mediaRes)}`);
    assert.ok(mediaRes.approxBytes >= 500_000, `Expected >= 500KB PNG deliverable on iOS, got ${mediaRes.approxBytes}B`);
    assert.ok(mediaRes.imgDims.w > 0 && mediaRes.imgDims.h > 0, `Expected decoded iOS PNG > 0, got ${JSON.stringify(mediaRes.imgDims)}`);

    await waitForCondition(
      bridge,
      `!/正在同步中|\\bSyncing\\b/i.test(document.querySelector('.m-stage__presence-scrim')?.innerText || '')`,
      'iOS UI not stuck on syncing indicator',
      15_000,
    );

    const jsErrors = await bridge.evalExpr(`window.__fluxE2EErrors || []`);
    assert.deepEqual(jsErrors, [], `Unhandled iOS WKWebView JS errors: ${JSON.stringify(jsErrors)}`);

    if (!useRealBackend) {
      const stats = stack.getStats();
      assert.ok(stats.logins >= 1, `Expected >=1 Cloud login, got ${stats.logins}`);
      assert.ok(stats.assigns >= 1, `Expected >=1 assign, got ${stats.assigns}`);
      assert.ok(stats.noiseHandshakes >= 1, `Expected >=1 Noise_IK handshake, got ${stats.noiseHandshakes}`);
      assert.ok(stats.httpRequests >= 2, `Expected >=2 tunneled HTTP requests, got ${stats.httpRequests}`);
      assert.ok(stats.wsOpens >= 1, `Expected >=1 tunneled WS open, got ${stats.wsOpens}`);
      console.log('✔ iOS Simulator Real Login + WAN Relay + 512KiB Deliverable + Chat E2E PASSED:', { mediaRes, stats });
    } else {
      console.log('✔ iOS Simulator Real-Backend E2E PASSED:', mediaRes);
    }
  } finally {
    try { appProc?.kill('SIGTERM'); } catch {}
    try {
      run('xcrun', ['simctl', 'terminate', udid, BUNDLE_ID], IOS_APP_DIR);
    // gate-degrade: best-effort simulator app termination
    } catch {}
    await bridge.close();
    await stack.close();
  }
}

main().catch((err) => {
  console.error('✖ iOS Simulator Relay E2E failed:', err);
  process.exit(1);
});
