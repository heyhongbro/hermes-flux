import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { createHookDriver, findAll, findByTestId, flushMicrotasks } from './helpers/reactHookDriver.mjs';
import { t } from '../dist/i18n/index.js';
import { Select } from '../dist/components-react/primitives/Select.js';
import { MobileInspectorScreen } from '../dist/components-react/mobile/MobileInspectorScreen.js';

function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object') return textOf(node.props?.children);
  return '';
}

test('MobileInspectorScreen 成果物 Tab: 方案 A2 单一 tablist、CollectionFilterBar 菜单筛选、缩略图水合与 BatchActionBar', async () => {
  const dlBatchCalls = [];
  const shareBatchCalls = [];
  const lightboxCalls = [];
  const openedFiles = [];
  const selectedTabs = [];
  let readerShareCount = 0;
  let readerDlCount = 0;
  let arts = [
    { id: 'a1', name: 'pic.png', type: 'PNG', kind: 'image', path: '/out/pic.png', size: '' },
    { id: 'a2', name: 'doc.md', type: 'MD', kind: 'markdown', path: '/out/doc.md', timeLabel: '10:00', size: '' },
    { id: 'a3', name: 'clip.mp4', type: 'MP4', kind: 'video', path: '/out/clip.mp4', size: '' },
    { id: 'a4', name: 'page.html', type: 'HTML', kind: 'html', path: '/out/page.html', size: '' },
    { id: 'a5', name: 'raw.ts', type: 'TS', kind: 'other', path: '/out/raw.ts', size: '' },
  ];

  const driver = createHookDriver();
  const view = driver.mount(() =>
    React.createElement(MobileInspectorScreen, {
      activeFocus: { type: 'session', sessionId: 's-1' },
      activeTab: 'artifacts',
      readerOpen: true,
      readerItem: { kind: 'artifacts', title: 'doc.md', filePath: '/out/doc.md', content: '# Hi', canDownload: true },
      artifacts: arts,
      gitDiffs: [],
      openFiles: [],
      fileTreeState: { status: 'ready', nodes: [], rootPath: '' },
      fileTreeExpandedPaths: [],
      fileTreeFilterQuery: '',
      activeFilePath: '',
      memories: [],
      learningState: { status: 'idle' },
      learningDetail: { status: 'idle' },
      groupMembers: [],
      resolveMediaUrl: async (p) => (p.endsWith('.png') ? 'data:image/png;base64,AA==' : null),
      onSelectTab: (tab) => selectedTabs.push(tab),
      onOpenItem: () => {},
      onCloseReader: () => {},
      onCopyText: () => {},
      onLoadFileTree: () => {},
      onToggleFileTreeDir: () => {},
      onFilterFileTree: () => {},
      onOpenWorkspaceFile: () => {},
      onOpenArtifactFile: (p) => openedFiles.push(p),
      onOpenMediaLightbox: (items, idx) => lightboxCalls.push({ items, idx }),
      onDownloadInspectorFile: () => { readerDlCount += 1; },
      onShareInspectorFile: () => { readerShareCount += 1; },
      onDownloadArtifacts: (items) => dlBatchCalls.push(items.map((x) => x.id)),
      onShareArtifacts: (items) => shareBatchCalls.push(items.map((x) => x.id)),
      onRefreshLearning: () => {},
      onLoadLearningDetail: () => {},
    }),
  );

  // 等待图片缩略图异步水合并验证唯一 tablist + 方案 A2 顶栏 + badgeTone
  await flushMicrotasks(6);
  view.rerender();
  const tablists = findAll(view.tree, (n) => n?.props?.role === 'tablist');
  assert.equal(tablists.length, 1, '方案 A2 只能保留顶部唯一 1 个 role="tablist"，禁止双层 Tab');
  const topTabs = findAll(tablists[0], (n) => n.type === 'button' && n.props?.role === 'tab');
  assert.equal(topTabs.length, 4);
  assert.equal(topTabs[0].props['aria-selected'], true);
  assert.equal(topTabs[0].props['data-density'], 'mobile');
  assert.ok(tablists[0].props.className.includes('grid-cols-4'));
  assert.ok(tablists[0].props.className.includes('border-b'));

  assert.ok(findAll(view.tree, (n) => n.type === 'img' && n.props?.src === 'data:image/png;base64,AA==').length === 1);
  const imgTile = findAll(view.tree, (n) => typeof n.props?.className === 'string' && n.props.className.includes('m-artifact-img-tile'))[0];
  assert.equal(imgTile.props?.['aria-label'], 'pic.png');
  assert.equal(findAll(imgTile, (n) => n.props?.className === 'm-artifact-img-tile__scrim').length, 0);
  assert.equal(findAll(view.tree, (n) => n.props?.className === 'm-artifact-badge m-artifact-badge--doc').length, 1);
  assert.equal(findAll(view.tree, (n) => n.props?.className === 'm-artifact-badge m-artifact-badge--video').length, 1);
  assert.equal(findAll(view.tree, (n) => n.props?.className === 'm-artifact-badge m-artifact-badge--html').length, 1);
  assert.equal(findAll(view.tree, (n) => n.props?.className === 'm-artifact-badge m-artifact-badge--code').length, 1);
  const headingsAll = findAll(view.tree, (n) => n.props?.className === 'm-artifacts-section__title');
  assert.equal(headingsAll.length, 2);
  assert.ok(textOf(headingsAll[0]).includes(t('mobile.inspector.artifactsImagesHeading')));
  assert.ok(textOf(headingsAll[1]).includes(t('mobile.inspector.artifactsDocsHeading')));

  // 阅读器下载与分享分离
  findByTestId(view.tree, 'mobile-inspector-download').props.onClick();
  findByTestId(view.tree, 'mobile-inspector-share').props.onClick();
  assert.equal(readerDlCount, 1);
  assert.equal(readerShareCount, 1);

  // Layer 2 为 CollectionFilterBar（无第二层 tablist）
  const filterBar = findAll(view.tree, (n) => n?.props?.['data-pattern'] === 'collection-filter-bar')[0];
  assert.ok(filterBar, 'Layer 2 必须使用可复用 CollectionFilterBar');
  assert.equal(findAll(filterBar, (n) => n?.props?.role === 'tablist').length, 0);
  const filterTrigger = findByTestId(view.tree, 'mobile-artifacts-filter-trigger');
  assert.ok(filterTrigger);
  assert.equal(filterTrigger.props['data-variant'], 'ghost');
  assert.ok(textOf(filterTrigger).includes(t('inspector.artifactsCatAll')));
  assert.ok(textOf(filterTrigger).includes('5'));
  assert.equal(findByTestId(view.tree, 'mobile-artifacts-filter-reset'), null);

  // 普通模式单文档 MediaActionButtons（验证 stopPropagation）+ 点击图片进灯箱
  const dlDocBtn = findAll(view.tree, (n) => n.props?.['data-media-action'] === 'download')[0];
  const shareDocBtn = findAll(view.tree, (n) => n.props?.['data-media-action'] === 'share')[0];
  assert.equal(dlDocBtn.props['aria-label'], t('mobile.inspector.downloadFile'));
  assert.equal(shareDocBtn.props['aria-label'], t('mobile.inspector.shareFile'));
  let docStopCount = 0;
  dlDocBtn.props.onClick({ stopPropagation() { docStopCount += 1; } });
  shareDocBtn.props.onClick({ stopPropagation() { docStopCount += 1; } });
  assert.equal(docStopCount, 2);
  assert.deepEqual(dlBatchCalls.at(-1), ['a2']);
  assert.deepEqual(shareBatchCalls.at(-1), ['a2']);
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card')[0].props.onClick();
  assert.equal(lightboxCalls.length, 1);
  assert.equal(lightboxCalls[0].idx, 0);
  assert.equal(lightboxCalls[0].items[0].src, 'data:image/png;base64,AA==');
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card')[1].props.onClick();
  assert.deepEqual(openedFiles, ['/out/doc.md']);

  // 多选模式：SelectionModeToggle / SelectionCheckBadge / BatchActionBar
  const mobToggle0 = findByTestId(view.tree, 'mobile-artifacts-select-toggle');
  assert.equal(mobToggle0.props['aria-pressed'], false);
  assert.equal(mobToggle0.props['data-variant'], 'ghost');
  assert.ok(textOf(mobToggle0).includes(t('conversation.deliverableSelect')));
  mobToggle0.props.onClick();
  view.rerender();
  assert.equal(findByTestId(view.tree, 'mobile-artifacts-list').props['data-select-mode'], 'true');
  const mobToggle1 = findByTestId(view.tree, 'mobile-artifacts-select-toggle');
  assert.equal(mobToggle1.props['data-variant'], 'secondary');
  assert.ok(textOf(mobToggle1).includes(t('conversation.deliverableSelectDone')));
  const mobBatchBar = findByTestId(view.tree, 'mobile-artifacts-batch-bar');
  assert.equal(mobBatchBar.props['data-pattern'], 'batch-action-bar');
  const mobBatchDl0 = findByTestId(view.tree, 'mobile-artifacts-batch-download');
  const mobBatchShare0 = findByTestId(view.tree, 'mobile-artifacts-batch-share');
  assert.equal(mobBatchDl0.props.disabled, true);
  assert.equal(mobBatchShare0.props.disabled, true);
  assert.ok(textOf(mobBatchDl0).includes(t('mobile.inspector.batchDownload', { count: '0' })));
  assert.ok(textOf(mobBatchShare0).includes(t('mobile.inspector.batchShare', { count: '0' })));

  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card')[0].props.onClick();
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card')[1].props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-selected'] === 'true').length, 2);
  assert.equal(findAll(view.tree, (n) => n.props?.['data-pattern'] === 'selection-check-badge' && n.props?.['data-checked'] === 'true').length, 2);
  assert.ok(textOf(findByTestId(view.tree, 'mobile-artifacts-select-all')).includes(t('conversation.deliverableSelectAll')));
  assert.ok(textOf(findByTestId(view.tree, 'mobile-artifacts-batch-download')).includes(t('mobile.inspector.batchDownload', { count: '2' })));

  // 退出多选再重新进入应清空
  findByTestId(view.tree, 'mobile-artifacts-select-toggle').props.onClick();
  view.rerender();
  assert.equal(findByTestId(view.tree, 'mobile-artifacts-list').props['data-select-mode'], 'false');
  findByTestId(view.tree, 'mobile-artifacts-select-toggle').props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-selected'] === 'true').length, 0);

  findByTestId(view.tree, 'mobile-artifacts-select-all').props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-selected'] === 'true').length, 5);
  assert.ok(textOf(findByTestId(view.tree, 'mobile-artifacts-select-all')).includes(t('conversation.deliverableClearSelection')));
  findByTestId(view.tree, 'mobile-artifacts-select-all').props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-selected'] === 'true').length, 0);
  findByTestId(view.tree, 'mobile-artifacts-select-all').props.onClick();
  view.rerender();
  findByTestId(view.tree, 'mobile-artifacts-batch-share').props.onClick();
  assert.equal(findByTestId(view.tree, 'mobile-artifacts-list').props['data-select-mode'], 'true', '分享后保持多选态');
  findByTestId(view.tree, 'mobile-artifacts-batch-download').props.onClick();
  view.rerender();
  assert.deepEqual(shareBatchCalls.at(-1), ['a1', 'a2', 'a3', 'a4', 'a5']);
  assert.deepEqual(dlBatchCalls.at(-1), ['a1', 'a2', 'a3', 'a4', 'a5']);
  assert.equal(findByTestId(view.tree, 'mobile-artifacts-list').props['data-select-mode'], 'false', '下载后退出多选态');

  view.unmount();

  // 独立验证 Select 分类筛选、缩水零命中与过滤后全选作用域
  let filterArts = arts;
  const filterView = createHookDriver({}, { shallowComponents: [Select] }).mount(() =>
    React.createElement(MobileInspectorScreen, {
      activeFocus: { type: 'session', sessionId: 's-1' },
      activeTab: 'artifacts',
      readerOpen: false,
      readerItem: null,
      artifacts: filterArts,
      gitDiffs: [],
      openFiles: [],
      fileTreeState: { status: 'ready', nodes: [], rootPath: '' },
      fileTreeExpandedPaths: [],
      fileTreeFilterQuery: '',
      activeFilePath: '',
      memories: [],
      learningState: { status: 'idle' },
      learningDetail: { status: 'idle' },
      groupMembers: [],
      onSelectTab: () => {},
      onOpenItem: () => {},
      onCloseReader: () => {},
      onCopyText: () => {},
      onLoadFileTree: () => {},
      onToggleFileTreeDir: () => {},
      onFilterFileTree: () => {},
      onOpenWorkspaceFile: () => {},
      onDownloadArtifacts: () => {},
      onRefreshLearning: () => {},
      onLoadLearningDetail: () => {},
    }),
  );
  const selEl0 = findAll(filterView.tree, (n) => n?.type === Select)[0];
  assert.deepEqual(selEl0.props.groups[0].options.map((o) => o.value), ['all', 'image', 'doc', 'video']);
  assert.equal(selEl0.props.variant, 'ghost');
  selEl0.props.onChange('image');
  filterView.rerender();
  assert.equal(findAll(filterView.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card').length, 1);
  assert.equal(findAll(filterView.tree, (n) => n.props?.className === 'm-artifacts-section__title').length, 0, '纯图片过滤应隐藏小标题');
  assert.equal(findAll(filterView.tree, (n) => n?.type === Select)[0].props.variant, 'tinted');
  assert.ok(findByTestId(filterView.tree, 'mobile-artifacts-filter-reset'));

  // 缩水剔除图片 -> 零命中展示 artifactsNoMatch + reset 恢复
  filterArts = arts.filter((a) => a.kind !== 'image');
  filterView.rerender();
  assert.equal(findAll(filterView.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card').length, 0);
  assert.ok(textOf(findByTestId(filterView.tree, 'mobile-artifacts-list')).includes(t('inspector.artifactsNoMatch')));
  findByTestId(filterView.tree, 'mobile-artifacts-filter-reset').props.onClick();
  filterView.rerender();
  assert.equal(findAll(filterView.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card').length, 4);

  filterArts = arts;
  filterView.rerender();
  findAll(filterView.tree, (n) => n?.type === Select)[0].props.onChange('doc');
  filterView.rerender();
  assert.equal(findAll(filterView.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card').length, 3);
  findByTestId(filterView.tree, 'mobile-artifacts-select-toggle').props.onClick();
  filterView.rerender();
  findByTestId(filterView.tree, 'mobile-artifacts-select-all').props.onClick();
  filterView.rerender();
  assert.equal(findAll(filterView.tree, (n) => n.props?.['data-selected'] === 'true').length, 3, '过滤后全选仅选中当前可见 3 项');

  findAll(filterView.tree, (n) => n?.type === Select)[0].props.onChange('video');
  filterView.rerender();
  assert.equal(findAll(filterView.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card').length, 1);
  findByTestId(filterView.tree, 'mobile-artifacts-filter-reset').props.onClick();
  filterView.rerender();
  assert.equal(findAll(filterView.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card').length, 5);

  // 切到另一非空会话（不同 sessionId）-> 必须重置多选态、已选 ID 与筛选分类
  let focusObj = { type: 'session', sessionId: 'sess-next', gatewayId: 'gw-1' };
  let failResolveCalls = 0;
  const failResolveFn = async () => {
    failResolveCalls += 1;
    return null;
  };
  const switchView = createHookDriver({}, { shallowComponents: [Select] }).mount(() =>
    React.createElement(MobileInspectorScreen, {
      activeFocus: focusObj,
      activeTab: 'artifacts',
      readerOpen: false,
      readerItem: null,
      artifacts: [
        { id: 's-img', kind: 'image', title: 's.png', path: '/s/fail.png' },
        { id: 's-doc', kind: 'file', title: 's.md', path: '/s/s.md' },
      ],
      gitDiffs: [],
      openFiles: [],
      fileTreeState: { status: 'idle', items: [] },
      fileTreeExpandedPaths: [],
      fileTreeFilterQuery: '',
      activeFilePath: '',
      memories: [],
      learningState: { status: 'idle', nodes: [], error: '' },
      learningDetail: { status: 'idle', node: null, error: '' },
      groupMembers: [],
      resolveMediaUrl: failResolveFn,
      onSelectTab: () => {},
      onOpenItem: () => {},
      onCloseReader: () => {},
      onCopyText: () => {},
      onLoadFileTree: () => {},
      onToggleFileTreeDir: () => {},
      onFilterFileTree: () => {},
      onOpenWorkspaceFile: () => {},
      onDownloadInspectorFile: () => {},
      onDownloadArtifacts: () => {},
      onShareArtifacts: () => {},
      onRefreshLearning: () => {},
      onLoadLearningDetail: () => {},
    }),
  );
  await flushMicrotasks();
  assert.equal(failResolveCalls, 1);
  findAll(switchView.tree, (n) => n?.type === Select)[0].props.onChange('doc');
  findByTestId(switchView.tree, 'mobile-artifacts-select-toggle').props.onClick();
  switchView.rerender();
  await flushMicrotasks();
  assert.equal(failResolveCalls, 1, '失败的缩略图路径不得在无关重渲染时重复请求');
  assert.equal(findByTestId(switchView.tree, 'mobile-artifacts-list').props['data-select-mode'], 'true');
  assert.equal(findAll(switchView.tree, (n) => n?.type === Select)[0].props.variant, 'tinted');

  focusObj = { type: 'session', sessionId: 'sess-other', gatewayId: 'gw-1' };
  switchView.rerender();
  assert.equal(findByTestId(switchView.tree, 'mobile-artifacts-list').props['data-select-mode'], 'false', '跨非空会话切换必须重置多选模式');
  assert.equal(findAll(switchView.tree, (n) => n?.type === Select)[0].props.variant, 'ghost', '跨非空会话切换必须重置筛选分类');
  switchView.unmount();
  filterView.unmount();
});

test('MobileInspectorScreen 补充：无路径 fallback 打开、WorkspaceFile 回退、HTTPS 预取跳过、筛选空态与 HTML 部分失败横幅', async () => {
  const wsOpened = [];
  const itemOpened = [];
  const resolveCalls = [];
  const resolveMediaFn = async (p) => {
    resolveCalls.push(p);
    if (p === '/out/bad.png') return 'javascript:evil()';
    return null;
  };
  let arts = [
    { id: 'img-https', name: 'direct.png', type: 'PNG', kind: 'image', path: '/out/direct.png', previewUrl: 'http://cdn/direct.png', size: '' },
    { id: 'img-bad', name: 'bad.png', type: 'PNG', kind: 'image', path: '/out/bad.png', size: '' },
    { id: 'no-path', name: 'inline.txt', type: 'TXT', kind: 'other', size: '10B', preview: 'body' },
    { id: 'no-path-img', name: 'snap.png', type: 'PNG', kind: 'image', size: '1B' },
    { id: 'no-path-vid', name: 'clip.mp4', type: 'MP4', kind: 'video', size: '2B' },
    { id: 'doc-ws', name: 'ws.md', type: 'MD', kind: 'document', path: '/out/ws.md', size: '' },
  ];
  const driver = createHookDriver();
  const view = driver.mount(() =>
    React.createElement(MobileInspectorScreen, {
      activeFocus: { type: 'session', sessionId: 's-1' },
      activeTab: 'artifacts',
      readerOpen: true,
      readerItem: {
        kind: 'files',
        title: 'report.html',
        filePath: '/out/report.html',
        content: '<h1>R</h1>',
        preview: { inlinedHtml: '<h1>R</h1>', failedAssetCount: 3 },
      },
      artifacts: arts,
      gitDiffs: [],
      openFiles: [],
      fileTreeState: { status: 'ready', nodes: [], rootPath: '' },
      fileTreeExpandedPaths: [],
      fileTreeFilterQuery: '',
      activeFilePath: '',
      memories: [],
      learningState: { status: 'idle' },
      learningDetail: { status: 'idle' },
      groupMembers: [],
      resolveMediaUrl: resolveMediaFn,
      onSelectTab: () => {},
      onOpenItem: (it) => itemOpened.push(it),
      onCloseReader: () => {},
      onCopyText: () => {},
      onLoadFileTree: () => {},
      onToggleFileTreeDir: () => {},
      onFilterFileTree: () => {},
      onOpenWorkspaceFile: (p) => wsOpened.push(p),
      onDownloadArtifacts: () => {},
      onRefreshLearning: () => {},
      onLoadLearningDetail: () => {},
    }),
  );

  await flushMicrotasks(6);
  view.rerender();
  // img-https has direct http:// previewUrl -> skipped & renders direct <img>; unsafe javascript: ignored
  assert.ok(resolveCalls.length > 0 && resolveCalls.every((p) => p === '/out/bad.png'));
  assert.equal(findAll(view.tree, (n) => n.type === 'img' && n.props?.src === 'http://cdn/direct.png').length, 1);
  assert.equal(findAll(view.tree, (n) => n.type === 'img' && n.props?.src?.startsWith('javascript:')).length, 0);
  // document badgeTone=doc, video option count=1
  assert.equal(findAll(view.tree, (n) => n.props?.className === 'm-artifact-badge m-artifact-badge--doc').length, 1);
  findByTestId(view.tree, 'mobile-artifacts-select-toggle').props.onClick();
  view.rerender();
  assert.equal(findByTestId(view.tree, 'mobile-artifacts-list').props['data-select-mode'], 'true');
  const savedArts = arts;
  arts = [];
  view.rerender();
  arts = savedArts;
  view.rerender();
  assert.equal(findByTestId(view.tree, 'mobile-artifacts-list').props['data-select-mode'], 'false');

  // HTML reader partial-asset banner renders with count
  const banner = findByTestId(view.tree, 'mobile-preview-partial-banner');
  assert.ok(banner && textOf(banner).includes(t('inspector.previewPartialAssets', { count: '3' })));
  // Click items: no-path image (cards[2]), no-path text (cards[3]), no-path video (cards[4]), doc ws fallback (cards[5])
  const cards = findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card');
  cards[3].props.onClick();
  cards[2].props.onClick();
  cards[4].props.onClick();
  cards[5].props.onClick();
  assert.deepEqual(itemOpened[0], {
    kind: 'artifacts',
    title: 'inline.txt',
    subtitle: 'TXT · 10B',
    content: 'body',
    filePath: 'inline.txt',
    isImage: false,
    isVideo: false,
    canDownload: true,
  });
  assert.equal(itemOpened[1]?.isImage, true);
  assert.equal(itemOpened[1]?.isVideo, false);
  assert.equal(itemOpened[2]?.isImage, false);
  assert.equal(itemOpened[2]?.isVideo, true);
  assert.deepEqual(wsOpened, ['/out/ws.md']);
  view.unmount();

  // 空成果物态不渲染筛选栏与批量操作；且无视频数据集不列出 video 过滤项
  let lateResolve = null;
  const minMobView = createHookDriver().mount(() =>
    React.createElement(MobileInspectorScreen, {
      activeFocus: { type: 'group', roomId: 'room-1' },
      activeTab: 'artifacts',
      readerOpen: false,
      readerItem: null,
      gitDiffs: [],
      openFiles: [],
      fileTreeState: { status: 'ready', nodes: [], rootPath: '' },
      fileTreeExpandedPaths: [],
      fileTreeFilterQuery: '',
      activeFilePath: '',
      memories: [],
      learningState: { status: 'idle' },
      learningDetail: { status: 'idle' },
      groupMembers: [],
      onSelectTab: () => {},
      onOpenItem: () => {},
      onCloseReader: () => {},
      onCopyText: () => {},
      onLoadFileTree: () => {},
      onToggleFileTreeDir: () => {},
      onFilterFileTree: () => {},
      onOpenWorkspaceFile: () => {},
      onRefreshLearning: () => {},
      onLoadLearningDetail: () => {},
    }),
  );
  const groupTopTabs = findAll(minMobView.tree, (n) => n.type === 'button' && n.props?.role === 'tab');
  assert.equal(groupTopTabs.length, 4);
  assert.ok(textOf(groupTopTabs[3]).includes(t('mobile.inspector.tabMembers')), '群聊场景第 4 个页签必须为成员');
  assert.equal(findAll(minMobView.tree, (n) => n?.props?.['data-pattern'] === 'collection-filter-bar').length, 0, '空成果物不得渲染筛选栏');
  assert.equal(findByTestId(minMobView.tree, 'mobile-artifacts-select-toggle'), null);
  minMobView.unmount();

  // 无视频时过滤项只含 all & image & doc
  const noVidView = createHookDriver({}, { shallowComponents: [Select] }).mount(() =>
    React.createElement(MobileInspectorScreen, {
      activeFocus: { type: 'session', sessionId: 's-1' },
      activeTab: 'artifacts',
      readerOpen: false,
      readerItem: null,
      artifacts: [
        { id: 'img-1', name: 'a.png', type: 'PNG', kind: 'image', path: '/out/a.png', previewUrl: 'https://cdn/a.png', size: '' },
        { id: 'doc-1', name: 'b.md', type: 'MD', kind: 'markdown', path: '/out/b.md', size: '' },
      ],
      gitDiffs: [],
      openFiles: [],
      fileTreeState: { status: 'ready', nodes: [], rootPath: '' },
      fileTreeExpandedPaths: [],
      fileTreeFilterQuery: '',
      activeFilePath: '',
      memories: [],
      learningState: { status: 'idle' },
      learningDetail: { status: 'idle' },
      groupMembers: [],
      onSelectTab: () => {},
      onOpenItem: () => {},
      onCloseReader: () => {},
      onCopyText: () => {},
      onLoadFileTree: () => {},
      onToggleFileTreeDir: () => {},
      onFilterFileTree: () => {},
      onOpenWorkspaceFile: () => {},
      onRefreshLearning: () => {},
      onLoadLearningDetail: () => {},
    }),
  );
  const noVidSelect = findAll(noVidView.tree, (n) => n?.type === Select)[0];
  assert.deepEqual(noVidSelect.props.groups[0].options.map((o) => o.value), ['all', 'image', 'doc']);
  noVidView.unmount();

  const cancelView = createHookDriver().mount(() =>
    React.createElement(MobileInspectorScreen, {
      activeFocus: { type: 'session', sessionId: 's-1' },
      activeTab: 'artifacts',
      readerOpen: false,
      readerItem: null,
      artifacts: [{ id: 'c1', name: 'c.png', type: 'PNG', kind: 'image', path: '/out/c.png', size: '' }],
      gitDiffs: [],
      openFiles: [],
      fileTreeState: { status: 'ready', nodes: [], rootPath: '' },
      fileTreeExpandedPaths: [],
      fileTreeFilterQuery: '',
      activeFilePath: '',
      memories: [],
      learningState: { status: 'idle' },
      learningDetail: { status: 'idle' },
      groupMembers: [],
      resolveMediaUrl: () => new Promise((r) => { lateResolve = r; }),
      onSelectTab: () => {},
      onOpenItem: () => {},
      onCloseReader: () => {},
      onCopyText: () => {},
      onLoadFileTree: () => {},
      onToggleFileTreeDir: () => {},
      onFilterFileTree: () => {},
      onOpenWorkspaceFile: () => {},
      onRefreshLearning: () => {},
      onLoadLearningDetail: () => {},
    }),
  );
  cancelView.unmount();
  lateResolve?.('data:image/png;base64,LATE');
  await Promise.resolve();
});
