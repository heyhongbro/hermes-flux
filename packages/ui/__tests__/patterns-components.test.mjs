import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BotSelector,
  Button,
  EmptyState,
  FilterTabs,
  GatewayScopeGuard,
  GatewaySwitcher,
  HorizontalSourceRail,
  Input,
  ModelOptionRow,
  ModelSelector,
  ModelVendorIcon,
  ProviderVendorIcon,
  RightInspectorShell,
  SegmentedControl,
  Select,
  SkillMarkdownView,
  Switch,
  handleModelSearchKeyDown,
  resolveGatewayStatusVisual,
  setLocale,
  t,
} from '../dist/index.js';
import { createHookDriver, findAll, findByTestId } from './helpers/reactHookDriver.mjs';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../dist/components-react/primitives/Dialog.js';
import { MenuSelectionIndicator } from '../dist/components-react/primitives/Menu.js';
import { ModelSearchBar } from '../dist/components-react/patterns/ModelSelector.js';
import { Gallery } from '../dist/components-react/gallery/Gallery.js';

const GATEWAYS = [
  { id: 'gw-1', name: 'Primary', url: 'https://gw1.local', enabled: true, status: 'connected' },
  { id: 'gw-2', name: 'Backup', url: 'https://gw2.local', enabled: true, status: 'offline', error: 'ECONNREFUSED' },
  { id: 'gw-3', name: 'Disabled', url: 'https://gw3.local', enabled: false, status: 'disabled' },
  { id: 'gw-4', name: 'AuthErr', url: 'https://gw4.local', enabled: true, status: 'auth_error' },
  { id: 'gw-5', name: 'Syncing', url: 'https://gw5.local', enabled: true, status: 'connecting' },
];

const PROFILES = [
  { id: 'default', displayName: 'Default Bot', count: 3, subtitle: 'Main workspace agent' },
  { id: 'ops', displayName: 'Ops Bot', count: 1, subtitle: 'Deploy watcher' },
];

const MODEL_GROUPS = [
  {
    id: 'anthropic',
    label: 'Anthropic',
    models: ['anthropic/claude-sonnet-4', 'anthropic/claude-opus-4'],
  },
  {
    id: 'openai',
    label: 'OpenAI',
    models: ['openai/gpt-5'],
  },
];

