import { expect } from './pw.mjs';

function matchesUrlPattern(url, pattern) {
  if (!pattern || !url) return false;
  if (pattern instanceof RegExp) return pattern.test(url);
  if (typeof pattern === 'string') return url.includes(pattern);
  return false;
}

export function attachPageErrorGuard(page, options = {}) {
  const errors = [];
  const expectedHttpRules = [];
  const recentHttpFailures = [];
  if (options.expectedHttpRule) {
    expectedHttpRules.push(options.expectedHttpRule);
  }
  const onPageError = (err) => errors.push(`pageerror: ${err?.message || String(err)}`);
  const onResponse = (res) => {
    const status = res.status();
    if (status >= 400) {
      recentHttpFailures.push({ url: res.url(), status });
      if (recentHttpFailures.length > 30) recentHttpFailures.shift();
    }
  };
  const onConsoleError = (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    const statusMatch = /Failed to load resource: the server responded with a status of (\d{3})\b/.exec(text);
    if (statusMatch) {
      const status = Number(statusMatch[1]);
      const locUrl = msg.location()?.url || '';
      let matchedFailureUrl = '';
      for (let i = recentHttpFailures.length - 1; i >= 0; i -= 1) {
        if (recentHttpFailures[i].status === status) {
          matchedFailureUrl = recentHttpFailures[i].url;
          recentHttpFailures.splice(i, 1);
          break;
        }
      }
      const candidateUrls = [matchedFailureUrl, locUrl].filter(Boolean);
      const matched = expectedHttpRules.some(
        (rule) =>
          Array.isArray(rule.statuses) &&
          rule.statuses.includes(status) &&
          candidateUrls.some((u) => matchesUrlPattern(u, rule.urlPattern)),
      );
      if (matched) return;
      errors.push(`console.error (HTTP ${status} ${candidateUrls[0] || 'unknown-url'}): ${text}`);
      return;
    }
    errors.push(`console.error: ${text}`);
  };
  page.on('pageerror', onPageError);
  page.on('response', onResponse);
  page.on('console', onConsoleError);
  return {
    allowExpectedHttpErrors: async (rule, fn) => {
      if (
        !rule ||
        typeof rule === 'function' ||
        !rule.urlPattern ||
        !Array.isArray(rule.statuses) ||
        rule.statuses.length === 0 ||
        typeof fn !== 'function'
      ) {
        throw new Error('allowExpectedHttpErrors({ urlPattern, statuses }, fn) requires explicit URL pattern and status codes.');
      }
      expectedHttpRules.push(rule);
      try {
        return await fn();
      } finally {
        const idx = expectedHttpRules.lastIndexOf(rule);
        if (idx >= 0) expectedHttpRules.splice(idx, 1);
      }
    },
    assertClean: () => expect(errors, `Unexpected runtime errors: ${errors.join(' | ')}`).toEqual([]),
    dispose: () => {
      page.off('pageerror', onPageError);
      page.off('response', onResponse);
      page.off('console', onConsoleError);
    },
  };
}

// An inline action has a 32px visible surface and a separate 44px minimum hit target.
export async function assertMobileInlineButton(locator) {
  await expect(locator).toBeVisible();
  await locator.scrollIntoViewIfNeeded();
  await expect(async () => {
    const metrics = await locator.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const halo = getComputedStyle(el, '::after');
      return {
        height: rect.height, width: rect.width,
        reach: Math.min(-parseFloat(halo.top), -parseFloat(halo.bottom)) - el.clientTop,
        ownsEdges: el.matches(':disabled') ||
          [rect.top - 5, rect.bottom + 5].every(y => el.contains(document.elementFromPoint(x, y))),
      };
    });
    expect(metrics.height).toBe(32);
    expect(metrics.width).toBeGreaterThanOrEqual(44);
    expect(metrics.reach).toBeGreaterThanOrEqual(6);
    expect(metrics.ownsEdges).toBe(true);
  }).toPass({ timeout: 5000 });
}

export async function assertNoHorizontalOverflow(page) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    metrics.scrollWidth,
    `Horizontal overflow detected: scrollWidth=${metrics.scrollWidth} > clientWidth=${metrics.clientWidth}`,
  ).toBeLessThanOrEqual(metrics.clientWidth + 1);
}

/**
 * Element-level layout integrity check inside `rootSelector` (catches CSS height crushing,
 * child overflow/clipping inside `overflow: hidden` drawers, text squeeze, and sibling overlap).
 */
