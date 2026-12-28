import test from 'node:test';
import assert from 'node:assert/strict';
import { setLocale, t } from '@hermes-flux/ui';
import { renderInspectionPodShellHtml, syncInspectorRailChrome } from '../../dist/renderer/inspectorDomHelper.mjs';

function makeEl(attrs = {}) {
  const map = new Map(Object.entries(attrs));
  const classes = new Set();
  return {
    attrs: map,
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
      contains: (c) => classes.has(c),
    },
    getAttribute: (k) => map.get(k) ?? null,
    setAttribute: (k, v) => map.set(k, String(v)),
    querySelector: () => null,
    querySelectorAll: () => [],
  };
}

test('syncInspectorRailChrome refreshes rail aria-label and all hover titles on locale switch', () => {
  const railEl = makeEl();
  const rightHandle = makeEl();
  const treeHandle = makeEl();
  const previewBtn = makeEl({ 'data-tab': 'preview' });
  const artifactsBtn = makeEl({ 'data-tab': 'artifacts' });
  const automationBtn = makeEl({ 'data-tab': 'automation' });
  const kanbanBtn = makeEl({ 'data-tab': 'kanban' });
  const inspectEl = makeEl();
  const root = {
    querySelector(sel) {
      if (sel === '#flux-inspector-pod') return inspectEl;
      if (sel === '#flux-inspector-rail') return railEl;
      if (sel === '.rail-resize-handle[data-rail-handle="right"]') return rightHandle;
      if (sel === '.inspector-tree-resize-handle') return treeHandle;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '#flux-inspector-rail .vertical-tab-item') {
        return [previewBtn, artifactsBtn, automationBtn, kanbanBtn];
      }
      return [];
    },
  };
  const state = {
    inspectorCollapsed: false,
    activeInspectorTab: 'preview',
    openFiles: [],
    artifacts: [],
    kanbanTasksState: {
      status: 'ready',
      data: [{ id: 't1', status: 'review' }, { id: 't2', status: 'blocked' }],
    },
  };

  try {
    setLocale('zh-CN');
    syncInspectorRailChrome(root, state, 'files', 0, 0);
    assert.equal(automationBtn.getAttribute('title'), t('automation.railTitle'));
    assert.match(automationBtn.getAttribute('title') || '', /定时任务/);
    assert.equal(kanbanBtn.getAttribute('title'), t('kanban.railTitle'));

    setLocale('en-US');
    state.activeInspectorTab = 'kanban';
    syncInspectorRailChrome(root, state, 'files', 0, 0);
    assert.equal(railEl.getAttribute('aria-label'), t('inspector.filesRailTitle'));
    assert.equal(previewBtn.getAttribute('title'), t('inspector.filesRailTitle'));
    assert.equal(artifactsBtn.getAttribute('title'), t('inspector.artifactsRailTitle'));
    assert.equal(automationBtn.getAttribute('title'), t('automation.railTitle'));
    assert.equal(kanbanBtn.getAttribute('title'), t('kanban.railTitle'));
    assert.equal(kanbanBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(rightHandle.getAttribute('title'), t('inspector.resizeHandleTitle'));
    assert.equal(treeHandle.getAttribute('title'), t('inspector.treeResizeHandleTitle'));
    assert.doesNotMatch(automationBtn.getAttribute('title') || '', /定时任务/);
  } finally {
    setLocale('zh-CN');
  }
});

test('renderInspectionPodShellHtml renders kanban rail tab and warning/danger/capped badges', () => {
  setLocale('zh-CN');
  const blockedHtml = renderInspectionPodShellHtml({
    collapsed: false,
    podMode: 'files',
    activeTab: 'kanban',
    kanbanAttentionCount: 120,
    kanbanHasBlocked: true,
    deliverables: [],
  });
  assert.match(blockedHtml, /data-tab="kanban"/);
  assert.match(blockedHtml, /is-danger/);
  assert.match(blockedHtml, /99\+/);

  const reviewHtml = renderInspectionPodShellHtml({
    collapsed: false,
    podMode: 'files',
    activeTab: 'preview',
    kanbanAttentionCount: 2,
    kanbanHasBlocked: false,
    deliverables: [],
  });
  assert.match(reviewHtml, /is-warning/);
  assert.match(reviewHtml, />2</);

  const emptyHtml = renderInspectionPodShellHtml({
    collapsed: true,
    podMode: 'closed',
    activeTab: 'kanban',
    kanbanAttentionCount: 0,
    kanbanHasBlocked: false,
    deliverables: [],
  });
  assert.doesNotMatch(emptyHtml, /desktop-kanban-badge/);
});
