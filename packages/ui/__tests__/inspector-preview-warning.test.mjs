/**
 * 检查舱未消解基准路径显式告警单测 (TC-123 ~ TC-124)
 * (packages/ui/__tests__/inspector-preview-warning.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { renderInspectorFileContent } from '../dist/lib/inspectorViewHelpers.js';
import { MobileInspectorScreen } from '../dist/components-react/mobile/MobileInspectorScreen.js';
import { getLocale, setLocale, t } from '../dist/i18n/index.js';

test('桌面 renderInspectorFileContent 命中 unresolvedBaseWarning 时禁渲染 iframe[srcdoc] 并输出告警 (TC-123)', () => {
  const prevLocale = getLocale();
  try {
    setLocale('zh');
    const htmlZh = renderInspectorFileContent(
      {
        path: '/index.html',
        content: '<html><body><img src="./img/a.png"></body></html>',
        preview: {
          unresolvedBaseWarning: 'root-scope',
        },
      },
      {
        viewMode: 'rendered',
        showLineNumbers: false,
        wordWrap: true,
        searchQuery: '',
      },
    );
    assert.equal(htmlZh.includes('<iframe'), false, 'TC-123: 命中 unresolvedBaseWarning 不得输出 iframe');
    assert.equal(htmlZh.includes('srcdoc='), false, 'TC-123: 命中 unresolvedBaseWarning 不得输出 srcdoc');
    assert.ok(
      htmlZh.includes(t('inspector.unresolvedPreviewTitle')),
      'TC-123: 必须输出 i18n 告警标题文案',
    );
    assert.ok(
      htmlZh.includes('data-testid="inspector-unresolved-base-warning"'),
      'TC-123: 必须包含显式告警容器标识',
    );

    // TC-123b: 多义候选必须渲染为可点击按钮，路径经转义写入 data-open-file-candidate
    const htmlWithCandidates = renderInspectorFileContent(
      {
        path: '/index.html',
        content: '',
        preview: {
          unresolvedBaseWarning: 'ambiguous_known_path',
          unresolvedCandidates: [
            '/opt/data/cache/scratch/html-demo/index.html',
            '/opt/data/cache/scratch/html-min/index.html',
          ],
        },
      },
      {
        viewMode: 'rendered',
        showLineNumbers: false,
        wordWrap: true,
        searchQuery: '',
      },
    );
    assert.ok(
      htmlWithCandidates.includes('data-testid="inspector-unresolved-candidates"'),
      'TC-123b: 多义时必须渲染候选项容器',
    );
    assert.equal(
      (htmlWithCandidates.match(/data-open-file-candidate=/g) || []).length,
      2,
      'TC-123b: 两个候选各渲染一个按钮',
    );
    assert.ok(
      htmlWithCandidates.includes(
        'data-open-file-candidate="/opt/data/cache/scratch/html-demo/index.html"',
      ),
      'TC-123b: 候选按钮必须携带真实绝对路径',
    );

    setLocale('en');
    const htmlEn = renderInspectorFileContent(
      {
        path: '/index.html',
        content: '',
        preview: {
          unresolvedBaseWarning: 'missing_base',
        },
      },
      {
        viewMode: 'raw',
        showLineNumbers: false,
        wordWrap: true,
        searchQuery: '',
      },
    );
    assert.equal(htmlEn.includes('<iframe'), false);
    assert.ok(htmlEn.includes(t('inspector.unresolvedPreviewTitle')));
  } finally {
    setLocale(prevLocale);
  }
});

test('移动端 MobileInspectorScreen 命中 unresolvedBaseWarning 时禁渲染 iframe 并展示告警 (TC-124)', () => {
  const prevLocale = getLocale();
  try {
    setLocale('zh');
    const markup = renderToStaticMarkup(
      React.createElement(MobileInspectorScreen, {
        activeFocus: { type: 'session', sessionId: 's1' },
        activeTab: 'files',
        readerOpen: true,
        readerItem: {
          kind: 'files',
          title: 'index.html',
          filePath: '/index.html',
          content: '<html><body><img src="./img/a.png"></body></html>',
          canDownload: true,
          preview: {
            unresolvedBaseWarning: 'root-scope',
          },
        },
        artifacts: [],
        gitDiffs: [],
        openFiles: [],
        fileTreeState: { status: 'idle' },
        fileTreeExpandedPaths: [],
        fileTreeFilterQuery: '',
        activeFilePath: '/index.html',
        memories: [],
        learningState: { status: 'idle', nodes: [], edges: [] },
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
        onDownloadInspectorFile: () => {},
        onRefreshLearning: () => {},
        onLoadLearningDetail: () => {},
      }),
    );

    assert.equal(markup.includes('<iframe'), false, 'TC-124: 移动端不得渲染 iframe');
    assert.ok(
      markup.includes('data-testid="mobile-inspector-unresolved-base-warning"'),
      'TC-124: 移动端必须渲染告警横幅',
    );
    assert.ok(markup.includes(t('inspector.unresolvedPreviewTitle')));
    assert.ok(markup.includes(t('mobile.inspector.downloadFile')));

    const noDownloadMarkup = renderToStaticMarkup(
      React.createElement(MobileInspectorScreen, {
        activeFocus: { type: 'session', sessionId: 's1' },
        activeTab: 'files',
        readerOpen: true,
        readerItem: {
          kind: 'files',
          title: 'index.html',
          filePath: '/index.html',
          content: '',
          canDownload: false,
          preview: {
            unresolvedBaseWarning: 'missing_base',
          },
        },
        artifacts: [],
        gitDiffs: [],
        openFiles: [],
        fileTreeState: { status: 'idle' },
        fileTreeExpandedPaths: [],
        fileTreeFilterQuery: '',
        activeFilePath: '/index.html',
        memories: [],
        learningState: { status: 'idle', nodes: [], edges: [] },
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
        onDownloadInspectorFile: () => {},
        onRefreshLearning: () => {},
        onLoadLearningDetail: () => {},
      }),
    );
    assert.equal(noDownloadMarkup.includes(t('mobile.inspector.downloadFile')), false);
  } finally {
    setLocale(prevLocale);
  }
});