export async function assertLayoutIntegrity(page, rootSelector, options = {}) {
  const minTextWidthSelectors = options.minTextWidthSelectors ?? [];
  const noOverlapGroupSelectors = options.noOverlapGroupSelectors ?? [];
  const checkViewportContainment = options.checkViewportContainment !== false;

  const issues = await page.evaluate(
    ({ rootSel, minWidthList, overlapGroups, checkVp }) => {
      const root = document.querySelector(rootSel);
      if (!root) return [`Root not found: ${rootSel}`];

      const isVisible = (el) => {
        if (!el || el.closest('[aria-hidden="true"]')) return false;
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
        if (el.classList.contains('sr-only')) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0.5 && r.height > 0.5;
      };

      const problems = [];
      const rootRect = root.getBoundingClientRect();
      const vw = document.documentElement.clientWidth;

      // 1. Check horizontal containment inside root + viewport
      const checkSelectors = 'button, input, textarea, select, [role="switch"], [role="dialog"], h1, h2, h3, label';
      for (const el of root.querySelectorAll(checkSelectors)) {
        if (!isVisible(el)) continue;
        if (el.closest('.overflow-x-auto')) continue;
        const r = el.getBoundingClientRect();
        if (r.left < rootRect.left - 2 || r.right > rootRect.right + 2) {
          problems.push(
            `Out of root bounds (${Math.round(r.left)}..${Math.round(r.right)} vs ${Math.round(rootRect.left)}..${Math.round(rootRect.right)}): ${el.tagName} ${el.getAttribute('data-testid') || el.className}`,
          );
        }
        if (checkVp && (r.left < -1 || r.right > vw + 1)) {
          problems.push(
            `Out of viewport (${Math.round(r.left)}..${Math.round(r.right)} vs 0..${vw}): ${el.tagName} ${el.getAttribute('data-testid') || el.className}`,
          );
        }
      }

      // 2. Check no vertically crushed / clipped buttons or card options
      for (const btn of root.querySelectorAll('button, [role="button"]')) {
        if (!isVisible(btn)) continue;
        const br = btn.getBoundingClientRect();
        if (br.width < 20 || br.height < 20) {
          problems.push(`Collapsed button (${Math.round(br.width)}x${Math.round(br.height)}): ${btn.getAttribute('data-testid') || btn.textContent?.trim()}`);
        }
        const beforeContent = getComputedStyle(btn, '::before').content;
        const afterContent = getComputedStyle(btn, '::after').content;
        const hasPseudoHitBox =
          btn.getAttribute('role') === 'switch' ||
          (beforeContent && beforeContent !== 'none' && beforeContent !== 'normal') ||
          (afterContent && afterContent !== 'none' && afterContent !== 'normal');
        if (!hasPseudoHitBox && btn.scrollHeight > btn.clientHeight + 2) {
          problems.push(
            `Button vertical overflow/crush (scrollHeight=${btn.scrollHeight} > clientHeight=${btn.clientHeight}): ${btn.getAttribute('data-testid') || btn.textContent?.trim()?.slice(0, 30)}`,
          );
        }
        for (const child of btn.querySelectorAll('*')) {
          if (!isVisible(child)) continue;
          const cr = child.getBoundingClientRect();
          if (cr.top < br.top - 2 || cr.bottom > br.bottom + 2) {
            problems.push(
              `Button child escapes vertically (${Math.round(cr.top)}..${Math.round(cr.bottom)} vs btn ${Math.round(br.top)}..${Math.round(br.bottom)}): ${btn.getAttribute('data-testid') || btn.textContent?.trim()?.slice(0, 30)}`,
            );
            break;
          }
        }
        const walker = document.createTreeWalker(btn, NodeFilter.SHOW_TEXT);
        let txt = walker.nextNode();
        while (txt) {
          if (txt.textContent && txt.textContent.trim()) {
            const range = document.createRange();
            range.selectNodeContents(txt);
            const tr = range.getBoundingClientRect();
            if (tr.height > 0 && (tr.top < br.top - 2 || tr.bottom > br.bottom + 2)) {
              problems.push(
                `Button text escapes vertically (${Math.round(tr.top)}..${Math.round(tr.bottom)} vs btn ${Math.round(br.top)}..${Math.round(br.bottom)}): ${btn.getAttribute('data-testid') || btn.textContent?.trim()?.slice(0, 30)}`,
              );
              break;
            }
          }
          txt = walker.nextNode();
        }
      }

      // 3. Check dialog children stay inside dialog bounds (when not scrollable or visible)
      const dialogs = root.matches('[role="dialog"]') ? [root] : Array.from(root.querySelectorAll('[role="dialog"]'));
      for (const dlg of dialogs) {
        if (!isVisible(dlg)) continue;
        const dr = dlg.getBoundingClientRect();
        if (dr.left < -1 || dr.right > vw + 1) {
          problems.push(`Dialog overflows viewport: ${Math.round(dr.left)}..${Math.round(dr.right)} vs 0..${vw}`);
        }
        for (const btn of dlg.querySelectorAll('button')) {
          if (!isVisible(btn)) continue;
          const br = btn.getBoundingClientRect();
          if (br.bottom > dr.bottom + 2 || br.right > dr.right + 2) {
            problems.push(
              `Button escapes dialog (${Math.round(br.right)}/${Math.round(br.bottom)} vs dlg ${Math.round(dr.right)}/${Math.round(dr.bottom)}): ${btn.getAttribute('data-testid') || btn.textContent?.trim()?.slice(0, 30)}`,
            );
          }
        }
      }

      // 4. Minimum text container width checks (detects flexbox squeeze into thin vertical columns)
      for (const item of minWidthList) {
        for (const el of root.querySelectorAll(item.selector)) {
          if (!isVisible(el)) continue;
          const r = el.getBoundingClientRect();
          if (r.width < item.minWidth) {
            problems.push(
              `Text element squeezed too narrow (${Math.round(r.width)}px < ${item.minWidth}px): ${item.selector} -> "${el.textContent?.trim()?.slice(0, 30)}"`,
            );
          }
          if (item.maxHeight && r.height > item.maxHeight) {
            problems.push(
              `Text element wrapped too tall (${Math.round(r.height)}px > ${item.maxHeight}px): ${item.selector} -> "${el.textContent?.trim()?.slice(0, 30)}"`,
            );
          }
        }
      }

      // 5. Pairwise sibling overlap checks within specified containers
      for (const groupSel of overlapGroups) {
        for (const group of root.querySelectorAll(groupSel)) {
          if (!isVisible(group)) continue;
          const children = Array.from(group.children).filter(isVisible);
          for (let i = 0; i < children.length; i += 1) {
            for (let j = i + 1; j < children.length; j += 1) {
              const a = children[i].getBoundingClientRect();
              const b = children[j].getBoundingClientRect();
              const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
              const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
              if (overlapX > 2 && overlapY > 2) {
                problems.push(
                  `Sibling overlap (${Math.round(overlapX)}x${Math.round(overlapY)}) in ${groupSel}: idx ${i} vs ${j}`,
                );
              }
            }
          }
        }
      }

      return problems;
    },
    {
      rootSel: rootSelector,
      minWidthList: minTextWidthSelectors,
      overlapGroups: noOverlapGroupSelectors,
      checkVp: checkViewportContainment,
    },
  );

  expect(issues, `Layout integrity issues inside ${rootSelector}:\n${issues.join('\n')}`).toEqual([]);
}

