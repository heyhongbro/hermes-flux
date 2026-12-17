/**
 * ConstellationNodeDetailDialog 保存后清理旧 skillInspect 缓存回归测试
 * (packages/ui/__tests__/constellation-detail-save-cache.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { ConstellationNodeDetailDialog } from '../dist/components-react/learning/index.js';
import { createHookDriver, findAll, flushMicrotasks } from './helpers/reactHookDriver.mjs';

test('ConstellationNodeDetailDialog clears stale skill inspect cache after saving shorter content', async () => {
  const prevWin = globalThis.window;
  globalThis.window = undefined;
  try {
    const d = createHookDriver();
    let inspectCount = 0;
    let props = {
      open: true,
      variant: 'desktop',
      node: {
        id: 'skill:deploy-check',
        kind: 'skill',
        label: 'deploy-check',
        fullLabel: 'deploy-check',
        skillName: 'deploy-check',
        uses: 0,
        preview: 'deploy-check preview',
      },
      targetProfile: 'default',
      learningDetail: {
        status: 'ready',
        id: 'skill:deploy-check',
        kind: 'skill',
        label: 'deploy-check',
        content: '# Initial',
        profile: 'default',
      },
      relatedSkills: [],
      testIdPrefix: 'desktop-constellation',
      onClose: () => {},
      onSelectRelatedNode: () => {},
      onSelectNodeDetail: () => {},
      onInspectSkill: async () => {
        inspectCount += 1;
        return {
          ok: true,
          data: { name: 'deploy-check', markdown: '# deploy-check\n\nBuilt-in skill documentation.' },
        };
      },
      onSaveEdit: async (_id, nextContent) => {
        props = {
          ...props,
          node: { ...props.node },
          learningDetail: { ...props.learningDetail, content: nextContent },
          onInspectSkill: async () => {
            inspectCount += 1;
            return {
              ok: true,
              data: { name: 'deploy-check', markdown: '# deploy-check\n\nBuilt-in skill documentation.' },
            };
          },
        };
        return { ok: true };
      },
    };

    const view = d.mount(() => React.createElement(ConstellationNodeDetailDialog, props));
    await flushMicrotasks();
    view.rerender();
    assert.ok(JSON.stringify(view.tree).includes('Built-in skill documentation.'));
    assert.equal(inspectCount, 1);

    findAll(view.tree, (n) => n.props?.['data-testid'] === 'desktop-constellation-edit')[0].props.onClick();
    view.rerender();
    const ta = findAll(view.tree, (n) => n.type === 'textarea')[0];
    ta.props.onChange({ currentTarget: { value: '# Deploy Check Updated' }, target: { value: '# Deploy Check Updated' } });
    view.rerender();
    await findAll(view.tree, (n) => n.props?.['data-testid'] === 'desktop-constellation-save')[0].props.onClick();
    view.rerender();
    await flushMicrotasks();
    view.rerender();

    assert.equal(inspectCount, 1, '保存后父级重建 node/onInspectSkill 引用时不得重触发 inspect');
    const snap = JSON.stringify(view.tree);
    assert.ok(snap.includes('Deploy Check Updated'), '保存较短的新正文后必须展示最新内容，不能被旧 skillInspect 缓存遮蔽');
    assert.equal(snap.includes('Built-in skill documentation.'), false);
    view.unmount();
  } finally {
    globalThis.window = prevWin;
  }
});
