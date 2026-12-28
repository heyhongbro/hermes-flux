import { smoothClick, smoothFill } from '../scene-helpers.mjs';

export function getRelayLocalizationExpectations(locale) {
  const isZh = String(locale || '').startsWith('zh');
  return {
    isZh,
    expectedConn: isZh ? '已连接' : 'Connected',
    expectedSummary: isZh ? '已同步' : 'synced Gateways',
    expectedManage: isZh ? '管理' : 'Manage',
  };
}

/**
 * 纯函数：原子校验 Relay 设置页在指定语言下的连通状态、同步摘要、管理按钮与中继徽标。
 */
export function evaluateRelayLocalization({ locale, settingsText = '', badgeText = '' }) {
  const { expectedConn, expectedSummary, expectedManage } = getRelayLocalizationExpectations(locale);
  const text = String(settingsText || '');
  const badge = String(badgeText || '').trim();
  const missing = [];
  if (!text.includes(expectedConn)) missing.push(`conn("${expectedConn}")`);
  if (!text.includes(expectedSummary)) missing.push(`summary("${expectedSummary}")`);
  if (!text.includes(expectedManage)) missing.push(`manage("${expectedManage}")`);
  if (!/(?:中继|Relay)/i.test(badge)) missing.push(`badge("${badge}")`);
  return {
    ok: missing.length === 0,
    missing,
    badge,
    expectedConn,
    expectedSummary,
    expectedManage,
  };
}

async function waitForRelaySettingsReady(page, relayGwId, locale, timeout = 15_000) {
  const { expectedConn, expectedSummary, expectedManage } = getRelayLocalizationExpectations(locale);
  await page.waitForFunction(
    ({ id, conn, summary, manage }) => {
      const dialog = document.querySelector('[data-testid="settings-dialog"]');
      const card = document.querySelector('[data-testid="gateway-cloud-signedin-card"]');
      const badge = document.querySelector(`[data-testid="gateway-active-route-${id}"]`);
      const row = document.querySelector(`[data-testid="gateway-item-${id}"]`);
      if (!dialog || !card || !badge || !row) return false;
      const settingsText = dialog.textContent || '';
      const rowText = row.textContent || '';
      const badgeText = (badge.textContent || '').trim();
      return (
        /(?:中继|Relay)/i.test(badgeText) &&
        rowText.includes(conn) &&
        settingsText.includes(conn) &&
        settingsText.includes(summary) &&
        settingsText.includes(manage)
      );
    },
    { id: relayGwId, conn: expectedConn, summary: expectedSummary, manage: expectedManage },
    { timeout },
  );
}

export default {
  id: 'relay',
  title: 'Cloud Relay & Multi-Gateway Status (Desktop)',
  viewport: { width: 1280, height: 800 },
  isMobile: false,
  locales: ['zh-CN', 'en-US'],
  async run(ctx) {
    const { page, liveUrl, harness, initialConnect, locale, capture } = ctx;
    if (initialConnect) {
      await page.goto(`${liveUrl}/?reset=1`, { waitUntil: 'domcontentloaded' });
      await page.getByTestId('gateway-onboarding-flow').waitFor({ state: 'visible', timeout: 15_000 });
      await smoothClick(page, page.getByTestId('onboard-cloud-entry-btn'));
      await smoothClick(page, page.getByTestId('onboard-toggle-auth-mode'));
      await smoothFill(page, page.getByTestId('onboard-cloud-email-input'), harness.cloudEmail);
      await smoothFill(page, page.getByTestId('onboard-cloud-password-input'), harness.cloudPassword);
      await smoothClick(page, page.getByTestId('onboard-cloud-login-btn'));
      await page.getByTestId('gateway-onboarding-flow').waitFor({ state: 'detached', timeout: 15_000 });
    }
    await smoothClick(page, page.locator('#rail-open-settings-btn'));
    const dialog = page.getByTestId('settings-dialog');
    await dialog.waitFor({ state: 'visible', timeout: 10_000 });
    await smoothClick(page, dialog.locator('[data-settings-section="gateway"]'));
    await page.getByTestId('gateway-settings-panel').waitFor({ state: 'visible', timeout: 10_000 });

    const relayGwId = `relay_${harness.onlineRelayInstanceId || 'inst_preview_online'}`;
    const activeRouteBadge = page.getByTestId(`gateway-active-route-${relayGwId}`);
    const reauthBtn = page.getByTestId(`gateway-reauth-btn-${relayGwId}`);
    if (initialConnect) {
      await activeRouteBadge.or(reauthBtn).first().waitFor({ state: 'visible', timeout: 15_000 });
      if (await reauthBtn.isVisible()) {
        await smoothClick(page, reauthBtn);
        await smoothFill(page, page.getByTestId(`gateway-reauth-username-${relayGwId}`), harness.username);
        await smoothFill(page, page.getByTestId(`gateway-reauth-password-${relayGwId}`), harness.password);
        await smoothClick(page, page.getByTestId(`gateway-reauth-submit-${relayGwId}`));
        await page.getByTestId('gateway-reauth-dialog').waitFor({ state: 'detached', timeout: 15_000 });
      }
    }
    await page.getByTestId('gateway-cloud-signedin-card').waitFor({ state: 'visible', timeout: 15_000 });
    await activeRouteBadge.waitFor({ state: 'visible', timeout: 15_000 });
    await waitForRelaySettingsReady(page, relayGwId, locale, 15_000);

    await capture({
      shotId: 'status',
      label: 'Cloud Relay & Active Route',
      level: 'L1',
      bilingual: true,
      testId: 'gateway-cloud-signedin-card',
      verify: async (p, loc) => {
        // 避免后台 sync 短暂切回 connecting 时出现非原子两步 DOM 读取竞态
        await waitForRelaySettingsReady(p, relayGwId, loc, 5_000).catch(() => {
          // gate-degrade: 超时后继续读取原子快照以输出明确缺失字段诊断
        });
        const snap = await p.evaluate((id) => ({
          settingsText: document.querySelector('[data-testid="settings-dialog"]')?.textContent || '',
          badgeText: document.querySelector(`[data-testid="gateway-active-route-${id}"]`)?.textContent || '',
          rowText: document.querySelector(`[data-testid="gateway-item-${id}"]`)?.textContent || '',
          cardText: document.querySelector('[data-testid="gateway-cloud-signedin-card"]')?.textContent || '',
        }), relayGwId);
        const check = evaluateRelayLocalization({
          locale: loc,
          settingsText: snap.settingsText,
          badgeText: snap.badgeText,
        });
        if (!check.ok) {
          throw new Error(
            `[preview] Relay localization check failed (${loc}): missing=[${check.missing.join(', ')}] badge="${check.badge}" row=${JSON.stringify(snap.rowText.slice(0, 120))} card=${JSON.stringify(snap.cardText.slice(0, 120))}.`,
          );
        }
      },
    });
  },
};
