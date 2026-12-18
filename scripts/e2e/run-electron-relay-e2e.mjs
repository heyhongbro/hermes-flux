#!/usr/bin/env node
/**
 * Cross-platform Electron Desktop Client Relay-Only E2E Runner.
 * Launches the built Electron main bundle (`packages/desktop/dist/main/index.js`)
 * with Playwright `_electron.launch(...)`, authenticates against an isolated local
 * Relay stack (`startRelayE2EStack`), enters gateway credentials in Settings, and
 * verifies real Noise_IK + IPC `relayRpcOpen` + JSON-RPC connection.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, expect } from '@playwright/test';
import { startRelayE2EStack } from '../../e2e/l3/harness/relay-e2e-stack.mjs';
import { attachPageErrorGuard } from '../../e2e/l3/harness/ui-helpers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');
const MAIN_ENTRY = path.join(REPO_ROOT, 'packages/desktop/dist/main/index.js');

async function main() {
  if (!fs.existsSync(MAIN_ENTRY)) {
    throw new Error(`Built Electron main entry not found: ${MAIN_ENTRY}. Run "npm run build" first.`);
  }

  const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-flux-electron-e2e-'));
  const realControlPlaneUrl = (process.env.E2E_REAL_CONTROL_PLANE_URL || '').trim().replace(/\/+$/, '');
  const useRealBackend = Boolean(realControlPlaneUrl);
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
        ...(Number(process.env.E2E_WAN_MBPS || 0) > 0 ? { wanMbps: Number(process.env.E2E_WAN_MBPS) } : {}),
        ...(Number(process.env.E2E_WAN_RTT_MS || 0) > 0 ? { wanRttMs: Number(process.env.E2E_WAN_RTT_MS) } : {}),
      });
  if (useRealBackend && (!stack.email || !stack.password || !stack.instanceId)) {
    throw new Error('E2E_REAL_EMAIL, E2E_REAL_PASSWORD, and E2E_REAL_INSTANCE_ID are required with E2E_REAL_CONTROL_PLANE_URL');
  }
  let app = null;

  try {
    const launchEnv = {
      ...process.env,
      FLUX_USER_DATA_DIR: tmpUserData,
      FLUX_RELAY_CONTROL_PLANE_URL: stack.controlPlaneUrl,
      FLUX_E2E_SUPPRESS_TELEMETRY_PROMPT: '1',
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
      APPDATA: tmpUserData,
      XDG_CONFIG_HOME: tmpUserData,
      XDG_DATA_HOME: tmpUserData,
      ...(process.platform === 'darwin' ? { HOME: tmpUserData } : {}),
    };
    const launchArgs = [
      MAIN_ENTRY,
      `--user-data-dir=${tmpUserData}`,
      ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []),
    ];

    app = await electron.launch({
      args: launchArgs,
      cwd: REPO_ROOT,
      env: launchEnv,
      timeout: 30_000,
    });

    const page = await app.firstWindow();
    const guard = attachPageErrorGuard(page);
    const gatewayId = `relay_${stack.instanceId}`;

    try {
      await page.waitForLoadState('domcontentloaded');
      await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible({ timeout: 20_000 });

      // 1. Verify preload exposes relayRpcOpen without proxyWebSocketUrl on Electron
      const bridgeShape = await page.evaluate(() => ({
        hasRelayRpcOpen: typeof window.hermesDesktop?.relayRpcOpen === 'function',
        hasProxyWsUrl: typeof window.hermesDesktop?.proxyWebSocketUrl === 'function',
      }));
      assert.equal(bridgeShape.hasRelayRpcOpen, true, 'Electron preload must expose relayRpcOpen');
      assert.equal(bridgeShape.hasProxyWsUrl, false, 'Electron preload must not override WS URL with browser proxy');

      // 2. Cloud password login via real Electron onboarding UI
      await page.getByTestId('onboard-cloud-entry-btn').click();
      await page.getByTestId('onboard-toggle-auth-mode').click();
      await page.getByTestId('onboard-cloud-email-input').fill(stack.email);
      await page.getByTestId('onboard-cloud-password-input').fill(stack.password);

      await guard.allowExpectedHttpErrors(
        { urlPattern: /\/(?:auth|api)\//, statuses: [401] },
        async () => {
          await page.getByTestId('onboard-cloud-login-btn').click();
          await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 20_000 });
        },
      );

      // 3. Open Gateway Settings and supply gateway credentials
      await page.locator('#rail-open-settings-btn').click();
      const dialog = page.getByTestId('settings-dialog');
      await expect(dialog).toBeVisible({ timeout: 10_000 });
      await dialog.locator('[data-settings-section="gateway"]').click();

      const waitForVisibleOrReconnect = async (target) => {
        const reconnectBtn = page.getByTestId(`gateway-connect-btn-${gatewayId}`);
        await expect(async () => {
          if (await target.isVisible()) return;
          if (await reconnectBtn.isVisible()) {
            await reconnectBtn.click();
          }
          await expect(target).toBeVisible({ timeout: 1_500 });
        }).toPass({ timeout: 35_000 });
      };

      const reauthBtn = page.getByTestId(`gateway-reauth-btn-${gatewayId}`);
      await waitForVisibleOrReconnect(reauthBtn);
      await reauthBtn.click();

      if (!useRealBackend) {
        await guard.allowExpectedHttpErrors(
          { urlPattern: /\/auth\/password-login/, statuses: [401] },
          async () => {
            await page.getByTestId(`gateway-reauth-username-${gatewayId}`).fill(stack.gatewayUsername);
            await page.getByTestId(`gateway-reauth-password-${gatewayId}`).fill('wrong-gateway-pass');
            await page.getByTestId(`gateway-reauth-submit-${gatewayId}`).click();
            await expect(page.getByTestId('gateway-reauth-dialog')).toHaveCount(0, { timeout: 15_000 });
            await expect(page.getByTestId(`gateway-item-${gatewayId}`)).toContainText(/401|认证失败|Authentication failed/i, {
              timeout: 15_000,
            });
          },
        );
        await waitForVisibleOrReconnect(reauthBtn);
        await reauthBtn.click();
      }

      await page.getByTestId(`gateway-reauth-username-${gatewayId}`).fill(stack.gatewayUsername);
      await page.getByTestId(`gateway-reauth-password-${gatewayId}`).fill(stack.gatewayPassword);
      await page.getByTestId(`gateway-reauth-submit-${gatewayId}`).click();
      await expect(page.getByTestId('gateway-reauth-dialog')).toHaveCount(0, { timeout: 15_000 });

      // 4. Verify active route & CONNECTED health indicator
      const activeBadge = page.getByTestId(`gateway-active-route-${gatewayId}`);
      await waitForVisibleOrReconnect(activeBadge);
      await expect(activeBadge).toContainText(/中继|Relay/i);

      const closeTelemetryOverlayIfVisible = async () => {
        const telemetryDecline = page.getByTestId('telemetry-consent-decline');
        if (await telemetryDecline.isVisible().catch(() => false)) {
          await telemetryDecline.click();
          await expect(page.getByTestId('telemetry-consent-modal')).toHaveCount(0, { timeout: 5_000 });
        }
      };

      await closeTelemetryOverlayIfVisible();
      await page.keyboard.press('Escape');
      if (await page.getByTestId('settings-dialog').isVisible().catch(() => false)) {
        await closeTelemetryOverlayIfVisible();
        await page.keyboard.press('Escape');
      }
      await expect(page.getByTestId('settings-dialog')).toHaveCount(0, { timeout: 10_000 });
      await expect(page.locator('#rail-gateway-health-btn')).toBeVisible({ timeout: 15_000 });

      const runConcurrentDeliverableAndFileTreeCheck = async () => {
        const relayBaseUrl = `https://${stack.instanceId}.relay.hermes.internal`;
        const candidates = useRealBackend
          ? [
              stack.deliverablePath,
              '/opt/data/deliverables/e2e-deliverable-512k.png',
              '/opt/data/workspace/deliverables/e2e-deliverable-512k.png',
            ].filter(Boolean)
          : [stack.deliverablePath].filter(Boolean);
        return page.evaluate(
          async ({ baseUrl, explicitCandidates }) => {
            const api = window.hermesDesktop;
            let cwd = '/opt/data';
            try {
              const dc = await api.httpProxy({ baseUrl, path: '/api/fs/default-cwd' });
              if (dc && typeof dc.cwd === 'string' && dc.cwd.trim()) cwd = dc.cwd.trim();
            // gate-degrade: fallback to default deliverables dir if gateway omits default-cwd
            } catch {}

            let tree = null;
            for (const treePath of ['/api/files', '/api/fs/list']) {
              try {
                const res = await api.httpProxy({ baseUrl, path: treePath, params: { path: cwd } });
                if (res && Array.isArray(res.entries)) {
                  tree = res;
                  break;
                }
              // gate-degrade: fallback alternate directory list route
              } catch {}
            }

            const allCandidates = [
              ...new Set([
                ...explicitCandidates,
                ...(cwd ? [`${cwd.replace(/\/+$/, '')}/deliverables/e2e-deliverable-512k.png`] : []),
              ]),
            ];
            let dataUrl = '';
            const errors = [];
            for (const p of allCandidates) {
              try {
                const out = await api.httpProxy({ baseUrl, path: '/api/fs/download', params: { path: p } });
                if (typeof out === 'string' && out.startsWith('data:image/png;base64,')) {
                  dataUrl = out;
                  break;
                }
                errors.push(`${p} -> unexpected payload type ${typeof out}`);
              } catch (err) {
                const msg = err && err.message ? err.message : String(err);
                errors.push(`${p} -> ${msg}`);
              }
            }
            if (!dataUrl) {
              throw new Error(`Electron deliverable PNG download failed: ${errors.join(' | ')}`);
            }

            const imgDims = await new Promise((resolve, reject) => {
              const img = new Image();
              img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
              img.onerror = () => reject(new Error('Electron renderer <img> decode failed for deliverable PNG'));
              img.src = dataUrl;
            });
            const approxBytes = Math.floor(((dataUrl.split(',')[1]?.length || 0) * 3) / 4);
            return { cwd, treeCount: tree ? tree.entries.length : -1, approxBytes, imgDims };
          },
          { baseUrl: relayBaseUrl, explicitCandidates: candidates },
        );
      };

      if (useRealBackend) {
        const input = page.locator('#dock-prompt-input');
        const sendBtn = page.locator('#dock-send-btn');
        await expect(input).toBeEnabled({ timeout: 25_000 });
        const mediaPromise = runConcurrentDeliverableAndFileTreeCheck();
        if (stack.mockOpenAiUrl) {
          await expect(async () => {
            await closeTelemetryOverlayIfVisible();
            if (!(await input.inputValue()).includes('Ping Electron Real Fullstack Relay E2E')) {
              await input.fill('Ping Electron Real Fullstack Relay E2E');
            }
            await expect(sendBtn).toBeEnabled({ timeout: 1_500 });
          }).toPass({ timeout: 25_000 });
          await sendBtn.click();
          const [mediaRes] = await Promise.all([
            mediaPromise,
            expect(page.locator('#conversation-stream')).toContainText('REAL_GW_E2E_OK', {
              timeout: 45_000,
            }),
          ]);
          assert.ok(mediaRes.treeCount >= 0, `Expected valid file tree response, got ${JSON.stringify(mediaRes)}`);
          assert.ok(mediaRes.approxBytes >= 500_000, `Expected >= 500KB PNG deliverable, got ${mediaRes.approxBytes}B`);
          assert.ok(mediaRes.imgDims.w > 0 && mediaRes.imgDims.h > 0);
        } else {
          const mediaRes = await mediaPromise;
          assert.ok(mediaRes.treeCount >= 0, `Expected valid file tree response, got ${JSON.stringify(mediaRes)}`);
          assert.ok(mediaRes.approxBytes >= 500_000, `Expected >= 500KB PNG deliverable, got ${mediaRes.approxBytes}B`);
          assert.ok(mediaRes.imgDims.w > 0 && mediaRes.imgDims.h > 0);
        }
        await expect(page.locator('#rail-gateway-health-btn')).not.toContainText(/正在同步中|\bSyncing\b/i, {
          timeout: 15_000,
        });
        console.log(`✔ Electron (${process.platform}) real-backend relay + WAN deliverable E2E passed.`);
      } else {
        // 5. Concurrent 512 KiB deliverable PNG + file tree + streaming echo over Noise_IK WAN tunnel
        const input = page.locator('#dock-prompt-input');
        const sendBtn = page.locator('#dock-send-btn');
        await expect(input).toBeEnabled({ timeout: 25_000 });
        const promptText = 'Ping Electron Standard Relay E2E';
        const mediaPromise = runConcurrentDeliverableAndFileTreeCheck();
        await expect(async () => {
          await closeTelemetryOverlayIfVisible();
          if (!(await input.inputValue()).includes(promptText)) {
            await input.fill(promptText);
          }
          await expect(sendBtn).toBeEnabled({ timeout: 1_500 });
        }).toPass({ timeout: 25_000 });
        await sendBtn.click();
        const [mediaRes] = await Promise.all([
          mediaPromise,
          expect(page.locator('#conversation-stream')).toContainText(
            `L3 Echo [RelayE2E]: ${promptText}`,
            { timeout: 30_000 },
          ),
        ]);
        assert.ok(mediaRes.treeCount >= 0, `Expected valid file tree response, got ${JSON.stringify(mediaRes)}`);
        assert.ok(mediaRes.approxBytes >= 500_000, `Expected >= 500KB PNG deliverable, got ${mediaRes.approxBytes}B`);
        assert.ok(mediaRes.imgDims.w > 0 && mediaRes.imgDims.h > 0);
        await expect(page.locator('#rail-gateway-health-btn')).not.toContainText(/正在同步中|\bSyncing\b/i, {
          timeout: 15_000,
        });

        // 6. Verify real Electron main-process Noise_IK tunnel + HTTP + WS RPC stats
        await expect
          .poll(() => stack.getStats(), { timeout: 15_000 })
          .toMatchObject({
            logins: 1,
            assigns: 1,
            noiseHandshakes: 1,
          });
        const stats = stack.getStats();
        assert.ok(stats.httpRequests >= 2, `Expected >=2 HTTP requests through tunnel, got ${stats.httpRequests}`);
        assert.ok(stats.wsOpens >= 1, `Expected >=1 WS open through tunnel, got ${stats.wsOpens}`);
        assert.ok(stats.wsMessages >= 1, `Expected >=1 WS RPC message through tunnel, got ${stats.wsMessages}`);

        // 7. Verify real OS device metadata registered with Control Plane & grouped Devices UI
        const expectedOsLabel = process.platform === 'darwin' ? 'macOS' : process.platform === 'win32' ? 'Windows' : 'Linux';
        const expectedLabel = `${os.hostname().trim() || 'hermes-desktop'} (${expectedOsLabel})`;
        const expectedOsMajor = os.release().split('.')[0];
        assert.ok(stats.authorizedDevices.length >= 1, 'Expected >=1 authorized device recorded by control plane');
        const initialDev = stats.authorizedDevices.find((d) => d.instanceId === stack.instanceId) ?? stats.authorizedDevices[0];
        const oldDeviceId = initialDev.deviceId;
        assert.match(oldDeviceId, /^[0-9a-f]{24}$/i, `Expected 24-hex per-userId deviceId, got ${oldDeviceId}`);
        assert.equal(initialDev.label, expectedLabel, `Expected Electron device label "${expectedLabel}", got "${initialDev.label}"`);
        assert.notEqual(initialDev.label, 'hermes-desktop');
        assert.equal(initialDev.platform, process.platform);
        if (expectedOsMajor) {
          assert.equal(initialDev.osMajor, expectedOsMajor);
        }

        await page.locator('#rail-open-settings-btn').click();
        await expect(dialog).toBeVisible({ timeout: 10_000 });
        await dialog.locator('[data-settings-section="gateway"]').click();
        await page.getByTestId('gateway-open-devices-btn').click();
        await expect(page.getByTestId('gateway-devices-subpage')).toBeVisible({ timeout: 10_000 });
        const devGroupRow = page.getByTestId(`cloud-device-group-${oldDeviceId}`);
        await expect(devGroupRow).toBeVisible({ timeout: 10_000 });
        await expect(devGroupRow).toContainText(expectedLabel);
        await expect(devGroupRow).toContainText(stack.displayName);
        await page.getByTestId('gateway-subpage-back-btn').click();

        // 8. Simulate 409 DEVICE_ID_CONFLICT, verify no retry spin loop, re-authorize preserves gateway password
        stack.seedDeviceIdConflict(oldDeviceId);
        const authBeforeConflict = stack.getStats().deviceAuthCalls;
        await page.getByTestId(`gateway-row-body-${gatewayId}`).click();
        await page.getByTestId('gateway-manage-disconnect-btn').click();
        await page.getByTestId('gateway-subpage-back-btn').click();

        await guard.allowExpectedHttpErrors(
          { urlPattern: /\/(?:v1\/instances\/.*\/devices|auth\/password-login)/, statuses: [401, 409] },
          async () => {
            await page.getByTestId(`gateway-connect-btn-${gatewayId}`).click();
            const reauthDeviceBtn = page.getByTestId('relay-reauthorize-device-btn').first();
            await expect(reauthDeviceBtn).toBeVisible({ timeout: 15_000 });
            await expect(page.getByTestId('gateway-reauth-dialog')).toHaveCount(0);
            await page.waitForTimeout(1500);
            assert.equal(
              stack.getStats().deviceAuthCalls,
              authBeforeConflict + 1,
              '409 DEVICE_ID_CONFLICT must stop retry spin after 1 attempt',
            );

            await reauthDeviceBtn.click();
            await expect(reauthDeviceBtn).toBeHidden({ timeout: 15_000 });
          },
        );

        await waitForVisibleOrReconnect(page.getByTestId(`gateway-active-route-${gatewayId}`));
        await expect(page.getByTestId(`gateway-active-route-${gatewayId}`)).toContainText(/中继|Relay/i);

        const postReauthStats = stack.getStats();
        const rotatedDev = postReauthStats.authorizedDevices.find(
          (d) => d.instanceId === stack.instanceId && d.deviceId !== oldDeviceId,
        );
        assert.ok(rotatedDev, 'Expected new rotated deviceId registered after 409 re-authorization');
        assert.match(rotatedDev.deviceId, /^[0-9a-f]{24}$/i);
        assert.equal(rotatedDev.label, expectedLabel);
        assert.equal(rotatedDev.platform, process.platform);

        await closeTelemetryOverlayIfVisible();
        await page.keyboard.press('Escape');
        if (await page.getByTestId('settings-dialog').isVisible().catch(() => false)) {
          await closeTelemetryOverlayIfVisible();
          await page.keyboard.press('Escape');
        }
        await expect(page.getByTestId('settings-dialog')).toHaveCount(0, { timeout: 10_000 });
        await expect.poll(() => stack.getStats().wsOpens, { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
        await expect(page.locator('#rail-gateway-health-btn')).not.toContainText(/正在同步中|\bSyncing\b|Connecting/i, {
          timeout: 15_000,
        });

        const postReauthPrompt = 'Ping Electron After 409 Reauth';
        await expect(input).toBeEnabled({ timeout: 25_000 });
        const submitPostReauth = async () => {
          await closeTelemetryOverlayIfVisible();
          if (!(await input.inputValue()).includes(postReauthPrompt)) {
            await input.fill(postReauthPrompt);
          }
          await expect(sendBtn).toBeEnabled({ timeout: 2_500 });
          await sendBtn.click();
        };
        await expect(submitPostReauth).toPass({ timeout: 25_000 });
        try {
          await expect(page.locator('#conversation-stream')).toContainText(
            `L3 Echo [RelayE2E]: ${postReauthPrompt}`,
            { timeout: 12_000 },
          );
        } catch {
          await expect(submitPostReauth).toPass({ timeout: 15_000 });
          await expect(page.locator('#conversation-stream')).toContainText(
            `L3 Echo [RelayE2E]: ${postReauthPrompt}`,
            { timeout: 25_000 },
          );
        }
        console.log(`✔ Electron (${process.platform}) relay-only + device identity + 409 re-auth E2E passed:`, postReauthStats);
      }

      guard.assertClean();
    } finally {
      guard.dispose();
    }
  } finally {
    if (app) {
      await Promise.race([
        app.close().catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 5_000)),
      ]);
      try { app.process()?.kill('SIGKILL'); } catch {}
    }
    await stack.close();
    fs.rmSync(tmpUserData, { recursive: true, force: true });
  }
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error('✖ Electron relay-only E2E failed:', err);
    process.exit(1);
  });
