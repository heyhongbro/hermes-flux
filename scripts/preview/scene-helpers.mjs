/**
 * PR UI 预览共享 Playwright 辅助函数（交互、时钟冻结、几何与单图断言）
 */

import fs from 'node:fs';
import path from 'node:path';

/**
 * 浏览器侧安全冻结时钟脚本（绝不 monkey-patch Node 全局 Date.now()）。
 * 仅冻结无参 `new Date()` 与 `Date.now()`，保持 `new Date(value)` / `Date.UTC` / `Date.parse` 原样可用。
 */
export function buildBrowserFrozenClockScript(fixedNowMs) {
  return `(() => {
    const FIXED = ${Number(fixedNowMs)};
    const OrigDate = Date;
    const FrozenDate = new Proxy(OrigDate, {
      apply() {
        return new OrigDate(FIXED).toString();
      },
      construct(target, args, newTarget) {
        if (args.length === 0) return Reflect.construct(target, [FIXED], newTarget);
        return Reflect.construct(target, args, newTarget);
      },
      get(target, prop, receiver) {
        if (prop === 'now') return () => FIXED;
        return Reflect.get(target, prop, receiver);
      },
    });
    globalThis.Date = FrozenDate;
  })();`;
}

export async function smoothClick(page, locator) {
  await locator.waitFor({ state: 'visible', timeout: 15_000 });
  const box = await locator.boundingBox();
  if (box) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 10 });
  }
  await locator.click();
}

export async function smoothFill(page, locator, value) {
  await smoothClick(page, locator);
  await locator.fill(value);
}

