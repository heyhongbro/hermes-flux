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
  await expect(page.getByTestId('onboard-mobile-direct-screen')).toBeVisible();
  await page.getByTestId('onboard-direct-host').fill(gw.baseUrl);
  await page.getByTestId('onboard-direct-user').fill(gw.username);
  await page.getByTestId('onboard-direct-pass').fill(gw.password);
  await page.getByTestId('onboard-connect-btn').click();
  await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId('mobile-settings-trigger')).toBeVisible({ timeout: 15_000 });
}

async function openMobileBotHub(page) {
  await page.getByTestId('mobile-hub-menu-trigger').click();
  await page.getByTestId('mobile-hub-menu-bots').click();
  await expect(page.getByTestId('mobile-bot-hub')).toBeVisible({ timeout: 15_000 });
}

async function assertFullPageNoNestedDialog(page, rootLocator, shellSelector) {
  await expect(rootLocator).toBeVisible({ timeout: 15_000 });
  await expect(rootLocator).toHaveAttribute('data-presentation', 'page');
  const rootRole = await rootLocator.getAttribute('role');
  expect(rootRole).not.toBe('dialog');
  await expect(page.locator(`${shellSelector} [role="dialog"]`)).toHaveCount(0);
  await expect(page.locator('.hf-dialog-sheet')).toHaveCount(0);
  await expect(page.locator('.m-bottom-sheet')).toHaveCount(0);
  await expect(page.locator('body > [role="dialog"]:not(.m-settings-page):not(.m-bot-subpage)')).toHaveCount(0);
}

async function assertMobileSurfaceCards(page, rootSelector, scrollSelector) {
  await expect
    .poll(
      async () =>
        page.evaluate((sel) => {
          const root = document.querySelector(sel);
          if (!root) return false;
          const nodes = [root, ...root.querySelectorAll('.hf-nav-push')];
          let parent = root.parentElement;
          while (parent && parent !== document.body) {
            if (parent.classList.contains('hf-nav-push')) nodes.push(parent);
            parent = parent.parentElement;
          }
          return nodes.every((el) => {
            const anims = typeof el.getAnimations === 'function' ? el.getAnimations({ subtree: false }) : [];
            return anims.every((a) => a.playState !== 'running');
          });
        }, rootSelector),
      { timeout: 3_000 },
    )
    .toBe(true);

  const audit = await page.evaluate(
    ({ rootSelector, scrollSelector }) => {
      const root = document.querySelector(rootSelector);
      const scrollEl = document.querySelector(scrollSelector);
      if (!root || !scrollEl) {
        return { ok: false, reason: `Missing root (${Boolean(root)}) or scroll (${Boolean(scrollEl)})` };
      }

      const parseColor = (raw) => {
        const m = String(raw || '').match(/rgba?\(([^)]+)\)/i);
        if (!m) return null;
        const parts = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
        const [r = 0, g = 0, b = 0, a = 1] = parts;
        return { r, g, b, a, rgb: `${r},${g},${b}` };
      };

      const cardProbe = document.createElement('span');
      cardProbe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;background-color:var(--card);';
      document.documentElement.appendChild(cardProbe);
      const expectedCardRaw = getComputedStyle(cardProbe).backgroundColor;
      cardProbe.remove();
      const expectedCard = parseColor(expectedCardRaw);

      const canvasEl = root.closest('.m-settings-page, .m-bot-subpage') || document.body;
      const canvasRaw = getComputedStyle(canvasEl).backgroundColor;
      const canvas = parseColor(canvasRaw);

      const scrollRect = scrollEl.getBoundingClientRect();
      const scrollCs = getComputedStyle(scrollEl);
      const innerLeft = scrollRect.left + parseFloat(scrollCs.paddingLeft || '0');
      const innerRight = scrollRect.right - parseFloat(scrollCs.paddingRight || '0');

      const surfaceRaisedCount = root.querySelectorAll('.surface-raised').length;
      const visibleSurfaces = Array.from(root.querySelectorAll('[data-atom="surface"]')).filter((el) => {
        const st = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return st.display !== 'none' && st.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      });

      const surfaceDetails = visibleSurfaces.map((el) => {
        const st = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        const bg = parseColor(st.backgroundColor);
        const borderCol = parseColor(st.borderTopColor);
        return {
          left: r.left,
          right: r.right,
          width: r.width,
          bgRaw: st.backgroundColor,
          bgAlpha: bg ? bg.a : 0,
          bgRgb: bg ? bg.rgb : '',
          borderTopWidth: st.borderTopWidth,
          borderAlpha: borderCol ? borderCol.a : 0,
          isFullWidth: st.display !== 'inline-flex' && r.width >= 120,
        };
      });

      return {
        ok: true,
        surfaceRaisedCount,
        expectedCardRaw,
        expectedCardRgb: expectedCard ? expectedCard.rgb : '',
        canvasRaw,
        canvasRgb: canvas ? canvas.rgb : '',
        innerLeft,
        innerRight,
        surfaceDetails,
      };
    },
    { rootSelector, scrollSelector },
  );

  expect(audit.ok, audit.reason || 'audit failed').toBe(true);
  expect(audit.surfaceRaisedCount, `${rootSelector}: 禁止出现 .surface-raised`).toBe(0);
  expect(audit.surfaceDetails.length, `${rootSelector}: 必须至少渲染 1 个 [data-atom="surface"]`).toBeGreaterThanOrEqual(1);
  expect(audit.expectedCardRgb, `${rootSelector}: --card (${audit.expectedCardRaw}) 必须与画布 (${audit.canvasRaw}) 区分`).not.toBe(audit.canvasRgb);

  const fullWidthCards = audit.surfaceDetails.filter((s) => s.isFullWidth);
  for (const card of audit.surfaceDetails) {
    expect(card.bgAlpha, `${rootSelector}: Surface 背景不得透明 (${card.bgRaw})`).toBeGreaterThanOrEqual(0.99);
    expect(card.bgRgb, `${rootSelector}: Surface 背景 (${card.bgRaw}) 必须等于 --card (${audit.expectedCardRaw})`).toBe(audit.expectedCardRgb);
    expect(card.bgRgb, `${rootSelector}: Surface 背景不得退化成画布底色`).not.toBe(audit.canvasRgb);
    expect(card.borderTopWidth, `${rootSelector}: Surface 必须带 1px 边框`).toBe('1px');
    expect(card.borderAlpha, `${rootSelector}: Surface 边框颜色不得透明`).toBeGreaterThan(0);
  }
  for (const card of fullWidthCards) {
    expect(Math.abs(card.left - audit.innerLeft), `${rootSelector}: 卡片左缘 (${card.left}) 须贴齐滚动区内距 (${audit.innerLeft})`).toBeLessThanOrEqual(2);
    expect(Math.abs(card.right - audit.innerRight), `${rootSelector}: 卡片右缘 (${card.right}) 须贴齐滚动区内距 (${audit.innerRight})`).toBeLessThanOrEqual(2);
  }
  if (fullWidthCards.length >= 2) {
    const lefts = fullWidthCards.map((c) => c.left);
    const rights = fullWidthCards.map((c) => c.right);
    expect(Math.max(...lefts) - Math.min(...lefts), `${rootSelector}: 多张全宽卡片左缘误差必须 <= 1px`).toBeLessThanOrEqual(1);
    expect(Math.max(...rights) - Math.min(...rights), `${rootSelector}: 多张全宽卡片右缘误差必须 <= 1px`).toBeLessThanOrEqual(1);
  }
}

