import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

// Check the visible control, independent of ::after hit-area extensions.
async function measure(locator) {
  await locator.waitFor({ state: 'visible' });
  return locator.evaluate(el => {
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const color = name => {
      const token = style.getPropertyValue(name).trim();
      const probe = document.createElement('span');
      probe.style.color = token;
      document.body.append(probe);
      const resolved = getComputedStyle(probe).color;
      probe.remove();
      return token && resolved;
    };
    return {
      variant: el.dataset.variant, text: el.innerText, color: style.color, bg: style.backgroundColor,
      card: color('--card'), border: color('--border'), info: color('--info'),
      stroke: style.borderTopColor, line: style.borderTopWidth,
      font: parseFloat(style.fontSize), weight: style.fontWeight, padding: style.paddingBlock,
      x: rect.x, right: rect.right, y: rect.y, height: rect.height, width: rect.width,
      overflow: el.scrollWidth > el.clientWidth + 1,
    };
  });
}

async function checkAction(locator, variant, width, scale, compact = false) {
  const mobile = width < 600;
  const m = await measure(locator);
  const label = JSON.stringify(m);
  assert.equal(m.variant, variant, label);
  if (compact) {
    assert.equal(m.height, 32, label);
    assert.equal(m.weight, '400', label);
    assert.equal(m.font, scale === 'large' ? 14 : 12, label);
    assert.ok(m.width >= 44, label);
    // The visible outline is 32px. Probe the remaining 6px above and below it.
    assert.ok(await locator.evaluate(el => {
      const r = el.getBoundingClientRect();
      return [r.top - 5, r.bottom + 5].every(y => el.contains(document.elementFromPoint(r.x + r.width / 2, y)));
    }), 'unreachable touch edge ' + label);
  } else {
    assert.ok(mobile ? m.height >= 44 && m.width >= 44 : m.height === 32, label);
    assert.equal(m.font, mobile ? (scale === 'large' ? 17 : 14) : 13, label);
  }
  assert.ok(m.x >= -1 && m.right <= width + 1 && !m.overflow, label);
  if (variant === 'outline') {
    assert.equal(m.bg, m.card, label);
    assert.equal(m.stroke, m.border, label);
    assert.equal(m.line, '1px', label);
  }
  return m;
}