export async function connectDirectInUi(page, liveUrl, harness, { mobile = false } = {}) {
  const qs = mobile ? '?shell=mobile&reset=1' : '?reset=1';
  await page.goto(`${liveUrl}/${qs}`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('gateway-onboarding-flow').waitFor({ state: 'visible', timeout: 15_000 });
  if (mobile) {
    await smoothClick(page, page.getByTestId('onboard-mobile-tab-direct'));
    await page.getByTestId('onboard-mobile-direct-screen').waitFor({ state: 'visible', timeout: 10_000 });
  } else {
    await smoothClick(page, page.getByTestId('onboard-direct'));
    await page.getByTestId('onboard-direct-screen').waitFor({ state: 'visible', timeout: 10_000 });
  }
  await smoothFill(page, page.getByTestId('onboard-direct-host'), harness.gatewayUrl);
  await smoothFill(page, page.getByTestId('onboard-direct-user'), harness.username);
  await smoothFill(page, page.getByTestId('onboard-direct-pass'), harness.password);
  await smoothClick(page, page.getByTestId('onboard-connect-btn'));
  await page.getByTestId('gateway-onboarding-flow').waitFor({ state: 'detached', timeout: 15_000 });
}

export async function openSeededRichSession(page) {
  const richItem = page.locator('.session-item', { hasText: '工作区架构与质量门禁分析' }).first();
  const fallbackItem = page.locator('.session-item').first();
  await fallbackItem.waitFor({ state: 'visible', timeout: 15_000 });
  const target = (await richItem.count()) > 0 ? richItem : fallbackItem;
  await smoothClick(page, target);
  await page.locator('#conversation-stream').waitFor({ state: 'visible', timeout: 15_000 });
}

export async function applyUiLocale(page, langCode) {
  const shortLang = langCode.startsWith('en') ? 'en' : 'zh';
  await page.evaluate((val) => {
    localStorage.setItem('hermes_flux_lang', val);
  }, shortLang);
  await page.reload({ waitUntil: 'domcontentloaded' });
}

export async function applyUiTheme(page, themeId = 'obsidian-gold', { reload = true } = {}) {
  const isLight = themeId === 'jade-white';
  await page.evaluate(
    ({ theme, light }) => {
      localStorage.setItem('hermes_flux_theme', theme);
      localStorage.setItem('hermes_flux_mobile_appearance', light ? 'light' : 'dark');
    },
    { theme: themeId, light: isLight },
  );
  if (reload) {
    await page.reload({ waitUntil: 'domcontentloaded' });
  }
}

export async function waitForStableLayout(page, testId, minWidth = 240) {
  await page.waitForFunction(
    ({ id, minW }) => {
      const el = document.querySelector(`[data-testid="${id}"]`);
      if (!(el instanceof HTMLElement)) return false;
      const r = el.getBoundingClientRect();
      if (r.width < minW || r.height <= 0) return false;
      const pod = document.getElementById('flux-inspector-pod');
      if (pod && pod.classList.contains('inspector-collapsed')) return false;
      if (typeof pod?.getAnimations === 'function') {
        const running = pod.getAnimations().some((anim) => anim.playState === 'running');
        if (running) return false;
      }
      return true;
    },
    { id: testId, minW: minWidth },
    { timeout: 15_000, polling: 60 },
  );
}

export async function waitForConnPillDetach(page) {
  await page
    .waitForFunction(() => document.querySelectorAll('.conn-pill').length === 0, null, { timeout: 5_000 })
    .catch((err) => {
      // gate-degrade: 若胶囊已提前退场或不存在则忽略等待超时
      if (err && !/Timeout/i.test(String(err.message || err))) {
        console.warn('[preview] conn-pill detach warning:', err?.message || String(err));
      }
    });
}

/**
 * 评估桌面端右侧栏（双栏头 40px+36px、348px 窄栏不溢出）与移动端 44px 触控热区几何合规性。
 */
export function evaluateSceneGeometry(metrics, opts = {}) {
  const violations = [];
  const details = [];
  const record = (detail) => {
    violations.push(detail.message);
    details.push(detail);
  };
  const shells = Array.isArray(metrics?.inspectorShells) ? metrics.inspectorShells : [];

  for (const shell of shells) {
    const label = shell.testId || 'unknown';
    if (shell.scrollWidth > shell.clientWidth + 1) {
      record({
        kind: 'inspector-horizontal-overflow',
        selector: label,
        measured: `scrollWidth=${shell.scrollWidth}px > clientWidth=${shell.clientWidth}px`,
        threshold: `scrollWidth<=${shell.clientWidth + 1}px`,
        message: `RightInspectorShell "${label}" overflows horizontally (scrollWidth=${shell.scrollWidth} > clientWidth=${shell.clientWidth}).`,
      });
    }
    if ((shell.headerMode || 'default') === 'default') {
      if (shell.headerHeight > 44) {
        record({
          kind: 'inspector-header-height',
          selector: label,
          measured: `${Math.round(shell.headerHeight)}px`,
          threshold: '<=44px (40px budget)',
          message: `RightInspectorShell "${label}" header height ${Math.round(shell.headerHeight)}px exceeds 40px budget.`,
        });
      }
      if (shell.utilityHeight !== null && shell.utilityHeight !== undefined && shell.utilityHeight > 40) {
        record({
          kind: 'inspector-utility-height',
          selector: label,
          measured: `${Math.round(shell.utilityHeight)}px`,
          threshold: '<=40px (36px budget)',
          message: `RightInspectorShell "${label}" utilityBar height ${Math.round(shell.utilityHeight)}px exceeds 36px budget.`,
        });
      }
      const totalChrome = (shell.headerHeight || 0) + (shell.utilityHeight || 0);
      if (totalChrome > 80) {
        record({
          kind: 'inspector-combined-chrome',
          selector: label,
          measured: `${Math.round(totalChrome)}px`,
          threshold: '<=80px',
          message: `RightInspectorShell "${label}" combined top chrome ${Math.round(totalChrome)}px exceeds 80px budget.`,
        });
      }
      for (const child of shell.overflowingHeaderChildren || []) {
        record({
          kind: 'inspector-header-child-clip',
          selector: `${label} > ${child.label}`,
          measured: `right=${Math.round(child.right)}px > shell.right=${Math.round(shell.right)}px`,
          threshold: `right<=${Math.round(shell.right) + 2}px`,
          message: `RightInspectorShell "${label}" header child "${child.label}" clips past right edge (${Math.round(child.right)} > ${Math.round(shell.right)}).`,
        });
      }
    }
  }

  if (opts.isMobile) {
    const minTouchPx = opts.minTouchPx ?? 44;
    const controls = Array.isArray(metrics?.mobileTouchTargets) ? metrics.mobileTouchTargets : [];
    for (const ctrl of controls) {
      if (ctrl.effectiveWidth < minTouchPx - 0.5 || ctrl.effectiveHeight < minTouchPx - 0.5) {
        record({
          kind: 'mobile-touch-target',
          selector: ctrl.label,
          measured: `${Math.round(ctrl.effectiveWidth)}x${Math.round(ctrl.effectiveHeight)}px`,
          threshold: `>=${minTouchPx}x${minTouchPx}px`,
          message: `Mobile control "${ctrl.label}" hit target ${Math.round(ctrl.effectiveWidth)}x${Math.round(ctrl.effectiveHeight)}px is below ${minTouchPx}px minimum.`,
        });
      }
    }
  }

  return { ok: violations.length === 0, violations, details };
}

export async function collectSceneGeometryMetrics(page, scene) {
  return page.evaluate((isMobile) => {
    const isVisible = (el) => {
      if (!(el instanceof HTMLElement)) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };

    const inspectorShells = [];
    for (const shell of document.querySelectorAll('[data-pattern="right-inspector-shell"]')) {
      if (!isVisible(shell)) continue;
      const rect = shell.getBoundingClientRect();
      const headerMode = shell.getAttribute('data-header-mode') || 'default';
      const headerEl = shell.querySelector(':scope > header');
      const headerHeight = headerEl ? headerEl.getBoundingClientRect().height : 0;
      const directDivs = [...shell.children].filter((child) => child.tagName === 'DIV');
      const utilityEl =
        headerMode === 'default' && directDivs.length >= 2 && directDivs[0].classList.contains('h-9')
          ? directDivs[0]
          : null;
      const utilityHeight = utilityEl ? utilityEl.getBoundingClientRect().height : null;

      const overflowingHeaderChildren = [];
      if (headerEl) {
        for (const child of headerEl.querySelectorAll('button, [role="button"], h1, input')) {
          if (!isVisible(child)) continue;
          const cr = child.getBoundingClientRect();
          if (cr.right > rect.right + 2) {
            overflowingHeaderChildren.push({
              label: child.getAttribute('data-testid') || child.textContent?.trim() || child.tagName,
              right: cr.right,
            });
          }
        }
      }

      inspectorShells.push({
        testId: shell.getAttribute('data-testid') || '',
        headerMode,
        scrollWidth: shell.scrollWidth,
        clientWidth: shell.clientWidth,
        right: rect.right,
        headerHeight,
        utilityHeight,
        overflowingHeaderChildren,
      });
    }

    const mobileTouchTargets = [];
    if (isMobile) {
      const isInViewport = (el) => {
        if (!isVisible(el)) return false;
        if (el.getAttribute('aria-hidden') === 'true' || el.getAttribute('data-open') === 'false') return false;
        const r = el.getBoundingClientRect();
        return r.right > 0 && r.left < window.innerWidth && r.bottom > 0 && r.top < window.innerHeight;
      };
      const dialogRoots = [
        ...document.querySelectorAll('[role="dialog"][data-state="open"], [data-mobile-sheet="true"]'),
      ].filter((el) => isVisible(el) && el.getAttribute('aria-hidden') !== 'true');
      const subpageRoots = [...document.querySelectorAll('[data-testid="mobile-kanban-detail"]')].filter(isInViewport);
      const baseRoots = [
        ...document.querySelectorAll(
          '[data-testid="mobile-automation-screen"], [data-testid="mobile-inspector-pane"], [data-testid="mobile-kanban-screen"]',
        ),
      ].filter(isInViewport);
      const roots = dialogRoots.length > 0 ? dialogRoots : subpageRoots.length > 0 ? subpageRoots : baseRoots;
      const seen = new Set();
      for (const root of roots) {
        const candidates = root.querySelectorAll(
          'button, [role="switch"], [role="tab"], input:not([type="hidden"])',
        );
        for (const el of candidates) {
          if (seen.has(el) || !isVisible(el)) continue;
          seen.add(el);
          const style = window.getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          if (
            el.tagName === 'BUTTON' &&
            el.getAttribute('role') !== 'tab' &&
            !el.getAttribute('aria-label') &&
            style.borderTopWidth === '0px' &&
            style.paddingTop === '0px' &&
            style.paddingBottom === '0px'
          ) {
            continue;
          }
          let effectiveWidth = rect.width;
          let effectiveHeight = rect.height;
          if (el.tagName === 'INPUT' && el.parentElement) {
            const pr = el.parentElement.getBoundingClientRect();
            effectiveWidth = Math.max(effectiveWidth, pr.width);
            effectiveHeight = Math.max(effectiveHeight, pr.height);
          }
          const isDisabledControl = Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true';
          const afterStyle = window.getComputedStyle(el, '::after');
          if (
            afterStyle &&
            afterStyle.content !== 'none' &&
            afterStyle.display !== 'none' &&
            (afterStyle.pointerEvents !== 'none' || isDisabledControl) &&
            afterStyle.position === 'absolute'
          ) {
            const aw = Number.parseFloat(afterStyle.width);
            const ah = Number.parseFloat(afterStyle.height);
            if (Number.isFinite(aw) && aw > 0) effectiveWidth = Math.max(effectiveWidth, aw);
            if (Number.isFinite(ah) && ah > 0) effectiveHeight = Math.max(effectiveHeight, ah);
          }
          mobileTouchTargets.push({
            label:
              el.getAttribute('data-testid') ||
              el.getAttribute('aria-label') ||
              el.textContent?.trim() ||
              el.tagName,
            effectiveWidth,
            effectiveHeight,
          });
        }
      }
    }

    return { inspectorShells, mobileTouchTargets };
  }, Boolean(scene.isMobile));
}

export async function assertSceneGeometry(page, scene, locale, { soft = false, shotId = '', geometryViolations = null } = {}) {
  const metrics = await collectSceneGeometryMetrics(page, scene);
  const result = evaluateSceneGeometry(metrics, { isMobile: scene.isMobile });
  if (!result.ok) {
    if (soft) {
      const entries = result.details.map((d) => ({
        scene: scene.id,
        shot: shotId,
        locale,
        kind: d.kind,
        selector: d.selector,
        measured: d.measured,
        threshold: d.threshold,
        message: d.message,
      }));
      if (Array.isArray(geometryViolations)) {
        geometryViolations.push(...entries);
      }
      console.warn(
        `[preview] [soft-geometry] Recorded ${entries.length} geometry violation(s) for "${scene.id}/${shotId}" (${locale}):\n- ${result.violations.join('\n- ')}`,
      );
      return entries;
    }
    throw new Error(
      `[preview] DOM geometry assertion failed for scene "${scene.id}" (${locale}):\n- ${result.violations.join('\n- ')}`,
    );
  }
  return [];
}

/**
 * 强校验单张截图：可见性、非零尺寸、无横向溢出（允许纵滚）、非白屏、0 pageerror、几何合规，
 * 落盘唯一平铺名 `<scene>-<shot>-<locale>.png` 并登记到 `shots[]` 与 `files[]`。
 */
export async function captureVerifiedShot(ctx, {
  shotId,
  label,
  level = 'L1',
  testId = '',
  bilingual = level === 'L1',
  verify,
}) {
  const {
    page,
    scene,
    locale,
    outDir,
    shots,
    generatedFiles,
    domSnapshots,
    pageErrors,
    consoleErrors,
    softGeometry = false,
    geometryViolations = null,
  } = ctx;
  if (locale !== 'zh-CN' && !bilingual) {
    return null;
  }

  if (testId) {
    const loc = page.getByTestId(testId).first();
    await loc.waitFor({ state: 'visible', timeout: 15_000 });
    await page
      .waitForFunction(
        (id) => {
          const el = document.querySelector(`[data-testid="${id}"]`);
          if (!(el instanceof HTMLElement)) return false;
          const style = window.getComputedStyle(el);
          if (Number.parseFloat(style.opacity) < 0.99) return false;
          if (typeof el.getAnimations === 'function') {
            const running = el.getAnimations().some((anim) => anim.playState === 'running');
            if (running) return false;
          }
          return true;
        },
        testId,
        { timeout: 3_000, polling: 40 },
      )
      .catch(() => {
        // gate-degrade: 持续循环动效超时后继续执行几何与截图校验
      });
    const box = await loc.boundingBox();
    if (!box || box.width <= 0 || box.height <= 0) {
      throw new Error(`[preview] Shot "${scene.id}/${shotId}" (${locale}) target "${testId}" has zero dimensions.`);
    }
  }

  if (typeof verify === 'function') {
    await verify(page, locale);
  }

  const pageCheck = await page.evaluate(() => {
    const doc = document.documentElement;
    const bodyText = (document.body?.innerText || '').trim();
    const visibleEls = document.querySelectorAll('main, section, button, input, [data-testid]').length;
    return {
      scrollWidth: doc ? doc.scrollWidth : 0,
      innerWidth: window.innerWidth,
      bodyTextLength: bodyText.length,
      bodyText,
      visibleEls,
    };
  });

  if (pageCheck.bodyTextLength < 20 || pageCheck.visibleEls === 0) {
    throw new Error(`[preview] Blank/empty screen detected in "${scene.id}/${shotId}" (${locale}).`);
  }
  if (pageCheck.scrollWidth > pageCheck.innerWidth + 1) {
    throw new Error(
      `[preview] Horizontal overflow in "${scene.id}/${shotId}" (${locale}): scrollWidth=${pageCheck.scrollWidth} > innerWidth=${pageCheck.innerWidth}.`,
    );
  }
  if (pageErrors.length > 0) {
    throw new Error(`[preview] pageerror detected before shot "${scene.id}/${shotId}" (${locale}): ${JSON.stringify(pageErrors)}`);
  }

  const shotGeometryViolations = await assertSceneGeometry(page, scene, locale, {
    soft: softGeometry,
    shotId,
    geometryViolations,
  });

  const fileName = `${scene.id}-${shotId}-${locale}.png`;
  const filePath = path.join(outDir, fileName);
  await page.screenshot({ path: filePath, fullPage: false });
  const stat = fs.statSync(filePath);
  if (stat.size < 1024) {
    throw new Error(`[preview] Screenshot "${fileName}" looks blank/corrupt (${stat.size} bytes).`);
  }

  const record = {
    id: shotId,
    label: label || shotId,
    level,
    locale,
    file: fileName,
    testId: testId || null,
    ...(shotGeometryViolations.length > 0 ? { geometryViolations: shotGeometryViolations } : {}),
  };
  shots.push(record);
  if (!generatedFiles.includes(fileName)) generatedFiles.push(fileName);
  domSnapshots.push(pageCheck.bodyText);

  if (consoleErrors.length > 0) {
    throw new Error(`[preview] console.error detected in "${scene.id}/${shotId}" (${locale}): ${JSON.stringify(consoleErrors)}`);
  }

  return record;
}
