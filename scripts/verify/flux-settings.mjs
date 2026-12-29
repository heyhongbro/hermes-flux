import assert from 'node:assert/strict';
import { cp, readFile, writeFile } from 'node:fs/promises';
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

async function checkAction(locator, variant, width, scale, mode = 'wide') {
  const mobile = width < 600;
  const m = await measure(locator);
  const label = JSON.stringify(m);
  assert.equal(m.variant, variant, label);
  if (mode !== 'wide') {
    assert.equal(m.height, 32, label);
    if (mode === 'tool') assert.equal(m.weight, '400', label);
    const normal = mode === 'tool' ? 12 : 14;
    assert.equal(m.font, scale === 'large' ? (mode === 'tool' ? 14 : 17) : normal, label);
    assert.ok(m.width >= 44, label);
    // The visible outline is 32px. Probe the remaining 6px above and below it.
    if (mode === 'tool') assert.ok(await locator.isEnabled(), label);
    assert.ok(await locator.evaluate(el => {
      if (el.matches(':disabled')) {
        const halo = getComputedStyle(el, '::after');
        return Math.min(-parseFloat(halo.top), -parseFloat(halo.bottom)) - el.clientTop >= 6;
      }
      const r = el.getBoundingClientRect();
      return [r.top - 5, r.bottom + 5].every(y => el.contains(document.elementFromPoint(r.x + r.width / 2, y)));
    }), 'unreachable touch edge ' + label);
  } else {
    assert.ok(mobile ? m.height >= 44 && m.width >= 44 : m.height === 32, label);
    if (mobile) assert.ok(await locator.evaluate(el => {
      const parent = el.parentElement;
      const style = getComputedStyle(parent);
      const rowWidth = parent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      return Math.abs(el.getBoundingClientRect().width - rowWidth) <= 1;
    }), '44px button must span its row ' + label);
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
    const height = width === 390 ? 844 : 568;
    await page.setViewportSize({ width, height });
    await open('new-chat-ten');
    const target = id('mobile-newchat-switch-target');
    await target.tap();
    const list = id('mobile-newchat-target-list');
    await list.waitFor();
    const rows = list.getByRole('button');
    assert.equal(await rows.count(), 10);
    const viewport = await list.boundingBox();
    const heights = await rows.evaluateAll(items => items.map(el => el.getBoundingClientRect()));
    const visible = heights.filter(r => r.top >= viewport.y - 1 && r.bottom <= viewport.y + viewport.height + 1);
    const group = id('mobile-newchat-start-group');
    const action = await group.boundingBox();
    await capture('new-chat-ten');
    const details = JSON.stringify({ width, height, visible: visible.length, viewport, action });
    assert.ok(heights.every(r => r.height >= 44), details);
    assert.ok(action.y >= viewport.y + viewport.height && action.y + action.height <= height, details);
    if (width === 390) assert.equal(visible.length, 10, details);
    else assert.ok(visible.length >= 5 && visible.length < 10, details);
    if (width === 390) {
      const session = await page.context().newCDPSession(page);
      try {
        await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 59, bottom: 34 } });
        const safeList = await list.boundingBox();
        const safeAction = await group.boundingBox();
        const last = await rows.last().boundingBox();
        assert.ok(last.y + last.height <= safeList.y + safeList.height + 1, JSON.stringify({ last, safeList }));
        assert.ok(safeAction.y + safeAction.height <= height - 34);
        assert.ok((await id('mobile-newchat-target-picker').boundingBox()).y >= 59);
      } finally {
        await session.send('Emulation.setSafeAreaInsetsOverride', { insets: {} });
        await session.detach();
      }
    }
    await id('mobile-newchat-bot-zen').scrollIntoViewIfNeeded();
    assert.deepEqual(await group.boundingBox(), action);
    await id('mobile-newchat-bot-zen').tap();
    assert.match(await target.innerText(), /Zen/);
    await id('mobile-newchat-project-chip').tap();
    await id('mobile-newchat-project-picker').getByRole('button', { name: /Studio/ }).tap();
    await target.tap();
    await group.tap();
    const members = id('mobile-newchat-member-list');
    const confirm = id('mobile-confirm-group-members');
    assert.equal(await members.getByRole('checkbox').count(), 10);
    const first = id('mobile-newchat-member-default');
    const other = id('mobile-newchat-member-echo');
    const selected = await measure(first);
    const idle = await measure(other);
    assert.equal(idle.bg, idle.card);
    assert.notEqual(selected.bg, idle.bg);
    assert.notEqual(selected.stroke, idle.stroke);
    await capture('new-chat-ten-group');
    const fixed = await confirm.boundingBox();
    await other.tap();
    assert.equal(await other.getAttribute('aria-checked'), 'true');
    assert.equal((await measure(other)).bg, selected.bg);
    await id('mobile-newchat-member-zen').tap();
    assert.equal(await id('mobile-newchat-member-zen').getAttribute('aria-checked'), 'true');
    assert.deepEqual(await confirm.boundingBox(), fixed);
    await confirm.tap();
    await target.waitFor();
    await target.tap();
    await id('mobile-newchat-bot-iris').tap();
    assert.match(await target.innerText(), /Iris/);
    assert.match(await id('mobile-newchat-project-chip').innerText(), /Studio/);
    await target.tap();
    await group.tap();
    assert.equal(await other.getAttribute('aria-checked'), 'true');
    assert.equal(await id('mobile-newchat-member-zen').getAttribute('aria-checked'), 'true');
    await page.setViewportSize({ width, height: 900 });
  } else {
    await open('new-chat-ten');
    const panel = id('new-chat-dialog');
    await panel.waitFor();
    assert.equal((await panel.boundingBox()).width, 720);
    const checkGrid = async (rows, action) => {
      const boxes = await rows.evaluateAll(items => items.map(el => el.getBoundingClientRect()));
      assert.equal(boxes.length, 10);
      assert.equal(new Set(boxes.map(r => r.top)).size, 5);
      assert.equal(new Set(boxes.map(r => r.left)).size, 2);
      const footer = await action.boundingBox();
      assert.ok(boxes.every(r => r.bottom <= footer.y && r.height >= 64), JSON.stringify(boxes));
    };
    const start = id('new-chat-start-group');
    await checkGrid(id('new-chat-agent-list').getByRole('button'), start);
    await capture('new-chat-ten');
    await start.press('Enter');
    assert.ok(await panel.getByRole('heading').evaluate(el => el === document.activeElement));
    await page.keyboard.press('Enter');
    assert.ok(await panel.isVisible());
    await id('new-chat-back-btn').press('Enter');
    assert.ok(await panel.getByRole('heading').evaluate(el => el === document.activeElement));
    await start.click();
    const members = id('new-chat-group-member-list').getByRole('checkbox');
    const confirm = id('new-chat-submit-btn');
    await id('new-chat-member-option-default').click();
    const last = id('new-chat-member-option-zen');
    await last.click();
    assert.ok(await confirm.isEnabled());
    await checkGrid(members, confirm);
    await capture('new-chat-ten-group');
    await page.setViewportSize({ width: 640, height: 440 });
    assert.equal(await members.evaluateAll(items => new Set(items.map(el => el.getBoundingClientRect().left)).size), 1);
    const fixed = await confirm.boundingBox();
    assert.ok(fixed.y + fixed.height <= 440);
    await last.scrollIntoViewIfNeeded();
    assert.equal(await last.getAttribute('aria-checked'), 'true');
    assert.deepEqual(await confirm.boundingBox(), fixed);
    await last.click();
    assert.ok(await confirm.isDisabled());
    await page.setViewportSize({ width, height: 900 });
  }
  await open('new-chat-empty');
  if (mobile) {
    const chip = id('mobile-newchat-project-chip');
    await chip.waitFor();
    assert.match(await chip.innerText(), /选择项目|Select Project/);
    await capture('new-chat-empty');
    await chip.tap();
    const picker = id('mobile-newchat-project-picker');
    const defaultProject = picker.getByRole('button', { name: /默认|Default/ });
    await defaultProject.waitFor();
    assert.match(await defaultProject.innerText(), /管理项目|Manage projects/);
    await capture('new-chat-empty-picker');
    await defaultProject.tap();
    assert.ok(await chip.evaluate(el => document.activeElement === el));
  } else {
    const project = page.getByRole('dialog').getByRole('button', { name: /^(项目|Project)$/ });
    assert.ok(await project.isDisabled());
    await capture('new-chat-empty');
  }
  await open('new-chat-long');
  const targetButton = id('mobile-newchat-switch-target');
  if (mobile) {
    const gateway = targetButton.getByTitle('International Studio', { exact: true });
    assert.equal(await gateway.count(), 1);
    assert.notEqual(await gateway.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
    assert.ok(await targetButton.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.equal(await targetButton.evaluate(el => el.lastElementChild.getBoundingClientRect().width), 14,
      '长名称和网关标签不得挤压下拉箭头');
    await targetButton.tap();
  }
  const checkGatewayLine = async row => {
    const name = await row.getByText('Pixel', { exact: true }).boundingBox();
    const tag = row.getByTitle('fn', { exact: true });
    assert.equal(await tag.count(), 1, '网关标签应保留完整名称');
    const badge = await tag.boundingBox();
    assert.notEqual(await tag.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
    const subtitle = row.getByText(/负责移动端|Product design and prototyping/);
    const description = await subtitle.boundingBox();
    assert.ok(await subtitle.evaluate(el => {
      const style = getComputedStyle(el);
      return style.fontSize === style.getPropertyValue('--fs-description').trim();
    }), '简介应使用 Design 2.0 描述字号');
    const gap = badge.x - name.x - name.width;
    assert.ok(gap >= 4 && gap <= 9 && Math.abs(badge.y + badge.height / 2 - name.y - name.height / 2) < 2,
      JSON.stringify({ name, badge }));
    assert.ok(description.y >= name.y + name.height && description.width > name.width);
  };
  const checkName = async row => {
    const label = row.getByText('International Studio · Product Research · Atlas', { exact: true });
    const geometry = await label.evaluate(el => {
      const card = el.closest('button').getBoundingClientRect();
      const lines = Array.from(el.getClientRects());
      return { visible: lines.length > 0 && lines.every(line => line.left >= card.left && line.right <= card.right &&
        line.top >= card.top && line.bottom <= card.bottom), lines, card };
    });
    assert.ok(geometry.visible, JSON.stringify(geometry));
  };
  await checkName(id(mobile ? 'mobile-newchat-bot-default' : 'new-chat-bot-option-default'));
  await checkGatewayLine(id(mobile ? 'mobile-newchat-bot-pixel' : 'new-chat-bot-option-pixel'));
  await capture('new-chat-gateways');
  await id(mobile ? 'mobile-newchat-start-group' : 'new-chat-start-group').click();
  const firstMember = id(mobile ? 'mobile-newchat-member-default' : 'new-chat-member-option-default');
  await checkName(firstMember);
  await checkGatewayLine(id(mobile ? 'mobile-newchat-member-pixel' : 'new-chat-member-option-pixel'));
  await firstMember.click();
  assert.ok(await id(mobile ? 'mobile-newchat-member-pixel' : 'new-chat-member-option-pixel').isDisabled());
  await capture('new-chat-long');
  if (mobile) {
    await id('mobile-newchat-member-echo').tap();
    await id('mobile-confirm-group-members').tap();
    assert.ok(await targetButton.getByTitle('International Studio', { exact: true }).isVisible());
    await targetButton.tap();
    await id('mobile-newchat-bot-pixel').tap();
    assert.ok(await targetButton.getByTitle('fn', { exact: true }).isVisible());
    await capture('new-chat-target-tag');
    await targetButton.tap();
    await id('mobile-newchat-start-group').tap();
    assert.equal(await firstMember.getAttribute('aria-checked'), 'false');
    assert.ok(await id('mobile-newchat-member-pixel').isEnabled());
    assert.ok(await id('mobile-confirm-group-members').isDisabled());
  }
  await open('new-chat');
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  const bounds = await dialog.boundingBox();
  await capture('new-chat');
  if (mobile) {
    assert.deepEqual(bounds, { x: 0, y: 0, ...page.viewportSize() });
    assert.equal(await dialog.getAttribute('data-mobile-sheet'), null);
    const composer = dialog.getByRole('textbox');
    await composer.fill('Draft');
    await page.setViewportSize({ width, height: 440 });
    const input = await composer.boundingBox();
    assert.ok(input.y >= 220 && input.y + input.height <= 440);
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => document.documentElement.style.setProperty('--keyboard-height', '336px'));
    const aboveKeyboard = await composer.boundingBox();
    assert.ok(aboveKeyboard.y + aboveKeyboard.height <= 844 - 336);
    await page.setViewportSize({ width, height: 568 });
    await page.evaluate(() => document.documentElement.style.setProperty('--keyboard-height', '300px'));
    await composer.fill('Draft\n'.repeat(9));
    const send = dialog.getByRole('button', { name: /发送消息|Send message/ });
    const button = await send.boundingBox();
    assert.ok(button.y + button.height <= 568 - 300, JSON.stringify(button));
    assert.ok(await send.evaluate(el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }));
    await capture('new-chat-keyboard');
    await composer.fill('Draft');
    assert.equal(await dialog.getByTestId('mobile-composer-model-pill').count(), 1);
    const target = id('mobile-newchat-switch-target');
    const picker = id('mobile-newchat-target-picker');
    await target.tap();
    const list = await id('mobile-newchat-target-list').boundingBox();
    assert.ok(list.height >= 44 && list.y + list.height <= 568 - 300, JSON.stringify(list));
    await picker.getByRole('button', { name: /^(关闭|Close)$/ }).tap();
    await picker.waitFor({ state: 'hidden' });
    assert.ok(await target.isVisible());
    await page.evaluate(() => document.documentElement.style.removeProperty('--keyboard-height'));
    await page.setViewportSize({ width, height: width === 320 ? 640 : 844 });
    await id('mobile-newchat-project-chip').tap();
    await id('mobile-newchat-project-picker').getByRole('button', { name: /Studio/ }).tap();
    assert.match(await id('mobile-newchat-project-chip').innerText(), /Studio/);
    await target.tap();
    await picker.waitFor();
    const sheet = await picker.boundingBox();
    assert.equal(sheet.y + sheet.height, page.viewportSize().height);
    assert.ok(sheet.y >= page.viewportSize().height / 5);
    assert.equal(await picker.evaluate(el => getComputedStyle(el).animationName), 'none');
    assert.equal(await id('mobile-newchat-bot-default').getAttribute('data-active'), 'true');
    assert.equal(await id('mobile-newchat-bot-default').getAttribute('aria-current'), 'true');
    await capture('new-chat-agents');
    await page.keyboard.press('Escape');
    await picker.waitFor({ state: 'hidden' });
    assert.ok(await target.evaluate(el => document.activeElement === el));
    await target.tap();
    await id('mobile-newchat-bot-pixel').tap();
    await picker.waitFor({ state: 'hidden' });
    assert.match(await target.innerText(), /Pixel/);
    assert.equal(await composer.inputValue(), 'Draft');
    assert.match(await id('mobile-newchat-project-chip').innerText(), /Studio/);
    await target.tap();
    assert.equal(await id('mobile-newchat-bot-pixel').getAttribute('data-active'), 'true');
    await id('mobile-newchat-start-group').tap();
    await picker.waitFor({ state: 'hidden' });
    await id('mobile-confirm-group-members').waitFor();
    assert.ok(await dialog.evaluate(el => el.contains(document.activeElement)));
    assert.equal(await dialog.getByRole('textbox').count(), 1);
    await dialog.getByRole('textbox').fill('Studio');
    await capture('new-chat-group');
    await id('mobile-confirm-group-members').tap();
    assert.ok(await target.evaluate(el => document.activeElement === el));
    assert.equal(await composer.inputValue(), 'Draft');
    assert.match(await target.innerText(), /Studio/);
    assert.equal(await dialog.getByTestId('mobile-composer-model-pill').count(), 0);
    await capture('new-chat-group-compose');
    await target.click();
    await id('mobile-newchat-start-group').click();
    await id('mobile-new-chat-back-step').press('Enter');
    assert.ok(await target.evaluate(el => document.activeElement === el));
    await page.setViewportSize({ width, height: 900 });
  } else {
    assert.equal(bounds.width, 492);
    assert.equal(bounds.x * 2 + bounds.width, width);
    await id('new-chat-start-group').click();
    const submit = id('new-chat-submit-btn');
    await id('new-chat-member-option-default').click();
    assert.ok(await submit.isDisabled());
    await id('new-chat-member-option-pixel').click();
    assert.ok(await submit.isEnabled());
    await capture('new-chat-group');
    await page.setViewportSize({ width: 640, height: 440 });
    await submit.click();
    await id('new-chat-error').waitFor();
    assert.ok(await submit.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
    await capture('new-chat-error');
    await id('new-chat-back-btn').click();
    assert.equal(await id('new-chat-error').count(), 0);
    await page.setViewportSize({ width, height: 900 });
  }
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  if (mobile) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 568 });
    await open('mobile-inspector-subagents');
    const pane = id('mobile-inspector-pane');
    await pane.waitFor();
    const tabMetrics = await pane.evaluate((el) => {
      const tabs = Array.from(el.querySelectorAll('[role="tab"]'));
      const widths = tabs.map((t) => t.getBoundingClientRect().width);
      const active = el.querySelector('[role="tab"][aria-selected="true"]');
      const label = active?.querySelector('[data-tab-label="true"]');
      const glider = el.querySelector('[data-tabs-glider="true"]');
      return {
        count: tabs.length,
        selected: tabs[0]?.getAttribute('aria-selected'),
        diff: Math.max(...widths) - Math.min(...widths),
        gliderDiff: glider && label ? Math.abs(glider.getBoundingClientRect().width - label.getBoundingClientRect().width) : 99,
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    assert.equal(tabMetrics.count, 4, JSON.stringify(tabMetrics));
    assert.equal(tabMetrics.selected, 'true', JSON.stringify(tabMetrics));
    assert.ok(tabMetrics.diff <= 2 && tabMetrics.overflow <= 1, JSON.stringify(tabMetrics));
    assert.ok(tabMetrics.gliderDiff <= 4, JSON.stringify(tabMetrics));
    await checkAction(id('subagent-row-interrupt-btn'), 'outline', width, scale, 'tool');
    await id('mobile-subagents-terminal-toggle').tap();
    await capture('mobile-inspector-subagents');
    await pane.locator('[data-subagent-id="sub-run-1"] button.status-row__main--mobile').tap();
    await id('mobile-inspector-subagent-detail').waitFor();
    await checkAction(id('subagent-detail-interrupt-btn'), 'outline', width, scale, 'action');
    await capture('mobile-inspector-subagent-detail');
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
  }
  await open('new-chat-offline');
  await id(mobile ? 'mobile-new-chat-offline-hint' : 'new-chat-offline-hint').waitFor();
  if (mobile) {
    await id('mobile-newchat-switch-target').tap();
    const entrance = await id('mobile-newchat-target-picker').evaluate(el => {
      const animation = el.getAnimations().find(a => a.animationName === 'mNewChatTargetEnter');
      return animation && [animation.effect.getTiming().duration, animation.effect.getKeyframes()[0].transform];
    });
    assert.deepEqual(entrance, [180, 'translateY(100%)']);
    assert.ok(await id('mobile-newchat-bot-default').isDisabled());
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.keyboard.press('Escape');
    await id('mobile-newchat-target-picker').waitFor({ state: 'hidden' });
  }
  assert.ok(await (mobile ? dialog.getByRole('textbox') : id('new-chat-bot-option-default')).isDisabled());
  await capture('new-chat-offline');

  const dock = id('interactive-prompt-card');
  const checkDock = async name => {
    await dock.waitFor({state:'visible'});
    const overflow = await dock.evaluate(card => [card,...card.querySelectorAll('header,footer,button,.flux-interact__body')]
      .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => [el.tagName,el.innerText,el.scrollWidth,el.clientWidth]));
    assert.deepEqual(overflow, [], name + ' horizontal overflow');
    const sizes = await dock.locator('footer button').evaluateAll(buttons =>
      buttons.map(button => button.getBoundingClientRect().height));
    assert.ok(sizes.length && sizes.every(height => height >= 32), name + ' footer button heights ' + sizes);
    await dock.screenshot({path:path.join(dir, name + '-' + width + '-' + theme + '.png'), animations:'disabled'});
  };
  for (const name of ['dock-command', 'dock-diff', 'dock-error', 'dock-questions']) {
    await open(name);
    await checkDock(name);
    if (name === 'dock-command') {
      assert.equal(await id('interactive-scope').getAttribute('aria-haspopup'), mobile ? 'dialog' : 'menu');
      assert.equal(await id('interactive-approval-once').isEnabled(),true);
    } else if (name === 'dock-questions') {
      const a = await id('interactive-choice-0').boundingBox();
      const b = await id('interactive-choice-1').boundingBox();
      assert.equal(a.y === b.y, !mobile);
      assert.ok(a.height >= 44);
      await id('interactive-choice-0').click();
      await id('interactive-clarify-next').click();
      await id('interactive-choice-1').click();
      await id('interactive-choice-2').click();
      assert.equal(await dock.getByRole('button', {pressed:true}).count(),2);
      await checkDock('dock-multi');
    } else if (name === 'dock-error') {
      assert.equal(await id('interactive-card-error').isVisible(),true);
    } else {
      assert.equal(await id('interactive-scope').count(),0);
      assert.equal(await id('interactive-approval-deny').isVisible(),true);
    }
  }
  await open('providers');
  const row = id('provider-manage-studio');
  await row.waitFor();
  assert.equal(await row.locator('.vendor-icon--badge').innerText(), 'S');
  await id('provider-manage-gemini').locator('img[src$="gemini-color.svg"]').waitFor();
  assert.ok((await measure(row)).height >= 64);
  assert.equal(await id('provider-search-input').count(), mobile ? 0 : 1);
  await capture('providers');
  if (mobile) await id('provider-search-open').click();
  await id('provider-search-input').fill('studio-code');
  assert.equal(await id('provider-manage-gemini').count(), 0);
  if (mobile) {
    assert.equal(await id('directory-models').count(), 0);
    await id('provider-manage-studio').waitFor();
    assert.match(await id('provider-manage-studio').innerText(), /studio-code/);
  } else {
    await id('directory-models').click();
    await id('provider-model-studio-studio-code').waitFor();
  }
  await capture('providers-search');
  if (mobile) await id('provider-search-cancel').click();
  else {
    await id('provider-search-input').fill('');
    await id('directory-providers').click();
  }
  await id('provider-manage-openai-codex').click();
  await id('provider-login-pixel').waitFor();
  await capture('providers-access');
  await id('provider-login-pixel').click();
  await id('provider-login-panel').waitFor();
  assert.match(await id('provider-login-panel').innerText(), /pixel/i);
  await capture('providers-login');
  await open('providers');
  await id('provider-add-btn').click();
  await id('provider-tab-custom').click();
  await page.locator('#provider-endpoint-name').fill('Team API');
  await page.locator('#provider-endpoint-url').fill('https://api.example.test/v1');
  await page.locator('#provider-endpoint-key').fill('fixture');
  await capture('providers-connect');
  await id('provider-next-model').click();
  await page.getByPlaceholder('gpt-5.4').fill('gpt-5.2');
  await id('provider-next-bots').click();
  assert.equal(await id('custom-endpoint-make-default-switch').getAttribute('aria-checked'), 'false');
  await capture('providers-assign');
  const footer = await measure(id('provider-save-btn'));
  assert.ok(footer.y > 700 && footer.y + footer.height <= 900, JSON.stringify(footer));
  await id('provider-cancel-btn').click();
  await id('provider-manage-gemini').click();
  await id('provider-row-logout-gemini').click();
  await id('provider-disconnect-atlas').waitFor();
  await capture('providers-inheritance');
  await id(mobile ? 'mobile-settings-back' : 'provider-page-back').click();
  await id('provider-select-pixel').click();
  await page.locator('[data-model-id="gemini-3-pro"]').click();
  assert.ok(await id('provider-confirm-model').isEnabled());
  await capture('providers-pick');
  await open('provider-error');
  await id('provider-manage-studio').click();
  await id('provider-access').waitFor();
  assert.equal(await id('provider-access').getByRole('switch').count(), 3);
  await capture('providers-error');
  if (mobile) {
    const checkTool = async button => {
      const m = await measure(button);
      assert.equal(m.height, 32, m.text);
      assert.equal(m.font, scale === 'large' ? 14 : 12, m.text);
      assert.ok(m.width >= 44 && m.right <= width && !m.overflow, m.text);
      assert.ok(await button.evaluate(el => {
        const r = el.getBoundingClientRect();
        return [r.top - 5, r.bottom + 5].every(y => el.contains(document.elementFromPoint(r.x + r.width / 2, y)));
      }), 'Unreachable toolbar edge ' + m.text);
    };
    await open('automation-detail');
    await id('mobile-automation-overlay').waitFor();
    assert.ok(await id('mobile-automation-overlay').evaluate(el =>
      getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)'), 'Automation overlay needs the mobile theme');
    for (const selector of ['.task-identity .task-symbol', '.task-mark.ok']) {
      const color = await page.locator(selector).first().evaluate(el => getComputedStyle(el).backgroundColor);
      assert.notEqual(color, 'rgba(0, 0, 0, 0)', 'Missing automation status surface ' + selector);
    }
    const timing = await page.locator('.task-timing').boundingBox();
    const routing = await page.locator('.task-routing').boundingBox();
    assert.ok(timing.y + timing.height < routing.y && timing.width === routing.width, 'Execution above delivery');
    for (const tool of ['run', 'edit', 'copy']) {
      const button = id('cron-detail-' + tool + '-btn');
      await checkTool(button);
      const layout = await button.evaluate(el => {
        const box = el.getBoundingClientRect();
        const icon = el.querySelector('svg').getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(el.lastChild);
        const text = range.getBoundingClientRect();
        return {
          width: icon.width, height: icon.height, gap: text.left - icon.right,
          centerOffset: icon.top + icon.height / 2 - box.top - box.height / 2,
          sideDifference: (icon.left - box.left) - (box.right - text.right),
        };
      });
      const iconSize = tool === 'edit' ? 12 : 14;
      assert.equal(layout.width, iconSize, tool);
      assert.equal(layout.height, iconSize, tool);
      assert.equal(layout.centerOffset, 0, tool);
      if (tool==='copy' && (width===320 || scale==='large')) {
        assert.equal(await button.locator('span').isVisible(),false);
        assert.ok(await button.getAttribute('aria-label'));
      } else assert.ok(Math.abs(layout.gap - 4) < 1 && Math.abs(layout.sideDifference) < 1, JSON.stringify(layout));
    }
    await capture('automation-detail');
    for (const prefix of ['bp-launch', 'cron-create']) {
      const blueprint = prefix === 'bp-launch';
      const screen = blueprint ? 'automation-launch' : 'automation-create';
      await open(screen);
      const fields = id('automation-form-scroll');
      const submit = id(prefix + '-submit-btn');
      const cancel = id(prefix + '-cancel-btn');
      const initial = await checkAction(submit, 'default', width, scale, 'inline');
      const secondary = await checkAction(cancel, 'outline', width, scale, 'inline');
      assert.equal(initial.y, secondary.y);
      assert.ok(secondary.right < initial.x);
      assert.ok(initial.y + initial.height <= 900);
      assert.ok(await fields.evaluate((el, top) => el.getBoundingClientRect().bottom <= top, initial.y));
      await capture(screen);
      if (!blueprint) {
        assert.equal(await fields.locator('[data-editor-card]').count(),4);
        assert.ok(Math.abs(initial.width - secondary.width) < 1, 'Create and cancel share the footer equally');
        const offsets = await fields.locator('.editor-select button').evaluateAll(buttons => buttons.map(button => {
          const range = document.createRange();
          range.selectNodeContents(button.firstElementChild);
          return button.getBoundingClientRect().right - range.getBoundingClientRect().right;
        }));
        assert.equal(offsets.length, 2);
        assert.ok(Math.abs(offsets[0] - offsets[1]) < 2, 'Gateway and bot values align to the same edge');
        await id('automation-choose-schedule').tap();
        assert.ok(await page.locator('.auto-sheet').evaluate(el=>getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)'));
        await id('schedule-custom').tap();
        await id('automation-schedule-custom').fill('0 8 * * 1-5');
        await id('automation-apply').tap();
        await id('automation-choose-skills').tap();
        await page.getByRole('button',{name:'arxiv'}).tap();
        await id('automation-apply').tap();
        assert.match(await id('automation-choose-skills').innerText(),/arxiv/);
        await id('automation-advanced').tap();
        assert.equal(await fields.locator('[data-editor-card]').count(),8);
      }
      await fields.evaluate(el => { el.scrollTop = el.scrollHeight; });
      if (blueprint) {
        await checkTool(id('bp-launch-prefill-btn'));
        const preview = await id('bp-launch-prompt-preview').boundingBox();
        assert.ok(preview.y + preview.height <= initial.y);
      }
      assert.ok(await fields.evaluate(el=>el.scrollWidth<=el.clientWidth));
      assert.equal((await measure(submit)).y, initial.y);
      await capture(screen + '-end');
    }
  }
  if (!mobile) {
    await open('automation-list');
    await id('cron-job-card-sample').click();
    await id('cron-detail-edit-btn').click();
    await id('automation-form-scroll').waitFor();
    assert.equal(await page.locator('[data-editor-card]').count(),4);
    assert.ok(await page.locator('.auto-modal').evaluate(el=>getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)'));
    await capture('automation-edit');
    await id('automation-choose-delivery').click();
    await page.keyboard.press('Escape');
    assert.ok(await id('cron-create-prompt').isVisible());
  }
  await open('code-block');
  const code = page.locator('#demo-code');
  const bar = code.getByRole('slider');
  const copy = code.getByRole('button').first();
  await bar.waitFor();
  assert.equal(await bar.count(), 1, 'Only the overflowing log needs a scrollbar');
  assert.equal(await bar.getAttribute('aria-label'), locale === 'zh-CN' ? '横向滚动代码' : 'Scroll code horizontally');
  const hit = await copy.boundingBox();
  assert.equal(hit.width, mobile ? 44 : 32);
  assert.equal(hit.height, hit.width);
  const glyph = await copy.locator('svg:visible').boundingBox();
  assert.equal(glyph.width, mobile ? 14 : 16);
  assert.equal(glyph.height, glyph.width);
  const log = code.locator('pre').first();
  const box = await log.boundingBox();
  assert.ok(box.x + box.width <= hit.x && box.y <= hit.y + hit.height / 2);
  assert.equal(await code.locator('flux-code-block').last().evaluate(el => el.offsetHeight), scale === 'large' ? 48 : 46);
  await code.screenshot({ path: path.join(dir, 'code-block-' + width + '-' + theme + '.png'), animations: 'disabled' });
  const track = await bar.boundingBox();
  await page.mouse.move(track.x + 12, track.y + track.height / 2);
  await page.mouse.down();
  await page.mouse.move(track.x + track.width / 2, track.y + track.height / 2, { steps: 4 });
  await page.mouse.up();
  assert.ok(await log.evaluate(el => el.scrollLeft > 0), 'Drag the thumb to scroll');
  await bar.press('End');
  assert.ok(await log.evaluate(el => Math.abs(el.scrollLeft + el.clientWidth - el.scrollWidth) < 1));
  await log.evaluate(el => { el.scrollLeft = 0; });
  await page.waitForFunction(() => document.querySelector('#demo-code input').value === '0');
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async text => { window.copiedCode = text; },
    } });
  });
  if (mobile) await copy.tap();
  else await copy.click();
  assert.equal(await copy.getAttribute('aria-label'), locale === 'zh-CN' ? '已复制' : 'Copied');
  assert.equal(await page.evaluate(() => window.copiedCode), await log.textContent());
  assert.equal(await copy.locator('svg:visible').count(), 1);
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new Error('denied'); };
    document.execCommand = () => false;
  });
  await code.getByRole('button').last().click();
  assert.equal(await code.getByRole('button').last().getAttribute('data-copied'), 'false');
  await code.screenshot({ path: path.join(dir, 'code-feedback-' + width + '-' + theme + '.png'), animations: 'disabled' });
  await code.evaluate(el => {
    const markup = el.innerHTML;
    el.replaceChildren();
    el.innerHTML = markup;
    el.querySelector('input').hidden = true;
  });
  await bar.waitFor();
  await bar.press('End');
  assert.ok(await log.evaluate(el => el.scrollLeft > 0));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'code overflow');
  await open('turn-history');
  const disclosure = key => page.locator('details[data-tool-id="' + key + '"]');
  const toggleRow = async key => {
    const row = disclosure(key).locator(':scope > summary');
    if (mobile) {
      assert.ok((await measure(row)).height >= 44);
      await row.tap();
    } else await row.click();
  };
  const thoughtGroup = 'thought-group:step-0';
  const toolGroup = 'package:item-0';
  await disclosure(thoughtGroup).waitFor();
  const message = page.locator('#conversation-stream .conv-message').first();
  if (!mobile) await message.hover();
  const actions = message.getByRole('button').and(message.locator('.msg-action-btn'));
  assert.equal(await actions.count(), mobile ? 2 : 3);
  for (const action of await actions.all()) {
    const bounds = await action.boundingBox();
    assert.equal(bounds.width, mobile ? 32 : 28);
    assert.equal(bounds.height, bounds.width);
    assert.ok(await action.evaluate((button, distance) => {
      const rect = button.getBoundingClientRect();
      const cx = rect.x + rect.width / 2;
      const cy = rect.y + rect.height / 2;
      return [[0, -distance], [0, distance], [-distance, 0], [distance, 0]]
        .every(([dx, dy]) => button.contains(document.elementFromPoint(cx + dx, cy + dy)));
    }, mobile ? 21 : 13), 'Message actions must be reachable on all four edges');
  }
  await page.mouse.move(0, 0);
  const visibleSummaries = page.locator('#conversation-stream summary:visible');
  assert.equal(await visibleSummaries.count(), 2, 'Interleaved calls should leave only two summaries');
  for (const key of [thoughtGroup, toolGroup]) {
    assert.match(await disclosure(key).innerText(), /×84/);
  }
  await disclosure(toolGroup).locator('summary').first().waitFor();
  const cards = page.locator('#conversation-stream .flux-turn-trace:visible');
  const heights = await cards.evaluateAll(nodes => nodes.map(node => node.offsetHeight));
  const collapsedHeight = mobile ? 36 : 40;
  assert.deepEqual(heights, [collapsedHeight, collapsedHeight], 'Single-line trace cards share one height');
  await page.locator('#conversation-stream .conv-message').screenshot({
    path: path.join(dir, 'turn-history-' + width + '-' + theme + '.png'), animations: 'disabled',
  });
  if (mobile) {
    const thoughtHit = await visibleSummaries.first().boundingBox();
    const toolHit = await visibleSummaries.last().boundingBox();
    assert.ok(thoughtHit.height >= 44 && toolHit.height >= 44);
    assert.ok(thoughtHit.y + thoughtHit.height <= toolHit.y, 'Touch targets must not overlap');
    for (const [key, box, y] of [[thoughtGroup, thoughtHit, thoughtHit.y + thoughtHit.height - 1],
      [toolGroup, toolHit, toolHit.y + 1]]) {
      await page.touchscreen.tap(box.x + box.width / 2, y);
      assert.equal(await disclosure(key).evaluate(el => el.open), true, 'Tap near the shared edge');
      await toggleRow(key);
    }
  }
  await toggleRow(toolGroup);
  assert.equal(await disclosure(toolGroup).locator('details[data-tool-id^="call:"]').count(), 84);
  await toggleRow('call:item-83');
  assert.match(await disclosure('call:item-83').innerText(), /OK/);
  assert.equal(await disclosure(thoughtGroup).evaluate(el => el.open), false);
  await open('turn-trace');
  await disclosure(thoughtGroup).waitFor();
  assert.equal(await visibleSummaries.count(), 2);
  const expanded = key => disclosure(key).evaluate(el => el.open);
  assert.equal(await expanded(thoughtGroup), false);
  assert.equal(await expanded(toolGroup), false);
  assert.match(await disclosure(thoughtGroup).innerText(), /×4/);
  assert.match(await disclosure(toolGroup).innerText(), /×3/);
  const status = await measure(disclosure(toolGroup).locator('.conv-package__status'));
  assert.ok(status.height <= 40, 'Tool status must fit within two lines');
  await capture('turn-collapsed');
  await toggleRow(thoughtGroup);
  await toggleRow('thought:step-2');
  await toggleRow('thought:step-0');
  await toggleRow(thoughtGroup);
  if (mobile) assert.equal(await cards.first().evaluate(el => el.offsetHeight), 36, 'Closed group hides open child rows');
  await toggleRow(thoughtGroup);
  assert.equal(await expanded('thought:step-0'), true);
  assert.equal(await expanded('thought:step-2'), true);
  assert.equal(await expanded('thought:step-1'), false);
  await toggleRow('thought:step-0');
  await toggleRow(toolGroup);
  assert.equal(await expanded('thought:step-2'), true);
  assert.ok(await disclosure('thought:step-2').locator('.conv-row__thought').isVisible());
  assert.ok(await page.locator('#conversation-stream summary').evaluateAll(rows =>
    rows.every(row => row.scrollWidth <= row.clientWidth + 1)));
  await page.mouse.move(0, 0);
  await capture('turn-expanded');
  await toggleRow('call:item-2');
  assert.match(await disclosure('call:item-2').innerText(), theme === 'dark' ? /Permission denied/ : /OK/);
  if (mobile) {
    await open('projects');
    const refresh = await checkAction(id('mobile-projects-refresh-btn'), 'outline', width, scale, 'tool');
    const create = await checkAction(id('mobile-projects-open-create-btn'), 'outline', width, scale, 'tool');
    assert.equal(refresh.height, create.height);
    assert.equal(refresh.y, create.y);
    assert.equal(create.x - refresh.right, 8);
    await capture('projects');
    await id('mobile-project-delete').tap();
    const confirm = await checkAction(id('mobile-project-delete-submit'), 'destructive', width, scale, 'inline');
    const cancel = await checkAction(id('mobile-project-delete-cancel'), 'ghost', width, scale, 'inline');
    assert.equal(confirm.weight, '500');
    assert.equal(cancel.weight, '400');
    assert.equal(confirm.height, cancel.height);
    await capture('project-delete');
    await id('mobile-project-delete-cancel').tap();
    await id('mobile-project-delete').waitFor();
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
      await checkAction(id(key), 'outline', width, scale, 'tool');
    }
    await capture('gateways');
    await checkAction(id('gateway-cloud-login-btn'), 'default', width, scale);
    await id('gateway-cloud-login-btn').tap();
    await checkAction(id('onboard-send-otp-btn'), 'default', width, scale);
    const toggleAuth = id('onboard-toggle-auth-mode');
    await checkAction(toggleAuth, 'outline', width, scale);
    await capture('cloud-email');
    await toggleAuth.tap();
    await checkAction(id('onboard-cloud-login-btn'), 'default', width, scale);
    await checkAction(toggleAuth, 'outline', width, scale);
    await capture('cloud-password');
    await open('offline');
    const buttons = id('settings-gateway-offline-guard').getByRole('button');
    await buttons.first().waitFor();
    assert.equal(await buttons.count(), 2);
    for (const button of await buttons.all()) await checkAction(button, 'outline', width, scale, 'tool');
    await capture('offline');

    // BOT Mobile DS 2.0 visual & interaction checks
    await open('bot-mobile');
    await id('mobile-bot-avatar-deck').waitFor();
    for (const key of ['mobile-bot-list-trigger', 'mobile-bot-create-trigger', 'mobile-bot-row-identity', 'mobile-bot-row-model', 'mobile-bot-row-toolsets']) {
      const m = await measure(id(key));
      assert.ok(m.height >= 44 && m.width >= 44, 'Mobile BOT touch target >= 44px: ' + key + ' ' + JSON.stringify(m));
      assert.ok(m.x >= -1 && m.right <= width + 1, 'Mobile BOT bounds: ' + key + ' ' + JSON.stringify(m));
    }
    for (const key of ['mobile-bot-row-identity', 'mobile-bot-row-model', 'mobile-bot-row-toolsets']) {
      const m = await measure(id(key));
      assert.ok(m.height >= 56, 'Mobile BOT pref row must have airy height >= 56px: ' + key + ' ' + JSON.stringify(m));
    }
    await capture('bot-mobile-home');
    await id('mobile-bot-list-trigger').tap();
    await id('mobile-bot-all-screen').waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll('img')].every((i) => i.complete && i.naturalWidth > 0));
    assert.ok((await measure(page.locator('[data-bot-card="pixel"]').first())).height >= 64, 'Mobile BOT list row must have airy height >= 64px');
    await capture('bot-mobile-all');
    await id('mobile-bots-back-btn').tap();
    await id('mobile-bot-avatar-deck').waitFor();
    await id('mobile-bot-row-identity').tap();
    await id('bot-profile-header').waitFor();
    await capture('bot-mobile-identity');
    await id('bot-avatar-trigger').tap();
    await id('bot-avatar-picker').waitFor();
    await capture('bot-mobile-avatar');
    await id('mobile-bot-subpage-back').tap();
    await id('bot-profile-header').waitFor();
    await id('mobile-bot-subpage-back').tap();
    await id('mobile-bot-avatar-deck').waitFor();
    await id('mobile-bot-row-mcp').tap();
    assert.ok((await measure(page.locator('[data-entry="figma"]'))).height >= 68, 'Mobile MCP list row must have airy height >= 68px');
    await page.locator('[data-entry="figma"]').tap();
    await page.locator('[data-mcp-test="figma"]').waitFor();
    await capture('bot-mobile-mcp-detail');
  } else {
    for (const [screen, count] of [['general', 2], ['appearance', 2]]) {
      await open(screen);
      const groups = id('settings-dialog').getByRole('group').filter({ has: page.getByRole('button', { pressed: true }) });
      await groups.first().waitFor();
      assert.equal(await groups.count(), count, screen);
      for (const group of await groups.all()) {
        const buttons = group.getByRole('button');
        const original = await buttons.evaluateAll(items => items.findIndex(el => el.getAttribute('aria-pressed') === 'true'));
        const next = buttons.nth(original === 0 ? 1 : 0);
        await next.click();
        const selected = group.getByRole('button', { pressed: true });
        const m = await measure(selected);
        assert.equal(m.height, 28, m.text);
        assert.equal(m.color, m.info, m.text);
        assert.equal(m.weight, '600', m.text);
        assert.equal(m.text, await next.innerText());
        assert.equal(await group.locator('svg').count(), 0);
        assert.equal(m.overflow, false);
        await buttons.nth(original).click();
      }
      if (screen === 'general') {
        const langTrigger = id('settings-language-select');
        await langTrigger.waitFor();
        await langTrigger.click();
        const langDialog = page.getByTestId('language-picker-dialog');
        await langDialog.waitFor();
        const items = langDialog.locator('[data-card-option="true"]');
        assert.equal(await items.count(), 17, 'language picker dialog must list all 17 endonyms');
        await page.keyboard.press('Escape');
        await langDialog.waitFor({ state: 'hidden' });
      }
      await capture(screen);
    }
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

    // BOT Desktop DS 2.0 visual & interaction checks
    await open('bot-desktop');
    await id('bot-profile-header').waitFor();
    assert.equal(await page.locator('[data-bot-tab]').count(), 6);
    assert.equal(await id('bot-basic-info-form').locator('#bot-set-default').count(), 0, 'Desktop Basic Info must not duplicate default switch');
    assert.ok(await id('bot-profile-header').locator('#bot-set-default').isVisible(), 'Desktop header must host default switch');
    await capture('bot-desktop-home');
    // Inline pencil rename: Escape cancels without closing SettingsModal
    await id('bot-name-edit-btn').click();
    await page.locator('#bot-display-name').fill('Temp Pixel');
    await page.keyboard.press('Escape');
    await id('bot-name-edit-btn').waitFor();
    assert.ok(await id('bot-profile-header').isVisible(), 'Escape cancels inline rename without closing SettingsModal');
    // SOUL tab: non-resizable full-height editor
    await page.locator('[data-bot-tab="soul"]').click();
    const soulBox = await page.locator('#bot-soul').evaluate((el) => ({
      resize: getComputedStyle(el).resize,
      height: el.getBoundingClientRect().height,
    }));
    assert.equal(soulBox.resize, 'none', 'SOUL editor must disable manual resize');
    assert.ok(soulBox.height >= 280, 'SOUL editor must stretch to fill viewport: ' + JSON.stringify(soulBox));
    await capture('bot-desktop-soul');
    await page.locator('[data-bot-tab="basic"]').click();
    await id('bot-switch-trigger').click();
    await id('bot-switcher-popover').waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll('img')].every((i) => i.complete && i.naturalWidth > 0));
    const scopeClip = await page.evaluate(() => {
      const scope = document.querySelector('[data-bot-gateway-scope="true"]');
      const seg = scope?.firstElementChild;
      if (!scope || !seg) return { ok: false };
      const sr = scope.getBoundingClientRect();
      const cr = seg.getBoundingClientRect();
      return { ok: sr.bottom >= cr.bottom - 0.5 && sr.height >= cr.height - 0.5, sr: sr.height, cr: cr.height };
    });
    assert.ok(scopeClip.ok, 'Switch BOT gateway segmented control must not clip vertically: ' + JSON.stringify(scopeClip));
    assert.ok((await measure(page.locator('[data-bot-card="pixel"]').first())).height >= 64, 'Desktop BOT list row must have airy height >= 64px');
    await capture('bot-desktop-picker');
    await page.keyboard.press('Escape');
    await id('bot-switcher-popover').waitFor({ state: 'hidden' });
    assert.ok(await id('bot-profile-header').isVisible(), 'Escape closes Switch BOT popover without closing SettingsModal');
    await page.locator('#bot-model').click();
    await id('bot-model-page').waitFor();
    assert.ok((await measure(page.locator('[data-model-option="gpt-5.2"]'))).height >= 64, 'Desktop model option must have airy height >= 64px');
    await capture('bot-desktop-model');
    await page.locator('[data-model-option="gpt-5.2"]').click();
    await id('bot-model-apply').click();
    await id('bot-unsaved-footer').waitFor();
    await page.locator('[data-bot-tab="mcp"]').click();
    await page.locator('[data-entry="figma"]').click();
    await page.locator('[data-mcp-test="figma"]').waitFor();
    assert.ok(await id('bot-unsaved-footer').isVisible(), 'Dirty save bar remains visible inside MCP detail');
    await capture('bot-desktop-mcp-detail');
    await page.locator('[data-bot-subpage-back="true"]').click();
    await id('bot-profile-header').waitFor();
    await id('bot-switch-trigger').click();
    await id('bot-switcher-popover').waitFor();
    await page.locator('[data-bot-card="mori"]').click();
    await id('bot-discard-dialog').waitFor();
    await capture('bot-desktop-discard');
    await page.locator('[data-bot-exit-choice="discard"]').click();
    await id('bot-discard-dialog').waitFor({ state: 'hidden' });
    await id('bot-switch-trigger').click();
    await page.locator('[data-bot-card="atlas"]').click();
    await page.getByRole('button', { name: locale === 'zh-CN' ? '重新连接' : 'Reconnect' }).waitFor();
    await capture('bot-desktop-offline');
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
  await open('relay-access');
  await id('gateway-relay-access-subpage').waitFor();
  assert.match(await id('gateway-relay-access-quota-badge').innerText(), /2\s*\/\s*2/);
  assert.ok(await id('gateway-relay-access-swap-banner').isVisible());
  assert.ok(await id('gateway-relay-access-switch-inst_3').isDisabled());
  await capture('relay-access');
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
  await cp('packages/ui/src/icons/lobe', path.join(dir, 'icons/lobe'), { recursive: true, force: true });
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
