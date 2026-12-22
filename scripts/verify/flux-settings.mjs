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
      font: parseFloat(style.fontSize), padding: style.paddingBlock,
      x: rect.x, right: rect.right, y: rect.y, height: rect.height, width: rect.width,
      overflow: el.scrollWidth > el.clientWidth + 1,
    };
  });
}

async function checkAction(locator, variant, width, scale) {
  const mobile = width < 600;
  const m = await measure(locator);
  const label = JSON.stringify(m);
  assert.equal(m.variant, variant, label);
  assert.ok(mobile ? m.height >= 44 && m.width >= 44 : m.height === 32, label);
  assert.equal(m.font, mobile ? (scale === 'large' ? 17 : 14) : 13, label);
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
    const refresh = await checkAction(id('mobile-projects-refresh-btn'), 'outline', width, scale);
    const create = await checkAction(id('mobile-projects-open-create-btn'), 'outline', width, scale);
    assert.equal(refresh.height, create.height);
    assert.equal(refresh.y, create.y);
    assert.equal(create.x - refresh.right, 8);
    await capture('projects');
    await open('offline');
    const buttons = id('settings-gateway-offline-guard').getByRole('button');
    await buttons.first().waitFor();
    assert.equal(await buttons.count(), 2);
    for (const button of await buttons.all()) await checkAction(button, 'outline', width, scale);
    await capture('offline');
  } else {
    await open('gateway');
    const active = id('gateway-desktop-route-opt-auto');
    const selected = await measure(active);
    assert.equal(selected.color, selected.info);
    assert.equal(await active.getAttribute('aria-pressed'), 'true');
    assert.equal(await active.locator('svg').count(), 1);
    assert.equal(await id('gateway-plugin-version').innerText(), 'v0.1.11');
    assert.equal(await id('gateway-plugin-status-badge').innerText(), locale === 'zh-CN' ? '已是最新' : 'Up to date');
    await capture('gateway');
  }
  await open('bind');
  if (mobile) {
    await id('gateway-manage-route-policy-row').tap();
    await id('gateway-route-opt-relay-only').tap();
  } else {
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
