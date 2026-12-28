import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createHookDriver, findAll, findByTestId, flushMicrotasks } from './helpers/reactHookDriver.mjs';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../dist/components-react/primitives/Tabs.js';
import { Select } from '../dist/components-react/primitives/Select.js';
import { FilterTabs } from '../dist/components-react/patterns/FilterTabs.js';
import { CollectionFilterBar } from '../dist/components-react/patterns/CollectionFilterBar.js';
import {
  SelectionModeToggle,
  SelectionCheckBadge,
  BatchActionBar,
  MediaActionButtons,
} from '../dist/components-react/patterns/BatchActionBar.js';
import { ArtifactsPane } from '../dist/components-react/inspector/ArtifactsPane.js';
import { t } from '../dist/i18n/index.js';

function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object') return textOf(node.props?.children);
  return '';
}

test('TC-L2-TAB-01: primitives/Tabs 支持受控/非受控、disabled、2-5 列等分、发丝线与 label/cell 滑线测量', () => {
  // 1. SSR & 无 ResizeObserver 降级形态：零 border-b-2，零 h-0.5，内置 2px scale-y-50 指示条
  const ssrHtml = renderToStaticMarkup(
    React.createElement(
      Tabs,
      { defaultValue: 'diffs' },
      React.createElement(
        TabsList,
        { ariaLabel: 'Inspector tabs', variant: 'underline', align: 'equal', indicator: 'label', hairline: true, density: 'mobile', itemCount: 4 },
        React.createElement(TabsTrigger, { value: 'artifacts', testId: 'tab-a' }, 'Outputs'),
        React.createElement(TabsTrigger, { value: 'diffs', testId: 'tab-d' }, 'Diffs'),
        React.createElement(TabsTrigger, { value: 'files', testId: 'tab-f' }, 'Files'),
        React.createElement(TabsTrigger, { value: 'memory', testId: 'tab-m', disabled: true }, 'Memory'),
      ),
      React.createElement(TabsContent, { value: 'diffs' }, React.createElement('div', null, 'Diff body')),
    ),
  );
  assert.match(ssrHtml, /role="tablist"/);
  assert.match(ssrHtml, /grid-cols-4/);
  assert.match(ssrHtml, /border-b border-border-subtle/);
  assert.match(ssrHtml, /h-9/);
  assert.match(ssrHtml, /after:-inset-y-1/);
  assert.match(ssrHtml, /data-tabs-glider-fallback="true"/);
  assert.match(ssrHtml, /h-1[^"]*scale-y-50/);
  assert.equal(/border-b-2/.test(ssrHtml), false, '禁止使用 border-b-2（违背 gallery 门禁）');
  assert.equal(/\bh-0\.5\b/.test(ssrHtml), false, '禁止使用 h-0.5（违背 fractional-spacing）');

  // 无 hairline 时不得输出 border-b
  const noHairlineHtml = renderToStaticMarkup(
    React.createElement(
      Tabs,
      { value: 'a', onValueChange: () => {} },
      React.createElement(
        TabsList,
        { ariaLabel: 'Flat', variant: 'underline', align: 'start', itemCount: 2 },
        React.createElement(TabsTrigger, { value: 'a' }, 'Alpha'),
        React.createElement(TabsTrigger, { value: 'b' }, 'Beta'),
      ),
    ),
  );
  const tablistTag = /<div[^>]*role="tablist"[^>]*>/.exec(noHairlineHtml)?.[0] || '';
  assert.equal(/\bborder-b\b/.test(tablistTag), false, '默认 hairline=false 不得重复绘制底边线');

  // 2/3/5 列等分 & segmented mobile 兼容 min-h-11 & 空选项 / 未命中值保护
  for (const count of [2, 3, 5]) {
    const htmlN = renderToStaticMarkup(
      React.createElement(
        Tabs,
        { value: 'k0', onValueChange: () => {} },
        React.createElement(
          TabsList,
          { ariaLabel: 'N', variant: 'underline', align: 'equal', itemCount: count },
          ...Array.from({ length: count }, (_, idx) => React.createElement(TabsTrigger, { key: idx, value: `k${idx}` }, `T${idx}`)),
        ),
      ),
    );
    assert.ok(htmlN.includes(`grid-cols-${count}`), `itemCount=${count} 必须使用 grid-cols-${count}`);
  }
  const segMobileHtml = renderToStaticMarkup(
    React.createElement(
      Tabs,
      { value: 'a', onValueChange: () => {} },
      React.createElement(
        TabsList,
        { ariaLabel: 'Seg', variant: 'segmented', density: 'mobile', itemCount: 2 },
        React.createElement(TabsTrigger, { value: 'a' }, 'A'),
        React.createElement(TabsTrigger, { value: 'b' }, 'B'),
      ),
    ),
  );
  assert.match(segMobileHtml, /role="tab"[^>]*min-h-11/);

  const pillMobileHtml = renderToStaticMarkup(
    React.createElement(
      Tabs,
      { value: 'a', onValueChange: () => {} },
      React.createElement(
        TabsList,
        { ariaLabel: 'Pill', variant: 'pill', density: 'mobile', itemCount: 2 },
        React.createElement(TabsTrigger, { value: 'a' }, 'A'),
        React.createElement(TabsTrigger, { value: 'b' }, 'B'),
      ),
    ),
  );
  assert.match(pillMobileHtml, /data-variant="pill"/);
  assert.match(pillMobileHtml, /rounded-full/);
  assert.match(pillMobileHtml, /role="tab"[^>]*after:-inset-y-2/);

  const emptyAndUnmatchedHtml = renderToStaticMarkup(
    React.createElement(
      Tabs,
      { value: 'missing', onValueChange: () => {} },
      React.createElement(TabsList, { ariaLabel: 'Empty', variant: 'underline', align: 'equal', itemCount: 0 }),
    ),
  );
  assert.equal(emptyAndUnmatchedHtml.includes('data-tabs-glider="true"'), false);

  // 2. 受控 + 非受控交互与 disabled 拦截
  const controlledChanges = [];
  let ctrlVal = 'a';
  const ctrlView = createHookDriver().mount(() =>
    React.createElement(
      Tabs,
      { value: ctrlVal, onValueChange: (v) => { controlledChanges.push(v); ctrlVal = v; } },
      React.createElement(
        TabsList,
        { ariaLabel: 'Ctrl', variant: 'underline', align: 'equal', itemCount: 3 },
        React.createElement(TabsTrigger, { value: 'a', testId: 'c-a' }, 'A'),
        React.createElement(TabsTrigger, { value: 'b', testId: 'c-b' }, 'B'),
        React.createElement(TabsTrigger, { value: 'c', testId: 'c-c', disabled: true }, 'C'),
      ),
    ),
  );
  findByTestId(ctrlView.tree, 'c-b').props.onClick({ defaultPrevented: false });
  assert.deepEqual(controlledChanges, ['b']);
  ctrlView.rerender();
  assert.equal(findByTestId(ctrlView.tree, 'c-b').props['data-active'], 'true');
  findByTestId(ctrlView.tree, 'c-c').props.onClick({ defaultPrevented: false });
  assert.deepEqual(controlledChanges, ['b'], 'disabled 页签点击不得触发 onValueChange');
  ctrlView.unmount();

  const origRAF = globalThis.requestAnimationFrame;
  const origCAF = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  let unctrlView;
  try {
    unctrlView = createHookDriver().mount(() =>
      React.createElement(
        Tabs,
        { defaultValue: 'first' },
        React.createElement(
          TabsList,
          { ariaLabel: 'Unctrl', variant: 'underline', align: 'start', density: 'mobile', itemCount: 2 },
          React.createElement(TabsTrigger, { value: 'first', testId: 'u-1' }, 'First'),
          React.createElement(TabsTrigger, { value: 'second', testId: 'u-2' }, 'Second'),
        ),
        React.createElement(TabsContent, { value: 'first', 'data-testid': 'u-panel-1' }, 'Panel 1'),
        React.createElement(TabsContent, { value: 'second', 'data-testid': 'u-panel-2' }, 'Panel 2'),
      ),
    );
    assert.equal(findByTestId(unctrlView.tree, 'u-1').props['data-active'], 'true');
    assert.equal(findByTestId(unctrlView.tree, 'u-1').props['aria-selected'], true);
    assert.ok(findByTestId(unctrlView.tree, 'u-1').props.className.includes('min-h-11'), '移动端 align=start 滚动条下必须直接使用 min-h-11 防纵向上下溢出裁剪');
    assert.equal(findByTestId(unctrlView.tree, 'u-1').props.className.includes('after:-inset-y-1'), false);
    findByTestId(unctrlView.tree, 'u-2').props.onClick({ defaultPrevented: false });
    unctrlView.rerender();
    assert.equal(findByTestId(unctrlView.tree, 'u-2').props['data-active'], 'true');
    assert.equal(findByTestId(unctrlView.tree, 'u-2').props['aria-selected'], true);
    assert.equal(findByTestId(unctrlView.tree, 'u-2').props['data-state'], 'active');
    assert.equal(findByTestId(unctrlView.tree, 'u-1').props['aria-selected'], false);
    assert.equal(findByTestId(unctrlView.tree, 'u-panel-2').props['data-state'], 'active');
  } finally {
    unctrlView?.unmount();
    globalThis.requestAnimationFrame = origRAF;
    globalThis.cancelAnimationFrame = origCAF;
  }

  // 3. ResizeObserver + getBoundingClientRect() 验证 indicator="label" 精准贴字宽 vs "cell" 铺满格宽
  const origRO = globalThis.ResizeObserver;
  let roCb = null;
  let containerWidth = 358;
  class MockResizeObserver {
    constructor(cb) { roCb = cb; }
    observe() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = MockResizeObserver;
  try {
    let activeTab = 'a';
    const labelRectByTab = {
      a: { left: 42.5, width: 36 },
      b: { left: 132.5, width: 52 },
    };
    const cellRectByTab = {
      a: { left: 16, width: 89.5 },
      b: { left: 105.5, width: 89.5 },
    };
    const mockLabel = (id) => ({
      getBoundingClientRect: () => ({ ...labelRectByTab[id], top: 0, height: 18 }),
    });
    const mockBtn = (id) => ({
      addEventListener: () => {},
      removeEventListener: () => {},
      getBoundingClientRect: () => ({ ...cellRectByTab[id], top: 0, height: 36 }),
      querySelector: (sel) => (sel.includes('data-tab-label') ? mockLabel(id) : null),
    });
    const listOverride = {
      scrollLeft: 0,
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
      getBoundingClientRect: () => ({ left: 16, width: containerWidth, top: 0, height: 36 }),
      querySelector: (sel) => {
        if (sel.includes('data-state="active"') || sel.includes('aria-selected="true"')) {
          return mockBtn(activeTab);
        }
        return null;
      },
    };

    let mode = 'label';
    const domView = createHookDriver(listOverride).mount(() =>
      React.createElement(
        Tabs,
        { value: activeTab, onValueChange: (v) => { activeTab = v; } },
        React.createElement(
          TabsList,
          { ariaLabel: 'Measure', variant: 'underline', align: 'equal', indicator: mode, itemCount: 2 },
          React.createElement(TabsTrigger, { value: 'a' }, 'Alpha'),
          React.createElement(TabsTrigger, { value: 'b' }, 'BetaLong'),
        ),
      ),
    );
    const gliderEl = findAll(domView.tree, (n) => n?.props?.['data-tabs-glider'] === 'true')[0];
    assert.ok(gliderEl, 'ResizeObserver 就绪后必须渲染真实 [data-tabs-glider="true"]');
    const outerGliderSpan = findAll(
      domView.tree,
      (n) => typeof n?.props?.style?.transform === 'string' && n.props.style.transform.includes('translateX'),
    )[0];
    assert.equal(outerGliderSpan.props.style.width, '36px', 'indicator="label" 宽度必须贴合 [data-tab-label] 宽度而非 89.5px 整格宽');
    assert.equal(outerGliderSpan.props.style.transform, 'translateX(26.5px)');

    // 切换 tab -> 滑线位置/宽度同步更新
    activeTab = 'b';
    domView.rerender();
    const outerAfterSwitch = findAll(
      domView.tree,
      (n) => typeof n?.props?.style?.transform === 'string' && n.props.style.transform.includes('translateX'),
    )[0];
    assert.equal(outerAfterSwitch.props.style.width, '52px');
    assert.equal(outerAfterSwitch.props.style.transform, 'translateX(116.5px)');

    // ResizeObserver 回调触发重算
    containerWidth = 410;
    labelRectByTab.b = { left: 150, width: 60 };
    roCb?.();
    domView.rerender();
    const outerAfterResize = findAll(
      domView.tree,
      (n) => typeof n?.props?.style?.transform === 'string' && n.props.style.transform.includes('translateX'),
    )[0];
    assert.equal(outerAfterResize.props.style.width, '60px');

    // indicator="cell" 铺满格宽
    mode = 'cell';
    domView.rerender();
    const cellGliderSpan = findAll(
      domView.tree,
      (n) => typeof n?.props?.style?.transform === 'string' && n.props.style.transform.includes('translateX'),
    )[0];
    assert.equal(cellGliderSpan.props.style.width, '89.5px');
    assert.equal(cellGliderSpan.props.style.transform, 'translateX(89.5px)');
    domView.unmount();
  } finally {
    globalThis.ResizeObserver = origRO;
  }
});

test('TC-L2-TAB-02: FilterTabs 基于 primitives/Tabs 保留全部兼容 props 与 disabled', () => {
  const changes = [];
  const view = createHookDriver().mount(() =>
    React.createElement(FilterTabs, {
      value: 'codex',
      ariaLabel: 'Providers',
      variant: 'underline',
      align: 'equal',
      indicator: 'label',
      hairline: true,
      density: 'mobile',
      onChange: (v) => changes.push(v),
      options: [
        { id: 'all', label: 'All', count: 5, testId: 'ft-all', dataFilter: 'all' },
        { id: 'codex', label: 'Codex', count: 2, testId: 'ft-codex', dataFilter: 'codex' },
        { id: 'locked', label: 'Locked', testId: 'ft-locked', disabled: true },
      ],
      trailing: React.createElement('span', { 'data-testid': 'ft-trailing' }, 'T'),
    }),
  );

  const tablist = findAll(view.tree, (n) => n?.props?.role === 'tablist')[0];
  assert.ok(tablist.props.className.includes('border-b'));
  const allBtn = findByTestId(view.tree, 'ft-all');
  const codexBtn = findByTestId(view.tree, 'ft-codex');
  const lockedBtn = findByTestId(view.tree, 'ft-locked');
  assert.equal(codexBtn.props['data-active'], 'true');
  assert.equal(codexBtn.props['data-provider-filter'], 'codex');
  assert.equal(codexBtn.props['data-density'], 'mobile');
  assert.ok(findByTestId(view.tree, 'ft-trailing'));

  allBtn.props.onClick({ defaultPrevented: false });
  lockedBtn.props.onClick({ defaultPrevented: false });
  assert.deepEqual(changes, ['all']);
  view.unmount();
});

test('TC-L2-SEL-01 & TC-L2-FLT-01: Select 变体扩展与 CollectionFilterBar 筛选条状态机', () => {
  // 1. Select fit="full" vs "auto" / variant="tinted" / touchHalo / placeholder / disabled
  const fullHtml = renderToStaticMarkup(
    React.createElement(Select, {
      value: 'a',
      groups: [{ label: '', options: [{ value: 'a', label: 'Alpha' }] }],
      onChange: () => {},
      ariaLabel: 'Sel',
    }),
  );
  assert.match(fullHtml, /w-full/);

  const autoTintedHtml = renderToStaticMarkup(
    React.createElement(Select, {
      value: 'missing',
      placeholder: 'Pick one',
      groups: [{ label: '', options: [{ value: 'a', label: 'Alpha' }] }],
      onChange: () => {},
      ariaLabel: 'Sel2',
      variant: 'tinted',
      fit: 'auto',
      size: 'sm',
      density: 'mobile',
      touchHalo: true,
      disabled: true,
      'data-testid': 'sel-auto',
    }),
  );
  assert.match(autoTintedHtml, /w-auto shrink-0/);
  assert.match(autoTintedHtml, /bg-primary-subtle/);
  assert.match(autoTintedHtml, /after:-inset-y-2/);
  assert.match(autoTintedHtml, /data-variant="tinted"/);
  assert.ok(autoTintedHtml.includes('Pick one'));
  assert.match(autoTintedHtml, /\bdisabled\b/);

  // 2. CollectionFilterBar 状态流：默认 ghost 无重置 -> 非默认 tinted 带重置 & after:-inset-2 -> 一键复原
  const selectedLog = [];
  let filterVal = 'all';
  const barView = createHookDriver().mount(() =>
    React.createElement(CollectionFilterBar, {
      value: filterVal,
      defaultValue: 'all',
      ariaLabel: 'Filter category',
      resetAriaLabel: 'Reset filter',
      presentation: 'menu',
      density: 'mobile',
      triggerTestId: 'cfb-trigger',
      resetTestId: 'cfb-reset',
      formatCount: (n) => `(${n})`,
      options: [
        { id: 'all', label: 'All', count: 8 },
        { id: 'image', label: 'Images', count: 5 },
        { id: 'doc', label: 'Docs', count: 3 },
      ],
      onChange: (v) => {
        selectedLog.push(v);
        filterVal = v;
      },
      trailing: React.createElement('span', { 'data-testid': 'cfb-trailing' }, 'SelectBtn'),
    }),
  );
  const root = findAll(barView.tree, (n) => n?.props?.['data-pattern'] === 'collection-filter-bar')[0];
  assert.ok(root, '必须渲染 [data-pattern="collection-filter-bar"]');
  assert.equal(findAll(barView.tree, (n) => n?.props?.role === 'tablist').length, 0, '禁止渲染第二个 role="tablist"');
  const trigDefault = findByTestId(barView.tree, 'cfb-trigger');
  assert.equal(trigDefault.props['data-variant'], 'ghost');
  assert.ok(textOf(trigDefault).includes('(8)'));
  assert.equal(findByTestId(barView.tree, 'cfb-reset'), null);
  assert.ok(findByTestId(barView.tree, 'cfb-trailing'));

  filterVal = 'image';
  barView.rerender();
  const trigFiltered = findByTestId(barView.tree, 'cfb-trigger');
  assert.equal(trigFiltered.props['data-variant'], 'tinted');
  assert.ok(textOf(trigFiltered).includes('(5)'));
  const filterRow = findAll(barView.tree, (n) => typeof n?.props?.className === 'string' && n.props.className.includes('gap-3') && n.props.className.includes('flex-1'))[0];
  assert.ok(filterRow, '移动端 CollectionFilterBar 主区必须使用 gap-3 避免 touchHalo 重叠');
  const resetBtn = findByTestId(barView.tree, 'cfb-reset');
  assert.ok(resetBtn, '非默认过滤态必须渲染重置按钮');
  assert.equal(resetBtn.props['aria-label'], 'Reset filter');
  assert.ok(resetBtn.props.className.includes('size-8'), '移动端清除钮必须使用 icon-sm (size-8) + -inset-2 达到 46px 热区');
  assert.ok(resetBtn.props.className.includes('after:-inset-2'));
  resetBtn.props.onClick();
  assert.deepEqual(selectedLog, ['all']);
  barView.rerender();
  assert.equal(findByTestId(barView.tree, 'cfb-reset'), null);
  barView.unmount();
});

test('TC-L2-BAT-01: BatchActionBar 套件四组件完整边界与阻止冒泡校验', () => {
  // 1. SelectionModeToggle (iconOnly & text, disabled, aria-pressed, custom Tooltip & mobile size-8)
  let toggled = 0;
  const toggleView = createHookDriver().mount(() =>
    React.createElement(
      React.Fragment,
      null,
      React.createElement(SelectionModeToggle, {
        active: false,
        onToggle: () => { toggled += 1; },
        label: 'Select',
        activeLabel: 'Done',
        iconOnly: true,
        testId: 't-icon',
      }),
      React.createElement(SelectionModeToggle, {
        active: true,
        onToggle: () => { toggled += 1; },
        label: 'Select',
        activeLabel: 'Done',
        iconOnly: true,
        disabled: true,
        density: 'mobile',
        testId: 't-icon-mob',
      }),
      React.createElement(SelectionModeToggle, {
        active: true,
        onToggle: () => { toggled += 1; },
        label: 'Select',
        activeLabel: 'Done',
        disabled: true,
        density: 'mobile',
        testId: 't-text',
      }),
    ),
  );
  const tIcon = findByTestId(toggleView.tree, 't-icon');
  const tIconMob = findByTestId(toggleView.tree, 't-icon-mob');
  const tText = findByTestId(toggleView.tree, 't-text');
  assert.equal(tIcon.props['aria-label'], 'Select');
  assert.equal(tIcon.props['data-tooltip'], 'Select');
  assert.equal(tIcon.props.title, undefined);
  assert.equal(tIcon.props['aria-pressed'], false);
  assert.ok(tIconMob.props.className.includes('size-8') && tIconMob.props.className.includes('after:-inset-2'), '移动端 iconOnly 必须使用 size-8 + after:-inset-2 达到 46x46 热区');
  assert.equal(tIconMob.props['data-tooltip'], undefined);
  assert.equal(tText.props['aria-pressed'], true);
  assert.equal(tText.props.disabled, true);
  assert.ok(tText.props.className.includes('h-8'), '移动端带文案 toggle 必须使用 sm (h-8) 达到 46px 纵向热区');
  assert.ok(textOf(tText).includes('Done'));
  tIcon.props.onClick();
  assert.equal(toggled, 1);
  toggleView.unmount();

  // 2. SelectionCheckBadge (overlay vs inline, sm vs md)
  const badgeHtml = renderToStaticMarkup(
    React.createElement(
      React.Fragment,
      null,
      React.createElement(SelectionCheckBadge, { checked: true, placement: 'overlay', size: 'md' }),
      React.createElement(SelectionCheckBadge, { checked: false, placement: 'inline', size: 'sm' }),
    ),
  );
  assert.match(badgeHtml, /aria-hidden="true"/);
  assert.match(badgeHtml, /data-checked="true"[^>]*size-5/);
  assert.match(badgeHtml, /data-checked="false"[^>]*size-4/);

  // 3. BatchActionBar (0 选禁用下载/分享, totalCount=0 禁用全选, 仅下载无分享, extraActions)
  const dlClicks = [];
  const shClicks = [];
  const allClicks = [];
  const bar0View = createHookDriver().mount(() =>
    React.createElement(
      React.Fragment,
      null,
      React.createElement(BatchActionBar, {
        selectedCount: 0,
        totalCount: 0,
        allSelected: false,
        onToggleSelectAll: () => allClicks.push('all0'),
        selectAllLabel: 'Select All',
        clearSelectionLabel: 'Clear',
        selectedCountLabel: '0 selected',
        onDownload: () => dlClicks.push('dl0'),
        downloadLabel: 'Download',
        onShare: () => shClicks.push('sh0'),
        shareLabel: 'Share',
        extraActions: React.createElement('button', { type: 'button', 'data-testid': 'bar-extra' }, 'Extra'),
        placement: 'sticky-bottom',
        density: 'mobile',
        testId: 'bar-0',
        selectAllTestId: 'bar-0-all',
        downloadTestId: 'bar-0-dl',
        shareTestId: 'bar-0-sh',
      }),
      React.createElement(BatchActionBar, {
        selectedCount: 2,
        totalCount: 3,
        allSelected: false,
        onToggleSelectAll: () => allClicks.push('all2'),
        selectAllLabel: 'Select All',
        clearSelectionLabel: 'Clear',
        onDownload: () => dlClicks.push('dl2'),
        downloadLabel: 'Download (2)',
        placement: 'footer',
        density: 'desktop',
        testId: 'bar-2',
        selectAllTestId: 'bar-2-all',
        downloadTestId: 'bar-2-dl',
        shareTestId: 'bar-2-sh',
      }),
    ),
  );
  assert.equal(findByTestId(bar0View.tree, 'bar-0').props['data-pattern'], 'batch-action-bar');
  assert.ok(findByTestId(bar0View.tree, 'bar-0').props.className.includes('flex-wrap'));
  assert.ok(findByTestId(bar0View.tree, 'bar-2').props.className.includes('flex-wrap'));
  assert.equal(findByTestId(bar0View.tree, 'bar-0-all').props.disabled, true);
  assert.ok(findByTestId(bar0View.tree, 'bar-0-all').props.className.includes('whitespace-nowrap'));
  assert.equal(findByTestId(bar0View.tree, 'bar-0-dl').props.disabled, true);
  assert.ok(findByTestId(bar0View.tree, 'bar-0-dl').props.className.includes('whitespace-nowrap'));
  assert.equal(findByTestId(bar0View.tree, 'bar-0-sh').props.disabled, true);
  assert.ok(findByTestId(bar0View.tree, 'bar-0-sh').props.className.includes('whitespace-nowrap'));
  assert.ok(findByTestId(bar0View.tree, 'bar-0-dl').props.className.includes('h-8'));
  assert.ok(findByTestId(bar0View.tree, 'bar-extra'));

  assert.equal(findByTestId(bar0View.tree, 'bar-2-sh'), null, '未传 onShare 时不得渲染分享钮');
  assert.equal(findByTestId(bar0View.tree, 'bar-2-dl').props.disabled, false);
  findByTestId(bar0View.tree, 'bar-2-dl').props.onClick();
  assert.deepEqual(dlClicks, ['dl2']);
  bar0View.unmount();

  // 4. MediaActionButtons (无回调返回 null + stopPropagation 防穿透 + 桌面 data-tooltip 无原生 title + 移动 gap-4/size-8)
  const emptyMediaHtml = renderToStaticMarkup(React.createElement(MediaActionButtons, {}));
  assert.equal(emptyMediaHtml, '');

  let stopCount = 0;
  let dlMedia = 0;
  let shMedia = 0;
  const mediaView = createHookDriver().mount(() =>
    React.createElement(MediaActionButtons, {
      onDownload: () => { dlMedia += 1; },
      downloadLabel: 'DL',
      downloadTestId: 'mab-dl',
      onShare: () => { shMedia += 1; },
      shareLabel: 'SH',
      shareTestId: 'mab-sh',
      revealOnHover: true,
      variant: 'secondary',
      density: 'desktop',
    }),
  );
  const dlBtn = findByTestId(mediaView.tree, 'mab-dl');
  const shBtn = findByTestId(mediaView.tree, 'mab-sh');
  assert.equal(dlBtn.props['data-variant'], 'secondary');
  assert.equal(dlBtn.props['data-tooltip'], 'DL');
  assert.equal(dlBtn.props.title, undefined);
  assert.equal(shBtn.props['data-tooltip'], 'SH');
  assert.equal(shBtn.props.title, undefined);
  dlBtn.props.onClick({ stopPropagation() { stopCount += 1; } });
  shBtn.props.onClick({ stopPropagation() { stopCount += 1; } });
  assert.equal(stopCount, 2, 'MediaActionButtons 必须先阻止冒泡再执行回调');
  assert.equal(dlMedia, 1);
  assert.equal(shMedia, 1);
  mediaView.unmount();

  const mobMediaView = createHookDriver().mount(() =>
    React.createElement(MediaActionButtons, {
      onDownload: () => {},
      downloadLabel: 'DL',
      downloadTestId: 'mob-mab-dl',
      onShare: () => {},
      shareLabel: 'SH',
      shareTestId: 'mob-mab-sh',
      density: 'mobile',
    }),
  );
  const mobMediaWrap = findAll(mobMediaView.tree, (n) => n?.props?.['data-pattern'] === 'media-action-buttons')[0];
  assert.ok(mobMediaWrap.props.className.includes('gap-4'), '移动端 MediaActionButtons 间距必须 >= 16px (gap-4)');
  assert.ok(findByTestId(mobMediaView.tree, 'mob-mab-dl').props.className.includes('size-8'));
  assert.equal(findByTestId(mobMediaView.tree, 'mob-mab-dl').props['data-tooltip'], undefined);
  assert.equal(findByTestId(mobMediaView.tree, 'mob-mab-dl').props.title, undefined);
  mobMediaView.unmount();
});

test('TC-L2-DSK-ART-01: ArtifactsPane (React) 完整闭环测试', async () => {
  const closedHtml = renderToStaticMarkup(
    React.createElement(ArtifactsPane, {
      snapshot: {
        isOpen: false,
        isFullscreen: false,
        deliverables: [],
        categoryFilter: 'all',
        filterQuery: '',
        viewMode: 'grid',
        selectMode: false,
        selectedPaths: [],
        activeFilePath: '',
      },
      actions: {
        onClose: () => {},
        onChangeCategoryFilter: () => {},
        onChangeFilterQuery: () => {},
        onToggleViewMode: () => {},
        onToggleSelectMode: () => {},
        onToggleSelectAll: () => {},
        onToggleItemSelected: () => {},
        onOpenArtifact: () => {},
        onDownloadItem: () => {},
        onDownloadBatch: () => {},
      },
    }),
  );
  assert.equal(closedHtml, '');

  const deliverables = [
    { id: 'img1', name: 'chart.png', path: '/out/chart.png', kind: 'image', previewUrl: 'https://cdn.example/chart.png', messageId: 'm1', source: 'media_tag' },
    { id: 'doc1', name: 'report.md', path: '/out/report.md', kind: 'markdown', messageId: 'm1', source: 'media_tag' },
  ];
  const state = {
    isOpen: true,
    isFullscreen: false,
    deliverables,
    categoryFilter: 'all',
    filterQuery: '',
    viewMode: 'grid',
    selectMode: false,
    selectedPaths: [],
    activeFilePath: '/out/report.md',
  };
  const opened = [];
  const batchDownloads = [];
  const singleDownloads = [];
  const view = createHookDriver().mount(() =>
    React.createElement(ArtifactsPane, {
      snapshot: { ...state },
      actions: {
        onClose: () => {},
        onChangeCategoryFilter: (cat) => { state.categoryFilter = cat; },
        onChangeFilterQuery: (q) => { state.filterQuery = q; },
        onToggleViewMode: () => { state.viewMode = state.viewMode === 'grid' ? 'list' : 'grid'; },
        onToggleSelectMode: () => { state.selectMode = !state.selectMode; },
        onToggleSelectAll: () => {
          state.selectedPaths = state.selectedPaths.length === deliverables.length ? [] : deliverables.map((r) => r.path);
        },
        onToggleItemSelected: (p) => {
          state.selectedPaths = state.selectedPaths.includes(p)
            ? state.selectedPaths.filter((x) => x !== p)
            : [...state.selectedPaths, p];
        },
        onOpenArtifact: (p) => opened.push(p),
        onDownloadItem: (it) => singleDownloads.push(it.id),
        onDownloadBatch: (items) => batchDownloads.push(items.map((x) => x.id)),
        onToggleFullscreen: () => { state.isFullscreen = !state.isFullscreen; },
      },
    }),
  );
  await flushMicrotasks();
  view.rerender();

  // 无视频时隐藏 video tab
  const tabs = findAll(view.tree, (n) => n?.props?.role === 'tab');
  assert.equal(tabs.length, 3, '无视频成果物时桌面 FilterTabs 不得渲染 video 项');

  // grid 悬停单条下载调用 stopPropagation + 无分享按钮 + 自定义 data-tooltip
  const dlBtns = findAll(view.tree, (n) => n?.props?.['data-media-action'] === 'download');
  const shareBtns = findAll(view.tree, (n) => n?.props?.['data-media-action'] === 'share');
  assert.equal(shareBtns.length, 0);
  assert.equal(dlBtns[0].props['data-tooltip'], t('inspector.download'));
  assert.equal(dlBtns[0].props['data-tooltip-placement'], 'left');
  assert.equal(dlBtns[0].props.title, undefined);
  let stopped = false;
  dlBtns[0].props.onClick({ stopPropagation() { stopped = true; } });
  assert.equal(stopped, true);
  assert.deepEqual(singleDownloads, ['img1']);

  // Enter / Space 键盘激活
  let prevented = false;
  findByTestId(view.tree, 'desktop-artifact-item-doc1').props.onKeyDown({
    key: 'Enter',
    preventDefault() { prevented = true; },
  });
  assert.equal(prevented, true);
  assert.deepEqual(opened, ['/out/report.md']);

  // 切全屏 + 搜索零匹配空态 + 多选全选禁用 + 清空恢复
  findByTestId(view.tree, 'desktop-artifacts-fullscreen-btn').props.onClick();
  view.rerender();
  assert.equal(findByTestId(view.tree, 'desktop-artifacts-pane').props['data-layout-mode'], 'fullscreen');

  state.filterQuery = 'no-such-file';
  state.selectMode = true;
  view.rerender();
  assert.ok(findByTestId(view.tree, 'desktop-artifacts-list'));
  assert.ok(textOf(findByTestId(view.tree, 'desktop-artifacts-list')).includes(t('inspector.artifactsNoMatch')));
  assert.equal(findByTestId(view.tree, 'desktop-artifacts-select-all-btn').props.disabled, true, '过滤零命中时全选钮必须禁用');
  state.filterQuery = '';
  state.selectMode = false;

  // grid -> list + 多选全选与批量下载
  findByTestId(view.tree, 'desktop-artifacts-view-toggle').props.onClick();
  findByTestId(view.tree, 'desktop-artifacts-select-toggle').props.onClick();
  view.rerender();
  assert.equal(findByTestId(view.tree, 'desktop-artifacts-batch-download-btn').props.disabled, true);
  assert.equal(findAll(view.tree, (n) => n?.props?.['data-pattern'] === 'selection-check-badge').length, 2);

  findByTestId(view.tree, 'desktop-artifacts-select-all-btn').props.onClick();
  view.rerender();
  assert.equal(findByTestId(view.tree, 'desktop-artifacts-batch-download-btn').props.disabled, false);
  findByTestId(view.tree, 'desktop-artifacts-batch-download-btn').props.onClick();
  assert.deepEqual(batchDownloads, [['img1', 'doc1']]);

  // 空数据态无筛选与底栏
  state.deliverables = [];
  view.rerender();
  assert.equal(findByTestId(view.tree, 'desktop-artifacts-batch-bar'), null);
  assert.equal(findAll(view.tree, (n) => n?.props?.role === 'tablist').length, 0);
  view.unmount();
});
