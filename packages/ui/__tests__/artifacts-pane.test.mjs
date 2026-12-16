import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ArtifactsPane, setLocale } from '../dist/index.js';
import { createHookDriver, findByTestId, flushMicrotasks } from './helpers/reactHookDriver.mjs';

const SAMPLE_DELIVERABLES = [
  {
    id: 'img-1',
    kind: 'image',
    path: '/workspace/out/diagram.png',
    name: 'diagram.png',
    messageId: 'm1',
    source: 'turn_corroborated',
    previewUrl: 'data:image/png;base64,AA==',
    modifiedAt: 1734300000000,
    gatewayId: 'gw-1',
  },
  {
    id: 'img-2',
    kind: 'image',
    path: '/workspace/out/lazy.png',
    name: 'lazy.png',
    messageId: 'm1',
    source: 'tool_write',
    gatewayId: 'gw-1',
  },
  {
    id: 'doc-1',
    kind: 'html',
    path: '/workspace/out/report.html',
    name: 'report.html',
    messageId: 'm2',
    source: 'tool_write',
  },
  {
    id: 'vid-1',
    kind: 'video',
    path: '/workspace/out/demo.mp4',
    name: 'demo.mp4',
    messageId: 'm3',
    source: 'tool_write',
  },
];

function makeActions(overrides = {}) {
  return {
    onChangeFilterQuery: () => {},
    onChangeCategoryFilter: () => {},
    onToggleViewMode: () => {},
    onToggleSelectMode: () => {},
    onToggleSelectAll: () => {},
    onToggleItemSelected: () => {},
    onOpenArtifact: () => {},
    onDownloadItem: () => {},
    onDownloadBatch: () => {},
    onToggleFullscreen: () => {},
    onClose: () => {},
    ...overrides,
  };
}

test('ArtifactsPane renders closed, empty, list, grid, batch selection, and no-match states cleanly', () => {
  setLocale('zh-CN');

  const closedHtml = renderToStaticMarkup(
    React.createElement(ArtifactsPane, {
      snapshot: {
        isOpen: false,
        deliverables: SAMPLE_DELIVERABLES,
        filterQuery: '',
        categoryFilter: 'all',
        viewMode: 'list',
        selectMode: false,
        selectedPaths: [],
      },
      actions: makeActions(),
    }),
  );
  assert.equal(closedHtml, '');

  const emptyHtml = renderToStaticMarkup(
    React.createElement(ArtifactsPane, {
      snapshot: {
        isOpen: true,
        deliverables: [],
        filterQuery: '',
        categoryFilter: 'all',
        viewMode: 'list',
        selectMode: false,
        selectedPaths: [],
      },
      actions: makeActions(),
    }),
  );
  assert.match(emptyHtml, /data-testid="desktop-artifacts-pane"/);
  assert.match(emptyHtml, /data-pattern="empty-state"/);

  const listHtml = renderToStaticMarkup(
    React.createElement(ArtifactsPane, {
      snapshot: {
        isOpen: true,
        deliverables: SAMPLE_DELIVERABLES,
        activeFilePath: '/workspace/out/report.html',
        filterQuery: '',
        categoryFilter: 'all',
        viewMode: 'list',
        selectMode: false,
        selectedPaths: [],
      },
      actions: makeActions(),
    }),
  );
  assert.match(listHtml, /data-testid="desktop-artifacts-list"/);
  assert.match(listHtml, /diagram\.png/);
  assert.match(listHtml, /report\.html/);
  assert.match(listHtml, /demo\.mp4/);

  const gridBatchHtml = renderToStaticMarkup(
    React.createElement(ArtifactsPane, {
      snapshot: {
        isOpen: true,
        isFullscreen: true,
        deliverables: SAMPLE_DELIVERABLES,
        filterQuery: '',
        categoryFilter: 'all',
        viewMode: 'grid',
        selectMode: true,
        selectedPaths: ['/workspace/out/diagram.png'],
      },
      actions: makeActions(),
    }),
  );
  assert.match(gridBatchHtml, /data-testid="desktop-artifacts-grid"/);
  assert.match(gridBatchHtml, /data-testid="desktop-artifacts-batch-bar"/);

  const noMatchHtml = renderToStaticMarkup(
    React.createElement(ArtifactsPane, {
      snapshot: {
        isOpen: true,
        deliverables: SAMPLE_DELIVERABLES,
        filterQuery: 'definitely-missing-xyz',
        categoryFilter: 'all',
        viewMode: 'list',
        selectMode: false,
        selectedPaths: [],
      },
      actions: makeActions(),
    }),
  );
  assert.match(noMatchHtml, /data-pattern="empty-state"/);
});

