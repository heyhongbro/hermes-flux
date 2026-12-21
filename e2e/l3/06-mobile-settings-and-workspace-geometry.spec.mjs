import { test, expect } from './harness/pw.mjs';
import {
  createEphemeralCloudPlane,
  createEphemeralGateway,
  startEphemeralBrowserLive,
} from './harness/ephemeral-gateway-harness.mjs';
import {
  assertLayoutIntegrity,
  assertNoHorizontalOverflow,
  attachPageErrorGuard,
} from './harness/ui-helpers.mjs';

async function connectMobileDirectGateway(page, baseUrl, gw) {
  await page.goto(`${baseUrl}/?shell=mobile&reset=1`);
  await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible();
  await page.getByTestId('onboard-mobile-tab-direct').click();
  await expect(page.getByTestId('onboard-mobile-direct-screen')).toBeVisible();
  await page.getByTestId('onboard-direct-host').fill(gw.baseUrl);
  await page.getByTestId('onboard-direct-user').fill(gw.username);
  await page.getByTestId('onboard-direct-pass').fill(gw.password);
  await page.getByTestId('onboard-connect-btn').click();
  await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByTestId('mobile-settings-trigger')).toBeVisible({ timeout: 15_000 });
}

test.describe('L3 06 · Mobile (390x844) Settings & Workspace Geometry', () => {
  let gwA;
  let gwB;
  let cloud;
  let live;

  test.beforeAll(async () => {
    gwA = await createEphemeralGateway({
      tag: 'MobA',
      defaultWorkspaceCwd: '/workspace/moba',
      workspaceFiles: {
        '/workspace/moba': [
          { name: 'README.md', content: '# Mobile A' },
          { name: 'app', isDirectory: true, children: [{ name: 'index.ts', content: 'export {};' }] },
        ],
      },
      extraProfiles: [
        { name: 'media-ops', display_name: '自媒体运营' },
        { name: 'chief', display_name: '大总管' },
        { name: 'flux-probe', display_name: 'flux-probe-bot' },
        { name: 'qa-bro', display_name: '测试大哥' },
        { name: 'aura', display_name: 'aura' },
        { name: 'codeboy', display_name: 'CodeBoy' },
      ],
    });
    gwB = await createEphemeralGateway({ tag: 'MobB' });
    cloud = await createEphemeralCloudPlane();
  });

  test.beforeEach(async () => {
    live = await startEphemeralBrowserLive({ controlPlaneUrl: cloud.baseUrl });
  });

  test.afterEach(async () => {
    await live?.close();
    live = null;
  });

  test.afterAll(async () => {
    await gwA?.close();
    await gwB?.close();
    await cloud?.close();
  });

  test('Mobile Settings -> Gateway, Add Gateway Choice & Direct Subpage render without crush, squeeze, or overflow at 390x844', async ({ page }) => {
    const guard = attachPageErrorGuard(page);
    try {
      await connectMobileDirectGateway(page, live.baseUrl, gwA);
      await page.getByTestId('mobile-settings-trigger').click();
      await page.getByTestId('mobile-settings-row-gateway').click();
      await expect(page.getByTestId('mobile-settings-gateway')).toBeVisible();

      // 1. Signed-out gateway page geometry & full-width Cloud CTA + Gateway action row
      await assertNoHorizontalOverflow(page);
      await assertLayoutIntegrity(page, '.m-settings-page__scroll', {
        minTextWidthSelectors: [
          { selector: '[data-testid="gateway-cloud-pitch-card"]', minWidth: 300 },
        ],
        noOverlapGroupSelectors: ['[data-testid="gateway-list"]'],
      });
      const signedOutSpan = await page.evaluate(() => {
        const pitch = document.querySelector('[data-testid="gateway-cloud-pitch-card"]')?.getBoundingClientRect();
        const loginBtn = document.querySelector('[data-testid="gateway-cloud-login-btn"]')?.getBoundingClientRect();
        const gwItem = document.querySelector('[data-testid^="gateway-item-"]')?.getBoundingClientRect();
        const gwActions = Array.from(document.querySelectorAll('[data-testid^="gateway-item-"] button')).map((b) => b.getBoundingClientRect());
        const rightmostAction = Math.max(...gwActions.map((r) => r.right));
        return {
          pitchRightGap: pitch && loginBtn ? Math.round((pitch.right - loginBtn.right) * 10) / 10 : -1,
          loginWidth: loginBtn ? Math.round(loginBtn.width) : 0,
          gwActionRightGap: gwItem ? Math.round((gwItem.right - rightmostAction) * 10) / 10 : -1,
        };
      });
      expect(signedOutSpan.loginWidth).toBeGreaterThanOrEqual(290);
      expect(signedOutSpan.pitchRightGap).toBeLessThanOrEqual(20);
      expect(signedOutSpan.gwActionRightGap).toBeLessThanOrEqual(20);

      // 2. Sign in to Cloud inside Settings -> Gateway and assert Cloud status card does not collapse into thin column
      await page.getByTestId('gateway-cloud-login-btn').click();
      await expect(page.getByTestId('gateway-cloud-auth-subpage')).toBeVisible();
      await page.getByTestId('onboard-toggle-auth-mode').click();
      await page.getByTestId('onboard-cloud-email-input').fill('l3-mobile@example.com');
      await page.getByTestId('onboard-cloud-password-input').fill(cloud.password);
      await page.getByTestId('onboard-cloud-login-btn').click();
      await expect(page.getByTestId('gateway-cloud-signedin-card')).toBeVisible({ timeout: 15_000 });

      await assertLayoutIntegrity(page, '.m-settings-page__scroll', {
        minTextWidthSelectors: [
          { selector: '[data-testid="gateway-cloud-email"]', minWidth: 160, maxHeight: 32 },
          { selector: '[data-testid="gateway-cloud-summary"]', minWidth: 160, maxHeight: 48 },
        ],
        noOverlapGroupSelectors: ['[data-testid="gateway-list"]'],
      });

      // 3. Open Add Gateway choice page -> both multi-line card buttons must expand cleanly (>= 60px tall, zero overlap, inside page)
      await page.getByTestId('gateway-add-btn').click();
      const choiceDlg = page.getByTestId('gateway-add-choice-page');
      await expect(choiceDlg).toBeVisible();
      await assertLayoutIntegrity(page, '[data-testid="gateway-add-choice-page"]', {
        noOverlapGroupSelectors: ['[data-testid="gateway-add-choice-page"] .grid'],
      });
      const choiceBoxes = await page.evaluate(() => {
        const relay = document.querySelector('[data-testid="gateway-choice-relay-btn"]')?.getBoundingClientRect();
        const local = document.querySelector('[data-testid="gateway-choice-local-btn"]')?.getBoundingClientRect();
        const dlg = document.querySelector('[data-testid="gateway-add-choice-page"]')?.getBoundingClientRect();
        return { relay, local, dlg };
      });
      expect(choiceBoxes.relay.height).toBeGreaterThanOrEqual(60);
      expect(choiceBoxes.local.height).toBeGreaterThanOrEqual(60);
      expect(choiceBoxes.relay.bottom).toBeLessThanOrEqual(choiceBoxes.local.top + 1);
      expect(choiceBoxes.local.bottom).toBeLessThanOrEqual(choiceBoxes.dlg.bottom + 1);

      await page.getByTestId('gateway-choice-relay-btn').click();
      const relayPage = page.getByTestId('gateway-relay-subpage');
      await expect(relayPage).toBeVisible();
      await expect(page.getByTestId('gateway-binding-guide')).toHaveCount(0);
      await expect(relayPage.getByTestId('cloud-copy-agent-prompt-btn')).toBeVisible();
      await expect(relayPage.getByTestId('cloud-bind-tab-manual')).toHaveCount(0);
      await relayPage.locator('[data-segmented-value="manual"]').click();
      await expect(relayPage.getByTestId('cloud-copy-unix-btn').or(relayPage.getByTestId('cloud-copy-win-btn'))).toBeVisible();
      await assertNoHorizontalOverflow(page);
      await page.getByTestId('mobile-settings-back').click();
      await expect(relayPage).toHaveCount(0);
      await expect(choiceDlg).toBeVisible();

      // 4. Enter Direct Gateway Add subpage -> single top-left back bar (no duplicate subpage back btn) + full-width submit + 2nd endpoint row
      await page.getByTestId('gateway-choice-local-btn').click();
      await expect(page.getByTestId('gateway-direct-subpage')).toBeVisible();
      await expect(page.getByTestId('gateway-subpage-back-btn')).toHaveCount(0);
      await expect(page.locator('.m-float-back-bar__title')).toContainText(/添加直连网关|Add Direct Gateway/i);
      await page.getByTestId('gateway-direct-add-endpoint-btn').click();
      await expect(page.getByTestId('gateway-direct-endpoint-row-1')).toBeVisible();
      await assertLayoutIntegrity(page, '.m-settings-page__scroll');

      // Add gwB and verify iOS Manage subpage navigation & labeled switch row
      await page.getByTestId('gateway-form-name').fill('MobB');
      await page.getByTestId('gateway-form-url').fill(gwB.baseUrl);
      await page.getByTestId('gateway-form-username').fill(gwB.username);
      await page.getByTestId('gateway-form-password').fill(gwB.password);
      await page.getByTestId('gateway-form-save').click();
      await expect(page.getByTestId('gateway-direct-subpage')).toHaveCount(0, { timeout: 15_000 });
      await expect(page.locator('.m-float-back-bar__title')).toContainText(/网关连接|Gateway Connection/i);

      // 5. Open Manage subpage for MobB -> single top-left back bar shows `MobB`, labeled switch row sits cleanly inside card, top back pops to Gateway list
      const mobBRow = page.locator('[data-testid^="gateway-item-"]', { hasText: 'MobB' });
      await expect(mobBRow).toBeVisible();
      await mobBRow.locator('[data-testid^="gateway-manage-btn-"]').click();
      await expect(page.locator('[data-testid^="gateway-manage-subpage-"]')).toBeVisible();
      await expect(page.getByTestId('gateway-subpage-back-btn')).toHaveCount(0);
      await expect(page.locator('.m-float-back-bar__title')).toHaveText(/网关详情|Gateway details/i);
      await expect(page.getByTestId('gateway-manage-enable-row')).toBeVisible();
      await expect(page.getByTestId('gateway-manage-enable-switch')).toBeVisible();
      await assertLayoutIntegrity(page, '.m-settings-page__scroll');

      await page.getByTestId('gateway-open-addresses').click();
      await expect(page.getByTestId('gateway-manage-add-address-btn')).toBeVisible();
      await expect(page.getByTestId('gateway-manage-enable-switch')).toHaveCount(0);
      await page.getByTestId('gateway-manage-add-address-btn').click();
      await expect(page.getByTestId('gateway-address-subpage')).toBeVisible();
      await expect(page.getByTestId('gateway-add-address-dialog')).toHaveCount(0);
      await page.getByTestId('mobile-settings-back').click();
      await expect(page.getByTestId('gateway-address-subpage')).toHaveCount(0);
      await page.getByTestId('mobile-settings-back').click();
      await expect(page.getByTestId('gateway-manage-enable-switch')).toBeVisible();
      await expect(page.locator('.m-float-back-bar__title')).toHaveText(/网关详情|Gateway details/i);

      // Tapping unified top-left back button pops subpage back to Gateway list (not Settings root!)
      await page.getByTestId('mobile-settings-back').click();
      await expect(page.locator('[data-testid^="gateway-manage-subpage-"]')).toHaveCount(0);
      await expect(page.getByTestId('mobile-settings-gateway')).toBeVisible();
      await expect(page.locator('.m-float-back-bar__title')).toContainText(/网关连接|Gateway Connection/i);

      guard.assertClean();
    } finally {
      guard.dispose();
    }
  });

  test('Mobile Settings -> Models & Providers and Add Provider CLI dialog keep full-width cards and readable rows at 390x844', async ({ page }) => {
    const guard = attachPageErrorGuard(page);
    try {
      await connectMobileDirectGateway(page, live.baseUrl, gwA);
      await page.getByTestId('mobile-settings-trigger').click();
      await page.getByTestId('mobile-settings-row-providers').click();
      await expect(page.getByTestId('mobile-settings-providers')).toBeVisible();

      // Wait for real fixture providers rendered from ephemeral harness
      await expect(page.locator('[data-provider-key="custom:fn"]')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('[data-provider-key="subscription:xai-oauth"]')).toBeVisible({ timeout: 15_000 });

      await assertLayoutIntegrity(page, '.m-settings-page__scroll', {
        minTextWidthSelectors: [
          { selector: '[data-provider-key] .min-w-0.flex-1', minWidth: 200 },
          { selector: '[data-provider-key="subscription:xai-oauth"] .text-body', minWidth: 200 },
        ],
        noOverlapGroupSelectors: ['[data-testid="mobile-settings-providers"] .flex.flex-col.gap-2'],
      });

      await page.getByTestId('provider-manage-fn').click();
      // Verify provider card edges align symmetrically inside panel (fixing `-mx-3` 24px right-edge shift)
      const alignment = await page.evaluate(() => {
        const panel = document.querySelector('[data-testid="mobile-settings-providers"]')?.getBoundingClientRect();
        const card = document.querySelector('[data-provider-key="custom:fn"]')?.getBoundingClientRect();
        return {
          panelLeft: panel?.left ?? -1,
          panelRight: panel?.right ?? -1,
          cardLeft: card?.left ?? -1,
          cardRight: card?.right ?? -1,
        };
      });
      expect(Math.abs(alignment.cardLeft - alignment.panelLeft)).toBeLessThanOrEqual(2);
      expect(Math.abs(alignment.cardRight - alignment.panelRight)).toBeLessThanOrEqual(2);

      // Every binding is a separate full-width hit target, including narrow phones.
      for (const width of [390,430,320]) {
        await page.setViewportSize({ width, height: 844 });
        const rows = page.getByTestId('provider-access').locator('[data-agent-profile]');
        await expect(rows).toHaveCount(7);
        const bounds = await rows.evaluateAll(elements => elements.map(el => {
          const box=el.getBoundingClientRect();
          return { top:box.top, bottom:box.bottom, height:box.height, width:box.width,
            parent:el.parentElement.clientWidth, avatar:el.querySelector('[data-avatar-face]').getBoundingClientRect().width };
        }));
        for (const [i,row] of bounds.entries()) {
          expect(row.height).toBeGreaterThanOrEqual(44);
          expect(Math.abs(row.width-row.parent)).toBeLessThanOrEqual(2);
          expect(row.avatar).toBeGreaterThanOrEqual(35);
          if(i) expect(row.top).toBeGreaterThanOrEqual(bounds[i-1].bottom);
        }
        await assertLayoutIntegrity(page,'.m-settings-page__scroll');
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByTestId('mobile-settings-back').click();

      // Verify Add Provider Subscription/Custom, Edit Provider, View Models, and Create Project render as full-screen subpages
      await page
        .getByTestId('mobile-settings-providers')
        .getByTestId('provider-add-btn')
        .click();
      await expect(page.getByTestId('provider-add-dialog')).toHaveAttribute('data-presentation', 'page', { timeout: 10_000 });
      await expect(page.locator('.m-settings-page [role="dialog"]')).toHaveCount(0);
      await page.getByTestId('provider-tab-subscription').click();
      await expect(page.locator('[data-subscription-id="qwen-cli"]')).toBeVisible({ timeout: 10_000 });
      await assertLayoutIntegrity(page, '[data-testid="provider-add-dialog"]', {
        minTextWidthSelectors: [
          { selector: '[data-subscription-id] > .min-w-0', minWidth: 240 },
          { selector: '[data-subscription-id] > .min-w-0 > span.font-medium', minWidth: 240 },
          { selector: '[data-subscription-id] p', minWidth: 140 },
        ],
      });

      await page.getByTestId('mobile-settings-back').click();
      await page.getByTestId('provider-tab-custom').click();
      await expect(page.locator('#provider-endpoint-name')).toBeVisible({ timeout: 10_000 });
      await assertLayoutIntegrity(page, '[data-testid="provider-add-dialog"]');
      await page.getByTestId('mobile-settings-back').click();

      await page.getByTestId('mobile-settings-back').click();
      await page.getByTestId('provider-manage-fn').click();
      await page.getByTestId('provider-row-edit-fn').click();
      await expect(page.getByTestId('provider-add-dialog')).toHaveAttribute('data-presentation', 'page', { timeout: 10_000 });
      await expect(page.locator('.m-settings-page [role="dialog"]')).toHaveCount(0);
      await expect
        .poll(async () => {
          const box = await page.getByTestId('provider-add-dialog').boundingBox();
          return box ? box.x + box.width : 999;
        }, { timeout: 5_000 })
        .toBeLessThanOrEqual(390);
      await assertLayoutIntegrity(page, '[data-testid="provider-add-dialog"]');
      await page.getByTestId('mobile-settings-back').click();

      await page.getByTestId('provider-row-models-fn').click();
      await expect(page.getByTestId('provider-models-page')).toHaveAttribute('data-presentation', 'page', { timeout: 10_000 });
      await expect(page.locator('.m-settings-page [role="dialog"]')).toHaveCount(0);
      await expect
        .poll(async () => {
          const box = await page.getByTestId('provider-models-page').boundingBox();
          return box ? box.x + box.width : 999;
        }, { timeout: 5_000 })
        .toBeLessThanOrEqual(390);
      await assertLayoutIntegrity(page, '[data-testid="provider-models-page"]');
      await page.getByTestId('mobile-settings-back').click();

      await page.getByTestId('mobile-settings-back').click();
      await page.getByTestId('mobile-settings-back').click();
      await page.getByTestId('mobile-settings-row-projects').click();
      await page.getByTestId('mobile-projects-open-create-btn').click();
      await expect(page.getByTestId('create-project-dialog')).toHaveAttribute('data-presentation', 'page', { timeout: 10_000 });
      await expect(page.locator('.m-settings-page [role="dialog"]')).toHaveCount(0);
      // hfNavPush starts 18px to the right. Measure the page after it reaches its final position.
      await page.getByTestId('create-project-dialog').evaluate(async el => {
        await Promise.all(el.getAnimations().map(animation => animation.finished));
      });
      await expect
        .poll(async () => {
          const box = await page.getByTestId('create-project-dialog').boundingBox();
          return box ? box.x + box.width : 999;
        }, { timeout: 5_000 })
        .toBeLessThanOrEqual(390);
      await assertLayoutIntegrity(page, '[data-testid="create-project-dialog"]');
      await page.getByTestId('mobile-settings-back').click();

      guard.assertClean();
    } finally {
      guard.dispose();
    }
  });

  test('Mobile Conversation Stage pins deliverables/inspector button at top-right across 390/430/320 viewports and opens/closes inspector cleanly', async ({ page }) => {
    const guard = attachPageErrorGuard(page);
    try {
      await connectMobileDirectGateway(page, live.baseUrl, gwA);
      const firstEntity = page.locator('button.m-entity-row[data-kind="session"], button.m-entity-row[data-kind="bot"]').first();
      await expect(firstEntity).toBeVisible({ timeout: 15_000 });
      await firstEntity.click();

      const shell = page.getByTestId('mobile-workspace-shell');
      const inspectorBtn = page.getByTestId('mobile-stage-open-inspector');
      await expect(shell).toHaveAttribute('data-active-pane', 'stage', { timeout: 15_000 });
      await expect(inspectorBtn).toBeVisible({ timeout: 15_000 });

      const assertTopRightInspectorGeometry = async () => {
        await expect(async () => {
          const geom = await page.evaluate(() => {
            const btn = document.querySelector('[data-testid="mobile-stage-open-inspector"]');
            const scrim = document.querySelector('.m-stage__presence-scrim');
            const presence = document.querySelector('#react-conv-presence-host');
            const connPill = document.querySelector('.m-stage__presence-scrim .conn-pill--stage');
            if (!btn || !scrim) return null;
            const cs = window.getComputedStyle(btn);
            const btnRect = btn.getBoundingClientRect();
            const scrimRect = scrim.getBoundingClientRect();
            const headerEl =
              presence?.getAttribute('data-replaced') === 'true'
                ? connPill
                : presence;
            const headerVisible =
              headerEl &&
              window.getComputedStyle(headerEl).display !== 'none' &&
              window.getComputedStyle(headerEl).visibility !== 'hidden';
            const headerRect = headerVisible ? headerEl.getBoundingClientRect() : null;
            return {
              innerWidth: window.innerWidth,
              position: cs.position,
              btnRect: {
                left: btnRect.left,
                right: btnRect.right,
                top: btnRect.top,
                width: btnRect.width,
                height: btnRect.height,
              },
              scrimRect: {
                top: scrimRect.top,
                right: scrimRect.right,
              },
              headerRect: headerRect
                ? { top: headerRect.top, right: headerRect.right, width: headerRect.width }
                : null,
            };
          });
          expect(geom).not.toBeNull();
          expect(Math.abs(geom.scrimRect.right - geom.innerWidth)).toBeLessThanOrEqual(2);
          expect(geom.position).toBe('absolute');
          expect(geom.btnRect.width).toBeGreaterThanOrEqual(32);
          expect(geom.btnRect.height).toBeGreaterThanOrEqual(32);
          expect(Math.abs((geom.scrimRect.right - geom.btnRect.right) - 14)).toBeLessThanOrEqual(6);
          expect(geom.btnRect.top).toBeGreaterThanOrEqual(geom.scrimRect.top - 1);
          if (geom.headerRect && geom.headerRect.width > 0) {
            expect(geom.btnRect.top).toBeLessThanOrEqual(geom.headerRect.top + 12);
            expect(geom.btnRect.left).toBeGreaterThanOrEqual(geom.headerRect.right - 2);
          }
        }).toPass({ timeout: 5_000 });
      };

      for (const vp of [
        { width: 390, height: 844 },
        { width: 430, height: 932 },
        { width: 320, height: 740 },
      ]) {
        await page.setViewportSize(vp);
        await assertTopRightInspectorGeometry();
        await assertNoHorizontalOverflow(page);
      }
      await page.setViewportSize({ width: 390, height: 844 });

      await inspectorBtn.click();
      await expect(shell).toHaveAttribute('data-active-pane', 'inspector', { timeout: 10_000 });
      await expect(page.getByTestId('mobile-inspector-pane')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('mobile-inspector-back-stage')).toHaveCount(0);

      const originalViewport = page.viewportSize();
      for (const vp of [
        { width: 390, height: 844 },
        { width: 430, height: 932 },
        { width: 320, height: 740 },
      ]) {
        await page.setViewportSize(vp);
        const geom = await page.evaluate(() => {
          const wrap = document.querySelector('[data-testid="mobile-inspector-pane"] .m-inspector__seg-wrap');
          const tablist = document.querySelector('[data-testid="mobile-inspector-pane"] [role="tablist"]');
          const tabs = Array.from(tablist?.querySelectorAll('[role="tab"]') ?? []);
          if (!wrap || !tablist) return null;
          const wrapRect = wrap.getBoundingClientRect();
          const tablistRect = tablist.getBoundingClientRect();
          const tabWidths = tabs.map((el) => el.getBoundingClientRect().width);
          return {
            wrapWidth: wrapRect.width,
            tablistLeftOffset: tablistRect.left - wrapRect.left,
            tablistRightOffset: wrapRect.right - tablistRect.right,
            tabCount: tabs.length,
            minTabWidth: Math.min(...tabWidths),
            maxTabWidth: Math.max(...tabWidths),
            docOverflow: document.documentElement.scrollWidth - window.innerWidth,
          };
        });
        expect(geom).not.toBeNull();
        expect(geom.tabCount).toBe(4);
        expect(Math.abs(geom.tablistLeftOffset - geom.tablistRightOffset)).toBeLessThanOrEqual(4);
        expect(geom.tablistLeftOffset).toBeGreaterThanOrEqual(8);
        expect(geom.tablistRightOffset).toBeGreaterThanOrEqual(8);
        expect(geom.maxTabWidth - geom.minTabWidth).toBeLessThanOrEqual(2);
        expect(geom.docOverflow).toBeLessThanOrEqual(1);
      }
      if (originalViewport) {
        await page.setViewportSize(originalViewport);
      }

      await page.evaluate(() => {
        window.dispatchEvent(new CustomEvent('hermes-mobile-back', { cancelable: true }));
      });
      await expect(shell).toHaveAttribute('data-active-pane', 'stage', { timeout: 10_000 });
      await expect(inspectorBtn).toBeVisible({ timeout: 10_000 });

      guard.assertClean();
    } finally {
      guard.dispose();
    }
  });

  test('Mobile Gateway Detail Access Route: states 1, 2, 4, 5 verified end-to-end at 390x844', async ({ page }) => {
    const email = 'l3-routes@example.com';
    const guard = attachPageErrorGuard(page);
    try {
      // Seed a pure cloud-relay instance (0 direct endpoints) for State 4
      cloud.seedInstance({
        email,
        instanceId: 'inst_pure_cloud',
        hostname: 'pure-cloud-node',
        displayName: 'PureCloud',
        gwPubKeyHex: '11'.repeat(32),
        hasRelay: true,
        endpoints: [],
        routePolicy: 'relay-only',
        online: true,
        activePopId: 'pop-sg',
        activePopRegion: 'sg',
        activePopHealthy: true,
      });

      await connectMobileDirectGateway(page, live.baseUrl, gwA);
      await page.getByTestId('mobile-settings-trigger').click();
      await page.getByTestId('mobile-settings-row-gateway').click();
      await expect(page.getByTestId('mobile-settings-gateway')).toBeVisible();

      // ── State 1: Signed out + no relay plugin ──
      await page.locator('[data-testid^="gateway-manage-btn-"]').first().click();
      await expect(page.getByTestId('gateway-manage-route-policy-row')).toBeVisible();
      await expect(page.locator('[data-testid^="gateway-manage-subpage-"]')).not.toContainText(/未登录云账号|Sign in to/);
      await page.getByTestId('gateway-manage-route-policy-row').click();
      const sheet = page.getByTestId('gateway-mobile-route-picker-sheet');
      await expect(sheet).toBeVisible();
      await expect(sheet.getByTestId('gateway-route-opt-relay-only')).toHaveAttribute('data-option-disabled', 'true');
      await expect(sheet.getByTestId('gateway-route-opt-relay-only')).toContainText(/强制全部流量通过端到端加密|end-to-end encrypted Cloud Relay/);
      await expect(sheet.getByTestId('gateway-mobile-relay-unavail-hint')).toContainText(/未登录云账号且网关未安装中继插件，暂不可选云端中继|Sign in to Flux Cloud and install the relay plugin/);
      await sheet.getByTestId('gateway-route-opt-relay-only').click();
      const guide = page.getByTestId('gateway-mobile-relay-guide-sheet');
      await expect(guide).toBeVisible();
      await expect(guide.getByTestId('gateway-relay-guide-install-cmd')).toHaveCount(0);
      await guide.getByTestId('gateway-relay-guide-login-btn').click();
      await expect(page.getByTestId('gateway-cloud-auth-subpage')).toBeVisible();

      // Sign in to Cloud -> returns straight to gateway manage subpage and auto-opens direct install sheet
      await page.getByTestId('onboard-toggle-auth-mode').click();
      await page.getByTestId('onboard-cloud-email-input').fill(email);
      await page.getByTestId('onboard-cloud-password-input').fill(cloud.password);
      await page.getByTestId('onboard-cloud-login-btn').click();
      await expect(page.getByTestId('gateway-mobile-direct-install-sheet')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('gateway-direct-install-start-btn')).toBeVisible();
      await expect(page.getByTestId('gateway-direct-install-manual-btn')).toContainText(/手动安装插件|Install manually/);
      await expect(page.getByTestId('gateway-mobile-direct-install-sheet')).not.toContainText(/原有|现有/);

      // ── State 2: Signed in + no relay plugin (even after cloud sync) ──
      await page.getByTestId('gateway-direct-install-back-btn').click();
      await expect(page.getByTestId('gateway-mobile-route-picker-sheet')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('gateway-route-opt-relay-only')).toHaveAttribute('data-option-disabled', 'true');
      await expect(page.getByTestId('gateway-mobile-relay-unavail-hint')).toContainText(/该网关尚未安装中继插件，暂不可选云端中继|Install the relay plugin on this gateway/);
      await page.getByTestId('gateway-route-opt-relay-only').click();
      await expect(page.getByTestId('gateway-mobile-direct-install-sheet')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('gateway-direct-install-back-btn').click();
      await page.getByTestId('gateway-route-picker-close-btn').click();

      // ── State 5: Pinned direct address warning & clearing pin ──
      await page.getByTestId('gateway-open-addresses').click();
      await page.getByTestId('gateway-manage-add-address-btn').click();
      const aliasUrl = gwA.baseUrl.replace('127.0.0.1', 'localhost');
      await page.getByTestId('gateway-add-addr-url-input').fill(aliasUrl);
      await page.getByTestId('gateway-add-addr-submit-btn').click();
      await expect(page.getByTestId('gateway-address-subpage')).toHaveCount(0, { timeout: 15_000 });
      await page.locator('[data-testid^="gateway-manage-edit-addr-"]').last().click();
      await page.locator('[data-testid^="gateway-manage-pin-addr-"]').click();
      await page.getByTestId('gateway-add-addr-submit-btn').click();
      await expect(page.getByTestId('gateway-address-subpage')).toHaveCount(0, { timeout: 15_000 });
      await page.getByTestId('mobile-settings-back').click();
      await expect(page.getByTestId('gateway-manage-route-policy-row')).toContainText(/已首选|Pinned/);
      await page.getByTestId('gateway-manage-route-policy-row').click();
      await expect(page.getByTestId('gateway-mobile-pinned-override-hint')).toContainText(/当前已首选指定直连地址，切换路由模式将取消首选|A direct address is pinned/);
      await page.getByTestId('gateway-route-opt-auto').click();
      await expect(page.getByTestId('gateway-manage-route-policy-row')).not.toContainText(/已首选|Pinned/);
      await page.getByTestId('mobile-settings-back').click();

      // ── State 4: Pure cloud relay gateway (0 direct endpoints) locks direct-only ──
      const pureRow = page.locator('[data-testid^="gateway-item-"]', { hasText: 'PureCloud' }).first();
      await expect(pureRow).toBeVisible({ timeout: 10_000 });
      await pureRow.locator('[data-testid^="gateway-manage-btn-"]').click();
      await page.getByTestId('gateway-manage-route-policy-row').click();
      await expect(page.getByTestId('gateway-route-opt-direct-only')).toHaveAttribute('data-option-disabled', 'true');
      await expect(page.getByTestId('gateway-mobile-direct-unavail-hint')).toContainText(/暂无直连地址，请先在「直连地址」中添加后再切换|No direct addresses yet/);
      await page.getByTestId('gateway-route-opt-direct-only').click();
      await expect(page.locator('.m-float-back-bar__title')).toHaveText(/直连地址|Direct addresses/i);

      guard.assertClean();
    } finally {
      guard.dispose();
    }
  });

  test('Mobile Gateway Detail Access Route State 3: signed in with installed but unbound plugin at 390x844', async ({ page }) => {
    const email = 'l3-unbound-plugin@example.com';
    const gwPluginUnbound = await createEphemeralGateway({
      tag: 'MobPlug',
      customRpcHandler: (method, params, replyOk) => {
        if (method !== 'plugins.manage') return false;
        const action = String(params?.action || '');
        if (action === 'list') {
          replyOk({
            plugins: [{ name: 'hermes-flux-relay', version: '0.3.2', source: 'catalog', catalog_version: '0.3.2' }],
          });
          return true;
        }
        if (action === 'check') {
          replyOk({
            check_results: [{ name: 'hermes-flux-relay', class: 'catalog', current: '0.3.2', latest: '0.3.2', update_available: false }],
          });
          return true;
        }
        return false;
      },
    });
    const guard = attachPageErrorGuard(page);
    try {
      await connectMobileDirectGateway(page, live.baseUrl, gwPluginUnbound);
      await page.getByTestId('mobile-settings-trigger').click();
      await page.getByTestId('mobile-settings-row-gateway').click();
      await expect(page.getByTestId('mobile-settings-gateway')).toBeVisible();

      // Open gateway detail before signing in so we confirm plugin check sees 0.3.2 while connected
      const gwRow = page.locator('[data-testid^="gateway-item-"]').first();
      await expect(gwRow).toContainText(/Connected|已连接/, { timeout: 10_000 });
      await gwRow.locator('[data-testid^="gateway-manage-btn-"]').click();
      await expect(page.getByTestId('gateway-mobile-plugin-row')).toContainText('0.3.2', { timeout: 10_000 });
      await page.getByTestId('mobile-settings-back').click();

      // Sign in to Cloud (gateway has plugin installed, but is NOT bound to this Cloud account)
      await page.getByTestId('gateway-cloud-login-btn').click();
      await page.getByTestId('onboard-toggle-auth-mode').click();
      await page.getByTestId('onboard-cloud-email-input').fill(email);
      await page.getByTestId('onboard-cloud-password-input').fill(cloud.password);
      await page.getByTestId('onboard-cloud-login-btn').click();
      await expect(page.getByTestId('gateway-cloud-signedin-card')).toBeVisible({ timeout: 15_000 });

      // Open gateway detail -> plugin check detects 0.3.2 installed -> route picker shows unbound hint & bind-only CTA
      await page.locator('[data-testid^="gateway-manage-btn-"]').first().click();
      await expect(page.getByTestId('gateway-mobile-plugin-row')).toContainText('0.3.2', { timeout: 15_000 });
      await page.getByTestId('gateway-manage-route-policy-row').click();
      await expect(page.getByTestId('gateway-route-opt-relay-only')).toHaveAttribute('data-option-disabled', 'true');
      await expect(page.getByTestId('gateway-mobile-relay-unavail-hint')).toContainText(/已检测到中继插件，但尚未绑定到当前云账号|Relay plugin detected, but this gateway is not paired/);
      await page.getByTestId('gateway-route-opt-relay-only').click();
      await expect(page.getByTestId('gateway-mobile-direct-install-sheet')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('gateway-direct-install-start-btn')).toHaveText(/^(一键绑定并开启|One-click pair & enable)$/);
      await expect(page.getByTestId('gateway-direct-install-manual-btn')).toContainText(/手动安装插件|Install manually/);

      guard.assertClean();
    } finally {
      guard.dispose();
      await gwPluginUnbound.close();
    }
  });
});
