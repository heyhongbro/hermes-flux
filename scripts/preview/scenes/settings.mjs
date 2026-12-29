import { connectDirectInUi, smoothClick, smoothFill } from '../scene-helpers.mjs';

export default {
  id: 'settings',
  title: 'Settings & Gateway Configuration (Desktop)',
  viewport: { width: 1280, height: 800 },
  isMobile: false,
  locales: ['zh-CN', 'en-US'],
  async run(ctx) {
    const { page, liveUrl, harness, initialConnect, capture } = ctx;
    if (initialConnect) {
      await connectDirectInUi(page, liveUrl, harness);
    }
    await smoothClick(page, page.locator('#rail-open-settings-btn'));
    const dialog = page.getByTestId('settings-dialog');
    await dialog.waitFor({ state: 'visible', timeout: 10_000 });
    await smoothClick(page, dialog.locator('[data-settings-section="gateway"]'));
    await page.getByTestId('gateway-settings-panel').waitFor({ state: 'visible', timeout: 10_000 });

    await capture({
      shotId: 'gateway',
      label: 'Gateway Settings Dialog',
      level: 'L1',
      bilingual: true,
      testId: 'gateway-settings-panel',
      verify: async (p, loc) => {
        const isZh = loc.startsWith('zh');
        const settingsText = await p.evaluate(() => document.querySelector('[data-testid="settings-dialog"]')?.textContent || '');
        const expectedManage = isZh ? '管理' : 'Manage';
        const expectedSection = isZh ? '网关' : 'Gateway';
        if (!settingsText.includes(expectedManage) || !settingsText.includes(expectedSection)) {
          throw new Error(`[preview] Settings localization check failed (${loc}).`);
        }
      },
    });

    // L3: Failed remote rename (HTTP 501 atomic_rename_unsupported) CapabilityNotice + preserved draft
    await smoothClick(page, dialog.locator('[data-settings-section="projects"]'));
    await smoothClick(page, page.getByTestId('settings-project-open-create-btn'));
    await page.getByTestId('create-project-dialog').waitFor({ state: 'visible', timeout: 10_000 });
    const renameTrigger = page.locator('[data-dir-rename="/workspace/reports"]').first();
    await renameTrigger.waitFor({ state: 'visible', timeout: 10_000 });
    await smoothClick(page, renameTrigger);
    await smoothFill(page, page.getByTestId('dir-picker-rename-input'), 'reports-v2');
    await smoothClick(page, page.getByTestId('dir-picker-rename-confirm'));
    await page.getByTestId('dir-picker-capability-notice').waitFor({ state: 'visible', timeout: 10_000 });
    await capture({
      shotId: 'project-rename-notice',
      label: 'Project Rename 501 Capability Notice (Desktop)',
      level: 'L3',
      bilingual: true,
      testId: 'dir-picker-capability-notice',
      verify: async (p, loc) => {
        const noticeText = await p.getByTestId('dir-picker-capability-notice').innerText();
        const draftVal = await p.getByTestId('dir-picker-rename-input').inputValue();
        if (draftVal !== 'reports-v2') {
          throw new Error(`[preview] Rename draft was not preserved (${loc}): got "${draftVal}".`);
        }
        const expected = loc.startsWith('zh') ? '原子重命名' : 'atomic rename';
        if (!noticeText.toLowerCase().includes(expected.toLowerCase())) {
          throw new Error(`[preview] Rename capability notice localization mismatch (${loc}): ${noticeText}`);
        }
      },
    });
    await smoothClick(page, page.getByTestId('create-project-dialog').locator('button', { hasText: /取消|Cancel/i }).first());

    // L3: SkillInstallDialog deprecated skills.sh RPC rejection CapabilityNotice (no raw URL)
    await smoothClick(page, dialog.locator('[data-settings-section="agents"]'));
    const skillsTab = dialog.locator('[role="tab"]', { hasText: /技能|Skills/i }).first();
    await skillsTab.waitFor({ state: 'visible', timeout: 10_000 });
    await smoothClick(page, skillsTab);
    await smoothClick(page, page.getByTestId('bot-skill-install-btn'));
    const skillSubpage = dialog.locator('[data-bot-subpage="skill-add"]');
    await skillSubpage.waitFor({ state: 'visible', timeout: 10_000 });
    await smoothFill(page, skillSubpage.locator('input').first(), 'skills.sh');
    await smoothClick(page, skillSubpage.locator('button[type="submit"]').first());
    await page.getByTestId('skill-hub-capability-notice').waitFor({ state: 'visible', timeout: 10_000 });
    await capture({
      shotId: 'skills-deprecated-notice',
      label: 'Skill Hub Deprecated Source Capability Notice (Desktop)',
      level: 'L3',
      bilingual: true,
      testId: 'skill-hub-capability-notice',
      verify: async (p, loc) => {
        const txt = await p.getByTestId('skill-hub-capability-notice').innerText();
        const subTxt = await p.locator('[data-bot-subpage="skill-add"]').first().innerText();
        if (!txt.includes('skills.sh')) {
          throw new Error(`[preview] Skill capability notice missing skills.sh (${loc}): ${txt}`);
        }
        if (/https?:\/\//i.test(txt)) {
          throw new Error(`[preview] Skill capability notice leaked raw URL (${loc}): ${txt}`);
        }
        if (/未找到匹配的技能|No matching skills found/i.test(subTxt)) {
          throw new Error(`[preview] Skill dialog rendered EmptyState beneath error notice (${loc}).`);
        }
      },
    });

    // L2: GatewaySettingsPanel localized WS handshake rejection diagnostic (never raw WS_* code)
    if (harness.loopbackRejectUrl) {
      await page.evaluate((rejectUrl) => {
        const raw = localStorage.getItem('hermes_flux_gateways_v1');
        const list = raw ? JSON.parse(raw) : [];
        if (!list.some((g) => g.id === 'gw-loopback-reject')) {
          list.push({
            id: 'gw-loopback-reject',
            name: 'Loopback Dev',
            url: rejectUrl,
            enabled: true,
            routeKind: 'direct',
          });
          localStorage.setItem('hermes_flux_gateways_v1', JSON.stringify(list));
        }
      }, harness.loopbackRejectUrl);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await smoothClick(page, page.locator('#rail-open-settings-btn'));
      await page.getByTestId('settings-dialog').waitFor({ state: 'visible', timeout: 10_000 });
      await smoothClick(page, page.getByTestId('settings-dialog').locator('[data-settings-section="gateway"]'));
      await page.getByTestId('gateway-handshake-notice-gw-loopback-reject').waitFor({ state: 'visible', timeout: 15_000 });
      await capture({
        shotId: 'handshake-diagnostic',
        label: 'Gateway WS Handshake Rejection Notice (Desktop)',
        level: 'L2',
        bilingual: true,
        testId: 'gateway-handshake-notice-gw-loopback-reject',
        verify: async (p, loc) => {
          const txt = await p.getByTestId('gateway-handshake-notice-gw-loopback-reject').innerText();
          if (/WS_[A-Z_]+/.test(txt)) {
            throw new Error(`[preview] Handshake notice leaked raw code (${loc}): ${txt}`);
          }
          if (!/Origin/i.test(txt)) {
            throw new Error(`[preview] Handshake notice missing Origin guidance (${loc}): ${txt}`);
          }
        },
      });
      await page.evaluate(() => {
        const raw = localStorage.getItem('hermes_flux_gateways_v1');
        if (!raw) return;
        const list = JSON.parse(raw).filter((g) => g.id !== 'gw-loopback-reject');
        localStorage.setItem('hermes_flux_gateways_v1', JSON.stringify(list));
      });
    }
  },
};
