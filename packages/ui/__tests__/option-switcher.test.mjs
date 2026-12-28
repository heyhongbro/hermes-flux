import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BotSelector,
  GatewaySwitcher,
  ModalShell,
  OptionCardList,
  OptionSwitcher,
  SegmentedControl,
  setLocale,
} from '../dist/index.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../dist/components-react/primitives/Dialog.js';
import { createHookDriver, findAll, findByTestId } from './helpers/reactHookDriver.mjs';

const ITEMS = [
  {
    value: 'alpha',
    label: 'Alpha',
    description: 'First option',
    leading: React.createElement('span', { 'data-icon': 'a' }, 'A'),
    trailing: React.createElement('span', null, '1'),
    testId: 'opt-alpha',
    dataAttributes: { 'data-custom': 'alpha' },
  },
  {
    value: 'beta',
    label: 'Beta',
    description: 'Second option',
    leading: React.createElement('span', { 'data-icon': 'b' }, 'B'),
    testId: 'opt-beta',
  },
  {
    value: 'gamma',
    label: 'Gamma',
    leading: React.createElement('span', { 'data-icon': 'c' }, 'C'),
    disabled: true,
    testId: 'opt-gamma',
  },
  {
    value: 'delta',
    label: 'Delta',
    leading: React.createElement('span', { 'data-icon': 'd' }, 'D'),
    testId: 'opt-delta',
  },
];

test('OptionCardList: elevated vs inline, leadingStyle tile/avatar/none, auto-hidden dividers, disabled, callbacks & renderItem', () => {
  // 1. Elevated + tile + auto-hidden dividers adjacent to selected item ('beta' is index 1 -> hides divider 0-1 and 1-2, leaves 2-3 only)
  const elevatedHtml = renderToStaticMarkup(
    React.createElement(OptionCardList, {
      value: 'beta',
      ariaLabel: 'Choose item',
      elevated: true,
      leadingStyle: 'tile',
      groups: [
        { label: 'Empty', options: [] },
        { label: 'Choose item', options: ITEMS },
        { label: 'Secondary', options: [{ value: 'extra', label: 'Extra' }] },
      ],
      onChange: () => {},
    }),
  );
  assert.match(elevatedHtml, /data-sheet-card="true"[^>]*shadow-card/);
  assert.equal((elevatedHtml.match(/data-option-tile="true"/g) ?? []).length, 4);
  // Group label matching ariaLabel is suppressed; distinct group label 'Secondary' renders
  assert.equal(elevatedHtml.includes('role="presentation">Choose item<'), false);
  assert.ok(elevatedHtml.includes('role="presentation">Secondary<'));
  // Only 1 divider between gamma (index 2) and delta (index 3), inset ml-14 mr-3
  const dividers = elevatedHtml.match(/<div aria-hidden="true" class="[^"]*h-px[^"]*"/g) ?? [];
  assert.equal(dividers.length, 1);
  assert.match(dividers[0], /ml-14 mr-3/);
  // Selected tile uses bg-card text-info shadow-card; unselected uses bg-card-hover text-muted-foreground
  assert.match(elevatedHtml, /data-card-option="true"[^>]*data-active="true"[^>]*aria-pressed="true"/);
  assert.match(elevatedHtml, /data-custom="alpha"/);

  // 2. Inline (elevated=false) omits shadow-card; leadingStyle='none' uses mx-3 dividers; leadingStyle='avatar' renders data-option-avatar
  const inlineHtml = renderToStaticMarkup(
    React.createElement(OptionCardList, {
      value: 'alpha',
      ariaLabel: 'Inline',
      elevated: false,
      leadingStyle: 'none',
      groups: [{ options: ITEMS }],
      onChange: () => {},
    }),
  );
  assert.doesNotMatch(inlineHtml, /data-sheet-card="true"[^>]*shadow-card/);
  const inlineDividers = inlineHtml.match(/<div aria-hidden="true" class="[^"]*h-px[^"]*"/g) ?? [];
  assert.equal(inlineDividers.length, 2);
  for (const d of inlineDividers) assert.match(d, /mx-3/);

  const avatarHtml = renderToStaticMarkup(
    React.createElement(OptionCardList, {
      value: 'alpha',
      ariaLabel: 'Avatars',
      leadingStyle: 'avatar',
      groups: [{ options: ITEMS.slice(0, 2) }],
      onChange: () => {},
    }),
  );
  assert.equal((avatarHtml.match(/data-option-avatar="true"/g) ?? []).length, 2);

  // 3. Callbacks & disabled guard & renderItem escape hatch
  const calls = [];
  const driver = createHookDriver();
  const mounted = driver.mount(() =>
    React.createElement(OptionCardList, {
      value: 'alpha',
      ariaLabel: 'Interactive',
      groups: [{ options: ITEMS }],
      onChange: (val, item) => calls.push([val, item.value]),
      renderItem: (item, { selected }) =>
        React.createElement('span', { 'data-rendered': `${item.value}:${selected}` }, item.label),
    }),
  );
  assert.ok(findAll(mounted.tree, (n) => n.props?.['data-rendered'] === 'alpha:true').length === 1);
  findByTestId(mounted.tree, 'opt-gamma').props.onClick();
  assert.deepEqual(calls, [], 'disabled option must not fire onChange');
  findByTestId(mounted.tree, 'opt-delta').props.onClick();
  assert.deepEqual(calls, [['delta', 'delta']]);
  mounted.unmount();
});