test('RightInspectorShell, FilterTabs, EmptyState, SegmentedControl & SkillMarkdownView cover desktop/mobile variants', () => {
  setLocale('zh-CN');
  let backClicks = 0;
  let tabVal = 'a';

  const dockedHtml = renderToStaticMarkup(
    React.createElement(RightInspectorShell, {
      mode: 'docked',
      bordered: true,
      height: 'full',
      headerMode: 'default',
      'data-testid': 'shell-docked',
      ariaLabel: 'Docked Inspector',
      title: 'Inspector',
      summary: '2 items',
      backAction: { ariaLabel: 'Back', testId: 'shell-back-btn', onClick: () => { backClicks += 1; } },
      actions: React.createElement('span', null, 'ACT'),
      utilityBar: React.createElement(FilterTabs, {
        value: tabVal,
        ariaLabel: 'Tabs',
        variant: 'underline',
        onChange: (next) => { tabVal = next; },
        options: [
          { id: 'a', label: 'Alpha', count: 2, testId: 'tab-a' },
          { id: 'b', label: 'Beta', testId: 'tab-b' },
        ],
        trailing: React.createElement('span', null, 'TRAIL'),
      }),
      footer: React.createElement('div', null, 'FOOTER'),
    }, React.createElement('div', null, 'BODY')),
  );

  assert.match(dockedHtml, /data-pattern="right-inspector-shell"/);
  assert.match(dockedHtml, /data-testid="shell-back-btn"/);
  assert.match(dockedHtml, /BORDER|border-border-subtle/i);
  assert.match(dockedHtml, /TRAIL/);
  assert.match(dockedHtml, /FOOTER/);

  const customAutoHtml = renderToStaticMarkup(
    React.createElement(RightInspectorShell, {
      mode: 'fullscreen',
      bordered: false,
      height: 'auto',
      headerMode: 'custom',
      leadingIcon: React.createElement('span', null, 'ICON'),
      customHeader: React.createElement('div', { 'data-testid': 'custom-hdr' }, 'Custom Header'),
    }, React.createElement(EmptyState, {
      size: 'compact',
      tone: 'error',
      icon: React.createElement('span', null, '!'),
      title: 'Empty Error',
      description: 'Details here',
      actions: React.createElement('button', { type: 'button' }, 'Retry'),
    })),
  );
  assert.match(customAutoHtml, /data-shell-height="auto"/);
  assert.match(customAutoHtml, /data-testid="custom-hdr"/);
  assert.match(customAutoHtml, /data-pattern="empty-state"/);

  const mobileSegHtml = renderToStaticMarkup(
    React.createElement(FilterTabs, {
      value: 'a',
      ariaLabel: 'Mobile Tabs',
      variant: 'segmented',
      density: 'mobile',
      onChange: () => {},
      options: [
        { id: 'a', label: 'Jobs', count: 4, dataFilter: 'all' },
        { id: 'b', label: 'Blueprints', dataFilter: 'bp' },
      ],
      trailing: React.createElement('span', null, 'R'),
    }),
  );
  assert.match(mobileSegHtml, /min-h-11/);
  assert.match(mobileSegHtml, /bg-popover/);
  assert.match(mobileSegHtml, /border-border-subtle/);
  assert.match(mobileSegHtml, /data-provider-filter="all"/);
  assert.match(mobileSegHtml, /data-density="mobile"/);

  const underlineFilterHtml = renderToStaticMarkup(
    React.createElement(FilterTabs, {
      value: 'alt',
      ariaLabel: 'Provider Tabs',
      variant: 'underline',
      density: 'mobile',
      onChange: () => {},
      options: [
        { id: 'all', label: 'All', count: 8, dataFilter: 'all' },
        { id: 'alt', label: 'Alt Node', count: 7, dataFilter: 'alt' },
      ],
    }),
  );
  assert.match(underlineFilterHtml, /role="tablist"/);
  assert.match(underlineFilterHtml, /data-provider-filter="alt"/);
  assert.match(underlineFilterHtml, /data-density="mobile"/);

  let segSelected = 'one';
  const segHtml = renderToStaticMarkup(
    React.createElement(SegmentedControl, {
      value: segSelected,
      ariaLabel: 'Segments',
      variant: 'tabs',
      onChange: (v) => { segSelected = v; },
      options: [
        { value: 'one', label: 'One' },
        { value: 'two', label: 'Two' },
      ],
    }),
  );
  assert.match(segHtml, /role="tablist"/);
  assert.match(segHtml, />One</);

  const mdHtml = renderToStaticMarkup(
    React.createElement(SkillMarkdownView, {
      markdown: '---\nname: Demo\n---\n# Title\n\n- bullet\n`code`',
      viewMode: 'rendered',
    }),
  );
  assert.match(mdHtml, /data-skill-markdown-rendered="true"/);
  assert.match(mdHtml, /Demo/);
  assert.match(mdHtml, /surface-raised/);

  const cardMdHtml = renderToStaticMarkup(
    React.createElement(SkillMarkdownView, {
      markdown: '---\nname: Demo\n---\n# Title',
      viewMode: 'rendered',
      surface: 'card',
    }),
  );
  assert.match(cardMdHtml, /data-atom="surface"/);
  assert.match(cardMdHtml, /bg-card/);
  assert.match(cardMdHtml, /border-border-subtle/);
  assert.doesNotMatch(cardMdHtml, /surface-raised/);

  const rawMdHtml = renderToStaticMarkup(
    React.createElement(SkillMarkdownView, {
      markdown: '# Raw',
      viewMode: 'raw',
    }),
  );
  assert.match(rawMdHtml, /data-skill-markdown-raw="true"/);

  const d = createHookDriver();
  const mount = d.mount(() =>
    React.createElement(RightInspectorShell, {
      title: 'Interactive',
      backAction: { ariaLabel: 'Back', testId: 'interactive-back', onClick: () => { backClicks += 1; } },
      utilityBar: React.createElement(FilterTabs, {
        value: tabVal,
        ariaLabel: 'Tabs',
        onChange: (next) => { tabVal = next; },
        options: [
          { id: 'a', label: 'A', testId: 'utab-a' },
          { id: 'b', label: 'B', testId: 'utab-b' },
        ],
      }),
    }, React.createElement('div', null, 'C')),
  );
  findByTestId(mount.tree, 'interactive-back').props.onClick();
  findByTestId(mount.tree, 'utab-b').props.onClick();
  assert.equal(backClicks, 1);
  assert.equal(tabVal, 'b');
  mount.unmount();
});

