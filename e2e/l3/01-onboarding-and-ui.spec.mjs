import { test, expect } from './harness/pw.mjs';
import {
  createEphemeralCloudPlane,
  createEphemeralGateway,
  startEphemeralBrowserLive,
} from './harness/ephemeral-gateway-harness.mjs';
import {
  assertMobileInlineButton,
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

  test('Desktop (1280x800): fullscreen choice of connection, hidden workspace, top-right Settings overlay, strict http/https URL, and direct/Cloud onboarding', async ({ page }, testInfo) => {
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
        return { htmlAttr, hiddenStyles, hitPoints };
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
      const first = page.getByTestId('onboard-cloud-entry-btn');
      const next = page.getByTestId('onboard-direct');
      await expect(first).toBeVisible();
      await expect(page.getByTestId('onboard-direct-host')).toHaveCount(0);
      const a = await first.boundingBox(), b = await next.boundingBox();
      expect(a.y + a.height).toBeLessThan(b.y);
      expect(a.width).toEqual(b.width);
      expect(Math.abs(a.x + a.width / 2 - 640)).toBeLessThan(3);
      await next.click();
      await expect(page.getByTestId('onboard-direct-name')).toBeVisible();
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

      // Switch language via LanguagePicker dialog EN -> verify onboarding heading live-translates -> switch back ZH
      const langSelect = settingsDlg.getByTestId('settings-language-select');
      await langSelect.click();
      await page.getByTestId('language-picker-dialog').getByRole('button', { name: /English/ }).click();
      await expect(page.getByTestId('desktop-onboarding-page')).toContainText('Direct connection');
      await langSelect.click();
      await page.getByTestId('language-picker-dialog').getByRole('button', { name: /简体中文/ }).click();
      await expect(page.getByTestId('desktop-onboarding-page')).toContainText('直连网关');

      // Switch theme to light skin -> verify light appearance & background on onboarding -> switch back dark
      const readDirectCtaParity = async () =>
        page.evaluate(() => {
          const cta = document.querySelector('[data-testid="onboard-connect-btn"]');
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
      await page.getByTestId('onboard-connect-btn').evaluate(el => Promise.all(el.getAnimations().map(a=>a.finished)));
      const lightCta = await readDirectCtaParity();
      expect(lightCta).not.toBeNull();
      expect(lightCta.backgroundImage).toBe('none');
      expect(lightCta.boxShadow).toBe('none');
      expect(lightCta.backgroundColor).toBe(lightCta.probeBackgroundColor);
      expect(lightCta.color).toBe(lightCta.probeColor);

      await settingsDlg.locator('[data-theme-option="obsidian-gold"]').click();
      await expect(page.locator('html')).toHaveAttribute('data-appearance', 'dark');
      await page.mouse.move(1, 1);
      await page.getByTestId('onboard-connect-btn').evaluate(el => Promise.all(el.getAnimations().map(a=>a.finished)));
      const darkCta = await readDirectCtaParity();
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
        const box = await hostInput.boundingBox();
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(w);
        await expect(page.locator('#flux-left-rail')).toHaveCSS('visibility','hidden');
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
      await page.getByTestId('onboard-back-direct-btn').click();
      await page.getByTestId('onboard-cloud-entry-btn').click();
      await expect(page.getByTestId('onboard-cloud-auth')).toBeVisible();
      const cloudCardBox = await page.getByTestId('onboard-cloud-auth').boundingBox();
      expect(cloudCardBox).toBeTruthy();
      expect(Math.abs((cloudCardBox.x + cloudCardBox.width / 2) - 640)).toBeLessThanOrEqual(6);
      await page.getByTestId('onboard-back-direct-btn').click();
      await expect(page.getByTestId('onboard-direct')).toBeVisible();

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
      await next.click();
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

  test('Mobile (390x844 ?shell=mobile): onboarding routes, 44px touch targets, strict http/https URL, invalid credentials rejection, direct connect, and session entry without overflow', async ({ page }, testInfo) => {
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
      await expect(page.getByTestId('onboard-mobile-tab-direct')).toBeVisible();
      await assertNoHorizontalOverflow(page);

      for (const id of [
        'onboard-mobile-tab-direct',
        'onboard-cloud-entry-btn',
        'mobile-onboarding-settings-btn',
      ]) {
        const box = await page.getByTestId(id).boundingBox();
        expect(box, `Mobile control ${id} must exist`).toBeTruthy();
        expect(box.height, `Mobile control ${id} height >= 44px`).toBeGreaterThanOrEqual(44);
      }

      // Switch between Cloud tab and Direct Connect tab on mobile
      await expect(page.getByTestId('onboard-cloud-entry-btn')).toBeVisible();
      await page.getByTestId('onboard-mobile-tab-direct').click();
      await expect(page.getByTestId('onboard-mobile-direct-screen')).toBeVisible();
      await assertNoHorizontalOverflow(page);

      const directScreen = page.getByTestId('onboard-mobile-direct-screen');
      await expect(
        directScreen.locator('[data-testid="onboard-direct-proto"], [data-atom="select"], select, [role="combobox"]'),
      ).toHaveCount(0);
      await expect(page.getByTestId('mobile-onboarding-language')).toHaveAttribute('data-atom', 'select');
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

      await page.getByTestId('onboard-back-direct-btn').click();
      await expect(page.getByTestId('onboard-cloud-entry-btn')).toBeVisible();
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

      // Mobile ws:// warning + compact conversion action with a 44px touch target
      await hostInput.fill('ws://127.0.0.1:9119');
      const convertBtn = page.getByTestId('onboard-convert-ws-btn');
      await expect(convertBtn).toBeVisible();
      await assertMobileInlineButton(convertBtn);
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
