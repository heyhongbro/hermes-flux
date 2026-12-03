/**
 * 渲染层根作用域显式失败与入口路径消解接线单测 (TC-122 + fileViewerService unresolved 守卫)
 * (packages/desktop/__tests__/unit/previewAssetCoordinator-root-scope.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createPreviewAssetCoordinator } from '../../dist/renderer/services/previewAssetCoordinator.mjs';
import { createFileViewerService } from '../../dist/renderer/services/fileViewerService.mjs';

test('previewAssetCoordinator: registerPreviewSession 返回 root-scope 拒绝时写入 unresolvedBaseWarning 且禁落 Tier2 (TC-122)', async () => {
  let renderCalls = 0;
  let readFileCalls = 0;
  const warnCalls = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnCalls.push(args);

  const state = {
    openFiles: [
      {
        id: 'f-root',
        path: '/index.html',
        content: '<html><body><img src="./img/a.png"></body></html>',
        source: 'local_fs',
      },
    ],
    activeFocus: { type: 'session', sessionId: 's1' },
    activeSessionId: 's1',
    sessionCwds: {},
    fileTreeState: { status: 'idle' },
    gatewayUrl: '',
    profileName: 'default',
    messages: [],
  };

  try {
    const coordinator = createPreviewAssetCoordinator({
      getState: () => state,
      render: () => {
        renderCalls += 1;
      },
      getDesktopApi: () => ({
        registerPreviewSession: async () => ({ ok: false, reason: 'root-scope' }),
        readFile: async () => {
          readFileCalls += 1;
          return 'data:image/png;base64,AA==';
        },
      }),
      getGatewayClient: () => null,
    });

    await coordinator.prepareOpenFilePreview('/index.html');

    const target = state.openFiles[0];
    assert.ok(target.preview?.unresolvedBaseWarning, 'TC-122: 必须写入 preview.unresolvedBaseWarning');
    assert.equal(target.preview?.inlinedHtml, undefined, 'TC-122: 禁止降级写入 Tier 2 inlinedHtml');
    assert.equal(target.preview?.frameUrl, undefined, 'TC-122: 不得产生 frameUrl');
    assert.equal(readFileCalls, 0, 'TC-122: 不得调用 buildInlinedHtmlPreview 拉取子资源');
    assert.equal(renderCalls, 1, 'TC-122: root-scope 拒绝写入 warning 后在激活作用域触发 1 次 render 以渲染告警');
    assert.ok(
      warnCalls.some((args) => String(args[0]).includes('[preview] unresolved document base')),
      'TC-122: 必须记录结构化 console.warn',
    );
  } finally {
    console.warn = origWarn;
  }
});

test('previewAssetCoordinator: registerPreviewSession 返回 null 且入口为根作用域时同样显式告警并禁落 Tier2', async () => {
  let renderCalls = 0;
  let readFileCalls = 0;
  const origWarn = console.warn;
  console.warn = () => {};

  const state = {
    openFiles: [
      {
        id: 'f-drive-root',
        path: 'C:/index.html',
        content: '<html><body><img src="./a.png"></body></html>',
        source: 'local_fs',
      },
    ],
    activeFocus: { type: 'session', sessionId: 's1' },
    activeSessionId: 's1',
    sessionCwds: {},
    fileTreeState: { status: 'idle' },
    gatewayUrl: '',
    profileName: 'default',
    messages: [],
  };

  try {
    const coordinator = createPreviewAssetCoordinator({
      getState: () => state,
      render: () => {
        renderCalls += 1;
      },
      getDesktopApi: () => ({
        registerPreviewSession: async () => null,
        readFile: async () => {
          readFileCalls += 1;
          return 'data:image/png;base64,AA==';
        },
      }),
      getGatewayClient: () => null,
    });

    await coordinator.prepareOpenFilePreview('C:/index.html');

    const target = state.openFiles[0];
    assert.ok(target.preview?.unresolvedBaseWarning);
    assert.equal(target.preview?.inlinedHtml, undefined);
    assert.equal(readFileCalls, 0);
    assert.equal(renderCalls, 1);
  } finally {
    console.warn = origWarn;
  }
});

test('fileViewerService: handleOpenFilePreview 在入口处先做路径消解（knownAbs 命中 & unresolved 显式占位）', async () => {
  let readFileCalls = 0;
  let registerCalls = 0;

  const state = {
    inspectorCollapsed: true,
    inspectorFullscreen: false,
    activeInspectorTab: 'files',
    activeFilePath: '',
    fileViewMode: 'raw',
    fileShowLineNumbers: false,
    fileSearchOpen: false,
    fileSearchQuery: '',
    openFiles: [],
    artifacts: [],
    gatewayUrl: '',
    profileName: 'default',
    activeSessionId: 's1',
    sessionCwds: { s1: '/opt/data' },
    rightPodMode: { kind: 'closed' },
    messages: [
      {
        id: 'm1',
        role: 'assistant',
        content: 'done',
        toolCalls: [
          {
            name: 'write_file',
            args: JSON.stringify({
              path: '/opt/data/cache/scratch/html-demo/index.html',
              content: '<html><body>Hello</body></html>',
            }),
          },
        ],
      },
    ],
  };

  const svc = createFileViewerService({
    getState: () => state,
    render: () => {},
    getDesktopApi: () => ({
      readFile: async (p) => {
        readFileCalls += 1;
        return p === '/opt/data/cache/scratch/html-demo/index.html' ? '<html><body>Hello</body></html>' : null;
      },
      registerPreviewSession: async () => {
        registerCalls += 1;
        return { token: 'tok-ok', entryUrl: 'hermes-preview://tok-ok.preview/cache/scratch/html-demo/index.html' };
      },
    }),
    getGatewayClient: () => null,
    safeCopyText: async () => true,
    t: (k) => k,
  });

  // 1. /index.html 优先命中会话 knownAbs -> 打开绝对路径
  await svc.handleOpenFilePreview('/index.html');
  assert.equal(state.activeFilePath, '/opt/data/cache/scratch/html-demo/index.html');
  assert.equal(state.openFiles[0].path, '/opt/data/cache/scratch/html-demo/index.html');

  // 2. 清空 cwd、messages 与 artifacts 后再打开 /index.html -> unresolved 占位 + warning，不加载内容不注册
  state.openFiles = [];
  state.artifacts = [];
  state.sessionCwds = {};
  state.messages = [];
  const beforeReads = readFileCalls;
  const beforeRegs = registerCalls;
  await svc.handleOpenFilePreview('/index.html');
  assert.equal(state.openFiles.length, 1);
  assert.equal(state.openFiles[0].isLoading, false);
  assert.ok(state.openFiles[0].preview?.unresolvedBaseWarning);
  assert.equal(readFileCalls, beforeReads, 'unresolved 时不得请求 readFile');
  assert.equal(registerCalls, beforeRegs, 'unresolved 时不得注册预览会话');

  // 3. 再次打开同一 unresolved 路径覆盖原占位，且 messages 抛错时安全降级、getSessionDeliverables 命中 knownAbs
  await svc.handleOpenFilePreview('/index.html');
  assert.equal(state.openFiles.length, 1);
  assert.ok(state.openFiles[0].preview?.unresolvedBaseWarning);

  const delivState = {
    ...state,
    openFiles: [],
    artifacts: [{ name: '/opt/data/out/art.html' }],
    activeFilePath: '',
  };
  Object.defineProperty(delivState, 'messages', {
    get() {
      throw new Error('corrupt messages');
    },
    configurable: true,
  });
  const delivSvc = createFileViewerService({
    getState: () => delivState,
    render: () => {},
    getDesktopApi: () => ({ readFile: async () => '<html>deliv</html>' }),
    getGatewayClient: () => null,
    safeCopyText: async () => true,
    t: (k) => k,
    getSessionDeliverables: () => [{ id: 'd1', path: '/opt/data/out/report.html', kind: 'html', name: 'report.html' }],
  });
  await delivSvc.handleOpenFilePreview('/report.html');
  assert.equal(delivState.activeFilePath, '/opt/data/out/report.html');
});

test('previewAssetCoordinator: 纯 failedRefs/纯内联/无变化 HTML 分支与 failedAssetCount 更新语义', async () => {
  const makeHarness = (html) => {
    let renderCalls = 0;
    const state = {
      openFiles: [{ id: 'f1', path: '/repo/page.html', content: html, source: 'local_fs' }],
      activeFocus: { type: 'session', sessionId: 's1' },
      activeSessionId: 's1',
      activeFilePath: '/repo/page.html',
      sessionCwds: { s1: '/repo' },
      fileTreeState: { status: 'ready', rootPath: '/repo', source: 'local_fs', nodes: [] },
      gatewayUrl: '',
      profileName: 'default',
      messages: [],
    };
    const coord = createPreviewAssetCoordinator({
      getState: () => state,
      render: () => {
        renderCalls += 1;
      },
      getDesktopApi: () => ({
        registerPreviewSession: async () => null,
        readFile: async (p) => (p === '/repo/ok.png' ? 'data:image/png;base64,UE5H' : null),
      }),
      getGatewayClient: () => null,
    });
    return { state, coord, getRenderCalls: () => renderCalls };
  };

  // Case A: 无资产引用 -> html 不变、inlinedCount=0、failedRefs=0，绝不覆写 preview 且不触发 render
  const noopCase = makeHarness('<html><body>plain</body></html>');
  await noopCase.coord.prepareOpenFilePreview('/repo/page.html');
  assert.equal(noopCase.state.openFiles[0].preview?.inlinedHtml, undefined);
  assert.equal(noopCase.getRenderCalls(), 0);

  // Case B: CSS url 拉取失败 -> html 与原文完全相同且 inlinedCount=0，但 failedRefs.length=1 必须写入 failedAssetCount=1
  const cssFailHtml = '<html><head><style>.x{background:url("./missing.png")}</style></head><body></body></html>';
  const failOnlyCase = makeHarness(cssFailHtml);
  await failOnlyCase.coord.prepareOpenFilePreview('/repo/page.html');
  assert.equal(failOnlyCase.state.openFiles[0].preview?.inlinedHtml, cssFailHtml);
  assert.equal(failOnlyCase.state.openFiles[0].preview?.failedAssetCount, 1);
  assert.equal(failOnlyCase.getRenderCalls(), 1);

  // Case C: 全部内联成功 -> failedAssetCount 为 undefined 且更新 inlinedHtml
  const okHtml = '<html><head><style>.x{background:url("./ok.png")}</style></head><body></body></html>';
  const okCase = makeHarness(okHtml);
  await okCase.coord.prepareOpenFilePreview('/repo/page.html');
  assert.ok(okCase.state.openFiles[0].preview?.inlinedHtml?.includes('data:image/png;base64,UE5H'));
  assert.equal(okCase.state.openFiles[0].preview?.failedAssetCount, undefined);
  assert.equal(okCase.getRenderCalls(), 1);
});
