import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import esbuild from 'esbuild';
import { chromium, expect } from '@playwright/test';
import { ensureCdpTestPrerequisites } from './cdp-browser-launcher.mjs';

test('Flux 2.0 production components in Chromium', async t => {
  const prereq = await ensureCdpTestPrerequisites(t);
  if (!prereq) return;
  const bundle = await esbuild.build({
    entryPoints: [path.join(import.meta.dirname, 'advanced-systems.jsx')],
    platform: 'browser', bundle: true, write: false, define: { 'process.env.NODE_ENV': '"production"' },
  });
  const browser = await chromium.launch({ executablePath: prereq.executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.setDefaultTimeout(4000);
  await page.setContent(fs.readFileSync(path.join(import.meta.dirname, 'advanced-systems-harness.html'), 'utf8'));
  for (const file of ['styles', 'tailwind', 'conversation', 'status-pod', 'mobile-shell']) {
    await page.addStyleTag({ path: path.resolve(import.meta.dirname, '../../dist/renderer', file + '.css') });
  }
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const show = async name => {
    const mobile = name === 'mobile' || name === 'composer';
    await page.setViewportSize({width: mobile ? 390 : 960, height: 844});
    await page.evaluate(({ name, mobile }) => {
      document.documentElement.dataset.platform = mobile ? 'android' : 'win32';
      document.documentElement.dataset.shell = mobile ? 'mobile' : 'desktop';
      window.showScenario(name);
    }, {name, mobile});
  };
  const events = () => page.evaluate(() => window.events);
  const target = async locator => {
    await expect(locator).toBeVisible();
    const box = await locator.boundingBox();
    assert.ok(box.height >= 44 && box.width >= 44, JSON.stringify(box));
  };
  await t.test('worker row inspect and interrupt update the lifecycle', async () => {
    await show('row');
    await page.getByRole('button', { name: /CDP实时死锁分析任务/ }).click();
    await page.getByRole('button').last().click();
    await expect(page.getByRole('button')).toHaveCount(1);
    await expect(page.getByRole('button')).toContainText('completed');
    assert.deepEqual(await events(), ['inspect', 'interrupt']);
  });
  await t.test('steering dispatch appends a visible, readable log entry', async () => {
    await show('detail');
    const instruction = '切换为读写锁细粒度探测';
    await page.getByTestId('subagent-steer-input').fill(instruction);
    await page.getByTestId('subagent-steer-submit').click();
    const logs = page.getByTestId('subagent-tail-list');
    await expect(logs).toContainText(instruction);
    assert.equal(await logs.evaluate(el => el.childElementCount), 5);
    assert.ok(await logs.evaluate(el => Array.from(el.children).every(line => getComputedStyle(line).color !== 'rgba(0, 0, 0, 0)')));
    assert.deepEqual(await events(), [['work-1', instruction]]);
  });
  await t.test('choosing a bot submits the canonical profile once', async () => {
    await show('solo');
    await page.getByRole('button', {name:/架构老王/}).click();
    await expect(page.getByTestId('closed')).toBeVisible();
    const payloads = await events();
    assert.equal(payloads.length, 1);
    assert.equal(payloads[0].agent, 'arch-wang');
    assert.equal(payloads[0].mode, 'solo');
  });
  await t.test('mobile composer sends once with the room context still visible', async () => {
    await show('composer');
    await expect(page.getByRole('list')).toContainText('会议种子背景备忘录');
    const text = '同意，请安全审计专家复核。';
    await page.getByRole('textbox').fill(text);
    const send = page.getByRole('button', { name: '发送消息' });
    await send.click();
    await expect(page.getByRole('listitem')).toHaveCount(3);
    assert.deepEqual(await events(), [text]);
  });
  await t.test('group dialog dismiss, cancel and two-member submission', async () => {
    await show('group');
    await expect(page.getByTestId('new-chat-dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByTestId('closed').waitFor({state:'attached'});
    assert.deepEqual(await events(), []);
    await show('group');
    await page.getByRole('button', { name: '取消' }).click();
    await page.getByTestId('closed').waitFor({state:'attached'});
    assert.deepEqual(await events(), []);
    await show('group');
    const submit = page.getByTestId('new-chat-submit-btn');
    await expect(submit).toBeDisabled();
    await page.getByRole('checkbox', {name:/架构老王/}).click();
    await expect(submit).toBeDisabled();
    await page.getByRole('checkbox', {name:/张工/}).click();
    await submit.click();
    await page.getByTestId('closed').waitFor({state:'attached'});
    const [payload] = await events();
    assert.equal(payload.mode, 'group');
    assert.deepEqual(payload.members, ['arch-wang', 'fe-zhang']);
  });
  await t.test('file tree preserves root, folder hierarchy and files', async () => {
    await show('tree');
    await expect(page.getByText('/opt/hermes-flux', { exact: true })).toBeAttached();
    await expect(page.getByRole('button', { name: 'packages', exact: true })).toHaveAttribute('aria-expanded', 'true');
    for (const name of ['core','ui','desktop','package.json']) {
      await expect(page.getByRole('button', { name, exact: true })).toBeAttached();
    }
  });
  await t.test('isolated advice is read-only and completed workers can quote to main', async () => {
    await show('btw');
    await expect(page.getByText('@arch-wang')).toBeVisible();
    await expect(page.getByText('建议在写锁获取前增加超时断路器')).toBeVisible();
    await expect(page.getByRole('textbox')).toHaveCount(0);
    await show('quote');
    await page.getByTestId('subagent-quote-btn').click();
    assert.match((await events())[0], /建议在写锁获取前增加超时断路器/);
  });
  await t.test('mentions route to delegation, isolated advice or group broadcast', async () => {
    const kinds = await page.evaluate(() => ['scratchpad','bot_forever_chat','group_room'].map(mode =>
      window.resolveMentionRoute('@arch-wang 分析死锁', mode, ['arch-wang','fe-zhang']).kind));
    assert.deepEqual(kinds, ['subagent_delegation','btw_isolated_capsule','group_broadcast_mention']);
  });
  await t.test('mobile subagent sheet respects viewport, touch and safe area', async () => {
    await show('mobile');
    const sheet = page.getByTestId('mobile-subagent-sheet');
    const close = sheet.getByRole('button', { name: '关闭' });
    const interrupt = page.getByTestId('mobile-subagent-interrupt-btn');
    await target(close);
    await target(interrupt);
    await interrupt.click();
    assert.deepEqual(await events(), ['stop']);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(await interrupt.evaluate(el => innerHeight - el.getBoundingClientRect().bottom >= 12));
    await close.click();
    await expect(sheet).toHaveCount(0);
  });
  await t.test('locale changes refresh a mounted code block without modifying user text', async () => {
    await show('markdown');
    await expect(page.getByRole('button', {name: '复制'})).toHaveCount(1);
    await page.evaluate(() => window.switchLanguage('en-US'));
    await expect(page.getByRole('button', {name: 'Copy'})).toHaveCount(1);
    await expect(page.getByText('const count = 2;')).toBeAttached();
  });
  assert.deepEqual(errors, []);
});