test('ArtifactsPane interactions, thumbnail resolution, keyboard activation and batch actions', async () => {
  setLocale('zh-CN');
  const calls = [];

  let snapshot = {
    isOpen: true,
    deliverables: SAMPLE_DELIVERABLES,
    filterQuery: '',
    categoryFilter: 'all',
    viewMode: 'list',
    selectMode: false,
    selectedPaths: [],
  };

  const d = createHookDriver();
  const mount = d.mount(() =>
    React.createElement(ArtifactsPane, {
      snapshot,
      actions: makeActions({
        onChangeFilterQuery: (q) => calls.push(['query', q]),
        onChangeCategoryFilter: (c) => calls.push(['cat', c]),
        onToggleViewMode: () => calls.push(['view']),
        onToggleSelectMode: () => calls.push(['selectMode']),
        onToggleSelectAll: () => calls.push(['selectAll']),
        onToggleItemSelected: (p) => calls.push(['toggleItem', p]),
        onOpenArtifact: (p, k) => calls.push(['open', p, k]),
        onDownloadItem: (item) => calls.push(['dlOne', item.id]),
        onDownloadBatch: (items) => calls.push(['dlBatch', items.map((i) => i.id)]),
        onToggleFullscreen: () => calls.push(['fs']),
        onClose: () => calls.push(['close']),
        resolveMediaUrl: async (filePath) => {
          if (filePath.endsWith('lazy.png')) return 'data:image/png;base64,LAZY';
          return null;
        },
      }),
    }),
  );

  await flushMicrotasks();
  mount.rerender();

  // Header actions & search
  findByTestId(mount.tree, 'desktop-artifacts-select-toggle').props.onClick();
  findByTestId(mount.tree, 'desktop-artifacts-view-toggle').props.onClick();
  findByTestId(mount.tree, 'desktop-artifacts-fullscreen-btn').props.onClick();
  findByTestId(mount.tree, 'desktop-artifacts-close-btn').props.onClick();
  findByTestId(mount.tree, 'desktop-artifacts-search-input').props.onChange({ currentTarget: { value: 'rep' } });

  // Row open & keyboard enter + download icon click
  const rowEl = findByTestId(mount.tree, 'desktop-artifact-item-doc-1');
  rowEl.props.onClick();
  rowEl.props.onKeyDown({ key: 'Enter', preventDefault() {} });
  const imgRow = findByTestId(mount.tree, 'desktop-artifact-item-img-2');
  const dlBtn = imgRow.props.children.find((c) => c?.props?.onClick);
  if (dlBtn) {
    dlBtn.props.onClick({ stopPropagation() {} });
  }

  // Select mode + batch download in grid view
  snapshot = {
    ...snapshot,
    viewMode: 'grid',
    selectMode: true,
    selectedPaths: ['/workspace/out/diagram.png', '/workspace/out/report.html'],
  };
  mount.rerender();
  findByTestId(mount.tree, 'desktop-artifact-item-img-1').props.onClick();
  findByTestId(mount.tree, 'desktop-artifacts-select-all-btn').props.onClick();
  findByTestId(mount.tree, 'desktop-artifacts-batch-download-btn').props.onClick();

  assert.equal(calls.some(([k]) => k === 'selectMode'), true);
  assert.equal(calls.some(([k]) => k === 'view'), true);
  assert.equal(calls.some(([k]) => k === 'fs'), true);
  assert.equal(calls.some(([k]) => k === 'close'), true);
  assert.equal(calls.some(([k, v]) => k === 'query' && v === 'rep'), true);
  assert.equal(calls.filter(([k]) => k === 'open').length, 2);
  assert.equal(calls.some(([k, p]) => k === 'toggleItem' && p === '/workspace/out/diagram.png'), true);
  assert.equal(calls.some(([k]) => k === 'selectAll'), true);
  assert.equal(calls.some(([k, ids]) => k === 'dlBatch' && ids.length === 2), true);

  mount.unmount();
});