test('OptionSwitcher covers all 6 variants: card, sheet, toolbar, bar, pill, segments', () => {
  const base = {
    value: 'alpha',
    options: ITEMS.slice(0, 2),
    ariaLabel: 'Switch target',
    onChange: () => {},
  };

  // card (inline default elevated=false) + groups + renderOption + onChange
  const cardPicked = [];
  const cardDriver = createHookDriver();
  const cardMount = cardDriver.mount(() =>
    React.createElement(OptionSwitcher, {
      value: 'alpha',
      ariaLabel: 'Switch target',
      variant: 'card',
      groups: [{ label: 'Primary', options: ITEMS.slice(0, 2) }],
      onChange: (val, item) => cardPicked.push([val, item?.value]),
      renderOption: (item, state) => React.createElement('span', { 'data-card-row': `${item.value}:${state?.selected}` }, item.label),
    }),
  );
  assert.equal(findAll(cardMount.tree, (n) => n.props?.['data-card-row'] === 'alpha:true').length, 1);
  findByTestId(cardMount.tree, 'opt-beta').props.onClick();
  assert.deepEqual(cardPicked, [['beta', 'beta']]);
  cardMount.unmount();

  const cardHtml = renderToStaticMarkup(React.createElement(OptionSwitcher, { ...base, variant: 'card' }));
  assert.match(cardHtml, /data-atom="option-card-list"/);
  assert.match(cardHtml, /data-sheet-card="true"/);
  assert.doesNotMatch(cardHtml, /shadow-card/);

  // ReactNode label without textLabel falls back to value in segments/select
  const nodeLabelHtml = renderToStaticMarkup(
    React.createElement(OptionSwitcher, {
      value: 'custom-val',
      variant: 'segments',
      ariaLabel: 'Node label',
      options: [{ value: 'custom-val', label: React.createElement('span', null, 'JSX') }],
      onChange: () => {},
    }),
  );
  assert.match(nodeLabelHtml, /custom-val/);

  // segments (mobile fullWidth + >=44px halo after:-inset-y-2)
  let segPicked = '';
  const segDriver = createHookDriver();
  const segMount = segDriver.mount(() =>
    React.createElement(OptionSwitcher, {
      ...base,
      variant: 'segments',
      density: 'mobile',
      onChange: (val) => { segPicked = val; },
    }),
  );
  const segBtns = findAll(segMount.tree, (n) => n.props?.['data-segmented-value'] !== undefined);
  assert.equal(segBtns.length, 2);
  assert.match(segBtns[0].props.className, /after:-inset-y-2/);
  segBtns[1].props.onClick();
  assert.equal(segPicked, 'beta');
  segMount.unmount();

  // toolbar
  const toolbarHtml = renderToStaticMarkup(React.createElement(OptionSwitcher, { ...base, variant: 'toolbar', 'data-testid': 'sw-toolbar' }));
  assert.match(toolbarHtml, /data-testid="sw-toolbar"/);
  assert.match(toolbarHtml, /data-atom="select"/);
  assert.match(toolbarHtml, /lucide-chevrons-up-down/);

  // pill
  const pillHtml = renderToStaticMarkup(React.createElement(OptionSwitcher, { ...base, variant: 'pill', density: 'mobile', 'data-testid': 'sw-pill' }));
  assert.match(pillHtml, /data-testid="sw-pill"/);
  assert.match(pillHtml, /rounded-full/);
  assert.match(pillHtml, /lucide-chevron-down/);

  // sheet (opens OptionCardList inside mobile Dialog)
  const sheetPicked = [];
  const sheetDriver = createHookDriver({}, { shallowComponents: [Dialog, DialogContent, DialogTitle, DialogDescription] });
  const sheetMount = sheetDriver.mount(() =>
    React.createElement(OptionSwitcher, {
      ...base,
      variant: 'sheet',
      density: 'mobile',
      'data-testid': 'sw-sheet',
      onChange: (val) => sheetPicked.push(val),
    }),
  );
  findByTestId(sheetMount.tree, 'sw-sheet').props.onClick();
  sheetMount.rerender();
  const cardOpts = findAll(sheetMount.tree, (n) => n.props?.['data-card-option'] === 'true');
  assert.equal(cardOpts.length, 2);
  cardOpts[1].props.onClick();
  assert.deepEqual(sheetPicked, ['beta']);
  sheetMount.unmount();

  // bar (renders header label + icon, never puts URL in title)
  const barHtml = renderToStaticMarkup(
    React.createElement(OptionSwitcher, {
      ...base,
      variant: 'bar',
      barTestId: 'sw-bar',
      barLabel: 'Scope Label',
      barIcon: React.createElement('span', { 'data-testid': 'sw-bar-icon' }, 'I'),
    }),
  );
  assert.match(barHtml, /data-testid="sw-bar"/);
  assert.match(barHtml, /Scope Label/);
  assert.match(barHtml, /data-testid="sw-bar-icon"/);
  assert.doesNotMatch(barHtml, /\btitle="/);
});

test('GatewaySwitcher bar variant never leaks gateway URL in title or markup', () => {
  setLocale('zh-CN');
  const gateways = [
    { id: 'gw-1', name: 'Primary', url: 'https://secret-host-1.internal:9119/path?token=xyz', enabled: true, status: 'connected' },
    { id: 'gw-2', name: 'Backup', url: 'https://secret-host-2.internal:9119', enabled: true, status: 'offline' },
  ];
  const barHtml = renderToStaticMarkup(
    React.createElement(GatewaySwitcher, {
      gateways,
      selectedGatewayId: 'gw-1',
      variant: 'bar',
      onSelectGateway: () => {},
    }),
  );
  assert.match(barHtml, /data-testid="settings-gateway-scope-bar"/);
  assert.doesNotMatch(barHtml, /secret-host-1|secret-host-2|token=xyz|https:\/\//);
  assert.doesNotMatch(barHtml, /\btitle="/);
});

test('BotSelector forwards id prop and supports listStyle="card" via OptionCardList', () => {
  const profiles = [
    { id: 'atlas', displayName: 'Atlas', subtitle: 'Architect', count: 2 },
    { id: 'echo', displayName: 'Echo', subtitle: 'Reviewer', disabled: true },
  ];

  // id passthrough on select & chips
  const selectHtml = renderToStaticMarkup(
    React.createElement(BotSelector, { id: 'bot-select-id', variant: 'select', profiles, value: 'atlas', onChange: () => {} }),
  );
  assert.match(selectHtml, /id="bot-select-id"/);

  const chipsHtml = renderToStaticMarkup(
    React.createElement(BotSelector, { id: 'bot-chips-id', variant: 'chips', profiles, value: 'atlas', onChange: () => {} }),
  );
  assert.match(chipsHtml, /id="bot-chips-id"/);

  // listStyle="card" backed by OptionCardList with leadingStyle="avatar", includeAll, nameBadge & onSelectOption
  const picked = [];
  const pickedOpts = [];
  const cardProfiles = [
    { id: 'atlas', displayName: 'Atlas', subtitle: 'Architect', count: 2, nameBadge: React.createElement('span', null, 'GW1') },
    { id: 'echo', displayName: 'Echo', subtitle: 'Reviewer', disabled: true },
  ];
  const driver = createHookDriver();
  const mounted = driver.mount(() =>
    React.createElement(BotSelector, {
      id: 'bot-card-list-id',
      variant: 'list',
      listStyle: 'card',
      profiles: cardProfiles,
      includeAll: true,
      allCount: 2,
      value: '',
      showCounts: true,
      onChange: (val) => picked.push(val),
      onSelectOption: (opt) => pickedOpts.push(opt.id),
    }),
  );
  const root = findAll(mounted.tree, (n) => n.props?.id === 'bot-card-list-id')[0];
  assert.ok(root);
  assert.equal(root.props['data-atom'], 'option-card-list');
  assert.equal(findAll(mounted.tree, (n) => n.props?.['data-option-avatar'] === 'true').length, 2);
  findByTestId(mounted.tree, 'bot-selector-chip-echo').props.onClick();
  assert.deepEqual(picked, [], 'disabled profile must not fire onChange');
  findByTestId(mounted.tree, 'bot-selector-chip-all').props.onClick();
  assert.deepEqual(picked, ['all']);
  findByTestId(mounted.tree, 'bot-selector-chip-atlas').props.onClick();
  assert.deepEqual(pickedOpts, ['atlas']);
  mounted.unmount();

  // listStyle="card" without onSelectOption falls back to onChange(nextId)
  const fallbackPicked = [];
  const fallbackDriver = createHookDriver();
  const fallbackMount = fallbackDriver.mount(() =>
    React.createElement(BotSelector, {
      variant: 'list',
      listStyle: 'card',
      profiles,
      value: 'atlas',
      onChange: (val) => fallbackPicked.push(val),
    }),
  );
  findByTestId(fallbackMount.tree, 'bot-selector-chip-atlas').props.onClick();
  assert.deepEqual(fallbackPicked, ['atlas']);
  fallbackMount.unmount();
});

test('ModalShell mobileSheet non-stacked footer spans full width and SegmentedControl mobile halo is >=44px', () => {
  const modalHtml = renderToStaticMarkup(
    React.createElement(ModalShell, {
      open: true,
      onOpenChange: () => {},
      title: 'Sheet',
      mobileSheet: true,
      portal: false,
      footer: React.createElement('button', { type: 'button', className: 'flex-1' }, 'Save'),
    }, React.createElement('div', null, 'Body')),
  );
  assert.match(modalHtml, /flex flex-wrap items-center justify-end gap-3 w-full/);

  const segHtml = renderToStaticMarkup(
    React.createElement(SegmentedControl, {
      value: 'a',
      density: 'mobile',
      ariaLabel: 'Mode',
      options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }],
      onChange: () => {},
    }),
  );
  assert.match(segHtml, /after:-inset-y-2/);
  assert.doesNotMatch(segHtml, /after:-inset-y-1\b/);
});
