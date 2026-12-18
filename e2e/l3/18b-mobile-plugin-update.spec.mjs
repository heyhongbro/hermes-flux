import { test, expect } from './harness/pw.mjs';
import {
  createEphemeralGateway,
  startEphemeralBrowserLive,
} from './harness/ephemeral-gateway-harness.mjs';
import {
  assertLayoutIntegrity,
  assertNoHorizontalOverflow,
  attachPageErrorGuard,
} from './harness/ui-helpers.mjs';

async function connectMobileDirect(page, baseUrl, gw) {
  await page.goto(`${baseUrl}/?shell=mobile&reset=1`);
  await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('onboard-mobile-tab-direct').click();
  await page.getByTestId('onboard-direct-host').fill(gw.baseUrl);
  await page.getByTestId('onboard-direct-user').fill(gw.username);
  await page.getByTestId('onboard-direct-pass').fill(gw.password);
  await page.getByTestId('onboard-connect-btn').click();
  await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId('mobile-settings-trigger')).toBeVisible({ timeout: 15_000 });
}

test.describe('L3 18b · Mobile 390x844 Plugin Update Reminders, SettingField Layout & Raised InlineStrip', () => {
  test('18bA · Mobile Home dot -> Settings badge -> list compact button (44px halo) -> SettingField manage subpage -> raised InlineStrip & one-click update/toast', async ({
    page,
  }) => {
    let mode = 'catalog';
    let installedVersion = '0.1.9';
    const latestVersion = '0.1.10';
    let restartPolls = 0;

    const gw = await createEphemeralGateway({
      tag: 'PU-MOB',
      customRpcHandler: (method, params, replyOk) => {
        if (method !== 'plugins.manage') return false;
        const action = String(params?.action || '');
        if (action === 'list') {
          replyOk({
            plugins: [
              {
                name: 'hermes-flux-relay',
                version: installedVersion,
                source: mode === 'manual' ? 'user' : 'catalog',
                catalog_version: latestVersion,
              },
            ],
          });
          return true;
        }
        if (action === 'check') {
          if (mode === 'manual') {
            replyOk({
              check_results: [
                {
                  name: 'hermes-flux-relay',
                  class: 'manual',
                  current: installedVersion,
                  latest: latestVersion,
                  update_available: true,
                  needs_fixing: 'Manually placed directory requires CLI migration',
                },
              ],
            });
            return true;
          }
          replyOk({
            check_results: [
              {
                name: 'hermes-flux-relay',
                class: 'catalog',
                current: installedVersion,
                latest: latestVersion,
                update_available: mode !== 'up_to_date',
              },
            ],
          });
          return true;
        }
        if (action === 'update') {
          installedVersion = latestVersion;
          mode = 'up_to_date';
          replyOk({
            ok: true,
            unchanged: false,
            gateway_reloaded: false,
            restart_required: true,
          });
          return true;
        }
        return false;
      },
      customHttpHandler: async (req, res, _urlObj, p, ctx) => {
        if (req.method === 'GET' && p === '/api/status') {
          ctx.counts.status += 1;
          ctx.sendJson(res, 200, {
            overall: 'ok',
            gateway_running: true,
            auth_required: true,
            install_id: ctx.installId,
            version: '0.24.0-l3',
            gateway_platforms: { flux_relay: { state: 'connected' } },
          });
          return true;
        }
        if (req.method === 'POST' && p === '/api/gateway/restart') {
          if (!ctx.hasValidCookie(req)) {
            ctx.sendJson(res, 401, { error: 'unauthorized' });
            return true;
          }
          restartPolls = 0;
          ctx.sendJson(res, 200, { ok: true, pid: 778, name: 'gateway-restart' });
          return true;
        }
        if (req.method === 'GET' && p === '/api/actions/gateway-restart/status') {
          if (!ctx.hasValidCookie(req)) {
            ctx.sendJson(res, 401, { error: 'unauthorized' });
            return true;
          }
          restartPolls += 1;
          ctx.sendJson(res, 200, restartPolls === 1 ? { ok: true, running: true } : { ok: true, running: false, exit_code: 0 });
          return true;
        }
        return false;
      },
    });

    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page);

    try {
      await page.route('**/releases/relay/latest/latest.json', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ version: latestVersion, tag: `v${latestVersion}` }),
        });
      });

      await connectMobileDirect(page, live.baseUrl, gw);

      // 1. Mobile Home settings update dot appears
      await expect(page.getByTestId('mobile-settings-update-dot')).toBeVisible({ timeout: 15_000 });
      await page.getByTestId('mobile-settings-trigger').click();

      const waitForMobileNavSettle = async () => {
        await expect
          .poll(
            async () =>
              page.evaluate(() => {
                const scroll = document.querySelector('.m-settings-page__scroll');
                if (!scroll) return false;
                const nodes = [scroll, ...scroll.querySelectorAll('.hf-nav-push')];
                let parent = scroll.parentElement;
                while (parent && parent !== document.body) {
                  if (parent.classList.contains('hf-nav-push')) nodes.push(parent);
                  parent = parent.parentElement;
                }
                return nodes.every((el) => {
                  const anims = typeof el.getAnimations === 'function' ? el.getAnimations({ subtree: false }) : [];
                  return anims.every((a) => a.playState !== 'running');
                });
              }),
            { timeout: 3_000 },
          )
          .toBe(true);
      };

      // 2. Settings Gateway row shows badge
      await expect(page.getByTestId('mobile-settings-gateway-plugin-badge')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('mobile-settings-row-gateway').click();
      await expect(page.getByTestId('gateway-list')).toBeVisible({ timeout: 10_000 });
      await waitForMobileNavSettle();

      // 3. List row compact button <= 36px & ::after touch halo expands >= 44px (-6px inset)
      const listBtn = page.locator('[data-testid^="gateway-plugin-list-update-btn-"]').first();
      await expect(listBtn).toBeVisible({ timeout: 10_000 });
      const btnMetrics = await listBtn.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        const afterStyle = getComputedStyle(el, '::after');
        return {
          height: rect.height,
          afterTop: afterStyle.top,
          afterRight: afterStyle.right,
          afterBottom: afterStyle.bottom,
          afterLeft: afterStyle.left,
        };
      });
      expect(btnMetrics.height).toBeLessThanOrEqual(36);
      expect(btnMetrics.afterTop).toBe('-6px');
      expect(btnMetrics.afterBottom).toBe('-6px');

      // 4. Open Manage subpage -> wait for .hf-nav-push animation settle -> verify SettingField layout
      await page.locator('[data-testid^="gateway-manage-btn-"]').first().click();
      await expect(page.locator('[data-testid^="gateway-manage-subpage-"]')).toBeVisible({ timeout: 10_000 });
      const pluginAnchor = page.locator('[data-settings-anchor="gateway-plugin-update"]');
      await expect(pluginAnchor).toBeVisible();
      await waitForMobileNavSettle();
      await assertLayoutIntegrity(page, '.m-settings-page__scroll', {
        minTextWidthSelectors: [
          { selector: '[data-settings-anchor="gateway-plugin-update"] h3', minWidth: 100, maxHeight: 40 },
        ],
      });
      await assertNoHorizontalOverflow(page);

      // Verify stacked SettingField geometry (controls sit below label, not crushed beside label)
      const stackedLayout = await page.evaluate(() => {
        const anchor = document.querySelector('[data-settings-anchor="gateway-plugin-update"]');
        const label = anchor?.querySelector('label');
        const checkBtn = document.querySelector('[data-testid="gateway-plugin-check-btn"]');
        if (!label || !checkBtn) return null;
        return {
          labelWidth: label.getBoundingClientRect().width,
          labelBottom: label.getBoundingClientRect().bottom,
          btnTop: checkBtn.getBoundingClientRect().top,
        };
      });
      expect(stackedLayout).not.toBeNull();
      expect(stackedLayout.labelWidth).toBeGreaterThanOrEqual(90);
      expect(stackedLayout.btnTop).toBeGreaterThanOrEqual(stackedLayout.labelBottom - 1);

      // 5. Switch to manual_required -> verify visible InlineStrip(surface="raised") contrasts parent card
      mode = 'manual';
      await page.getByTestId('gateway-plugin-check-btn').click();
      const strip = page.getByTestId('gateway-plugin-manual-strip');
      await expect(strip).toBeVisible({ timeout: 10_000 });
      const bgColors = await strip.evaluate((el) => {
        const stripBg = getComputedStyle(el).backgroundColor;
        const parentBg = getComputedStyle(el.parentElement).backgroundColor;
        return { stripBg, parentBg };
      });
      expect(bgColors.stripBg).not.toBe('rgba(0, 0, 0, 0)');
      expect(bgColors.stripBg).not.toBe(bgColors.parentBg);
      await assertNoHorizontalOverflow(page);

      // 6. Switch back to catalog -> one-click update & restart -> toast visible with zero horizontal overflow
      mode = 'catalog';
      await page.getByTestId('gateway-plugin-check-btn').click();
      await expect(page.getByTestId('gateway-plugin-update-btn')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('gateway-plugin-update-btn').click();

      await expect(page.getByTestId('gateway-plugin-status-badge')).toContainText(/已更新|已是最新|Updated|Up to date/i, {
        timeout: 15_000,
      });
      const toast = page.locator('.flux-floating-toast[data-visible="true"]');
      await expect(toast).toBeVisible({ timeout: 10_000 });
      const toastRect = await toast.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, width: r.width };
      });
      expect(toastRect.left).toBeGreaterThanOrEqual(0);
      expect(toastRect.right).toBeLessThanOrEqual(390);
      await assertNoHorizontalOverflow(page);

      // 7. Navigate back cleanly out of Manage subpage & Gateway -> re-entering Gateway stays on list
      await page.getByTestId('mobile-settings-back').click();
      await expect(page.getByTestId('gateway-list')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('mobile-settings-back').click();
      await expect(page.getByTestId('mobile-settings-row-gateway')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('mobile-settings-row-gateway').click();
      await expect(page.locator('[data-testid^="gateway-manage-subpage-"]')).toHaveCount(0);

      guard.assertClean();
    } finally {
      guard.dispose();
      await live.close();
      await gw.close();
    }
  });
});