test('GatewaySwitcher, GatewayScopeGuard & BotSelector handle single, filter, multi and mobile sheet modes', async () => {
  setLocale('zh-CN');

  // Single gateway hides GatewaySwitcher & passes through GatewayScopeGuard
  assert.equal(renderToStaticMarkup(React.createElement(GatewaySwitcher, { gateways: [GATEWAYS[0]] })), '');
  const passHtml = renderToStaticMarkup(
    React.createElement(GatewayScopeGuard, {
      gateways: [GATEWAYS[0]],
      onOpenGatewaySettings: () => {},
    }, React.createElement('div', null, 'CHILD')),
  );
  assert.match(passHtml, /CHILD/);

  for (const gw of GATEWAYS) {
    const visual = resolveGatewayStatusVisual(gw.status);
    assert.ok(visual.dotClass && visual.labelKey);
  }

  const barHtml = renderToStaticMarkup(
    React.createElement(GatewaySwitcher, {
      gateways: GATEWAYS,
      selectedGatewayId: 'gw-2',
      variant: 'bar',
      onSelectGateway: () => {},
    }),
  );
  assert.match(barHtml, /data-testid="settings-gateway-scope-bar"/);
  assert.doesNotMatch(barHtml, /https:\/\/gw2\.local/);
  assert.doesNotMatch(barHtml, /\btitle="/);
  assert.equal(barHtml.includes('>gw2.local<'), false);

  const toolbarHtml = renderToStaticMarkup(
    React.createElement(GatewaySwitcher, {
      gateways: GATEWAYS,
      selectedGatewayId: 'gw-1',
      variant: 'toolbar',
      onSelectGateway: () => {},
    }),
  );
  assert.match(toolbarHtml, /data-testid="settings-gateway-select"/);
  assert.match(toolbarHtml, /bg-transparent/);
  assert.match(toolbarHtml, /lucide-server/);
  assert.match(toolbarHtml, /lucide-chevrons-up-down/);

  const pillHtml = renderToStaticMarkup(
    React.createElement(GatewaySwitcher, {
      gateways: GATEWAYS,
      selectedGatewayId: 'gw-1',
      variant: 'pill',
      density: 'mobile',
      onSelectGateway: () => {},
    }),
  );
  assert.match(pillHtml, /rounded-full/);
  assert.match(pillHtml, /bg-card/);
  assert.match(pillHtml, /shadow-card/);
  assert.match(pillHtml, /lucide-chevron-down/);
  assert.match(pillHtml, /text-section/);
  assert.equal(pillHtml.includes('lucide-server'), false);
  assert.equal(pillHtml.includes('lucide-chevrons-up-down'), false);

  const sheetDriver = createHookDriver({}, { shallowComponents: [Dialog, DialogContent, DialogTitle, DialogDescription] });
  const sheet = sheetDriver.mount(() => React.createElement(GatewaySwitcher, {
    gateways: GATEWAYS, selectedGatewayId: 'gw-1', variant: 'bar', density: 'mobile', onSelectGateway() {},
  }));
  const trigger = findByTestId(sheet.tree, 'settings-gateway-select');
  assert.match(trigger.props.className, /min-h-11/);
  trigger.props.onClick();
  sheet.rerender();
  const content = findAll(sheet.tree, node => node.type === DialogContent)[0];
  assert.equal(content.props.portal, false);
  assert.equal(content.props.surface, 'background');
  assert.equal(String(content.props.className).includes('min-h-60'), false);
  let restored = false;
  trigger.props.ref.current = { focus(options) { restored = options.preventScroll; } };
  content.props.onCloseAutoFocus({ preventDefault() {} });
  assert.equal(restored, true);
  const sheetCard = findAll(sheet.tree, node => node.props?.['data-sheet-card'] === 'true')[0];
  assert.ok(sheetCard, 'mobile sheet should render a single grouped card container');
  assert.match(sheetCard.props.className, /rounded-window/);
  assert.match(sheetCard.props.className, /bg-card/);
  assert.match(sheetCard.props.className, /shadow-card/);
  const dividers = findAll(sheet.tree, node => node.type === 'div' && node.props?.['aria-hidden'] === 'true' && String(node.props?.className).includes('h-px'));
  assert.equal(dividers.length, GATEWAYS.length - 2);
  for (const div of dividers) {
    assert.match(div.props.className, /ml-14 mr-3/);
  }
  const rows = findAll(sheet.tree, node => node.props?.['data-card-option'] === 'true');
  assert.equal(rows.length, GATEWAYS.length);
  assert.deepEqual(rows.map(row => row.props['aria-pressed']), [true, false, false, false, false]);
  assert.equal(rows[0].props['data-active'], 'true');
  assert.equal(rows[1].props['data-active'], 'false');
  const firstRowHtml = renderToStaticMarkup(rows[0]);
  const secondRowHtml = renderToStaticMarkup(rows[1]);
  assert.doesNotMatch(firstRowHtml, /gw1\.local/);
  assert.ok(firstRowHtml.includes(GATEWAYS[0].name));
  assert.ok(firstRowHtml.includes(t(resolveGatewayStatusVisual(GATEWAYS[0].status).labelKey)));
  assert.match(firstRowHtml, /border-primary-border/);
  assert.match(firstRowHtml, /bg-primary-subtle/);
  assert.match(firstRowHtml, /text-info/);
  assert.match(firstRowHtml, /data-gw-icon-tile="true"/);
  assert.match(firstRowHtml, /bg-card text-info/);
  assert.match(firstRowHtml, /lucide-server/);
  assert.match(firstRowHtml, /data-gw-status="true"/);
  assert.match(firstRowHtml, /font-normal text-muted-foreground/);
  assert.doesNotMatch(firstRowHtml, /lucide-check/);
  assert.match(secondRowHtml, /border-transparent/);
  assert.match(secondRowHtml, /border-border-subtle bg-card-hover text-muted-foreground/);
  assert.doesNotMatch(secondRowHtml, /lucide-check/);
  assert.match(renderToStaticMarkup(React.createElement(MenuSelectionIndicator)), /size-3 text-primary/);
  sheet.unmount();

  // Disabled & offline & auth_error & connecting guards
  const guardCalls = [];
  for (const selectedId of ['gw-3', 'gw-2', 'gw-4', 'gw-5']) {
    const d = createHookDriver();
    const mount = d.mount(() =>
      React.createElement(GatewayScopeGuard, {
        gateways: GATEWAYS,
        selectedGatewayId: selectedId,
        density: selectedId === 'gw-3' ? 'mobile' : 'desktop',
        fillHeight: selectedId === 'gw-2',
        onConnectGateway: (id) => { guardCalls.push(['connect', id]); },
        onToggleGatewayEnabled: (id, en) => { guardCalls.push(['enable', id, en]); },
        onOpenGatewaySettings: (id) => { guardCalls.push(['settings', id]); },
      }, React.createElement('div', null, 'HIDDEN')),
    );
    const btns = findAll(mount.tree, (n) => n.type === 'button');
    for (const b of btns) b.props.onClick?.();
    mount.unmount();
  }
  assert.equal(guardCalls.some(([k, id]) => k === 'enable' && id === 'gw-3'), true);
  assert.equal(guardCalls.some(([k, id]) => k === 'connect' && id === 'gw-2'), true);
  assert.equal(guardCalls.some(([k, id]) => k === 'settings' && id === 'gw-4'), true);

  // BotSelector: filter chips, multi list, single select
  const botChanges = [];
  const multiChanges = [];
  const d = createHookDriver();
  const chipMount = d.mount(() =>
    React.createElement(BotSelector, {
      mode: 'filter',
      variant: 'chips',
      density: 'mobile',
      profiles: PROFILES,
      value: 'default',
      showCounts: true,
      allCount: 4,
      onChange: (v) => botChanges.push(v),
    }),
  );
  const stripNode = findByTestId(chipMount.tree, 'bot-selector-strip');
  const wheelTarget = { scrollWidth: 400, clientWidth: 200, scrollLeft: 0 };
  stripNode.props.onWheel({ deltaY: 32, deltaX: 0, currentTarget: wheelTarget });
  assert.equal(wheelTarget.scrollLeft, 32);
  findByTestId(chipMount.tree, 'bot-selector-chip-all').props.onClick();
  findByTestId(chipMount.tree, 'bot-selector-chip-ops').props.onClick();
  assert.deepEqual(botChanges, ['all', 'ops']);
  chipMount.unmount();

  const listDriver = createHookDriver();
  const listMount = listDriver.mount(() =>
    React.createElement(BotSelector, {
      mode: 'multi',
      variant: 'list',
      profiles: PROFILES,
      value: '',
      selectedValues: ['default'],
      onChange: () => {},
      onMultiChange: (vals) => multiChanges.push(vals),
    }),
  );
  findByTestId(listMount.tree, 'bot-selector-chip-default').props.onClick();
  findByTestId(listMount.tree, 'bot-selector-chip-ops').props.onClick();
  assert.deepEqual(multiChanges, [[], ['default', 'ops']]);
  listMount.unmount();

  const filterListChanges = [];
  const filterListDriver = createHookDriver();
  const filterListMount = filterListDriver.mount(() =>
    React.createElement(BotSelector, {
      mode: 'filter',
      variant: 'list',
      density: 'mobile',
      includeAll: true,
      showCounts: true,
      allCount: 7,
      profiles: PROFILES,
      value: 'ops',
      onChange: (v) => filterListChanges.push(v),
    }),
  );
  findByTestId(filterListMount.tree, 'bot-selector-chip-all').props.onClick();
  assert.deepEqual(filterListChanges, ['all']);
  filterListMount.unmount();

  const selectBotHtml = renderToStaticMarkup(
    React.createElement(BotSelector, {
      mode: 'single',
      variant: 'select',
      triggerVariant: 'subtle',
      align: 'end',
      includeAll: true,
      showCounts: true,
      allCount: 5,
      profiles: PROFILES,
      value: 'ops',
      selectTestId: 'bot-select-box',
      onChange: () => {},
    }),
  );
  assert.match(selectBotHtml, /data-testid="bot-select-box"/);
  assert.match(selectBotHtml, /border-border-subtle/);

  // BotSelector: cards listStyle + custom trailing + dataAttributes + onSelectOption + per-option selected
  const pickedOptions = [];
  const cardsDriver = createHookDriver();
  const cardsMount = cardsDriver.mount(() =>
    React.createElement(BotSelector, {
      mode: 'multi',
      variant: 'list',
      listStyle: 'cards',
      listRole: 'group',
      includeAll: false,
      value: '',
      profiles: [
        {
          key: 'gw1:default',
          id: 'default',
          displayName: 'Alpha',
          subtitle: 'Core agent',
          selected: true,
          dataAttributes: { 'data-custom-bot': 'alpha' },
          trailing: React.createElement('span', { 'data-testid': 'card-trailing' }, 'NodeA'),
        },
        {
          key: 'gw2:default',
          id: 'default',
          displayName: 'Alpha Remote',
          disabled: true,
          selected: false,
        },
      ],
      onChange: () => {},
      onSelectOption: (opt) => pickedOptions.push(opt.key),
    }),
  );
  const firstCard = findAll(cardsMount.tree, (n) => n.props?.['data-custom-bot'] === 'alpha')[0];
  assert.ok(firstCard, 'cards 模式必须透传 dataAttributes');
  assert.equal(firstCard.props['aria-checked'], true);
  assert.ok(findByTestId(cardsMount.tree, 'card-trailing'));
  firstCard.props.onClick();
  assert.deepEqual(pickedOptions, ['gw1:default']);
  cardsMount.unmount();
});

test('BotSelector keeps mobile cards visible before a tap and distinguishes selection without hover', () => {
  for (const mode of ['single', 'multi']) {
    const selected = [];
    const view = createHookDriver().mount(() => React.createElement(BotSelector, {
      mode, variant: 'list', listStyle: 'filled', density: 'mobile', value: 'atlas',
      selectedValues: ['atlas'], chipTestIdPrefix: 'member',
      profiles: [
        { id: 'atlas', displayName: 'Atlas', subtitle: 'Design', nameBadge: React.createElement('span', null, 'fn') },
        { id: 'echo', displayName: 'Echo' },
        { id: 'sage', displayName: 'Sage', disabled: true },
      ],
      onChange: id => selected.push(id),
      onMultiChange: ids => selected.push(ids),
    }));
    const active = findByTestId(view.tree, 'member-atlas');
    const idle = findByTestId(view.tree, 'member-echo');
    const labels = findAll(active, n => ['fn', 'Atlas', 'Design'].includes(n.props?.children))
      .map(n => n.props.children);
    assert.deepEqual(labels, ['Atlas', 'fn', 'Design'], '网关标签紧跟名称，简介在下一行');
    assert.match(active.props.className, /\bbg-primary-subtle\b/);
    assert.match(active.props.className, /\bborder-primary-border\b/);
    assert.match(idle.props.className, /(?:^| )bg-card(?: |$)/);
    assert.doesNotMatch(idle.props.className, /bg-transparent/);
    assert.equal(findByTestId(view.tree, 'member-sage').props.disabled, true);
    assert.equal(active.props['aria-checked'], mode === 'multi' ? true : undefined);
    idle.props.onClick();
    assert.deepEqual(selected, mode === 'multi' ? [['atlas', 'echo']] : ['echo']);
    view.unmount();
  }
  for (const listStyle of ['cards', 'divided', 'filled']) {
    const view = createHookDriver().mount(() => React.createElement(BotSelector, {
      mode: 'filter', variant: 'list', listStyle, value: '', profiles: PROFILES, onChange: () => {},
    }));
    const all = findByTestId(view.tree, 'bot-selector-chip-all');
    assert.equal(all.props['data-active'], 'true');
    assert.match(all.props.className, listStyle === 'filled' ? /bg-primary-subtle/ : /bg-card-active/);
    const idle = findByTestId(view.tree, 'bot-selector-chip-ops');
    assert.match(idle.props.className, listStyle === 'filled' ? /(?:^| )bg-card(?: |$)/ : /bg-transparent/);
    view.unmount();
  }
});

test('ModelSelector, Switch, Select, Input & Button primitives exercise desktop/mobile density and keyboard nav', () => {
  setLocale('zh-CN');

  const picked = [];
  const d = createHookDriver({}, { shallowComponents: [Dialog, DialogContent, DialogTitle, DialogDescription] });
  const sheetMount = d.mount(() =>
    React.createElement(ModelSelector, {
      'data-testid': 'model-sheet-trigger',
      presentation: 'sheet',
      density: 'mobile',
      ariaLabel: 'Choose Model',
      value: 'anthropic/claude-sonnet-4',
      groups: MODEL_GROUPS,
      onChange: (id, providerId) => picked.push([id, providerId]),
    }),
  );
  findByTestId(sheetMount.tree, 'model-sheet-trigger').props.onClick();
  sheetMount.rerender();
  const searchBar = findAll(sheetMount.tree, (n) => n.type === ModelSearchBar)[0];
  assert.ok(searchBar);
  assert.equal(searchBar.props.density, 'mobile');
  searchBar.props.onChange('opus');
  const searchHtml = renderToStaticMarkup(
    React.createElement(ModelSearchBar, {
      value: 'opus',
      onChange: () => {},
      placeholder: 'Search models',
      ariaLabel: 'Search models',
      density: 'mobile',
      disabled: true,
    }),
  );
  assert.match(searchHtml, /data-atom="input"/);
  assert.match(searchHtml, /type="text"/);
  assert.match(searchHtml, /min-h-11/);
  assert.match(searchHtml, /rounded-card border border-border bg-input/);
  assert.doesNotMatch(searchHtml, /surface-inset/);
  assert.doesNotMatch(searchHtml, /\bh-8\b/);
  assert.match(searchHtml, /<button[^>]*data-density="mobile"[^>]*disabled=""/);

  const desktopSearchHtml = renderToStaticMarkup(
    React.createElement(ModelSearchBar, {
      value: 'opus',
      onChange: () => {},
      placeholder: 'Search models',
      ariaLabel: 'Search models',
      density: 'desktop',
    }),
  );
  assert.match(desktopSearchHtml, /bg-input focus-within:border-ring/);
  assert.match(desktopSearchHtml, /\bh-8\b/);
  sheetMount.rerender();
  const opt = findAll(sheetMount.tree, (n) => n.type === 'button' && n.props?.onClick && n.props['data-testid'] !== 'model-sheet-trigger')
    .find((n) => JSON.stringify(n).includes('claude-opus-4') || JSON.stringify(n).includes('Opus'));
  assert.ok(opt);
  opt.props.onClick();
  assert.equal(picked.length, 1);
  assert.equal(picked[0][0], 'anthropic/claude-opus-4');
  assert.equal(picked[0][1], 'anthropic');
  sheetMount.unmount();

  const menuClosedHtml = renderToStaticMarkup(
    React.createElement(ModelSelector, {
      'data-testid': 'model-selector-trigger',
      presentation: 'menu',
      ariaLabel: 'Choose Model Menu',
      value: 'openai/gpt-5',
      groups: MODEL_GROUPS,
      onChange: () => {},
    }),
  );
  assert.match(menuClosedHtml, /data-testid="model-selector-trigger"/);
  assert.match(menuClosedHtml, /data-model-trigger="true"/);
  assert.match(menuClosedHtml, /lucide-chevrons-up-down/);

  let pickedRail = '';
  const railHtml = renderToStaticMarkup(
    React.createElement(HorizontalSourceRail, {
      'dataTestId': 'test-source-rail',
      ariaLabel: 'Provider Rail',
      activeId: 'openai',
      items: [
        { id: 'all', label: 'All', count: 5 },
        { id: 'openai', label: 'OpenAI', count: 3, providerSlug: 'openai', providerName: 'OpenAI' },
        { id: 'anthropic', label: 'Anthropic', count: 2, providerSlug: 'anthropic', providerName: 'Anthropic' },
      ],
      onSelect: (id) => { pickedRail = id; },
    }),
  );
  assert.match(railHtml, /data-testid="test-source-rail"/);
  assert.match(railHtml, /model-source-rail__fade--right/);
  const railDriver = createHookDriver();
  const railMount = railDriver.mount(() =>
    React.createElement(HorizontalSourceRail, {
      items: [
        { id: 'all', label: 'All', count: 5 },
        { id: 'anthropic', label: 'Anthropic', count: 2 },
      ],
      activeId: 'all',
      onSelect: (id) => { pickedRail = id; },
    }),
  );
  findAll(railMount.tree, (n) => n.type === 'button')[1].props.onClick();
  assert.equal(pickedRail, 'anthropic');
  railMount.unmount();

  const iconHtml = renderToStaticMarkup(
    React.createElement(React.Fragment, null,
      React.createElement(ModelVendorIcon, { modelId: 'anthropic/claude-sonnet-4', providerName: 'Anthropic' }),
      React.createElement(ProviderVendorIcon, { providerId: 'openai', providerName: 'OpenAI' }),
      React.createElement(ModelOptionRow, { modelId: 'openai/gpt-5', providerName: 'OpenAI', selected: true }),
    ),
  );
  assert.match(iconHtml, /GPT-5/i);

  let focusedIndex = -1;
  let menuClosed = false;
  const fakeItems = [{ focus: () => { focusedIndex = 0; } }, { focus: () => { focusedIndex = 1; } }];
  const fakeEvent = (key, shiftKey = false) => ({
    key,
    shiftKey,
    preventDefault() {},
    stopPropagation() {},
    currentTarget: {
      closest: () => ({ querySelectorAll: () => fakeItems }),
    },
  });
  handleModelSearchKeyDown(fakeEvent('ArrowDown'), { closeMenu: () => { menuClosed = true; } });
  assert.equal(focusedIndex, 0);
  handleModelSearchKeyDown(fakeEvent('ArrowUp'), { closeMenu: () => { menuClosed = true; } });
  assert.equal(focusedIndex, 1);
  handleModelSearchKeyDown(fakeEvent('Tab', true), { closeMenu: () => { menuClosed = true; } });
  assert.equal(menuClosed, true);

  // Mobile density primitives
  const switchMobile = renderToStaticMarkup(React.createElement(Switch, { density: 'mobile', checked: true, 'aria-label': 'S' }));
  assert.match(switchMobile, /data-density="mobile"/);
  assert.match(switchMobile, /after:-inset-4/);

  const btnMobile = renderToStaticMarkup(React.createElement(Button, { density: 'mobile', variant: 'ghost' }, 'Tap'));
  assert.match(btnMobile, /min-h-8/);
  assert.match(btnMobile, /after:-inset-y-2/);

  const inputGhost = renderToStaticMarkup(React.createElement(Input, { variant: 'ghost', density: 'mobile', 'aria-label': 'I' }));
  assert.match(inputGhost, /min-h-11/);

  const selectDriver = createHookDriver({}, { shallowComponents: [Dialog, DialogContent, DialogTitle, DialogDescription] });
  let selectedOpt = 'a';
  const selectMount = selectDriver.mount(() =>
    React.createElement(Select, {
      'data-testid': 'mob-select',
      density: 'mobile',
      variant: 'ghost',
      ariaLabel: 'Choose',
      value: selectedOpt,
      groups: [{ label: 'G', options: [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }] }],
      onChange: (v) => { selectedOpt = v; },
    }),
  );
  findByTestId(selectMount.tree, 'mob-select').props.onClick();
  selectMount.rerender();
  const betaBtn = findAll(selectMount.tree, (n) => n.type === 'button' && n.props?.onClick && n.props['data-testid'] !== 'mob-select')[1];
  betaBtn.props.onClick();
  assert.equal(selectedOpt, 'b');
  selectMount.unmount();
});