async function assertGeometryAcrossMobileViewports(page, scrollSelector, rootLocator, viewports = [
  { width: 390, height: 844 },
  { width: 320, height: 740 },
  { width: 430, height: 932 },
]) {
  try {
    for (const vp of viewports) {
      await page.setViewportSize(vp);
      await assertNoHorizontalOverflow(page);
      await assertLayoutIntegrity(page, scrollSelector);
      const box = await rootLocator.boundingBox();
      expect(box, `Full-page root missing box at ${vp.width}x${vp.height}`).toBeTruthy();
      expect(box.x).toBeGreaterThanOrEqual(-1);
      expect(box.x + box.width).toBeLessThanOrEqual(vp.width + 1);
    }
  } finally {
    await page.setViewportSize({ width: 390, height: 844 });
  }
}

test.describe('L3 18b · Mobile Bot Subpages & Model Providers Full-Page Conversion', () => {
  test('18bA · Mobile Providers SwitchDefaultProvider Full-Page Flow, Expensive Confirm & Persistence', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'PRV-18B',
      omitBuiltinOpenai: true,
      customEndpoints: [
        {
          id: 'fn',
          name: 'Flux Node',
          base_url: 'https://fn.example.com/v1',
          model: 'alpha-1',
          models: ['alpha-1'],
          api_mode: 'chat_completions',
          discover_models: true,
          has_api_key: true,
          is_current: true,
          source: 'providers',
        },
        {
          id: 'alt',
          name: 'Alt Node',
          base_url: 'https://alt.example.com/v1',
          model: 'alt-1',
          models: ['alt-1', 'alt-2', 'alt-3', 'alt-4', 'alt-5', 'alt-6', 'alt-expensive'],
          api_mode: 'chat_completions',
          discover_models: true,
          has_api_key: true,
          is_current: false,
          source: 'providers',
        },
        {
          id: 'beta',
          name: 'Beta Node',
          base_url: 'https://beta.example.com/v1',
          model: 'beta-1',
          models: ['beta-1'],
          api_mode: 'chat_completions',
          discover_models: true,
          has_api_key: true,
          is_current: false,
          source: 'providers',
        },
      ],
      initialProvider: 'fn',
      initialModel: 'alpha-1',
      oauthProviders: [],
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page);
    const modelSetBodies = [];
    page.on('request', (req) => {
      if (req.method() === 'POST' && req.url().includes('/__gw/proxy')) {
        try {
          const parsed = req.postDataJSON();
          if (parsed?.path?.startsWith('/api/model/set')) {
            modelSetBodies.push(parsed.body);
          }
        // gate-degrade: 非 JSON 请求体忽略解析
        } catch {}
      }
    });

    try {
      await connectMobileDirect(page, live.baseUrl, gw);
      await page.getByTestId('mobile-settings-trigger').click();
      await page.getByTestId('mobile-settings-row-providers').click();
      await expect(page.getByTestId('mobile-settings-providers')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('[data-provider-key="custom:fn"]')).toBeVisible({ timeout: 15_000 });

      // 滚动下方后打开 SwitchDefaultProvider，确认 scrollTop 归零且主列表卸载
      await page.evaluate(() => {
        const sc = document.querySelector('.m-settings-page__scroll');
        if (sc) sc.scrollTop = 180;
      });
      await page.getByTestId('provider-manage-fn').click();
      await page.locator('[data-provider-key="custom:fn"] [data-agent-profile="default"]').click();

      const swPage = page.getByTestId('switch-default-dialog');
      await assertFullPageNoNestedDialog(page, swPage, '.m-settings-page');
      await assertMobileSurfaceCards(page, '[data-testid="switch-default-dialog"]', '.m-settings-page__scroll');
      await expect(swPage.locator('[role="tablist"]')).toBeVisible();
      await expect(swPage.locator('.model-source-rail')).toHaveCount(0);
      await expect(page.getByTestId('settings-gateway-scope-bar')).toHaveCount(0);
      await expect(page.locator('[data-provider-key="custom:fn"]')).toHaveCount(0);
      const scrollAfterOpen = await page.evaluate(() => document.querySelector('.m-settings-page__scroll')?.scrollTop ?? -1);
      expect(scrollAfterOpen).toBe(0);

      // 过滤前校验 >=44px 热区、单行底栏按钮首屏 <=844px 可达且非 sticky、底部 beta-1 可点，随后测空态搜索、过滤与三档视口几何
      const searchInput = swPage.locator('input[type="text"], input[type="search"]').first();
      await expect(searchInput).toBeVisible();
      const preFilterAudit = await page.evaluate(() => {
        const footerBtns = Array.from(
          document.querySelectorAll('[data-testid="switch-default-cancel-btn"], [data-testid="switch-default-confirm-btn"]'),
        ).map((el) => {
          const footer = el.parentElement;
          const rect = el.getBoundingClientRect();
          return {
            id: el.getAttribute('data-testid'),
            height: rect.height,
            bottom: rect.bottom,
            parentPosition: footer ? getComputedStyle(footer).position : '',
          };
        });
        const els = Array.from(
          document.querySelectorAll('[data-testid="switch-default-dialog"] button, [data-testid="switch-default-dialog"] input, [data-testid="mobile-settings-back"]'),
        ).filter((el) => {
          const style = getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
        });
        return {
          footerBtns,
          boxes: els.map((el) => ({
            id: el.getAttribute('data-testid') || el.getAttribute('data-provider-filter') || el.getAttribute('aria-label') || el.textContent?.trim(),
            height: el.getBoundingClientRect().height,
          })),
        };
      });
      expect(preFilterAudit.boxes.some((b) => b.id === 'all')).toBe(true);
      for (const b of preFilterAudit.boxes) {
        expect(b.height, `Control "${b.id}" must meet >=44px hit height`).toBeGreaterThanOrEqual(44);
      }
      expect(preFilterAudit.footerBtns).toHaveLength(2);
      for (const fb of preFilterAudit.footerBtns) {
        expect(fb.parentPosition, `${fb.id} footer must be in-flow (not sticky)`).not.toBe('sticky');
        expect(fb.height, `${fb.id} height must be >= 44px`).toBeGreaterThanOrEqual(44);
        expect(fb.bottom, `${fb.id} pre-filter bottom (${fb.bottom}) must fit within 844px viewport`).toBeLessThanOrEqual(844);
      }

      const betaRow = swPage.locator('[data-replacement-model="beta-1"]');
      await expect(betaRow).toBeVisible();
      await betaRow.click();
      await expect(betaRow).toHaveAttribute('aria-checked', 'true');

      await searchInput.fill('__no_such_model_18b__');
      await expect(swPage.locator('[data-pattern="empty-state"]')).toBeVisible();

      await searchInput.fill('alt-expensive');
      await expect(swPage.locator('[data-replacement-model="alt-expensive"]')).toBeVisible();
      const clearBtn = swPage.locator('button[aria-label*="Clear"], button[aria-label*="清除"], button[aria-label*="清空"]').first();
      await expect(clearBtn).toBeVisible();
      const clearBox = await clearBtn.boundingBox();
      expect(clearBox && clearBox.height).toBeGreaterThanOrEqual(44);

      await assertGeometryAcrossMobileViewports(page, '.m-settings-page__scroll', swPage);

      await clearBtn.click();
      await expect(swPage.locator('[data-replacement-model="alt-1"]')).toBeVisible();
      await swPage.locator('[data-provider-filter="alt"]').click();
      await expect(swPage.locator('[data-replacement-model="beta-1"]')).toHaveCount(0);

      // 选 alt-expensive -> 首次触发 confirmRequired 留页告警 -> 二次确认提交持久化
      await swPage.locator('[data-replacement-model="alt-expensive"]').click();
      await page.getByTestId('switch-default-confirm-btn').click();
      await expect(swPage).toBeVisible();
      await expect(swPage.locator('[role="alert"]')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('switch-default-confirm-btn')).toContainText(/仍然切换并关闭|Switch and disable anyway/i);

      await page.getByTestId('switch-default-confirm-btn').click();
      await expect(swPage).toHaveCount(0, { timeout: 15_000 });
      await expect(page.getByTestId('mobile-settings-providers')).toBeVisible();
      await expect(page.getByTestId('provider-add-btn')).toBeVisible();
      await page.getByTestId('provider-manage-alt').click();
      await expect(page.locator('[data-provider-key="custom:alt"] [data-agent-state="active"] [data-agent-profile="default"]')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('mobile-settings-back').click();
      await expect(page.getByTestId('provider-manage-fn')).toHaveCount(0);

      expect(modelSetBodies.some((b) => Boolean(b?.confirm_expensive_model))).toBe(true);
      expect(
        gw.getRequestCounts().httpRequests.some((r) => r.method === 'POST' && String(r.path || '').startsWith('/api/model/set')),
      ).toBe(true);

      // 刷新页面确认真网关持久化保留 alt 为默认
      await page.reload();
      await expect(page.getByTestId('mobile-settings-trigger')).toBeVisible({ timeout: 15_000 });
      await page.getByTestId('mobile-settings-trigger').click();
      await page.getByTestId('mobile-settings-row-providers').click();
      await page.getByTestId('provider-manage-alt').click();
      await expect(page.locator('[data-provider-key="custom:alt"] [data-agent-state="active"] [data-agent-profile="default"]')).toBeVisible({ timeout: 15_000 });

      // 再打开切换到 beta 的切换页并派发 hermes-mobile-back，仅退出至提供商列表
      await page.locator('[data-provider-key="custom:alt"] [data-agent-profile="default"]').click();
      await assertFullPageNoNestedDialog(page, page.getByTestId('switch-default-dialog'), '.m-settings-page');
      await page.evaluate(() => {
        window.dispatchEvent(new CustomEvent('hermes-mobile-back', { cancelable: true }));
      });
      await expect(page.getByTestId('switch-default-dialog')).toHaveCount(0);
      await expect(page.getByTestId('mobile-settings-providers')).toBeVisible();

      // 校验 AddProviderDialog 订阅与自定义双 Tab 的全屏 L1 Surface 卡片规范
      await page.getByTestId('mobile-settings-back').click();
      await page.getByTestId('provider-add-btn').click();
      const addPage = page.getByTestId('provider-add-dialog');
      await assertFullPageNoNestedDialog(page, addPage, '.m-settings-page');
      await page.getByTestId('provider-tab-subscription').click();
      await assertMobileSurfaceCards(page, '[data-testid="provider-add-dialog"]', '.m-settings-page__scroll');
      await page.getByTestId('mobile-settings-back').click();
      await page.getByTestId('provider-tab-custom').click();
      await assertMobileSurfaceCards(page, '[data-testid="provider-add-dialog"]', '.m-settings-page__scroll');
      await page.getByTestId('mobile-settings-back').click();
      await expect(page.getByTestId('provider-tab-custom')).toBeVisible();
      await page.getByTestId('mobile-settings-back').click();
      await expect(addPage).toHaveCount(0);
      await expect(page.getByTestId('mobile-settings-providers')).toBeVisible();

      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });

  test('18bB · Mobile Bot Wizard Full-Page Layout, Cancel / Hardware Back & Blank / Clone Create', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'WIZ-18B',
      extraProfiles: [{ name: 'seed-bot', display_name: 'Seed Bot' }],
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page);

    try {
      await connectMobileDirect(page, live.baseUrl, gw);
      await openMobileBotHub(page);

      // 1. 打开向导 -> 校验全屏根、零弹框、三视口几何及取消/硬件返回
      await page.getByTestId('mobile-bot-create-trigger').click();
      const wiz = page.getByTestId('mobile-bot-wizard-sheet');
      await assertFullPageNoNestedDialog(page, wiz, '[data-testid="mobile-bot-wizard-sheet"]');
      await expect(wiz).toHaveAttribute('role', 'region');
      await expect(page.getByTestId('mobile-bot-wizard-back')).toBeVisible();
      await assertGeometryAcrossMobileViewports(page, '[data-testid="mobile-bot-wizard-sheet"]', wiz);

      for (const btnId of ['mobile-bot-wizard-cancel', 'mobile-bot-wizard-submit']) {
        const box = await page.getByTestId(btnId).boundingBox();
        expect(box && box.height >= 44, `${btnId} height must be >= 44px`).toBe(true);
      }

      // 切换模式、打开克隆源选择器验证 Seed Bot 后通过 hermes-mobile-back 退回 Hub
      await wiz.locator('[data-segmented-value="clone"]').click();
      await wiz.locator('button[data-atom="select"]').click();
      const cloneSheet = page.getByRole('dialog', { name: /Source BOT|从哪个 BOT 克隆/i });
      await expect(cloneSheet).toContainText(/Seed Bot|seed-bot/i);
      await cloneSheet.getByRole('button', { name: /Seed Bot|seed-bot/i }).click();
      await expect(cloneSheet).toHaveCount(0);
      await wiz.locator('[data-segmented-value="blank"]').click();
      await page.evaluate(() => {
        window.dispatchEvent(new CustomEvent('hermes-mobile-back', { cancelable: true }));
      });
      await expect(wiz).toHaveCount(0);
      await expect(page.getByTestId('mobile-bot-hub')).toBeVisible();

      // 点击底部取消同样退出
      await page.getByTestId('mobile-bot-create-trigger').click();
      await expect(wiz).toBeVisible();
      await page.getByTestId('mobile-bot-wizard-cancel').click();
      await expect(wiz).toHaveCount(0);

      // 2. 空白创建 ops-mob
      await page.getByTestId('mobile-bot-create-trigger').click();
      const inputs = wiz.locator('input[type=text]');
      await inputs.nth(0).fill('ops-mob');
      await inputs.nth(1).fill('Ops Mobile');
      await page.getByTestId('mobile-bot-wizard-submit').click();
      await expect(wiz).toHaveCount(0, { timeout: 15_000 });
      expect(gw.getRequestCounts().rpcCalls.filter((m) => m === 'profiles.create').length).toBeGreaterThanOrEqual(1);
      const mobPill = page.locator('[data-bot-id="ops-mob"]');
      await expect(mobPill).toBeVisible({ timeout: 10_000 });
      await mobPill.click();
      await expect(page.getByTestId('mobile-bot-hub')).toContainText(/Ops Mobile|ops-mob/i, { timeout: 10_000 });

      // 3. 克隆创建 ops-clone
      await page.getByTestId('mobile-bot-create-trigger').click();
      await wiz.locator('[data-segmented-value="clone"]').click();
      await wiz.locator('input[type=text]').nth(0).fill('ops-clone');
      await wiz.locator('input[type=text]').nth(1).fill('Ops Clone');
      await page.getByTestId('mobile-bot-wizard-submit').click();
      await expect(wiz).toHaveCount(0, { timeout: 15_000 });
      expect(gw.getRequestCounts().rpcCalls.filter((m) => m === 'profiles.create').length).toBeGreaterThanOrEqual(2);
      const clonePill = page.locator('[data-bot-id="ops-clone"]');
      await expect(clonePill).toBeVisible({ timeout: 10_000 });
      await clonePill.click();
      await expect(page.getByTestId('mobile-bot-hub')).toContainText(/Ops Clone|ops-clone/i, { timeout: 10_000 });

      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });

  test('18bC · Mobile Bot Skills (Detail & Install) + MCP (Add & Remove) Full-Page Flows', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'SET-BOT',
      mcpServers: [{ name: 'set-bot-mcp', enabled: true, transport: 'stdio' }],
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page);
    const subpageShell = page.locator('.m-bot-subpage[data-open="true"]');
    const saveBar = subpageShell.getByTestId('mobile-bot-save-bar');

    try {
      await connectMobileDirect(page, live.baseUrl, gw);
      await openMobileBotHub(page);
      await page.locator('[data-bot-card="default"]').click();

      // 1. Skills 子页制造脏草稿，先正断言 SaveBar 可见
      await page.getByTestId('mobile-bot-row-skills').click();
      await expect(subpageShell).toBeVisible({ timeout: 15_000 });
      const skillRow = page.locator('[data-bot-capability-row="set-bot-skill"]');
      await expect(skillRow).toBeVisible({ timeout: 10_000 });
      await skillRow.locator('[role="switch"]').click();
      await expect(saveBar).toHaveCount(1);
      await expect(saveBar).toBeVisible();

      // 1a. SkillDetailDialog 全屏页
      await skillRow.locator('.m-bot-cap-row__main').click();
      const skillDetail = page.locator('[data-skill-detail-dialog="true"]');
      await assertFullPageNoNestedDialog(page, skillDetail, '.m-bot-subpage');
      await expect(saveBar).toHaveCount(0);
      await expect(page.getByTestId('mobile-bot-cap-action')).toHaveCount(0);
      const sdMetrics = await skillDetail.evaluate((el) => ({
        translate: getComputedStyle(el).translate,
        maxHeight: getComputedStyle(el).maxHeight,
      }));
      expect(sdMetrics.translate).toBe('none');
      expect(sdMetrics.maxHeight).toBe('none');
      await assertMobileSurfaceCards(page, '[data-skill-detail-dialog="true"]', '.m-bot-subpage__scroll');
      await assertGeometryAcrossMobileViewports(page, '.m-bot-subpage__scroll', skillDetail);

      await skillDetail.locator('[data-segmented-value="raw"]').click();
      await expect(skillDetail).toContainText(/Built-in skill documentation/i);
      await skillDetail.locator('[data-segmented-value="rendered"]').click();

      // hermes-mobile-back 返回列表并恢复 SaveBar
      await page.evaluate(() => {
        window.dispatchEvent(new CustomEvent('hermes-mobile-back', { cancelable: true }));
      });
      await expect(skillDetail).toHaveCount(0);
      await expect(saveBar).toHaveCount(1);

      // 1b. SkillInstallDialog 全屏页
      await page.getByTestId('mobile-bot-cap-action').click();
      const skillInstall = page.locator('[data-skill-install-dialog="true"]');
      await assertFullPageNoNestedDialog(page, skillInstall, '.m-bot-subpage');
      await expect(saveBar).toHaveCount(0);
      await expect(skillInstall).toContainText('git-changelog', { timeout: 10_000 });
      await assertMobileSurfaceCards(page, '[data-skill-install-dialog="true"]', '.m-bot-subpage__scroll');
      await assertGeometryAcrossMobileViewports(page, '.m-bot-subpage__scroll', skillInstall);

      await skillInstall.locator('form input').fill('__no_such_skill_18b__');
      await skillInstall.locator('form button[type="submit"]').click();
      await expect(skillInstall.locator('[data-pattern="empty-state"]')).toBeVisible({ timeout: 10_000 });
      await assertMobileSurfaceCards(page, '[data-skill-install-dialog="true"]', '.m-bot-subpage__scroll');

      await skillInstall.locator('form input').fill('git');
      await skillInstall.locator('form button[type="submit"]').click();
      const installBtn = skillInstall.getByRole('button', { name: /安装|Install/i }).first();
      await installBtn.click();
      await expect(skillInstall).toContainText(/已安装|Installed/i, { timeout: 10_000 });
      await page.getByTestId('mobile-bot-subpage-back').click();
      await expect(skillInstall).toHaveCount(0);
      await expect(page.locator('[data-bot-capability-row="official/git-changelog"], [data-bot-capability-row="git-changelog"]')).toBeVisible({ timeout: 10_000 });
      await saveBar.getByTestId('mobile-bot-save-reset').click();

      // 2. 切回 Hub -> 进入 MCP 子页制造脏草稿并正断言 SaveBar 可见
      await page.getByTestId('mobile-bot-subpage-back').click();
      await page.getByTestId('mobile-bot-row-mcp').click();
      const mcpSeedRow = page.locator('[data-bot-capability-row]').first();
      await expect(mcpSeedRow).toBeVisible({ timeout: 10_000 });
      await mcpSeedRow.locator('[role="switch"]').click();
      await expect(saveBar).toHaveCount(1);
      await expect(saveBar).toBeVisible();

      // 2a. McpAddDialog 全屏页
      await page.getByTestId('mobile-bot-cap-action').click();
      const mcpAdd = page.locator('[data-mcp-add-dialog="true"]');
      await assertFullPageNoNestedDialog(page, mcpAdd, '.m-bot-subpage');
      await expect(saveBar).toHaveCount(0);
      await expect(mcpAdd).toContainText('github', { timeout: 10_000 });
      await assertMobileSurfaceCards(page, '[data-mcp-add-dialog="true"]', '.m-bot-subpage__scroll');
      await mcpAdd.locator('[data-atom="surface"] > div', { hasText: 'postgres' }).getByRole('button', { name: /^(添加|Add)$/i }).click();
      await expect(mcpAdd.locator('#mcp-preset-alias')).toBeVisible();
      await assertMobileSurfaceCards(page, '[data-mcp-add-dialog="true"]', '.m-bot-subpage__scroll');
      await assertGeometryAcrossMobileViewports(page, '.m-bot-subpage__scroll', mcpAdd);

      // 自定义模式空表单提交触发校验告警留页 -> 切回预设校验空态搜索并安装 github
      await mcpAdd.locator('[data-segmented-value="custom"]').click();
      await assertMobileSurfaceCards(page, '[data-mcp-add-dialog="true"]', '.m-bot-subpage__scroll');
      await mcpAdd.getByRole('button', { name: /添加|Add/i }).last().click();
      await expect(mcpAdd.locator('[role="alert"]')).toBeVisible();
      await assertMobileSurfaceCards(page, '[data-mcp-add-dialog="true"]', '.m-bot-subpage__scroll');
      await mcpAdd.locator('[data-segmented-value="preset"]').click();
      await mcpAdd.locator('input').first().fill('__no_such_mcp_18b__');
      await expect(mcpAdd.locator('[data-pattern="empty-state"]')).toBeVisible();
      await assertMobileSurfaceCards(page, '[data-mcp-add-dialog="true"]', '.m-bot-subpage__scroll');
      await mcpAdd.locator('input').first().fill('github');
      await mcpAdd.locator('[data-atom="surface"] > div', { hasText: 'github' }).getByRole('button', { name: /^(添加|Add)$/i }).click();
      await expect(mcpAdd).toHaveCount(0, { timeout: 10_000 });
      const addedGhRow = page.locator('[data-bot-capability-row="github"]');
      await expect(addedGhRow).toBeVisible({ timeout: 10_000 });
      await expect(saveBar).toHaveCount(1);

      // 2b. McpRemoveConfirmDialog 全屏确认页 -> Cancel 保留 -> Confirm 删除
      await page.getByTestId('mobile-mcp-detail-github').click();
      await expect(page.getByTestId('mobile-mcp-service')).toBeVisible();
      await addedGhRow.locator('button[aria-label*="移除"], button[aria-label*="删除"], button[aria-label*="Remove"]').click();
      const mcpRemove = page.locator('[data-mcp-remove-dialog="true"]');
      await assertFullPageNoNestedDialog(page, mcpRemove, '.m-bot-subpage');
      await expect(saveBar).toHaveCount(0);
      await assertMobileSurfaceCards(page, '[data-mcp-remove-dialog="true"]', '.m-bot-subpage__scroll');
      await assertGeometryAcrossMobileViewports(page, '.m-bot-subpage__scroll', mcpRemove);

      await mcpRemove.locator('button').first().click();
      await expect(mcpRemove).toHaveCount(0);
      await expect(page.getByTestId('mobile-mcp-service')).toBeVisible();
      await page.getByTestId('mobile-bot-subpage-back').click();
      await expect(addedGhRow).toBeVisible();
      await expect(saveBar).toHaveCount(1);

      await page.getByTestId('mobile-mcp-detail-github').click();
      await expect(page.getByTestId('mobile-mcp-service')).toBeVisible();
      await addedGhRow.locator('button[aria-label*="移除"], button[aria-label*="删除"], button[aria-label*="Remove"]').click();
      await expect(mcpRemove).toBeVisible();
      await mcpRemove.locator('button').nth(1).click();
      await expect(mcpRemove).toHaveCount(0, { timeout: 10_000 });
      await expect(addedGhRow).toHaveCount(0, { timeout: 10_000 });
      expect(gw.getRequestCounts().rpcCalls.includes('mcp.servers.remove')).toBe(true);

      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });

  test('18bD · Mobile Bot Memory Constellation Node Detail Full-Page Edit, Back & Delete', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'MEM-18B',
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page);
    const subpageShell = page.locator('.m-bot-subpage[data-open="true"]');
    const saveBar = subpageShell.getByTestId('mobile-bot-save-bar');

    try {
      await connectMobileDirect(page, live.baseUrl, gw);
      await openMobileBotHub(page);
      await page.locator('[data-bot-card="default"]').click();

      // 先在 skills 子页改一个开关制造脏草稿，再切去 memory 并先正断言 SaveBar 存在
      await page.getByTestId('mobile-bot-row-skills').click();
      const firstSkillSwitch = page.locator('[data-bot-capability-row] [role="switch"]').first();
      await expect(firstSkillSwitch).toBeVisible({ timeout: 10_000 });
      await firstSkillSwitch.click();
      await expect(saveBar).toHaveCount(1);
      await page.getByTestId('mobile-bot-subpage-back').click();

      await page.getByTestId('mobile-bot-row-memory').click();
      await expect(subpageShell).toBeVisible({ timeout: 15_000 });
      await expect(saveBar).toHaveCount(1);
      await expect(page.getByTestId('mobile-bot-memory-open-chat')).toBeVisible();

      // 1. 从星图技能列表点击 skill:deploy-check 打开全屏详情页
      const skillItem = page.getByTestId('mobile-constellation-skill-item-skill:deploy-check');
      await expect(skillItem).toBeVisible({ timeout: 15_000 });
      await skillItem.click();

      const cPage = page.locator('[data-constellation-detail-dialog="true"][data-variant="mobile"]');
      await assertFullPageNoNestedDialog(page, cPage, '.m-bot-subpage');
      await expect(page.getByTestId('mobile-constellation-detail-back')).toHaveCount(0);
      await expect(page.getByTestId('mobile-bot-memory-open-chat')).toHaveCount(0);
      await expect(saveBar).toHaveCount(0);
      const metrics = await cPage.evaluate((el) => ({
        translate: getComputedStyle(el).translate,
        maxHeight: getComputedStyle(el).maxHeight,
      }));
      expect(metrics.translate).toBe('none');
      expect(metrics.maxHeight).toBe('none');
      await assertMobileSurfaceCards(page, '[data-constellation-detail-dialog="true"][data-variant="mobile"]', '.m-bot-subpage__scroll');
      await assertGeometryAcrossMobileViewports(page, '.m-bot-subpage__scroll', cPage);

      // raw / rendered 切换与编辑保存持久化
      await cPage.locator('[data-segmented-value="raw"]').click();
      await cPage.locator('[data-segmented-value="rendered"]').click();
      await page.getByTestId('mobile-constellation-edit').click();
      const updatedBody = '# Deploy Check Edited 18B\nVerified mobile fullpage edit.';
      await cPage.locator('textarea').fill(updatedBody);
      await page.getByTestId('mobile-constellation-save').click();
      await expect(cPage.locator('textarea')).toHaveCount(0, { timeout: 10_000 });
      await expect(page.getByTestId('mobile-bot-subpage-back')).toBeEnabled({ timeout: 10_000 });
      await expect(cPage).toContainText('Deploy Check Edited 18B', { timeout: 10_000 });

      // hermes-mobile-back 返回星图并恢复 SaveBar 与锁定说明卡
      await page.evaluate(() => {
        window.dispatchEvent(new CustomEvent('hermes-mobile-back', { cancelable: true }));
      });
      await expect(cPage).toHaveCount(0);
      await expect(saveBar).toHaveCount(1);
      await expect(page.getByTestId('mobile-bot-memory-open-chat')).toBeVisible();

      // 2. 切过滤至仅 memory 后经画布预览条 open-detail 打开并执行两步删除
      await page.getByTestId('mobile-constellation-filter-memory').click();
      await page.getByTestId('mobile-constellation-open-detail').click();
      await assertFullPageNoNestedDialog(page, cPage, '.m-bot-subpage');
      await page.getByTestId('mobile-constellation-delete').click();
      await expect(page.getByTestId('mobile-constellation-delete-confirm')).toBeVisible();
      await assertMobileSurfaceCards(page, '[data-constellation-detail-dialog="true"][data-variant="mobile"]', '.m-bot-subpage__scroll');
      await page.getByTestId('mobile-constellation-delete-confirm').click();
      await expect(cPage).toHaveCount(0, { timeout: 10_000 });
      await expect(page.getByTestId('mobile-bot-memory-open-chat')).toBeVisible();
      await expect(page.getByTestId('mobile-constellation-filter-memory')).toContainText('(0)');
      expect(
        gw.getRequestCounts().httpRequests.some((r) => r.method === 'DELETE' && String(r.path || '').startsWith('/api/learning/node')),
      ).toBe(true);

      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });
});
