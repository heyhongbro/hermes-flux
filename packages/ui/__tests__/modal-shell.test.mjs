import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ModalShell, SegmentedControl } from '../dist/components-react/patterns/index.js';
import { Button } from '../dist/components-react/primitives/Button.js';
import { setLocale } from '../dist/i18n/index.js';

test('ModalShell: closed returns empty markup and open renders header/subHeader/body/footer slots', () => {
  setLocale('zh-CN');
  const closedHtml = renderToStaticMarkup(
    React.createElement(ModalShell, {
      open: false,
      onOpenChange: () => {},
      title: 'Hidden',
      children: React.createElement('div', null, 'body'),
    }),
  );
  assert.equal(closedHtml, '');

  const html = renderToStaticMarkup(
    React.createElement(ModalShell, {
      open: true,
      onOpenChange: () => {},
      portal: false,
      size: 'xl',
      maxHeight: 'lg',
      'data-testid': 'test-modal-shell',
      contentDataAttrs: { 'data-custom-dialog': 'true' },
      bodyDataAttrs: { 'data-custom-scroll': 'true' },
      leading: React.createElement('span', { 'data-testid': 'leading-icon' }, 'L'),
      title: 'Test Title',
      titleMeta: React.createElement('span', null, 'meta'),
      description: 'Visible description',
      headerExtra: React.createElement('div', null, 'extra'),
      subHeader: React.createElement('div', null, 'sub-header'),
      footerNotice: React.createElement('p', null, 'notice-text'),
      footerLeft: React.createElement('span', null, 'left-status'),
      footer: React.createElement(Button, { type: 'button', size: 'sm' }, 'Done'),
      children: React.createElement('div', null, 'main-body'),
    }),
  );
  assert.ok(html.includes('data-testid="test-modal-shell"'));
  assert.ok(html.includes('data-custom-dialog="true"'));
  assert.ok(html.includes('data-custom-scroll="true"'));
  assert.ok(html.includes('max-w-xl'));
  assert.ok(html.includes('max-h-modal-lg'));
  assert.ok(html.includes('Test Title'));
  assert.ok(html.includes('Visible description'));
  assert.ok(html.includes('sub-header'));
  assert.ok(html.includes('main-body'));
  assert.ok(html.includes('notice-text'));
  assert.ok(html.includes('left-status'));
  assert.ok(html.includes('Done'));
  assert.ok(html.includes('size-7'), 'default close button renders icon-xs');
});

test('ModalShell: mobile close button has a full 44px target in the layout', () => {
  const html = renderToStaticMarkup(React.createElement(ModalShell, {
    open: true, onOpenChange() {}, portal: false, mobileSheet: true, title: 'Sheet', closeAriaLabel: 'Close sheet',
  }));
  const close = html.match(/<button[^>]*aria-label="Close sheet"[^>]*>/)?.[0];
  assert.match(close, /\bmin-h-11\b/);
  assert.match(close, /\bmin-w-11\b/);
});

test('ModalShell: showClose=false, mobileSheet, scrollableBody=false, srDescription, and form onSubmit', () => {
  setLocale('zh-CN');
  const html = renderToStaticMarkup(
    React.createElement(ModalShell, {
      open: true,
      onOpenChange: () => {},
      portal: false,
      mobileSheet: true,
      showClose: false,
      scrollableBody: false,
      maxHeight: 'none',
      title: 'Sheet Title',
      srDescription: 'Hidden SR Description',
      onSubmit: (e) => e.preventDefault(),
      formTestId: 'modal-shell-form',
      footer: React.createElement(Button, { type: 'submit', size: 'xs' }, 'Save'),
      children: null,
    }),
  );
  assert.ok(html.includes('data-mobile-sheet="true"'));
  assert.ok(html.includes('hf-dialog-sheet'));
  assert.ok(html.includes('data-testid="modal-shell-form"'));
  assert.ok(html.includes('sr-only'));
  assert.ok(html.includes('Hidden SR Description'));
  assert.equal(html.includes('size-7'), false, 'showClose=false omits close button');
  assert.equal(html.includes('overflow-y-auto'), false, 'scrollableBody=false omits empty body scroller when children=null');
});

test('SegmentedControl: mobile density, fullWidth, radiogroup roleMode, and mobile tabs', () => {
  const radioHtml = renderToStaticMarkup(
    React.createElement(SegmentedControl, {
      ariaLabel: 'Appearance',
      value: 'dark',
      density: 'mobile',
      fullWidth: true,
      roleMode: 'radiogroup',
      onChange: () => {},
      options: [
        { value: 'dark', label: 'Dark' },
        { value: 'light', label: 'Light' },
      ],
    }),
  );
  assert.ok(radioHtml.includes('role="radiogroup"'));
  assert.ok(radioHtml.includes('role="radio"'));
  assert.ok(radioHtml.includes('aria-checked="true"'));
  assert.ok(radioHtml.includes('min-h-11'));
  assert.ok(radioHtml.includes('w-full'));
  assert.ok(radioHtml.includes('h-9'));

  const tabsHtml = renderToStaticMarkup(
    React.createElement(SegmentedControl, {
      variant: 'tabs',
      density: 'mobile',
      ariaLabel: 'Mode',
      value: 'a',
      onChange: () => {},
      options: [
        { value: 'a', label: 'A' },
        { value: 'b', label: 'B' },
      ],
    }),
  );
  assert.ok(tabsHtml.includes('role="tablist"'));
  assert.ok(tabsHtml.includes('m-no-swipe min-h-11'));
});
