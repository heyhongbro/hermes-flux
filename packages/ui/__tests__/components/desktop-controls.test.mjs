import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { SegmentedControl } from '../../dist/components-react/patterns/SegmentedControl.js';
import { ModelOptionRow, modelOptionState } from '../../dist/components-react/patterns/ModelSelector.js';
import { BotDetailSubpage } from '../../dist/components-react/settings/BotDetailSubpage.js';
import { BotGalleryView, useBotGalleryState } from '../../dist/components-react/settings/BotGalleryView.js';
import { createHookDriver, findAll } from '../helpers/reactHookDriver.mjs';

test('desktop segments use the same accent without checkmarks at either width, including locked options', () => {
  const options = [
    { value: 'auto', label: 'Auto' },
    { value: 'direct', label: 'Direct' },
    { value: 'relay', label: 'Relay', disabled: true, icon: h('i', { 'data-lock': true }) },
  ];
  for (const fullWidth of [false, true]) {
    for (const variant of ['compact', 'tabs']) {
      for (const value of ['auto', 'direct']) {
        const markup = render(h(SegmentedControl, { value, options, fullWidth, variant, ariaLabel: 'Route', onChange() {} }));
        const buttons = markup.match(/<button\b.*?<\/button>/g);
        const active = buttons.filter(b => /aria-(pressed|selected)="true"/.test(b));
        assert.equal(active.length, 1);
        assert.ok(active[0].includes('data-segmented-value="' + value + '"'));
        assert.doesNotMatch(markup, /lucide-check/);
        for (const token of ['bg-info/15', 'border-info/75', 'font-semibold', 'text-info']) {
          assert.ok(active[0].includes(token), token);
        }
        assert.match(buttons[2], /data-lock/);
        assert.match(buttons[2], /aria-disabled="true"/);
      }
    }
  }
});

test('BOT skill preview and raw source share a full-width scroll area', () => {
  const markup = render(h(BotDetailSubpage, {
    target: { type: 'skill', name: 'codebase-inspection' }, targetProfile: 'main', learningState: { status: 'idle' }, onBack() {},
  }));
  assert.match(markup, /data-bot-subpage="skill"/);
  assert.doesNotMatch(markup, /max-w-2xl/);
  assert.match(markup, /w-full/);
});

test('BOT creation uses the compact outlined add action', () => {
  function Directory() {
    return h(BotGalleryView, { state: useBotGalleryState(), view: { roster: [] }, onCreate() {} });
  }
  const button = render(h(Directory)).match(/<button[^>]*data-testid="bot-create"[^>]*>/)?.[0];
  assert.match(button, /data-variant="outline"/);
  assert.match(button, /\bh-7\b/);
});

test('shared model option marks the selected row with an accent check', () => {
  const props = { modelId: 'gpt-5', providerName: 'OpenAI' };
  const selected = render(h(ModelOptionRow, { ...props, selected: true }));
  assert.match(modelOptionState(true), /ring-primary-border/);
  assert.doesNotMatch(modelOptionState(false), /bg-card-active/);
  assert.match(selected, /<svg[^>]*lucide-check[^>]*text-info/);
  assert.doesNotMatch(render(h(ModelOptionRow, props)), /lucide-check/);
});

test('model results scroll separately and command selection is outlined', () => {
  const css = fs.readFileSync(new URL('../../src/styles/conversation.css', import.meta.url), 'utf8');
  assert.ok(/\.model-dropdown__list\s*\{[^}]*overflow-y: auto/.test(css));
  assert.ok(/\.composer-popper__row\.is-active\s*\{[^}]*var\(--primary-border\)/.test(css));
});

test('SegmentedControl supports per-option disabled with interactive onDisabledClick', () => {
  for (const variant of ['compact', 'tabs']) {
    const changed = [];
    const lockedClicks = [];
    const options = [
      { value: 'auto', label: 'Auto' },
      {
        value: 'relay-only',
        label: 'Cloud relay',
        disabled: true,
        testId: `opt-locked-${variant}`,
        onDisabledClick: () => lockedClicks.push(variant),
      },
    ];
    const driver = createHookDriver({});
    const mounted = driver.mount(() =>
      h(SegmentedControl, {
        value: 'auto',
        options,
        variant,
        density: 'mobile',
        ariaLabel: 'Route',
        onChange: (next) => changed.push(next),
      }),
    );
    try {
      const lockedBtn = findAll(mounted.tree, (n) => n.props?.['data-testid'] === `opt-locked-${variant}`)[0];
      assert.ok(lockedBtn);
      assert.equal(lockedBtn.props['aria-disabled'], true);
      assert.equal(lockedBtn.props['data-option-disabled'], 'true');
      assert.equal(lockedBtn.props.disabled, false);
      lockedBtn.props.onClick();
      assert.deepEqual(changed, []);
      assert.deepEqual(lockedClicks, [variant]);

      const enabledBtn = findAll(mounted.tree, (n) => n.props?.['data-segmented-value'] === 'auto')[0];
      enabledBtn.props.onClick();
      assert.deepEqual(changed, ['auto']);
    } finally {
      mounted.unmount();
    }
  }
});
