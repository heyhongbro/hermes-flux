import { test, expect } from './harness/pw.mjs';
import {
  createEphemeralCloudPlane,
  createEphemeralGateway,
  startEphemeralBrowserLive,
} from './harness/ephemeral-gateway-harness.mjs';
import {
  assertNoHorizontalOverflow,
  attachPageErrorGuard,
} from './harness/ui-helpers.mjs';

test.describe('L3 01 · Onboarding & Headless UI Geometry (Desktop + Mobile)', () => {
  let gw;
  let cloud;
  let live;

  test.beforeAll(async () => {
    gw = await createEphemeralGateway({ tag: 'Onboard' });
    cloud = await createEphemeralCloudPlane();
    live = await startEphemeralBrowserLive({ controlPlaneUrl: cloud.baseUrl });
  });

  test.afterAll(async () => {
    await live?.close();
    await gw?.close();
    await cloud?.close();
  });

  test('Desktop (1280x800): fullscreen 50/50 split, hidden workspace, top-right Settings overlay, strict http/https URL, and direct/Cloud onboarding', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'mobile', 'desktop viewport test');
    const guard = attachPageErrorGuard(page);
    let proxyRequests = 0;
    const onReq = (req) => {
      if (/\/__gw\/(?:auth|proxy)/.test(req.url())) {
        proxyRequests += 1;
      }
    };
    page.on('request', onReq);
    try {
      await page.goto(`${live.baseUrl}/?reset=1`);
      await expect(page.getByTestId('desktop-onboarding-page')).toBeVisible();
      await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible();
      await assertNoHorizontalOverflow(page);

      // 1. Fullscreen coverage + workspace hidden + elementFromPoint verification
      const pageBox = await page.getByTestId('desktop-onboarding-page').boundingBox();
      expect(pageBox).toBeTruthy();
      expect(pageBox.x).toBe(0);
      expect(pageBox.y).toBe(0);
      expect(Math.abs(pageBox.width - 1280)).toBeLessThanOrEqual(1);
      expect(Math.abs(pageBox.height - 800)).toBeLessThanOrEqual(1);

      const domGeometry = await page.evaluate(() => {
        const htmlAttr = document.documentElement.getAttribute('data-desktop-onboarding');
        const hiddenSelectors = [
          '#react-titlebar-host',
          '.flux-body-container',
          '#flux-left-rail',
          '#flux-inspector-pod',
          '.inspector-vertical-rail',
        ];
        const hiddenStyles = hiddenSelectors.map((sel) => {
          const el = document.querySelector(sel);
          if (!el) return { sel, missing: true };
          const cs = getComputedStyle(el);
          return { sel, missing: false, visibility: cs.visibility, pointerEvents: cs.pointerEvents };
        });
        const hitPoints = [
          [100, 24],
          [100, 400],
          [1260, 400],
        ].map(([x, y]) => {
          const hit = document.elementFromPoint(x, y);
          return {
            x,
            y,
            insideOnboarding: Boolean(hit?.closest('[data-testid="desktop-onboarding-page"]')),
          };
        });
        const card = document.querySelector('.hf-onboard-split-card');
        const left = document.querySelector('.hf-onboard-split-left');
        const right = document.querySelector('.hf-onboard-split-right');
        const cardCs = card ? getComputedStyle(card) : null;
        const rightCs = right ? getComputedStyle(right) : null;
        return {
          htmlAttr,
          hiddenStyles,
          hitPoints,
          leftRect: left?.getBoundingClientRect().toJSON() ?? null,
          rightRect: right?.getBoundingClientRect().toJSON() ?? null,
          cardStyle: cardCs
            ? {
                borderRadius: cardCs.borderRadius,
                boxShadow: cardCs.boxShadow,
                borderTopWidth: cardCs.borderTopWidth,
              }
            : null,
          rightBorderLeft: rightCs ? parseFloat(rightCs.borderLeftWidth || '0') : 0,
        };
      });

      expect(domGeometry.htmlAttr).toBe('true');
      for (const st of domGeometry.hiddenStyles) {
        expect(st.missing, `Expected workspace element ${st.sel} in DOM`).toBe(false);
        expect(st.visibility, `${st.sel} must be hidden during desktop onboarding`).toBe('hidden');
        expect(st.pointerEvents, `${st.sel} must have pointer-events: none`).toBe('none');
      }
      for (const pt of domGeometry.hitPoints) {
        expect(pt.insideOnboarding, `Point (${pt.x},${pt.y}) must hit desktop-onboarding-page`).toBe(true);
      }

      // 2. Full-bleed 50/50 split verification
      expect(domGeometry.leftRect).toBeTruthy();
      expect(domGeometry.rightRect).toBeTruthy();
      expect(domGeometry.leftRect.x).toBe(0);
      expect(domGeometry.leftRect.y).toBe(0);
      expect(Math.abs(domGeometry.leftRect.height - 800)).toBeLessThanOrEqual(2);
      expect(domGeometry.rightRect.y).toBe(0);
      expect(Math.abs(domGeometry.rightRect.height - 800)).toBeLessThanOrEqual(2);
      expect(Math.abs((domGeometry.rightRect.x + domGeometry.rightRect.width) - 1280)).toBeLessThanOrEqual(2);
      expect(Math.abs(domGeometry.leftRect.width - domGeometry.rightRect.width)).toBeLessThanOrEqual(2);
      expect(Math.abs((domGeometry.leftRect.x + domGeometry.leftRect.width) - domGeometry.rightRect.x)).toBeLessThanOrEqual(2);
      expect(domGeometry.cardStyle.borderRadius).toBe('0px');
      expect(domGeometry.cardStyle.boxShadow).toBe('none');
      expect(domGeometry.cardStyle.borderTopWidth).toBe('0px');
      expect(domGeometry.rightBorderLeft).toBeGreaterThanOrEqual(1);

      // Verify both primary CTA buttons fit inside viewport
      for (const id of ['onboard-connect-btn', 'onboard-cloud-entry-btn']) {
        const box = await page.getByTestId(id).boundingBox();
        expect(box).toBeTruthy();
        expect(box.x + box.width).toBeLessThanOrEqual(1280);
      }

      // 3. No protocol dropdown, empty initial input with http/https placeholder, preserves draft across Settings modal
      const onboardingPage = page.getByTestId('desktop-onboarding-page');
      await expect(
        onboardingPage.locator('[data-testid="onboard-direct-proto"], [data-atom="select"], select, [role="combobox"]'),
      ).toHaveCount(0);
      const hostInput = page.getByTestId('onboard-direct-host');
      await expect(hostInput).toHaveValue('');
      const placeholder = await hostInput.getAttribute('placeholder');
      expect(placeholder).toContain('http://');
      expect(placeholder).toContain('https://');
      await hostInput.fill('http://draft.local:9119');

      // 4. Top-right subtle Settings icon opens SettingsModal ABOVE fullscreen onboarding; supports lang & theme switches
      const settingsBtn = page.getByTestId('desktop-onboarding-settings-btn');
      const settingsBtnBox = await settingsBtn.boundingBox();
      expect(settingsBtnBox).toBeTruthy();
      expect(settingsBtnBox.x).toBeGreaterThan(1000);
      expect(settingsBtnBox.y).toBeLessThan(60);
      await settingsBtn.click();

      const settingsDlg = page.getByTestId('settings-dialog');
      await expect(settingsDlg).toBeVisible();
      const overlayCheck = await page.evaluate(() => {
        const dlg = document.querySelector('[data-testid="settings-dialog"]');
        const rect = dlg?.getBoundingClientRect();
        const centerHit = rect
          ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
          : null;
        const cornerHit = document.elementFromPoint(16, 16);
        return {
          centerInDialog: Boolean(centerHit?.closest('[data-testid="settings-dialog"]')),
          cornerInOverlay: Boolean(cornerHit?.closest('[data-slot="dialog-overlay"]')),
          cornerInOnboarding: Boolean(cornerHit?.closest('[data-testid="desktop-onboarding-page"]')),
        };
      });
      expect(overlayCheck.centerInDialog).toBe(true);
      expect(overlayCheck.cornerInOverlay).toBe(true);
      expect(overlayCheck.cornerInOnboarding).toBe(false);

      // Switch language EN -> verify onboarding heading live-translates -> switch back ZH
      const enBtn = settingsDlg.getByRole('button', { name: 'English' });
      await enBtn.click();
      await expect(page.getByTestId('desktop-onboarding-page')).toContainText('Connect to Hermes Gateway');
      const zhBtn = settingsDlg.getByRole('button', { name: '简体中文' });
      await zhBtn.click();
      await expect(page.getByTestId('desktop-onboarding-page')).toContainText('连接到 Hermes Gateway');

      // Switch theme to light skin -> verify light appearance & background on onboarding -> switch back dark
      const readCloudCtaParity = async () =>
        page.evaluate(() => {
          const cta = document.querySelector('[data-testid="onboard-cloud-entry-btn"]');
          if (!cta) return null;
          const probe = document.createElement('button');
          probe.type = 'button';
          probe.className = 'btn-tint-primary';
          probe.style.visibility = 'hidden';
          probe.style.position = 'fixed';
          probe.style.pointerEvents = 'none';
          document.body.appendChild(probe);
          try {
            const ctaCs = getComputedStyle(cta);
            const probeCs = getComputedStyle(probe);
            return {
              backgroundImage: ctaCs.backgroundImage,
              boxShadow: ctaCs.boxShadow,
              backgroundColor: ctaCs.backgroundColor,
              color: ctaCs.color,
              probeBackgroundColor: probeCs.backgroundColor,
              probeColor: probeCs.color,
            };
          } finally {
            probe.remove();
          }
        });

      await settingsDlg.locator('[data-settings-section="appearance"]').click();
      await settingsDlg.locator('[data-theme-option="jade-white"]').click();
      await expect(page.locator('html')).toHaveAttribute('data-appearance', 'light');
      const lightBg = await page.getByTestId('desktop-onboarding-page').evaluate((el) => getComputedStyle(el).backgroundColor);
      expect(lightBg).toMatch(/rgb\(\s*24[0-9]/);
      const lightCta = await readCloudCtaParity();
      expect(lightCta).not.toBeNull();
      expect(lightCta.backgroundImage).toBe('none');
      expect(lightCta.boxShadow).toBe('none');
      expect(lightCta.backgroundColor).toBe(lightCta.probeBackgroundColor);
      expect(lightCta.color).toBe(lightCta.probeColor);

      await settingsDlg.locator('[data-theme-option="obsidian-gold"]').click();
      await expect(page.locator('html')).toHaveAttribute('data-appearance', 'dark');
      const darkCta = await readCloudCtaParity();
      expect(darkCta).not.toBeNull();
      expect(darkCta.backgroundImage).toBe('none');
      expect(darkCta.boxShadow).toBe('none');
      expect(darkCta.backgroundColor).toBe(darkCta.probeBackgroundColor);
      expect(darkCta.color).toBe(darkCta.probeColor);
      expect(darkCta.backgroundColor).toBe('rgb(238, 238, 242)');
      expect(darkCta.color).toBe('rgb(22, 23, 27)');

      await page.keyboard.press('Escape');
      await expect(settingsDlg).toHaveCount(0);
      await expect(page.getByTestId('desktop-onboarding-page')).toBeVisible();
      await expect(hostInput).toHaveValue('http://draft.local:9119');

      // 5. Narrow desktop viewports <= 820px (and <= 768px fixed-rail threshold) stack cleanly with hidden workspace
      for (const w of [800, 760]) {
        await page.setViewportSize({ width: w, height: 800 });
        if (w <= 768) {
          await page.keyboard.press('ControlOrMeta+b');
        }
        const narrowState = await page.evaluate(() => {
          const left = document.querySelector('.hf-onboard-split-left')?.getBoundingClientRect();
          const right = document.querySelector('.hf-onboard-split-right')?.getBoundingClientRect();
          const rail = document.querySelector('#flux-left-rail');
          const railCs = rail ? getComputedStyle(rail) : null;
          const hiddenBodies = Array.from(document.querySelectorAll('.flux-grouped-section__body')).every(
            (el) => getComputedStyle(el).visibility === 'hidden' && getComputedStyle(el).pointerEvents === 'none',
          );
          const hit = document.elementFromPoint(100, 400);
          return {
            leftY: left?.y ?? 0,
            rightY: right?.y ?? 0,
            railHidden: Boolean(railCs && railCs.visibility === 'hidden' && railCs.pointerEvents === 'none'),
            hiddenBodies,
            hitOnboarding: Boolean(hit && hit.closest('[data-testid="desktop-onboarding-page"]')),
          };
        });
        expect(narrowState.leftY).toBeLessThan(narrowState.rightY);
        expect(narrowState.railHidden).toBe(true);
        expect(narrowState.hiddenBodies).toBe(true);
        expect(narrowState.hitOnboarding).toBe(true);
        await assertNoHorizontalOverflow(page);
      }
      await page.setViewportSize({ width: 1280, height: 800 });

      // 6. Bare host without scheme MUST error and send ZERO probes (even with valid creds filled)
      const beforeCounts = gw.getRequestCounts();
      const proxyBefore = proxyRequests;
      await hostInput.fill(gw.baseUrl.replace(/^https?:\/\//, ''));
      await page.getByTestId('onboard-direct-user').fill(gw.username);
      await page.getByTestId('onboard-direct-pass').fill(gw.password);
      await page.getByTestId('onboard-connect-btn').click();
      const feedback = page.getByTestId('onboard-direct-feedback');
      await expect(feedback).toBeVisible();
      await expect(feedback).toContainText('http://');
      await expect(feedback).toContainText('https://');
      await expect(hostInput).toHaveAttribute('aria-invalid', 'true');
      await expect(page.getByTestId('desktop-onboarding-page')).toBeVisible();
      const afterCounts = gw.getRequestCounts();
      expect(proxyRequests).toBe(proxyBefore);
      expect(afterCounts.status).toBe(beforeCounts.status);
      expect(afterCounts.login).toBe(beforeCounts.login);
      expect(afterCounts.httpRequests.length).toBe(beforeCounts.httpRequests.length);

      // 7. ws:// warning & conversion refills full http:// URL
      await hostInput.fill('ws://127.0.0.1:9119');
      await expect(page.getByTestId('onboard-ws-warning')).toBeVisible();
      await page.getByTestId('onboard-convert-ws-btn').click();
      await expect(hostInput).toHaveValue('http://127.0.0.1:9119');
      await expect(page.getByTestId('onboard-ws-warning')).toHaveCount(0);

      // 8. Invalid password keeps user on onboarding with explicit feedback
      await hostInput.fill(gw.baseUrl);
      await page.getByTestId('onboard-direct-user').fill(gw.username);
      await page.getByTestId('onboard-direct-pass').fill('wrong-password');
      await guard.allowExpectedHttpErrors(
        { urlPattern: /\/(?:__gw\/auth|auth\/password-login)/, statuses: [401] },
        async () => {
          await page.getByTestId('onboard-connect-btn').click();
          await expect(page.getByTestId('onboard-direct-feedback')).toBeVisible({ timeout: 10_000 });
        },
      );
      await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible();

      // 9. Cloud password login -> centered sub-screens over fullscreen canvas -> Skip opens Settings -> close returns
      await page.getByTestId('onboard-cloud-entry-btn').click();
      await expect(page.getByTestId('onboard-cloud-auth')).toBeVisible();
      const cloudCardBox = await page.locator('.hf-onboard-center-card').boundingBox();
      expect(cloudCardBox).toBeTruthy();
      expect(Math.abs((cloudCardBox.x + cloudCardBox.width / 2) - 640)).toBeLessThanOrEqual(6);
      await page.getByTestId('onboard-back-direct-btn').click();
      await expect(page.locator('.hf-onboard-split-card')).toBeVisible();

      await page.getByTestId('onboard-cloud-entry-btn').click();
      await page.getByTestId('onboard-toggle-auth-mode').click();
      await page.getByTestId('onboard-cloud-email-input').fill('l3-desktop@example.com');
      await page.getByTestId('onboard-cloud-password-input').fill(cloud.password);
      await page.getByTestId('onboard-cloud-login-btn').click();
      await expect(page.getByTestId('onboard-plugin-wizard')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('onboard-wizard-skip-btn').click();
      await expect(settingsDlg).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(settingsDlg).toHaveCount(0);
      await expect(page.getByTestId('desktop-onboarding-page')).toBeVisible();

      // 10. Valid direct connect enters Desktop workspace cleanly & restores full workspace interactivity
      await page.goto(`${live.baseUrl}/?reset=1`);
      await page.getByTestId('onboard-direct-host').fill(gw.baseUrl);
      await page.getByTestId('onboard-direct-user').fill(gw.username);
      await page.getByTestId('onboard-direct-pass').fill(gw.password);
      await page.getByTestId('onboard-connect-btn').click();
      await expect(page.getByTestId('desktop-onboarding-page')).toHaveCount(0, { timeout: 15_000 });
      await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 15_000 });

      const restored = await page.evaluate(() => {
        const htmlAttr = document.documentElement.getAttribute('data-desktop-onboarding');
        const restoredSelectors = [
          '#react-titlebar-host',
          '.flux-body-container',
          '#flux-left-rail',
          '#flux-inspector-pod',
          '.inspector-vertical-rail',
        ];
        const styles = restoredSelectors.map((sel) => {
          const el = document.querySelector(sel);
          if (!el) return { sel, missing: true };
          const cs = getComputedStyle(el);
          return {
            sel,
            missing: false,
            collapsed: el.classList.contains('inspector-collapsed'),
            visibility: cs.visibility,
            pointerEvents: cs.pointerEvents,
          };
        });
        const dockEl = document.querySelector('#dock-prompt-input');
        const dockRect = dockEl?.getBoundingClientRect();
        const dockHit = dockRect
          ? document.elementFromPoint(dockRect.left + dockRect.width / 2, dockRect.top + dockRect.height / 2)
          : null;
        return {
          htmlAttr,
          styles,
          dockClickable: Boolean(dockHit && (dockHit === dockEl || dockHit.closest('#dock-prompt-input'))),
        };
      });
      expect(restored.htmlAttr).toBeNull();
      for (const st of restored.styles) {
        expect(st.missing).toBe(false);
        expect(st.visibility).toBe('visible');
        if (st.sel !== '#flux-inspector-pod' || !st.collapsed) {
          expect(st.pointerEvents).not.toBe('none');
        }
      }
      expect(restored.dockClickable).toBe(true);
      await page.locator('#dock-prompt-input').click();
      await assertNoHorizontalOverflow(page);
      guard.assertClean();
    } finally {
      page.off('request', onReq);
      guard.dispose();
    }
  });

  test('Mobile (390x844 ?shell=mobile): tabbed onboarding, 44px touch targets, strict http/https URL, invalid credentials rejection, direct connect, and session entry without overflow', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile', 'mobile viewport test');
    const guard = attachPageErrorGuard(page);
    let proxyRequests = 0;
    const onReq = (req) => {
      if (/\/__gw\/(?:auth|proxy)/.test(req.url())) {
        proxyRequests += 1;
      }
    };
    page.on('request', onReq);
    try {
      await page.goto(`${live.baseUrl}/?shell=mobile&reset=1`);
      await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible();
      await expect(page.getByTestId('onboard-mobile-mode-tabs')).toBeVisible();
      await assertNoHorizontalOverflow(page);

      for (const id of [
        'onboard-mobile-tab-cloud',
        'onboard-mobile-tab-direct',
        'onboard-cloud-entry-btn',
        'mobile-onboarding-settings-btn',
      ]) {
        const box = await page.getByTestId(id).boundingBox();
        expect(box, `Mobile control ${id} must exist`).toBeTruthy();
        expect(box.height, `Mobile control ${id} height >= 44px`).toBeGreaterThanOrEqual(44);
      }

      // Switch between Cloud tab and Direct Connect tab on mobile
      await expect(page.getByTestId('onboard-mobile-cloud-panel')).toBeVisible();
      await page.getByTestId('onboard-mobile-tab-direct').click();
      await expect(page.getByTestId('onboard-mobile-direct-screen')).toBeVisible();
      await assertNoHorizontalOverflow(page);

      const mobilePage = page.getByTestId('mobile-onboarding-page');
      await expect(
        mobilePage.locator('[data-testid="onboard-direct-proto"], [data-atom="select"], select, [role="combobox"]'),
      ).toHaveCount(0);
      for (const id of [
        'onboard-direct-host',
        'onboard-direct-user',
        'onboard-direct-pass',
        'onboard-direct-name',
        'onboard-connect-btn',
      ]) {
        const box = await page.getByTestId(id).boundingBox();
        expect(box, `Mobile direct control ${id} must exist`).toBeTruthy();
        expect(box.height, `Mobile direct control ${id} height >= 44px`).toBeGreaterThanOrEqual(44);
      }

      const hostInput = page.getByTestId('onboard-direct-host');
      await expect(hostInput).toHaveValue('');
      const placeholder = await hostInput.getAttribute('placeholder');
      expect(placeholder).toContain('http://');
      expect(placeholder).toContain('https://');

      await page.getByTestId('onboard-mobile-tab-cloud').click();
      await expect(page.getByTestId('onboard-mobile-cloud-panel')).toBeVisible();
      await assertNoHorizontalOverflow(page);

      // Bare host rejection with zero probes on Mobile
      await page.getByTestId('onboard-mobile-tab-direct').click();
      await expect(page.getByTestId('onboard-mobile-direct-screen')).toBeVisible();
      const beforeCounts = gw.getRequestCounts();
      const proxyBefore = proxyRequests;
      await hostInput.fill(gw.baseUrl.replace(/^https?:\/\//, ''));
      await page.getByTestId('onboard-direct-user').fill(gw.username);
      await page.getByTestId('onboard-direct-pass').fill(gw.password);
      await page.getByTestId('onboard-connect-btn').click();
      const feedback = page.getByTestId('onboard-direct-feedback');
      await expect(feedback).toBeVisible();
      await expect(feedback).toContainText('http://');
      await expect(feedback).toContainText('https://');
      await expect(hostInput).toHaveAttribute('aria-invalid', 'true');
      const afterCounts = gw.getRequestCounts();
      expect(proxyRequests).toBe(proxyBefore);
      expect(afterCounts.status).toBe(beforeCounts.status);
      expect(afterCounts.login).toBe(beforeCounts.login);
      expect(afterCounts.httpRequests.length).toBe(beforeCounts.httpRequests.length);

      // Mobile ws:// warning + >= 44px convert button
      await hostInput.fill('ws://127.0.0.1:9119');
      const convertBtn = page.getByTestId('onboard-convert-ws-btn');
      await expect(convertBtn).toBeVisible();
      const convertBox = await convertBtn.boundingBox();
      expect(convertBox.height).toBeGreaterThanOrEqual(44);
      await convertBtn.click();
      await expect(hostInput).toHaveValue('http://127.0.0.1:9119');

      // Invalid direct credentials are rejected cleanly on mobile
      await hostInput.fill(gw.baseUrl);
      await page.getByTestId('onboard-direct-user').fill(gw.username);
      await page.getByTestId('onboard-direct-pass').fill('wrong-mobile-pass');
      await guard.allowExpectedHttpErrors(
        { urlPattern: /\/(?:__gw\/auth|auth\/password-login)/, statuses: [401] },
        async () => {
          await page.getByTestId('onboard-connect-btn').click();
          await expect(page.getByTestId('onboard-direct-feedback')).toBeVisible({ timeout: 10_000 });
        },
      );
      await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible();

      // Valid direct login on mobile enters Home and opens active session chat
      await page.getByTestId('onboard-direct-pass').fill(gw.password);
      await page.getByTestId('onboard-connect-btn').click();
      await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 15_000 });
      await expect(page.getByTestId('mobile-settings-trigger')).toBeVisible({ timeout: 15_000 });
      await assertNoHorizontalOverflow(page);

      const sessionRow = page.locator('[data-section="sessions"] .m-entity-row', {
        hasText: 'Onboard Active Session',
      }).first();
      await expect(sessionRow).toBeVisible({ timeout: 15_000 });
      await sessionRow.click();
      await expect(page.locator('#conversation-stream')).toContainText('Initial reply from Onboard', {
        timeout: 15_000,
      });
      await expect(page.locator('textarea.m-composer__textarea')).toBeEnabled({ timeout: 15_000 });
      await assertNoHorizontalOverflow(page);

      guard.assertClean();
    } finally {
      page.off('request', onReq);
      guard.dispose();
    }
  });
});
