import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  InspectionPod,
  InspectorFilesPane,
  InspectorVerticalRail,
} from '../dist/components-react/inspector/InspectionPod.js';
import { renderInspectionPodHtml } from '../dist/components-react/inspector/inspectionPodStaticRender.js';
import { mountInspectorFilesPane } from '../dist/components-react/mount-shell-components.js';
import { setLocale } from '../dist/i18n/index.js';

test('InspectionPod renders collapsed rail, expanded floating window, search Input primitive, and badges', () => {
  setLocale('zh-CN');

  const collapsedHtml = renderInspectionPodHtml({
    collapsed: true,
    gatewayConnected: true,
    deliverables: [{ path: '/a.md', name: 'a.md', kind: 'doc', extLabel: 'MD', timeLabel: '12:00' }],
    automationActiveCount: 120,
  });
  assert.ok(collapsedHtml.includes('id="flux-inspector-shell"'));
  assert.ok(collapsedHtml.includes('class="flux-inspector-pod inspector-collapsed"'));
  assert.ok(collapsedHtml.includes('data-testid="desktop-artifacts-badge">1</span>'));
  assert.ok(collapsedHtml.includes('data-testid="desktop-automation-badge">99+</span>'));
  assert.ok(!collapsedHtml.includes('class="inspector-floating-window"'));

  const expandedHtml = renderInspectionPodHtml({
    collapsed: false,
    gatewayConnected: true,
    canReturnToStatus: true,
    isFullscreen: true,
    searchOpen: true,
    searchQuery: 'hello',
    openFiles: [{ path: 'src/app.ts', content: 'const hello = 1;' }],
    activeFilePath: 'src/app.ts',
  });
  assert.ok(expandedHtml.includes('inspector-shell-fullscreen'));
  assert.ok(expandedHtml.includes('inspector-fullscreen'));
  assert.ok(expandedHtml.includes('id="btn-inspector-back-status"'));
  assert.ok(expandedHtml.includes('id="inspector-search-input"'));
  assert.ok(expandedHtml.includes('autofocus=""') || expandedHtml.includes('autoFocus'));
  assert.ok(expandedHtml.includes('value="hello"'));
  assert.ok(expandedHtml.includes('id="btn-close-search"'));
  const closeBtnTag = expandedHtml.match(/<button[^>]*id="btn-close-search"[^>]*>/)?.[0] ?? '';
  assert.ok(closeBtnTag.includes('focus-visible:ring-2'), '#btn-close-search must keep Button focus-visible ring');
  assert.ok(!/\bicon-btn\b/.test(closeBtnTag), '#btn-close-search must not mix legacy .icon-btn box-shadow:none with Button ring');
  assert.ok(expandedHtml.includes('id="btn-file-toggle-mode"'));

  const autoHtml = renderToStaticMarkup(
    React.createElement(InspectorFilesPane, {
      collapsed: false,
      gatewayConnected: true,
      activeTab: 'automation',
      openFiles: [{ path: 'src/app.ts', content: 'x' }],
    }),
  );
  assert.equal(autoHtml, '');

  const collapsedInnerHtml = renderToStaticMarkup(
    React.createElement(InspectorFilesPane, {
      collapsed: true,
      innerOnly: true,
      gatewayConnected: true,
      openFiles: [{ path: 'src/app.ts', content: 'x' }],
    }),
  );
  assert.equal(collapsedInnerHtml, '', 'collapsed=true 且 innerOnly=true 时必须卸载文件面板返回空');

  const emptyArtifactsHtml = renderToStaticMarkup(
    React.createElement(InspectorFilesPane, {
      collapsed: false,
      gatewayConnected: true,
      activeTab: 'artifacts',
      openFiles: [],
    }),
  );
  assert.equal(emptyArtifactsHtml, '');
});

test('InspectorVerticalRail toggles active-tab and aria-pressed accurately', () => {
  const html = renderToStaticMarkup(
    React.createElement(InspectorVerticalRail, {
      activeTab: 'artifacts',
      collapsed: false,
      podMode: 'files',
      deliverablesCount: 3,
      automationActiveCount: 0,
    }),
  );
  assert.match(html, /data-tab="artifacts"[^>]*aria-pressed="true"/);
  assert.match(html, /data-tab="preview"[^>]*aria-pressed="false"/);
  assert.equal(html.includes('desktop-automation-badge'), false);
});

test('InspectorFilesPane syncs #inspector-search-input value on external change', () => {
  const inputEl = { value: 'old' };
  const effects = [];
  const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const prevH = internals.H;
  internals.H = {
    useRef: () => ({ current: inputEl }),
    useEffect: (eff) => effects.push(eff),
    useState: (v) => [v, () => {}],
    useLayoutEffect: () => {},
    useCallback: (cb) => cb,
    useMemo: (f) => f(),
    useContext: (c) => c?._currentValue,
    useId: () => 'insp-id',
  };
  try {
    InspectorFilesPane({
      collapsed: false,
      gatewayConnected: true,
      searchOpen: true,
      searchQuery: '',
      openFiles: [{ path: 'a.ts', content: 'const a = 1;' }],
      activeFilePath: 'a.ts',
    });
    for (const eff of effects) eff();
    assert.equal(inputEl.value, '');
  } finally {
    internals.H = prevH;
  }
});

test('mountInspectorFilesPane mounts and updates cleanly via createShellMountUpdater', () => {
  const rendered = [];
  const fakeHost = { isConnected: true };
  let props = { collapsed: true, gatewayConnected: true };
  const update = mountInspectorFilesPane(
    fakeHost,
    () => props,
    () => ({ render: (el) => rendered.push(el) }),
  );
  assert.equal(rendered.length, 1);
  assert.equal(rendered[0].props.collapsed, true);
  props = { collapsed: false, gatewayConnected: true };
  update();
  assert.equal(rendered.length, 2);
  assert.equal(rendered[1].props.collapsed, false);
});

test('InspectionPod renders empty file preview placeholder when no files are open', () => {
  const html = renderToStaticMarkup(
    React.createElement(InspectionPod, {
      collapsed: false,
      gatewayConnected: true,
      openFiles: [],
    }),
  );
  assert.ok(html.includes('inspector-empty-tab-hint'));
  assert.ok(html.includes('inspector-empty-preview'));
});
