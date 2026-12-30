import {
  connectDirectInUi,
  smoothClick,
  smoothFill,
  waitForConnPillDetach,
  waitForStableLayout,
} from '../scene-helpers.mjs';

const mobileWorkspaceScene = {
  id: 'mobile',
  title: 'Mobile Workspace & Settings (390x844)',
  viewport: { width: 390, height: 844 },
  isMobile: true,
  locales: ['zh-CN', 'en-US'],
  async run(ctx) {
    const { page, liveUrl, harness, initialConnect, locale, capture } = ctx;
    if (initialConnect) {
      await connectDirectInUi(page, liveUrl, harness, { mobile: true });
    }
    await page.getByTestId('mobile-settings-trigger').waitFor({ state: 'visible', timeout: 15_000 });
    await waitForConnPillDetach(page);
    await waitForStableLayout(page, 'mobile-settings-trigger', 36);
    await capture({
      shotId: 'home',
      label: 'Mobile Home',
      level: 'L1',
      bilingual: true,
      testId: 'mobile-settings-trigger',
    });

    const nonGroupEntity = page
      .locator('.m-entity-row[data-kind="session"], .m-entity-row[data-kind="bot"]')
      .first();
    const targetEntity = (await nonGroupEntity.count()) > 0 ? nonGroupEntity : page.locator('.m-entity-row').first();
    await smoothClick(page, targetEntity);
    await smoothClick(page, page.getByTestId('mobile-stage-open-inspector'));
    await page.getByTestId('mobile-inspector-pane').waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForFunction(() => {
      const firstTab = document.querySelector('[data-testid="mobile-inspector-pane"] [role="tab"]');
      if (!firstTab) return false;
      const label = (firstTab.textContent || '').trim();
      const isSelected = firstTab.getAttribute('aria-selected') === 'true';
      const pane = document.querySelector('[data-testid="mobile-subagents-pane"]');
      if (!isSelected || !/(?:子代理|Agents)/i.test(label) || !pane) return false;
      const r = pane.getBoundingClientRect();
      return r.width > 100 && r.left >= -1 && r.right <= window.innerWidth + 1;
    }, null, { timeout: 15_000 });
    await waitForStableLayout(page, 'mobile-inspector-pane', 36);
    await capture({
      shotId: 'subagents',
      label: 'Mobile Inspector Subagents',
      level: 'L2',
      bilingual: true,
      testId: 'mobile-inspector-pane',
    });

    await page.goto(`${liveUrl}/?shell=mobile`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('mobile-settings-trigger').waitFor({ state: 'visible', timeout: 15_000 });
    await smoothClick(page, page.getByTestId('mobile-settings-trigger'));
    await smoothClick(page, page.getByTestId('mobile-settings-row-gateway'));
    await page.getByTestId('mobile-settings-gateway').waitFor({ state: 'visible', timeout: 10_000 });
    await capture({
      shotId: 'settings-gateway',
      label: 'Mobile Gateway Settings',
      level: 'L1',
      bilingual: true,
      testId: 'mobile-settings-gateway',
      verify: async (p, loc) => {
        const isZh = loc.startsWith('zh');
        const bodyText = await p.evaluate(() => document.body?.innerText || '');
        const expectedTitle = isZh ? '网关连接' : 'Gateway Connection';
        const expectedCloud = 'Hermes Flux Cloud';
        if (!bodyText.includes(expectedTitle) || !bodyText.includes(expectedCloud)) {
          throw new Error(
            `[preview] Mobile settings localization check failed (${loc}): expected "${expectedTitle}" & "${expectedCloud}".`,
          );
        }
      },
    });

    // L3 Mobile (390x844): ProjectDirectoryPicker failed rename 501 CapabilityNotice + preserved draft
    await page.goto(`${liveUrl}/?shell=mobile`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('mobile-settings-trigger').waitFor({ state: 'visible', timeout: 15_000 });
    await smoothClick(page, page.getByTestId('mobile-settings-trigger'));
    await smoothClick(page, page.getByTestId('mobile-settings-row-projects'));
    await smoothClick(page, page.getByTestId('mobile-projects-open-create-btn'));
    await page.getByTestId('create-project-dialog').waitFor({ state: 'visible', timeout: 10_000 });
    const mobileRenameBtn = page.locator('[data-dir-rename="/workspace/reports"]').first();
    await mobileRenameBtn.waitFor({ state: 'visible', timeout: 10_000 });
    // R12-P2-1: Measure both sibling folder rows, sort by rendered top, verify adjacency & shared boundary at 390x844
    const twoRowAudit = await page.evaluate(() => {
      const candidates = ['/workspace/reports', '/workspace/charts'].map((dirPath) => {
        const select = document.querySelector(`[data-dir-select="${dirPath}"]`);
        const expand = document.querySelector(`[data-dir-expand="${dirPath}"]`);
        const create = document.querySelector(`[data-dir-create="${dirPath}"]`);
        const rename = document.querySelector(`[data-dir-rename="${dirPath}"]`);
        if (!select || !expand || !create || !rename) return null;
        const rect = select.getBoundingClientRect();
        const bx = expand.getBoundingClientRect();
        const bc = create.getBoundingClientRect();
        const br = rename.getBoundingClientRect();
        return {
          path: dirPath,
          el: select,
          rect: { top: rect.top, bottom: rect.bottom, left: rect.left, width: rect.width, height: rect.height },
          gapExpToSel: rect.left - bx.right,
          gapCrtToRen: br.left - bc.right,
          afterContents: [select, expand, create, rename].map((el) => getComputedStyle(el, '::after').content),
        };
      });
      if (candidates.some((item) => !item)) return { ok: false, reason: 'missing-row-controls' };
      const sorted = candidates.sort((a, b) => a.rect.top - b.rect.top);
      const [upper, lower] = sorted;
      const centerX = Math.round(upper.rect.left + upper.rect.width / 2);
      const upperEdgeY = Math.floor(upper.rect.bottom) - 1;
      const lowerEdgeY = Math.ceil(lower.rect.top) + 1;
      const upperHit = document.elementsFromPoint(centerX, upperEdgeY);
      const lowerHit = document.elementsFromPoint(centerX, lowerEdgeY);
      const isAdjacent =
        lower.rect.top >= upper.rect.bottom - 1 && lower.rect.top <= upper.rect.bottom + 1;
      return {
        ok: true,
        upperPath: upper.path,
        lowerPath: lower.path,
        upperRect: upper.rect,
        lowerRect: lower.rect,
        isAdjacent,
        minGapExpToSel: Math.min(upper.gapExpToSel, lower.gapExpToSel),
        minGapCrtToRen: Math.min(upper.gapCrtToRen, lower.gapCrtToRen),
        afterContents: [...upper.afterContents, ...lower.afterContents],
        centerX,
        upperEdgeY,
        lowerEdgeY,
        upperEdgeHitsUpper: upperHit.includes(upper.el),
        upperEdgeHitsLower: upperHit.includes(lower.el),
        lowerEdgeHitsLower: lowerHit.includes(lower.el),
        lowerEdgeHitsUpper: lowerHit.includes(upper.el),
      };
    });
    if (
      !twoRowAudit.ok ||
      !twoRowAudit.isAdjacent ||
      twoRowAudit.upperPath !== '/workspace/charts' ||
      twoRowAudit.lowerPath !== '/workspace/reports' ||
      twoRowAudit.upperRect.height < 44 ||
      twoRowAudit.lowerRect.height < 44 ||
      twoRowAudit.minGapExpToSel < 7.5 ||
      twoRowAudit.minGapCrtToRen < 7.5 ||
      twoRowAudit.afterContents.some((c) => c !== 'none') ||
      !twoRowAudit.upperEdgeHitsUpper ||
      twoRowAudit.upperEdgeHitsLower ||
      !twoRowAudit.lowerEdgeHitsLower ||
      twoRowAudit.lowerEdgeHitsUpper
    ) {
      throw new Error(`[preview] Mobile directory shared-boundary hit audit failed: ${JSON.stringify(twoRowAudit)}`);
    }
    console.log(
      `[preview] mobile shared-boundary (${locale}): upper=${twoRowAudit.upperPath} [${twoRowAudit.upperRect.top.toFixed(2)}..${twoRowAudit.upperRect.bottom.toFixed(2)}] @y=${twoRowAudit.upperEdgeY}, lower=${twoRowAudit.lowerPath} [${twoRowAudit.lowerRect.top.toFixed(2)}..${twoRowAudit.lowerRect.bottom.toFixed(2)}] @y=${twoRowAudit.lowerEdgeY}, centerX=${twoRowAudit.centerX}`,
    );
    await page.mouse.click(twoRowAudit.centerX, twoRowAudit.upperEdgeY);
    await page.waitForFunction(
      (expected) => document.getElementById('settings-project-path')?.value === expected,
      twoRowAudit.upperPath,
      { timeout: 5_000 },
    );
    await page.mouse.click(twoRowAudit.centerX, twoRowAudit.lowerEdgeY);
    await page.waitForFunction(
      (expected) => document.getElementById('settings-project-path')?.value === expected,
      twoRowAudit.lowerPath,
      { timeout: 5_000 },
    );
    await smoothClick(page, mobileRenameBtn);
    await smoothFill(page, page.getByTestId('dir-picker-rename-input'), 'reports-mobile');
    await smoothClick(page, page.getByTestId('dir-picker-rename-confirm'));
    await page.getByTestId('dir-picker-capability-notice').waitFor({ state: 'visible', timeout: 10_000 });
    await capture({
      shotId: 'project-rename-notice',
      label: 'Mobile Project Rename 501 Capability Notice (390x844)',
      level: 'L3',
      bilingual: true,
      testId: 'dir-picker-capability-notice',
      verify: async (p, loc) => {
        const draftVal = await p.getByTestId('dir-picker-rename-input').inputValue();
        if (draftVal !== 'reports-mobile') {
          throw new Error(`[preview] Mobile rename draft lost (${loc}): "${draftVal}"`);
        }
      },
    });

    // L3 Mobile (390x844): MobileBotSubpage -> SkillInstallDialog deprecated skills.sh CapabilityNotice (no EmptyState)
    await page.goto(`${liveUrl}/?shell=mobile`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('mobile-hub-menu-trigger').waitFor({ state: 'visible', timeout: 15_000 });
    await smoothClick(page, page.getByTestId('mobile-hub-menu-trigger'));
    await smoothClick(page, page.getByTestId('mobile-hub-menu-bots'));
    await page.getByTestId('mobile-bot-row-skills').waitFor({ state: 'visible', timeout: 15_000 });
    await smoothClick(page, page.getByTestId('mobile-bot-row-skills'));
    await page.getByTestId('bot-skill-install-btn').waitFor({ state: 'visible', timeout: 15_000 });
    await smoothClick(page, page.getByTestId('bot-skill-install-btn'));
    const mobileSkillPage = page.locator('[data-skill-install-dialog="true"]').first();
    await mobileSkillPage.waitFor({ state: 'visible', timeout: 10_000 });
    await smoothFill(page, mobileSkillPage.locator('input').first(), 'skills.sh');
    await smoothClick(page, mobileSkillPage.locator('button[type="submit"]').first());
    await page.getByTestId('skill-hub-capability-notice').waitFor({ state: 'visible', timeout: 10_000 });
    await waitForConnPillDetach(page);
    await capture({
      shotId: 'skills-deprecated-notice',
      label: 'Mobile Skill Hub Deprecated Source Capability Notice (390x844)',
      level: 'L3',
      bilingual: true,
      testId: 'skill-hub-capability-notice',
      verify: async (p, loc) => {
        const noticeTxt = await p.getByTestId('skill-hub-capability-notice').innerText();
        const pageTxt = await p.locator('[data-skill-install-dialog="true"]').first().innerText();
        if (!noticeTxt.includes('skills.sh')) {
          throw new Error(`[preview] Mobile skill deprecated notice missing skills.sh (${loc}): ${noticeTxt}`);
        }
        if (/https?:\/\//i.test(noticeTxt)) {
          throw new Error(`[preview] Mobile skill deprecated notice leaked URL (${loc}): ${noticeTxt}`);
        }
        if (/未找到匹配的技能|No matching skills found/i.test(pageTxt)) {
          throw new Error(`[preview] Mobile skill page rendered EmptyState beneath error notice (${loc}).`);
        }
      },
    });

    // L3 Mobile (390x844): low-gateway-version CapabilityNotice (version Badge + hermes update + compact right-aligned buttons)
    await fetch(`${harness.gatewayUrl}/api/__preview/compat-mode?version=0.20.0`, { method: 'POST' });
    try {
      await page.goto(`${liveUrl}/?shell=mobile`, { waitUntil: 'domcontentloaded' });
      await page.getByTestId('mobile-hub-menu-trigger').waitFor({ state: 'visible', timeout: 15_000 });
      await smoothClick(page, page.getByTestId('mobile-hub-menu-trigger'));
      await smoothClick(page, page.getByTestId('mobile-hub-menu-bots'));
      await page.getByTestId('mobile-bot-row-skills').waitFor({ state: 'visible', timeout: 15_000 });
      await smoothClick(page, page.getByTestId('mobile-bot-row-skills'));
      await page.getByTestId('bot-skill-install-btn').waitFor({ state: 'visible', timeout: 15_000 });
      await smoothClick(page, page.getByTestId('bot-skill-install-btn'));
      await page.getByTestId('skill-hub-capability-notice').waitFor({ state: 'visible', timeout: 10_000 });
      await waitForConnPillDetach(page);
      await capture({
        shotId: 'low-version-notice',
        label: 'Mobile Low Gateway Version Capability Notice (390x844)',
        level: 'L3',
        bilingual: true,
        testId: 'skill-hub-capability-notice',
        verify: async (p, loc) => {
          const notice = p.getByTestId('skill-hub-capability-notice');
          const reason = await notice.getAttribute('data-capability-reason');
          const txt = await notice.innerText();
          if (reason !== 'low-gateway-version') {
            throw new Error(`[preview] Expected low-gateway-version notice (${loc}), got "${reason}"`);
          }
          if (!txt.includes('0.20.0') || !txt.includes('0.21.6') || !txt.includes('hermes update')) {
            throw new Error(`[preview] Mobile low-version notice missing version/hint (${loc}): ${txt}`);
          }
        },
      });
    } finally {
      await fetch(`${harness.gatewayUrl}/api/__preview/compat-mode?version=1.1.2`, { method: 'POST' });
    }

    // L2 Mobile (390x844): GatewaySettingsPanel localized WS handshake rejection diagnostic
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
      await page.goto(`${liveUrl}/?shell=mobile`, { waitUntil: 'domcontentloaded' });
      await page.getByTestId('mobile-settings-trigger').waitFor({ state: 'visible', timeout: 15_000 });
      await smoothClick(page, page.getByTestId('mobile-settings-trigger'));
      await smoothClick(page, page.getByTestId('mobile-settings-row-gateway'));
      await page.getByTestId('gateway-handshake-notice-gw-loopback-reject').waitFor({ state: 'visible', timeout: 15_000 });
      await capture({
        shotId: 'handshake-diagnostic',
        label: 'Mobile Gateway WS Handshake Rejection Notice (390x844)',
        level: 'L2',
        bilingual: true,
        testId: 'gateway-handshake-notice-gw-loopback-reject',
        verify: async (p, loc) => {
          const txt = await p.getByTestId('gateway-handshake-notice-gw-loopback-reject').innerText();
          if (/WS_[A-Z_]+/.test(txt)) {
            throw new Error(`[preview] Mobile handshake notice leaked raw code (${loc}): ${txt}`);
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

const mobileAutomationScene = {
  id: 'mobile-automation',
  title: 'Mobile Automation & Sheets (390x844)',
  viewport: { width: 390, height: 844 },
  isMobile: true,
  locales: ['zh-CN', 'en-US'],
  async run(ctx) {
    const { page, liveUrl, harness, initialConnect, locale, capture } = ctx;
    if (initialConnect) {
      await connectDirectInUi(page, liveUrl, harness, { mobile: true });
    }
    await page.getByTestId('mobile-hub-menu-trigger').waitFor({ state: 'visible', timeout: 15_000 });
    await smoothClick(page, page.getByTestId('mobile-hub-menu-trigger'));
    await smoothClick(page, page.getByTestId('mobile-hub-menu-automation'));
    await page.getByTestId('mobile-automation-screen').waitFor({ state: 'visible', timeout: 15_000 });
    await page.locator('[data-testid^="cron-job-card-"]').first().waitFor({ state: 'visible', timeout: 15_000 });
    await waitForConnPillDetach(page);

    await capture({
      shotId: 'screen',
      label: 'Mobile Automation Screen',
      level: 'L1',
      bilingual: true,
      testId: 'mobile-automation-screen',
      verify: async (p, loc) => {
        const isZh = loc.startsWith('zh');
        const bodyText = await p.evaluate(() => document.body?.innerText || '');
        const expectedTab = isZh ? '定时任务' : 'Schedules';
        const expectedBlueprints = isZh ? '蓝图' : 'Blueprints';
        if (!bodyText.includes(expectedTab) || !bodyText.includes(expectedBlueprints)) {
          throw new Error(`[preview] Mobile automation localization check failed (${loc}).`);
        }
      },
    });
  },
};

export default [mobileWorkspaceScene, mobileAutomationScene];
