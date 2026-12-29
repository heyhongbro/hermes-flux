#!/usr/bin/env node
/**
 * 公网线上 Cloud 真实连通性 E2E 探针（不稳定客户端 -> 稳定线上云服务/POP -> 稳定 Sidecar -> 稳定 Docker Gateway）。
 *
 * 【设计意图 (Why)】
 *   验证当前分支编译出的客户端能否真实登录公网 `https://broker.hermesflux.com`、拉取线上 POP 节点、
 *   通过公网 Noise_IK 加密隧道打通本机稳定版 Sidecar 与 Docker `nousresearch/hermes-agent:stable`，
 *   完成真实对话回合并在 `finally` 中自动清理本次临时网关与设备（避免占用测试账号配额）。
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';

const CLOUD_URL = (process.env.LIVE_CLOUD_URL || 'https://broker.hermesflux.com').trim().replace(/\/+$/, '');
const EMAIL = (process.env.LIVE_CLOUD_EMAIL || '').trim();
const PASSWORD = process.env.LIVE_CLOUD_PASSWORD || '';
const GATEWAY_URL = (process.env.E2E_REAL_GATEWAY_URL || 'http://127.0.0.1:9119').trim().replace(/\/+$/, '');
const GATEWAY_ADDR = (() => {
  try {
    return /^https?:\/\//i.test(GATEWAY_URL) ? new URL(GATEWAY_URL).host : GATEWAY_URL;
  // gate-degrade: fallback to scheme stripping if GATEWAY_URL is already bare host:port
  } catch {
    return GATEWAY_URL.replace(/^https?:\/\//i, '');
  }
})();
const GATEWAY_USER = process.env.E2E_REAL_GATEWAY_USER || 'admin';
const GATEWAY_PASSWORD = process.env.E2E_REAL_GATEWAY_PASSWORD || 'l3-real-pass';
const PYTHON_BIN = process.env.HERMES_PLUGIN_PYTHON || 'python3';
const SIDECAR_BIN = process.env.HERMES_SIDECAR_BIN || '';

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function apiJson(url, opts = {}) {
  const signal = opts.signal ?? AbortSignal.timeout(25_000);
  const res = await fetch(url, { ...opts, signal });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch (err) {
    throw new Error(`Invalid JSON from ${url} (${res.status}): ${err.message}`);
  }
  return { status: res.status, ok: res.ok, json, text };
}

async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timed out waiting for ${label} (${timeoutMs}ms)${lastErr ? `: ${lastErr.message}` : ''}`);
}

function spawnManaged(cmd, args, opts = {}, label = cmd) {
  const logs = [];
  const spawnOpts = {
    ...opts,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...(process.platform !== 'win32' ? { detached: true } : {}),
  };
  const proc = spawn(cmd, args, spawnOpts);
  const pushLog = (chunk) => {
    logs.push(chunk.toString('utf8'));
    if (logs.length > 200) logs.shift();
  };
  proc.stdout?.on('data', pushLog);
  proc.stderr?.on('data', pushLog);
  const killTree = (sig) => {
    if (!proc.pid) return;
    if (process.platform !== 'win32') {
      try {
        process.kill(-proc.pid, sig);
      // gate-degrade: process group may already have exited
      } catch {}
    }
    try {
      proc.kill(sig);
    // gate-degrade: process may already have exited
    } catch {}
  };
  return {
    proc,
    getLogs: () => logs.join(''),
    stop: async () => {
      if (proc.exitCode === null) {
        killTree('SIGTERM');
        await new Promise((resolve) => {
          const timer = setTimeout(() => {
            killTree('SIGKILL');
            resolve();
          }, 4000);
          proc.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      killTree('SIGKILL');
      proc.stdout?.destroy();
      proc.stderr?.destroy();
      proc.unref();
    },
    label,
  };
}

async function cleanupPreviousInstances(sessionToken) {
  const me = await apiJson(`${CLOUD_URL}/v1/me`, {
    headers: { authorization: `Bearer ${sessionToken}` },
  });
  if (!me.ok || !Array.isArray(me.json?.instances)) return;
  for (const inst of me.json.instances) {
    const res = await apiJson(`${CLOUD_URL}/v1/me/instances/${encodeURIComponent(inst.instanceId)}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${sessionToken}` },
    });
    if (res.ok) {
      console.log(`Cleaned up stale test instance: ${inst.instanceId}`);
    }
  }
}

async function enrollAndStartSidecar(sessionToken, stateDir) {
  console.log('[live-cloud] 2. Minting pre-auth key & enrolling sidecar via plugin up...');
  const pa = await apiJson(`${CLOUD_URL}/v1/auth/pre-auth-keys`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${sessionToken}`,
    },
    body: JSON.stringify({ ttlSec: 600 }),
  });
  assert.equal(pa.status, 200, `Mint pre-auth key failed: ${pa.text}`);
  const keyFile = path.join(stateDir, 'preauth.key');
  fs.writeFileSync(keyFile, pa.json.preAuthKey, 'utf8');

  const upArgs = [
    '-m', 'hermes_flux_relay.cli',
    '--control-plane', CLOUD_URL,
    '--state-dir', stateDir,
    'up',
    '--auth-key-file', keyFile,
    '--gateway-addr', GATEWAY_ADDR,
    '--no-install-plugin',
    ...(SIDECAR_BIN ? ['--sidecar-bin', SIDECAR_BIN] : []),
  ];
  const upRes = spawnSync(PYTHON_BIN, upArgs, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 30_000,
  });
  if (upRes.error) {
    throw upRes.error;
  }
  if (upRes.status !== 0) {
    throw new Error(`plugin up failed (${upRes.status}): ${upRes.stdout}\n${upRes.stderr}`);
  }
  const savedCfg = JSON.parse(fs.readFileSync(path.join(stateDir, 'config.json'), 'utf8'));
  const instanceId = savedCfg.instance_id;
  assert.ok(instanceId, 'Expected instance_id in plugin config.json');
  console.log(`[live-cloud] 3. Enrolled instance ${instanceId}; launching sidecar serve...`);

  const serveArgs = [
    '-m', 'hermes_flux_relay.cli',
    '--control-plane', CLOUD_URL,
    '--state-dir', stateDir,
    'serve',
    '--gateway-addr', GATEWAY_ADDR,
    ...(SIDECAR_BIN ? ['--sidecar-bin', SIDECAR_BIN] : []),
  ];
  const serveProc = spawnManaged(PYTHON_BIN, serveArgs, {}, 'stable-sidecar-serve');

  await waitFor(async () => {
    if (serveProc.proc.exitCode !== null) {
      throw new Error(`Sidecar serve exited early (${serveProc.proc.exitCode}): ${serveProc.getLogs()}`);
    }
    const me = await apiJson(`${CLOUD_URL}/v1/me`, {
      headers: { authorization: `Bearer ${sessionToken}` },
    });
    return me.ok && me.json?.instances?.some((g) => g.instanceId === instanceId && g.online === true);
  }, 30_000, `instance ${instanceId} online on public POP`);
  console.log(`[live-cloud] 4. Instance ${instanceId} online on public POP.`);

  return { instanceId, serveProc };
}

async function runClientBrowserCheck(instanceId) {
  const livePort = await getFreePort();
  const liveProc = spawnManaged(
    process.execPath,
    ['scripts/start-browser-live.mjs'],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: String(livePort),
        FLUX_NO_OPEN_BROWSER: '1',
        FLUX_E2E_SUPPRESS_TELEMETRY_PROMPT: '1',
        FLUX_RELAY_CONTROL_PLANE_URL: CLOUD_URL,
      },
    },
    'browser-live-9120',
  );

  let browser = null;
  try {
    const baseUrl = `http://127.0.0.1:${livePort}`;
    await waitFor(async () => {
      const r = await fetch(`${baseUrl}/`);
      return r.ok;
    }, 20_000, 'browser-live server');

    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const pageErrors = [];
    const consoleErrors = [];
    page.on('pageerror', (err) => {
      pageErrors.push(err?.stack || String(err));
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    const gatewayId = `relay_${instanceId}`;

    try {
      console.log('[live-cloud] 5. Logging into live-cloud via browser UI...');
      await page.goto(`${baseUrl}/?reset=1`);
      await page.getByTestId('gateway-onboarding-flow').waitFor({ state: 'visible', timeout: 20_000 });
      await page.getByTestId('onboard-cloud-entry-btn').click();
      await page.getByTestId('onboard-toggle-auth-mode').click();
      await page.getByTestId('onboard-cloud-email-input').fill(EMAIL);
      await page.getByTestId('onboard-cloud-password-input').fill(PASSWORD);
      await page.getByTestId('onboard-cloud-login-btn').click();
      await page.getByTestId('gateway-onboarding-flow').waitFor({ state: 'detached', timeout: 25_000 });

      console.log('[live-cloud] 6. Reauthenticating relay gateway in Settings...');
      await page.locator('#rail-open-settings-btn').click();
      const dialog = page.getByTestId('settings-dialog');
      await dialog.waitFor({ state: 'visible', timeout: 15_000 });
      await dialog.locator('[data-settings-section="gateway"]').click();

      const reauthBtn = page.getByTestId(`gateway-reauth-btn-${gatewayId}`);
      await waitFor(async () => {
        if (await reauthBtn.isVisible()) return true;
        const connectBtn = page.getByTestId(`gateway-connect-btn-${gatewayId}`);
        if (await connectBtn.isVisible()) await connectBtn.click();
        return await reauthBtn.isVisible();
      }, 35_000, 'gateway reauth button');

      await reauthBtn.click();
      await page.getByTestId(`gateway-reauth-username-${gatewayId}`).fill(GATEWAY_USER);
      await page.getByTestId(`gateway-reauth-password-${gatewayId}`).fill(GATEWAY_PASSWORD);
      await page.getByTestId(`gateway-reauth-submit-${gatewayId}`).click();
      await page.getByTestId('gateway-reauth-dialog').waitFor({ state: 'detached', timeout: 20_000 });

      const activeBadge = page.getByTestId(`gateway-active-route-${gatewayId}`);
      await activeBadge.waitFor({ state: 'visible', timeout: 45_000 });
      const badgeText = (await activeBadge.textContent()) || '';
      assert.match(badgeText, /中继|Relay/i, `Expected Relay active route badge, got "${badgeText}"`);

      console.log('[live-cloud] 7. Sending real chat turn through Relay tunnel...');
      await page.keyboard.press('Escape');
      await page.locator('#rail-gateway-health-btn').waitFor({ state: 'visible', timeout: 20_000 });

      const input = page.locator('#dock-prompt-input');
      await waitFor(() => input.isEnabled(), 25_000, 'prompt input enabled');
      await input.fill('Ping Live Public Cloud E2E');
      await page.locator('#dock-send-btn').click();

      await waitFor(async () => {
        const txt = (await page.locator('#conversation-stream').textContent()) || '';
        return txt.includes('REAL_GW_E2E_OK');
      }, 45_000, 'REAL_GW_E2E_OK reply through live public cloud');

      assert.deepEqual(pageErrors, [], `Unexpected pageerror during Live Public Cloud E2E:\n${pageErrors.join('\n')}`);
      assert.deepEqual(consoleErrors, [], `Unexpected console.error during Live Public Cloud E2E:\n${consoleErrors.join('\n')}`);
      console.log(`✔ Live Public Cloud E2E PASSED (${CLOUD_URL} -> POP -> ${instanceId} -> Gateway)`);
    } catch (err) {
      let gwItemText = '';
      try {
        gwItemText = (await page.getByTestId(`gateway-item-${gatewayId}`).textContent()) || '';
      // gate-degrade: best-effort UI diagnostic capture on failure
      } catch {}
      console.error(`[live-cloud] diagnostics gateway-item=${JSON.stringify(gwItemText)}`);
      if (pageErrors.length > 0) console.error('[live-cloud] pageErrors:\n' + pageErrors.join('\n'));
      if (consoleErrors.length > 0) console.error('[live-cloud] consoleErrors:\n' + consoleErrors.join('\n'));
      console.error('[live-cloud] browser-live logs:\n' + liveProc.getLogs());
      throw err;
    }
  } finally {
    if (browser) {
      try {
        await browser.close();
      // gate-degrade: best-effort browser close on exit
      } catch {}
    }
    await liveProc.stop();
  }
}

async function main() {
  assert.ok(EMAIL && PASSWORD, 'LIVE_CLOUD_EMAIL and LIVE_CLOUD_PASSWORD must be set');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-cloud-smoke-'));
  let sessionToken = '';
  let instanceId = '';
  let serveProc = null;

  try {
    console.log(`[live-cloud] 1. Logging in to ${CLOUD_URL}...`);
    const loginRes = await apiJson(`${CLOUD_URL}/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    });
    assert.equal(loginRes.status, 200, `Login to ${CLOUD_URL} failed: ${loginRes.text}`);
    sessionToken = loginRes.json.sessionToken;

    await cleanupPreviousInstances(sessionToken);
    const enrolled = await enrollAndStartSidecar(sessionToken, tmpDir);
    instanceId = enrolled.instanceId;
    serveProc = enrolled.serveProc;

    await runClientBrowserCheck(instanceId);
  } catch (err) {
    if (serveProc) {
      console.error('[live-cloud] sidecar serve logs:\n' + serveProc.getLogs());
    }
    throw err;
  } finally {
    console.log('[live-cloud] 8. Cleaning up sidecar, test instance, and session...');
    if (serveProc) await serveProc.stop();
    if (sessionToken && instanceId) {
      try {
        await apiJson(`${CLOUD_URL}/v1/me/instances/${encodeURIComponent(instanceId)}`, {
          method: 'DELETE',
          headers: { authorization: `Bearer ${sessionToken}` },
        });
      // gate-degrade: best-effort cleanup on exit
      } catch {}
    }
    if (sessionToken) {
      try {
        await apiJson(`${CLOUD_URL}/v1/auth/logout`, {
          method: 'POST',
          headers: { authorization: `Bearer ${sessionToken}` },
        });
      // gate-degrade: best-effort cleanup on exit
      } catch {}
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error('✖ Live Public Cloud E2E failed:', err);
    process.exit(1);
  });