export async function connectFirstDirectGateway(page, baseUrl, gw) {
  await page.goto(`${baseUrl}/?reset=1`);
  await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible();
  await page.getByTestId('onboard-direct').click();
  const hostInput = page.getByTestId('onboard-direct-host');
  await hostInput.fill(gw.baseUrl);
  await page.getByTestId('onboard-direct-user').fill(gw.username);
  await page.getByTestId('onboard-direct-pass').fill(gw.password);
  await page.getByTestId('onboard-connect-btn').click();
  await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator('#rail-gateway-health-btn')).toBeVisible();
}

export async function openDesktopGatewaySettings(page) {
  await page.locator('#rail-open-settings-btn').click();
  const dialog = page.getByTestId('settings-dialog');
  await expect(dialog).toBeVisible();
  await dialog.locator('[data-settings-section="gateway"]').click();
  await expect(page.getByTestId('gateway-settings-panel')).toBeVisible();
}

export async function closeSettingsDialog(page) {
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('settings-dialog')).toHaveCount(0);
}

export async function addLocalGatewayInSettings(page, gw, displayName) {
  await page.getByTestId('gateway-add-btn').click();
  const choice = page.getByTestId('gateway-add-choice-dialog').or(page.getByTestId('gateway-add-choice-page'));
  const direct = page.getByTestId('gateway-direct-subpage');
  await expect(choice.or(direct)).toBeVisible();
  if (await choice.isVisible()) {
    await page.getByTestId('gateway-choice-local-btn').click();
    await expect(direct).toBeVisible();
  }
  if (displayName) {
    await page.getByTestId('gateway-form-name').fill(displayName);
  }
  await page.getByTestId('gateway-form-url').fill(gw.baseUrl);
  await page.getByTestId('gateway-form-username').fill(gw.username);
  await page.getByTestId('gateway-form-password').fill(gw.password);
  await page.getByTestId('gateway-form-save').click();
  await expect(page.getByTestId('gateway-direct-subpage')).toHaveCount(0, { timeout: 15_000 });
}