async function checkPage(page, dir, scenario) {
  const { width, theme, locale, scale } = scenario;
  const mobile = width < 600;
  const id = key => page.getByTestId(key);
  const open = async screen => {
    const url = pathToFileURL(path.join(dir, 'Flux-DS2-Settings-check.html'));
    url.search = new URLSearchParams({ screen, theme, locale, scale });
    await page.goto(url.href);
    await page.mouse.move(0, 0);
  };
  const capture = async screen => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), screen + ' overflow');
    await page.screenshot({ path: path.join(dir, screen + '-' + width + '-' + theme + '.png'), animations: 'disabled' });
  };
  if (mobile) {
    await open('projects');
    const refresh = await checkAction(id('mobile-projects-refresh-btn'), 'outline', width, scale, true);
    const create = await checkAction(id('mobile-projects-open-create-btn'), 'outline', width, scale, true);
    assert.equal(refresh.height, create.height);
    assert.equal(refresh.y, create.y);
    assert.equal(create.x - refresh.right, 8);
    await capture('projects');
    const trigger = id('settings-gateway-select');
    assert.ok((await measure(trigger)).height >= 44);
    await trigger.tap();
    const sheet = page.locator('[data-mobile-sheet="true"]');
    const current = sheet.getByRole('button', { pressed: true });
    const other = sheet.getByRole('button', { pressed: false });
    assert.match(await current.innerText(), /Studio/);
    assert.match(await other.innerText(), /Work/);
    const row = await measure(current);
    assert.ok(row.x >= 16 && row.right <= width - 16 && row.height >= 44);
    assert.equal(await sheet.evaluate(el => getComputedStyle(el).getPropertyValue('--card').trim()),
      theme === 'light' ? '#ffffff' : '#191a1e');
    await capture('gateway-picker');
    await other.tap();
    await sheet.waitFor({ state: 'hidden' });
    assert.match(await trigger.innerText(), /Work/);
    await trigger.tap();
    assert.match(await current.innerText(), /Work/);
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'settings-gateway-select');
    await open('gateways');
    for (const key of ['gateway-add-btn', 'gateway-reauth-btn-lab']) {
      await checkAction(id(key), 'outline', width, scale, true);
    }
    await capture('gateways');
    await open('offline');
    const buttons = id('settings-gateway-offline-guard').getByRole('button');
    await buttons.first().waitFor();
    assert.equal(await buttons.count(), 2);
    for (const button of await buttons.all()) await checkAction(button, 'outline', width, scale, true);
    await capture('offline');
  } else {
    await open('tools');
    const tools = [{ id: 'first', name: 'execute_shell', status: 'completed' }];
    const patch = () => page.evaluate(calls => window.patchTools(calls), tools);
    const group = page.locator('details[data-tool-id="package:first"]');
    const isExpanded = () => group.evaluate(el => el.open);
    const toggle = () => group.locator(':scope > summary').click();
    await patch();
    assert.equal(await group.count(), 0);
    for (const [index, expanded] of [false, true, false].entries()) {
      tools.push({ id: 'task-' + index, name: 'execute_shell', args: '{"command":"npm test"}', status: 'running' });
      await patch();
      assert.equal(await isExpanded(), expanded);
      assert.match(await group.locator(':scope > summary').innerText(), /npm test/);
      tools.at(-1).status = 'completed';
      await patch();
      assert.equal(await isExpanded(), expanded);
      if (index < 2) await toggle();
    }
    await open('gateway');
    const routes = id('gateway-desktop-route-section').getByRole('group');
    const policies = routes.getByRole('button');
    const geometry = () => policies.evaluateAll(buttons => buttons.map(button => {
      const rect = button.getBoundingClientRect();
      const label = button.querySelector('.truncate');
      const text = label.getBoundingClientRect();
      // Bold English glyphs can change the rounded text midpoint by half a Chromium layout unit.
      const center = text.x + text.width / 2;
      return { width: rect.width, center: Math.round(center * devicePixelRatio),
        centered: Math.abs(center - rect.x - rect.width / 2) <= 1 / 64,
        clipped: label.scrollWidth > label.clientWidth };
    }));
    await routes.waitFor();
    const initial = await geometry();
    assert.equal(initial.length, 3);
    for (const item of initial) {
      assert.equal(item.width, locale === 'zh-CN' ? 80 : 96);
      assert.ok(item.centered && !item.clipped);
    }
    for (const policy of ['auto', 'relay-only', 'direct-only']) {
      const active = id('gateway-desktop-route-opt-' + policy);
      if (policy !== 'auto') await active.click();
      const selected = await measure(active);
      assert.equal(selected.color, selected.info);
      assert.equal(selected.weight, '600');
      assert.equal(await active.getAttribute('aria-pressed'), 'true');
      assert.equal(await routes.locator('svg').count(), 0);
      assert.deepEqual(await geometry(), initial);
    }
    assert.equal(await id('gateway-plugin-version').innerText(), 'v0.1.11');
    assert.equal(await id('gateway-plugin-status-badge').innerText(), locale === 'zh-CN' ? '已是最新' : 'Up to date');
    await capture('gateway');
    await open('gateway-window');
    await id('gateway-manage-btn-lab').click();
    const detail = id('gateway-manage-telemetry-lab');
    const control = name => detail.getByTestId('gateway-manage-' + name);
    const edit = control('name-edit-btn');
    const input = control('name-input');
    const toggleGateway = control('enable-switch');
    await edit.waitFor();
    assert.equal((await measure(edit)).height, 28);
    for (const button of [control('set-default-btn'), control('disconnect-btn'), control('reprobe-btn'),
      id('gateway-manage-add-address-btn'), id('gateway-plugin-check-btn'), id('gateway-manage-credentials-btn')]) {
      const { height, font, text } = await measure(button);
      assert.equal(height, 28, text);
      assert.equal(font, 12, text);
    }
    const remove = id('gateway-manage-remove-btn');
    for (const button of [id('gateway-subpage-back-btn'), remove]) {
      assert.equal((await measure(button)).height, 32);
    }
    const metrics = await measure(control('metrics'));
    assert.ok((await measure(toggleGateway)).y < metrics.y);
    assert.ok((await measure(control('disconnect-btn'))).y > metrics.y);
    await capture('gateway-window');
    await edit.click();
    assert.equal(await input.evaluate(el => document.activeElement === el && el.selectionEnd === el.value.length), true);
    await input.fill('Discard');
    await input.press('Escape');
    await edit.waitFor();
    assert.ok(await edit.evaluate(el => document.activeElement === el));
    assert.equal(await control('name').innerText(), 'Studio Mac');
    await edit.click();
    await input.fill('  ');
    await input.press('Enter');
    await control('name-error').waitFor();
    await capture('gateway-invalid');
    await input.fill('  Studio  ');
    await input.press('Enter');
    await edit.waitFor();
    assert.equal(await control('name').innerText(), 'Studio');
    await control('set-default-btn').click();
    await control('is-default').waitFor();
    await control('reprobe-btn').click();
    await control('probe-notice').waitFor();
    await control('disconnect-btn').click();
    await control('reconnect-btn').waitFor();
    assert.equal(await toggleGateway.getAttribute('aria-checked'), 'true');
    await control('reconnect-btn').click();
    await control('disconnect-btn').waitFor();
    await toggleGateway.click();
    await control('reconnect-btn').waitFor();
    assert.equal(await toggleGateway.getAttribute('aria-checked'), 'false');
    assert.ok(await control('reprobe-btn').isDisabled() && await control('reconnect-btn').isDisabled());
    await capture('gateway-disabled');
    await toggleGateway.click();
    await control('disconnect-btn').waitFor();
    await page.setViewportSize({ width: 800, height: 900 });
    await edit.click();
    await input.fill('Studio work station '.repeat(6));
    await control('name-save-btn').click();
    await edit.waitFor();
    assert.equal(await control('name').getAttribute('title'), 'Studio work station '.repeat(6).trim());
    assert.ok(await detail.evaluate(el => el.scrollWidth <= el.clientWidth));
    const back = id('gateway-subpage-back-btn');
    assert.ok(await back.locator('span').evaluate(el => el.clientHeight <= el.parentElement.clientHeight));
    assert.equal(await control('probe-notice').count(), 0);
    await capture('gateway-narrow');
    await edit.click();
    await input.fill('Cancel');
    await control('name-cancel-btn').click();
    assert.ok((await control('name').innerText()).startsWith('Studio work station'));
    await remove.click();
    const confirmation = id('gateway-remove-dialog');
    await confirmation.waitFor();
    const dialogButtons = confirmation.getByRole('button');
    assert.deepEqual(await dialogButtons.evaluateAll(nodes => nodes.map(el => el.offsetHeight)), [32, 32]);
    await capture('gateway-remove');
    await page.keyboard.press('Escape');
    await id('gateway-remove-dialog').waitFor({ state: 'hidden' });
    await page.keyboard.press('Escape');
    await id('settings-dialog').waitFor({ state: 'hidden' });
    await page.setViewportSize({ width, height: 900 });
  }
  await open('bind');
  if (mobile) {
    await id('gateway-manage-route-policy-row').tap();
    await id('gateway-route-opt-relay-only').tap();
  } else {
    const locked = id('gateway-desktop-route-opt-relay-only');
    assert.equal(await locked.getAttribute('aria-disabled'), 'true');
    assert.equal(await locked.locator('svg').count(), 1);
    const optionWidths = await id('gateway-desktop-route-section').getByRole('group').getByRole('button')
      .evaluateAll(nodes => nodes.map(button => button.offsetWidth));
    assert.deepEqual(optionWidths, Array(3).fill(locale === 'zh-CN' ? 80 : 96));
    assert.ok(await locked.locator('.truncate').evaluate(label => label.scrollWidth <= label.clientWidth));
    await id('gateway-desktop-route-opt-direct-only').click();
    await capture('route-locked');
    await id('gateway-plugin-bind-btn').click();
  }
  for (const key of ['gateway-install-plugin-ready', 'gateway-install-direct-online']) {
    const badge = await measure(id(key));
    assert.equal(badge.font, scale === 'large' ? 13 : 11);
    assert.equal(badge.padding, '2px');
    assert.equal(badge.height, badge.font * 1.5 + 4, JSON.stringify(badge));
  }
  const start = await checkAction(id('gateway-direct-install-start-btn'), 'default', width, scale);
  assert.notEqual(start.bg, start.card);
  assert.notEqual(start.bg, 'rgba(0, 0, 0, 0)');
  await capture('bind');
}