test('Gallery renders canonical primitives and patterns showcase cleanly', () => {
  setLocale('zh-CN');
  const html = renderToStaticMarkup(React.createElement(Gallery));
  assert.match(html, /data-pattern="right-inspector-shell"/);
  assert.match(html, /data-pattern="empty-state"/);
  assert.match(html, /hk-prod/);

  const driver = createHookDriver(
    {},
    { shallowComponents: [GatewaySwitcher, FilterTabs, Select, Switch, BotSelector, ModelSelector] },
  );
  const mount = driver.mount(() => React.createElement(Gallery));
  for (const sw of findAll(mount.tree, (n) => n.type === Switch)) {
    sw.props.onCheckedChange?.(false);
  }
  findAll(mount.tree, (n) => n.type === GatewaySwitcher).forEach((el) => el.props.onSelectGateway?.('gw-dev'));
  findAll(mount.tree, (n) => n.type === FilterTabs).forEach((el) => el.props.onChange?.('blueprints'));
  findAll(mount.tree, (n) => n.type === Select).forEach((el) => el.props.onChange?.('active'));
  findAll(mount.tree, (n) => n.type === BotSelector).forEach((el) => el.props.onChange?.('ops'));
  findAll(mount.tree, (n) => n.type === ModelSelector).forEach((el) => el.props.onChange?.('claude-opus-4'));
  mount.unmount();
});

test('skill document presents unboxed markdown, aligned metadata and individual tags', () => {
  const html = renderToStaticMarkup(React.createElement(SkillMarkdownView, {
    markdown: '---\nname: inspector\ntags: ["code", "analysis"]\n---\n# Inspector',
    viewMode: 'rendered', surface: 'document',
  }));
  assert.match(html, /w-28[^>]*>name</);
  assert.match(html, />code<\/span>.*>analysis<\/span>/);
  assert.match(html, /skill-document/);
});
