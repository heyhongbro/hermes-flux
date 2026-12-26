import test from 'node:test';
import assert from 'node:assert/strict';
import { setLocale, t } from '@hermes-flux/ui';
import { syncInspectorRailChrome } from '../../dist/renderer/inspectorDomHelper.mjs';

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
        return [previewBtn, artifactsBtn, automationBtn];
      }
      return [];
    },
  };
  const state = {
    inspectorCollapsed: false,
    activeInspectorTab: 'preview',
    openFiles: [],
    artifacts: [],
  };

  try {
    setLocale('zh-CN');
    syncInspectorRailChrome(root, state, 'files', 0, 0);
    assert.equal(automationBtn.getAttribute('title'), t('automation.railTitle'));
    assert.match(automationBtn.getAttribute('title') || '', /定时任务/);

    setLocale('en-US');
    syncInspectorRailChrome(root, state, 'files', 0, 0);
    assert.equal(railEl.getAttribute('aria-label'), t('inspector.filesRailTitle'));
    assert.equal(previewBtn.getAttribute('title'), t('inspector.filesRailTitle'));
    assert.equal(artifactsBtn.getAttribute('title'), t('inspector.artifactsRailTitle'));
    assert.equal(automationBtn.getAttribute('title'), t('automation.railTitle'));
    assert.equal(rightHandle.getAttribute('title'), t('inspector.resizeHandleTitle'));
    assert.equal(treeHandle.getAttribute('title'), t('inspector.treeResizeHandleTitle'));
    assert.doesNotMatch(automationBtn.getAttribute('title') || '', /定时任务/);
  } finally {
    setLocale('zh-CN');
  }
});