export async function verifySettings(browser, dir, css) {
  const bundle = await build({
    entryPoints: ['scripts/preview/flux-settings.jsx'], bundle: true, write: false, platform: 'browser',
    target: 'es2022', jsx: 'automatic', minify: true, define: { 'process.env.NODE_ENV': '"production"' },
  });
  const sheets = await Promise.all([
    'packages/desktop/src/renderer/styles.css',
    ...['conversation', 'status-pod', 'mobile-shell'].map(name => 'packages/ui/src/styles/' + name + '.css'),
  ].map(file => readFile(file, 'utf8')));
  const head = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">';
  const html = head + '<style>' + [...sheets, css].join('\n') + '</style><div id="root"></div><script>' +
    bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script') + '</script>';
  await writeFile(path.join(dir, 'Flux-DS2-Settings-check.html'), html);
  for (const width of [1360, 390, 320]) {
    for (const theme of ['light', 'dark']) {
      const scenario = { width, theme, locale: theme === 'light' ? 'zh-CN' : 'en-US',
        scale: width < 600 && theme === 'dark' ? 'large' : 'medium' };
      const page = await browser.newPage({
        viewport: { width, height: 900 }, hasTouch: width < 600, isMobile: width < 600,
        offline: true, reducedMotion: 'reduce',
      });
      page.setDefaultTimeout(5000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.context().tracing.start({ screenshots: true, snapshots: true });
      try {
        await checkPage(page, dir, scenario);
        assert.deepEqual(errors, []);
        console.log('PASS Flux settings', width, theme);
      } catch (error) {
        const name = path.join(dir, 'settings-failure-' + width + '-' + theme);
        await page.screenshot({ path: name + '.png' });
        await page.context().tracing.stop({ path: name + '.zip' });
        console.error(scenario, errors);
        throw error;
      } finally {
        await page.context().close();
      }
    }
  }
}
