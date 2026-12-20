import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { SegmentedControl } from '../../dist/components-react/patterns/SegmentedControl.js';
import { ModelOptionRow, modelOptionState } from '../../dist/components-react/patterns/ModelSelector.js';
import { BotDetailSubpage } from '../../dist/components-react/settings/BotDetailSubpage.js';
import { BotGalleryView, useBotGalleryState } from '../../dist/components-react/settings/BotGalleryView.js';

test('route segments distinguish the active policy before slider measurement', () => {
  const options = ['auto', 'direct-only', 'relay-only'].map(value => ({ value, label: value }));
  for (const { value } of options) {
    const markup = render(h(SegmentedControl, { value, options, ariaLabel: 'Route', onChange() {} }));
    const buttons = markup.match(/<button\b.*?<\/button>/g);
    const checked = buttons.filter(button => button.includes('lucide-check'));
    assert.equal(checked.length, 1);
    assert.match(checked[0], /aria-pressed="true"/);
    assert.ok(checked[0].includes('data-segmented-value="' + value + '"'));
    assert.match(checked[0], /text-info/);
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
