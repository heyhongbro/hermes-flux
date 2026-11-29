/**
 * 账2：openFile.origin 来源上下文固化、复合键 tabKey 与跨网关作用域单测
 * (packages/desktop/__tests__/unit/openFileOriginScope.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createFileViewerService } from '../../dist/renderer/services/fileViewerService.mjs';
import {
  capturePreviewEntryOrigin,
  collectScopedKnownAbsolutePaths,
  collectScopedSessionFallbackPaths,
  createFileViewerScopeStore,
  findScopedActiveOpenFile,
  findScopedOpenFileByKeyOrPath,
  needsPreviewPreparation,
  resolveConversationScopeKey,
} from '../../dist/renderer/services/fileViewerScope.mjs';
import { syncInspectorFilesHost } from '../../dist/renderer/inspectorDomHelper.mjs';
import { createPreviewAssetCoordinator } from '../../dist/renderer/services/previewAssetCoordinator.mjs';
import {
  createMediaResolver,
  createSessionDeliverableCoordinator,
} from '../../dist/renderer/services/mediaResolver.mjs';
import { resolveScopedMediaProfile } from '../../dist/renderer/services/mediaScope.mjs';

async function flushMicrotasks() {
  for (let i = 0; i < 40; i += 1) {
    await Promise.resolve();
  }
}

test('TC-201 & TC-204: handleOpenFilePreview 入口同步捕获 origin 快照（storedId 禁止 liveId，await 期间切网关不串味）', async () => {
  let releaseRead;
  const readGate = new Promise((resolve) => {
    releaseRead = resolve;
  });

  const gatewayUrlLookups = [];
  const state = {
    inspectorCollapsed: true,
    inspectorFullscreen: false,
    activeInspectorTab: 'files',
    activeFilePath: '',
    activeFileTabKey: '',
    fileViewMode: 'raw',
    fileShowLineNumbers: false,
    fileSearchOpen: false,
    fileSearchQuery: '',
    openFiles: [],
    artifacts: [],
    gatewayUrl: 'http://127.0.0.1:9119',
    activeGatewayId: 'gateway1',
    gatewayCount: 2,
    gatewayConnected: true,
    profileName: 'default',
    activeFocus: { type: 'bot', botName: 'bot-gw1', gatewayId: 'gateway1' },
    activeSessionId: 'stored-sess-1',
    activeLiveSessionId: 'live-sess-999',
    sessionCwds: { 'gateway1::stored-sess-1': '/opt/gw1' },
    sessions: [
      { id: 'stored-sess-1', botName: 'bot-gw1', gatewayId: 'gateway1', cwd: '/opt/gw1' },
      { id: 'stored-sess-2', botName: 'newmediaboy', gatewayId: 'gateway2', cwd: '/opt/gw2' },
    ],
    messages: [],
    rightPodMode: { kind: 'closed' },
    fileTreeState: { status: 'idle' },
  };

  const service = createFileViewerService({
    getState: () => state,
    render: () => {},
    getDesktopApi: () => ({
      httpProxy: async ({ baseUrl }) => {
        await readGate;
        return { text: `content from ${baseUrl}` };
      },
      registerPreviewSession: async () => null,
    }),
    getGatewayClient: () => null,
    getGatewayUrlForGateway: (gwId) => {
      gatewayUrlLookups.push(gwId);
      if (gwId === 'gateway1') return 'http://127.0.0.1:9119';
      if (gwId === 'gateway2') return 'http://127.0.0.1:9120';
      return '';
    },
    safeCopyText: async () => true,
    t: (k) => k,
  });

  const pendingOpen = service.handleOpenFilePreview('/opt/gw1/report.md');

  // 在 await 解析文件内容期间，用户切换到了 gateway2 和另一个会话并同步作用域
  state.activeGatewayId = 'gateway2';
  state.gatewayUrl = 'http://127.0.0.1:9120';
  state.activeFocus = { type: 'bot', botName: 'newmediaboy', gatewayId: 'gateway2' };
  state.activeSessionId = 'stored-sess-2';
  state.activeLiveSessionId = 'live-sess-888';
  service.syncConversationScope();

  releaseRead();
  await pendingOpen;

  // 新会话页签不得被延迟完成的旧请求污染
  assert.equal(state.openFiles.length, 0, 'TC-201: 切走后延迟完成的文件必须暂存到原会话桶，不得污染当前聚焦会话');

  // 切回原 gateway1 会话并同步作用域，恢复已暂存的文件与 origin
  state.activeGatewayId = 'gateway1';
  state.gatewayUrl = 'http://127.0.0.1:9119';
  state.activeFocus = { type: 'bot', botName: 'bot-gw1', gatewayId: 'gateway1' };
  state.activeSessionId = 'stored-sess-1';
  state.activeLiveSessionId = 'live-sess-999';
  service.syncConversationScope();

  assert.equal(state.openFiles.length, 1);
  const opened = state.openFiles[0];
  assert.equal(opened.tabKey, 'gateway1::/opt/gw1/report.md');
  assert.deepEqual(opened.origin, {
    gatewayId: 'gateway1',
    gatewayUrl: 'http://127.0.0.1:9119',
    profile: 'bot-gw1',
    sessionId: 'stored-sess-1',
  });
  assert.notEqual(opened.origin.sessionId, 'live-sess-999', 'TC-204: 严禁把 liveId 写入 origin.sessionId');
  assert.equal(gatewayUrlLookups[0], 'gateway1');
});

test('TC-202 & TC-203: prepareOpenFilePreview 优先消费 openFile.origin，旧快照缺失时安全回退当前聚焦网关', async () => {
  const registeredPayloads = [];
  const gatewayUrlArgs = [];

  const state = {
    openFiles: [
      {
        path: '/opt/gw1/app/index.html',
        tabKey: 'gateway1::/opt/gw1/app/index.html',
        content: '<html><body><img src="./a.png"></body></html>',
        source: 'gateway_api',
        origin: {
          gatewayId: 'gateway1',
          gatewayUrl: 'http://127.0.0.1:9119',
          profile: 'default',
          sessionId: 'stored-gw1',
        },
      },
      {
        path: '/opt/gw2/legacy/doc.html',
        content: '<html><body><p>legacy</p></body></html>',
        source: 'gateway_api',
      },
    ],
    activeFilePath: '/opt/gw2/legacy/doc.html',
    gatewayUrl: 'http://127.0.0.1:9120',
    activeGatewayId: 'gateway2',
    activeFocus: { type: 'bot', botName: 'newmediaboy', gatewayId: 'gateway2' },
    activeSessionId: 'stored-gw2',
    profileName: 'newmediaboy',
    sessionCwds: { 'stored-gw2': '/opt/gw2' },
    messages: [],
  };

  const coordinator = createPreviewAssetCoordinator({
    getState: () => state,
    render: () => {},
    getDesktopApi: () => ({
      registerPreviewSession: async (opts) => {
        registeredPayloads.push(opts);
        return {
          token: `tok-${registeredPayloads.length}`,
          entryUrl: `hermes-preview://tok-${registeredPayloads.length}.preview/index.html`,
        };
      },
      revokePreviewSession: async () => {},
    }),
    getGatewayClient: () => null,
    getGatewayUrlForGateway: (gwId) => {
      gatewayUrlArgs.push(gwId);
      if (gwId === 'gateway1') return 'http://127.0.0.1:9119';
      if (gwId === 'gateway2') return 'http://127.0.0.1:9120';
      return '';
    },
  });

  // TC-202: 当前已聚焦 gateway2，但准备 gateway1::/opt/gw1/app/index.html 时仍必须解析 gateway1
  await coordinator.prepareOpenFilePreview('gateway1::/opt/gw1/app/index.html');
  assert.equal(gatewayUrlArgs.includes('gateway1'), true, 'TC-202: getGatewayUrlForGateway 入参必须为 gateway1');
  assert.equal(registeredPayloads.length, 1);
  assert.equal(registeredPayloads[0].gatewayUrl, 'http://127.0.0.1:9119');
  assert.equal(registeredPayloads[0].profile, 'default');
  assert.equal(registeredPayloads[0].sessionId, 'stored-gw1');

  // TC-203: 无 origin 旧快照安全回退当前聚焦网关（gateway2），不抛错
  await coordinator.prepareOpenFilePreview('/opt/gw2/legacy/doc.html');
  assert.equal(registeredPayloads.length, 2);
  assert.equal(registeredPayloads[1].gatewayUrl, 'http://127.0.0.1:9120');
  assert.equal(registeredPayloads[1].profile, 'newmediaboy');
  assert.equal(registeredPayloads[1].sessionId, 'stored-gw2');
});

test('TC-205 & TC-206: 双网关打开同路径生成独立 tabKey 互不覆盖，closeFileTab(tabKey1) 仅关闭指定网关页签', async () => {
  const revokedTokens = [];
  const state = {
    inspectorCollapsed: true,
    inspectorFullscreen: false,
    activeInspectorTab: 'files',
    activeFilePath: '',
    activeFileTabKey: '',
    fileViewMode: 'raw',
    fileShowLineNumbers: false,
    fileSearchOpen: false,
    fileSearchQuery: '',
    openFiles: [],
    artifacts: [],
    gatewayUrl: 'http://127.0.0.1:9119',
    activeGatewayId: 'gateway1',
    gatewayCount: 2,
    gatewayConnected: true,
    profileName: 'default',
    activeFocus: { type: 'session', sessionId: 's1', gatewayId: 'gateway1' },
    activeSessionId: 's1',
    sessionCwds: { 'gateway1::s1': '/opt/app', 'gateway2::s2': '/opt/app' },
    sessions: [
      { id: 's1', botName: 'bot1', gatewayId: 'gateway1', cwd: '/opt/app' },
      { id: 's2', botName: 'bot2', gatewayId: 'gateway2', cwd: '/opt/app' },
    ],
    messages: [],
    rightPodMode: { kind: 'closed' },
    fileTreeState: { status: 'idle' },
  };

  let tokenSeq = 0;
  const service = createFileViewerService({
    getState: () => state,
    render: () => {},
    getDesktopApi: () => ({
      httpProxy: async ({ baseUrl }) => ({ text: `<html><body>${baseUrl}</body></html>` }),
      registerPreviewSession: async (opts) => {
        tokenSeq += 1;
        return {
          token: `tok-${tokenSeq}`,
          entryUrl: `hermes-preview://tok-${tokenSeq}.preview/a.html?gw=${encodeURIComponent(opts.gatewayUrl || '')}`,
        };
      },
      revokePreviewSession: async (tok) => {
        revokedTokens.push(tok);
      },
    }),
    getGatewayClient: () => null,
    getGatewayUrlForGateway: (gwId) => (gwId === 'gateway1' ? 'http://gw1:9119' : 'http://gw2:9120'),
    safeCopyText: async () => true,
    t: (k) => k,
  });

  await service.handleOpenFilePreview('/opt/app/a.html');
  await flushMicrotasks();
  assert.equal(state.openFiles.length, 1);
  assert.equal(state.openFiles[0].tabKey, 'gateway1::/opt/app/a.html');
  const gw1Content = state.openFiles[0].content;

  // 切换到 gateway2/s2：当前展示的 openFiles/artifacts 必须隔离清空，再打开同路径 /opt/app/a.html
  state.activeGatewayId = 'gateway2';
  state.gatewayUrl = 'http://gw2:9120';
  state.activeFocus = { type: 'session', sessionId: 's2', gatewayId: 'gateway2' };
  state.activeSessionId = 's2';
  service.syncConversationScope();
  assert.equal(state.openFiles.length, 0, 'TC-205: 切换会话作用域后旧会话 openFiles 必须隔离暂存');

  await service.handleOpenFilePreview('/opt/app/a.html');
  await flushMicrotasks();

  assert.equal(state.openFiles.length, 1, 'TC-205: gateway2 当前会话只展示自己的页签');
  assert.equal(state.openFiles[0].tabKey, 'gateway2::/opt/app/a.html');
  assert.notEqual(state.openFiles[0].content, gw1Content);

  // 切回 gateway1/s1：仅恢复 gateway1 的页签并保留各自 tabKey 焦点
  state.activeGatewayId = 'gateway1';
  state.gatewayUrl = 'http://gw1:9119';
  state.activeFocus = { type: 'session', sessionId: 's1', gatewayId: 'gateway1' };
  state.activeSessionId = 's1';
  service.syncConversationScope();
  await flushMicrotasks();

  assert.equal(state.openFiles.length, 1);
  assert.equal(state.openFiles[0].tabKey, 'gateway1::/opt/app/a.html');
  service.switchFileTab('gateway1::/opt/app/a.html');
  assert.equal(state.activeFileTabKey, 'gateway1::/opt/app/a.html');

  // TC-206: 关闭 gateway1 的 tab 仅吊销 gateway1 的 token，再切回 gateway2 仍独立保留其 tab
  service.closeFileTab('gateway1::/opt/app/a.html');
  assert.equal(state.openFiles.length, 0);
  assert.deepEqual(revokedTokens, ['tok-1']);

  state.activeGatewayId = 'gateway2';
  state.gatewayUrl = 'http://gw2:9120';
  state.activeFocus = { type: 'session', sessionId: 's2', gatewayId: 'gateway2' };
  state.activeSessionId = 's2';
  service.syncConversationScope();
  await flushMicrotasks();
  assert.equal(state.openFiles.length, 1);
  assert.equal(state.openFiles[0].tabKey, 'gateway2::/opt/app/a.html');
  assert.equal(state.activeFileTabKey, 'gateway2::/opt/app/a.html');
});

test('TC-207 & TC-208: downloadFile 与 toggleDirectory 使用来源 gatewayId 解析地址与 client，不读陈旧 state.gatewayUrl', async () => {
  const savedPayloads = [];
  const gatewayUrlCalls = [];
  const clientCalls = [];
  const rpcRequests = [];

  const gw1Client = {
    call: async (method, params) => {
      rpcRequests.push({ gw: 'gateway1', method, params });
      return { items: [{ text: '/opt/gw1/sub/file.txt' }] };
    },
  };
  const gw2Client = {
    call: async (method, params) => {
      rpcRequests.push({ gw: 'gateway2', method, params });
      return { items: [{ text: '/opt/gw2/sub/wrong.txt' }] };
    },
  };

  const state = {
    inspectorCollapsed: false,
    inspectorFullscreen: false,
    activeInspectorTab: 'preview',
    activeFilePath: '/opt/gw1/bin/data.bin',
    activeFileTabKey: 'gateway1::/opt/gw1/bin/data.bin',
    fileViewMode: 'raw',
    fileShowLineNumbers: false,
    fileSearchOpen: false,
    fileSearchQuery: '',
    openFiles: [
      {
        path: '/opt/gw1/bin/data.bin',
        tabKey: 'gateway1::/opt/gw1/bin/data.bin',
        content: '',
        isBinary: true,
        source: 'gateway_api',
        origin: {
          gatewayId: 'gateway1',
          gatewayUrl: 'http://127.0.0.1:9119',
          profile: 'arch',
          sessionId: 'stored-gw1',
        },
      },
    ],
    artifacts: [],
    gatewayUrl: 'http://127.0.0.1:9999-stale',
    activeGatewayId: 'gateway2',
    activeFocus: { type: 'bot', botName: 'newmediaboy', gatewayId: 'gateway2' },
    activeSessionId: 'stored-gw2',
    profileName: 'newmediaboy',
    sessionCwds: {},
    messages: [],
    rightPodMode: { kind: 'files', returnTo: 'closed' },
    fileTreeExpandedPaths: [],
    fileTreeState: {
      status: 'ready',
      rootPath: '/opt/gw1',
      source: 'gateway_api',
      nodes: [{ name: 'sub', path: '/opt/gw1/sub', isDirectory: true, childrenLoaded: false }],
    },
  };

  const service = createFileViewerService({
    getState: () => state,
    render: () => {},
    getDesktopApi: () => ({
      saveFile: async (payload) => {
        savedPayloads.push(payload);
        return { success: true };
      },
      httpProxy: async ({ baseUrl }) => {
        savedPayloads.push({ dirBaseUrl: baseUrl });
        return { items: [{ name: 'file.txt', path: '/opt/gw1/sub/file.txt', isDirectory: false }] };
      },
    }),
    getGatewayClient: () => gw2Client,
    getClientForGateway: (gwId) => {
      clientCalls.push(gwId);
      if (gwId === 'gateway1') return gw1Client;
      if (gwId === 'gateway2') return gw2Client;
      return null;
    },
    getGatewayUrlForGateway: (gwId) => {
      gatewayUrlCalls.push(gwId);
      if (gwId === 'gateway1') return 'http://127.0.0.1:9119';
      if (gwId === 'gateway2') return 'http://127.0.0.1:9120';
      return '';
    },
    safeCopyText: async () => true,
    t: (k) => k,
  });

  // TC-207: 当前聚焦 gateway2，但 downloadFile 必须发往 gateway1
  await service.downloadFile('gateway1::/opt/gw1/bin/data.bin');
  assert.equal(savedPayloads.length, 1);
  assert.ok(savedPayloads[0].remoteUrl.startsWith('http://127.0.0.1:9119/'));
  assert.ok(savedPayloads[0].remoteUrl.includes('profile=arch'));
  assert.ok(savedPayloads[0].remoteUrl.includes('session_id=stored-gw1'));
  assert.equal(gatewayUrlCalls.includes('gateway1'), true);

  // TC-208: 切回 gateway1 加载文件树后，再切到 gateway2 展开目录，toggleDirectory 仍使用 gateway1 而非 state.gatewayUrl
  state.activeGatewayId = 'gateway1';
  state.activeFocus = { type: 'session', sessionId: 'stored-gw1', gatewayId: 'gateway1' };
  state.activeSessionId = 'stored-gw1';
  state.sessionCwds = { 'stored-gw1': '/opt/gw1' };
  await service.loadFileTree(true);

  state.activeGatewayId = 'gateway2';
  state.activeFocus = { type: 'bot', botName: 'newmediaboy', gatewayId: 'gateway2' };
  state.activeSessionId = 'stored-gw2';
  state.gatewayUrl = 'http://127.0.0.1:9999-stale';
  state.fileTreeExpandedPaths = [];
  state.fileTreeState = {
    status: 'ready',
    rootPath: '/opt/gw1',
    source: 'gateway_api',
    nodes: [{ name: 'sub', path: '/opt/gw1/sub', isDirectory: true, childrenLoaded: false }],
  };

  savedPayloads.length = 0;
  await service.toggleDirectory('/opt/gw1/sub');
  assert.equal(
    savedPayloads.some((p) => p.dirBaseUrl === 'http://127.0.0.1:9119'),
    true,
    'TC-208: toggleDirectory 必须请求 gateway1，禁止使用陈旧 state.gatewayUrl',
  );
  assert.equal(
    savedPayloads.some((p) => String(p.dirBaseUrl || '').includes('9999-stale')),
    false,
  );
  assert.equal(clientCalls.includes('gateway1'), true);
  assert.equal(
    rpcRequests.some((r) => r.gw === 'gateway2'),
    false,
    'toggleDirectory 不得误用 gateway2 client',
  );
});

test('TC-209: resolveScopedMediaProfile 显式 scope 优先且禁止回读 state.activeFocus；bindMarkdownContainer 透传 origin scope', async () => {
  const state = {
    activeFocus: { type: 'bot', botName: 'newmediaboy', gatewayId: 'gateway2' },
    activeGatewayId: 'gateway2',
    gatewayUrl: 'http://127.0.0.1:9120',
    profileName: 'newmediaboy',
    activeSessionId: 'sess-gw2',
    gatewayCount: 2,
    profiles: [
      { name: 'default', gatewayId: 'gateway1' },
      { name: 'newmediaboy', gatewayId: 'gateway2' },
    ],
    sessions: [],
    openFiles: [
      {
        path: '/opt/gw1/docs/readme.md',
        tabKey: 'gateway1::/opt/gw1/docs/readme.md',
        content: '# Readme\n![chart](./chart.png)',
        origin: {
          gatewayId: 'gateway1',
          gatewayUrl: 'http://127.0.0.1:9119',
          profile: 'default',
          sessionId: 'sess-gw1',
        },
      },
    ],
    messages: [],
  };

  // TC-209: 显式 scope.profile='default' 必须直接消费 scope.profile，禁止回读 state.activeFocus.botName
  assert.equal(resolveScopedMediaProfile(state, { profile: 'default' }), 'default');
  assert.equal(resolveScopedMediaProfile(state, { gatewayId: 'gateway1', profile: '' }), undefined);

  // resolveMediaUrl 消费显式 scope
  const proxyRequests = [];
  const mediaResolver = createMediaResolver({
    getState: () => state,
    getGatewayClient: () => null,
    getGatewayUrlForGateway: (gwId) => (gwId === 'gateway1' ? 'http://127.0.0.1:9119' : 'http://127.0.0.1:9120'),
    getDesktopApi: () => ({
      httpProxy: async (opts) => {
        proxyRequests.push(opts);
        return 'data:image/png;base64,QUFB';
      },
    }),
  });

  const resolvedScoped = await mediaResolver.resolveMediaUrl('/opt/gw1/docs/chart.png', {
    gatewayId: 'gateway1',
    gatewayUrl: 'http://127.0.0.1:9119',
    profile: 'default',
    sessionId: 'sess-gw1',
  });
  assert.equal(resolvedScoped, 'data:image/png;base64,QUFB');
  assert.equal(proxyRequests.length, 1);
  assert.equal(proxyRequests[0].baseUrl, 'http://127.0.0.1:9119');
  assert.ok(proxyRequests[0].path.includes('profile=default'));
  assert.ok(proxyRequests[0].path.includes('session_id=sess-gw1'));
  assert.equal(proxyRequests[0].path.includes('newmediaboy'), false);

  // bindMarkdownContainer 透传 openFile.origin 作用域到 resolveMediaUrl
  const passedScopes = [];
  const coord = createPreviewAssetCoordinator({
    getState: () => state,
    render: () => {},
    getDesktopApi: () => undefined,
    getGatewayClient: () => null,
    resolveMediaUrl: async (_path, scope) => {
      passedScopes.push(scope);
      return 'data:image/png;base64,QUFB';
    },
  });

  const imgAttrs = new Map([['data-preview-asset-path', '/opt/gw1/docs/chart.png']]);
  const imgNode = {
    tagName: 'IMG',
    classList: { add: () => {}, remove: () => {}, has: () => false },
    getAttribute: (k) => (imgAttrs.has(k) ? imgAttrs.get(k) : null),
    setAttribute: (k, v) => imgAttrs.set(k, v),
  };
  const mdEl = {
    isConnected: true,
    getAttribute: (k) => {
      if (k === 'data-doc-tab-key') return 'gateway1::/opt/gw1/docs/readme.md';
      if (k === 'data-doc-path') return '/opt/gw1/docs/readme.md';
      return null;
    },
    querySelectorAll: (sel) => (sel === '[data-preview-asset-path]' ? [imgNode] : []),
    onclick: null,
  };
  coord.bindMarkdownContainer(mdEl);
  await flushMicrotasks();

  assert.equal(passedScopes.length, 1);
  assert.deepEqual(passedScopes[0], {
    gatewayId: 'gateway1',
    gatewayUrl: 'http://127.0.0.1:9119',
    profile: 'default',
    sessionId: 'sess-gw1',
  });

  // deliverableCoordinator.computeScopeKey 纳入 activeFocus?.gatewayId
  const delivCoord = createSessionDeliverableCoordinator({
    getState: () => state,
    getDesktopApi: () => ({
      httpProxy: async () => ({}),
    }),
    onVerifiedPathsUpdated: () => {},
  });
  // 切换 activeFocus.gatewayId 时（即使 activeGatewayId 未变），scopeKey 必须感知变化并清空旧校验态
  state.activeGatewayId = '';
  state.gatewayUrl = '';
  state.activeFocus = { type: 'session', sessionId: 'sess-shared', gatewayId: 'gateway1' };
  state.activeSessionId = 'sess-shared';
  assert.deepEqual(delivCoord.getVerifiedPaths(), []);
  state.activeFocus = { type: 'session', sessionId: 'sess-shared', gatewayId: 'gateway2' };
  assert.deepEqual(delivCoord.getVerifiedPaths(), []);
});

test('TC-210: fileViewerScope 同网关 Session1/Session2 桶隔离、rekeyScope、dropScope、LRU 24 上限吊销与 syncInspectorFilesHost', async () => {
  const revoked = [];
  const state = {
    inspectorCollapsed: false,
    inspectorFullscreen: false,
    activeInspectorTab: 'preview',
    activeFilePath: '',
    activeFileTabKey: '',
    fileViewMode: 'raw',
    fileShowLineNumbers: false,
    fileSearchOpen: false,
    fileSearchQuery: '',
    openFiles: [],
    artifacts: [],
    gatewayUrl: 'http://gw1:9119',
    activeGatewayId: 'gateway1',
    gatewayCount: 2,
    gatewayConnected: true,
    profileName: 'bot-a',
    activeFocus: { type: 'session', sessionId: 'sess-1', gatewayId: 'gateway1' },
    activeSessionId: 'sess-1',
    sessionCwds: { 'gateway1::sess-1': '/opt/s1', 'gateway1::sess-2': '/opt/s2' },
    sessions: [
      { id: 'sess-1', botName: 'bot-a', gatewayId: 'gateway1', cwd: '/opt/s1' },
      { id: 'sess-2', botName: 'bot-a', gatewayId: 'gateway1', cwd: '/opt/s2' },
    ],
    messages: [],
    rightPodMode: { kind: 'files', returnTo: 'closed' },
    fileTreeState: { status: 'idle' },
  };

  let tokIdx = 0;
  const svc = createFileViewerService({
    getState: () => state,
    render: () => {},
    getDesktopApi: () => ({
      httpProxy: async ({ path: ep }) => ({ text: `<html><body>${ep}</body></html>` }),
      registerPreviewSession: async () => {
        tokIdx += 1;
        return { token: `t-sess-${tokIdx}`, entryUrl: `hermes-preview://t-sess-${tokIdx}.preview/index.html` };
      },
      revokePreviewSession: async (tok) => revoked.push(tok),
    }),
    getGatewayClient: () => null,
    getGatewayUrlForGateway: () => 'http://gw1:9119',
    safeCopyText: async () => true,
    t: (k) => k,
  });

  // 同网关 sess-1 打开文件 -> 切入 sess-2 -> 隔离并打开 sess-2 文件 -> 切回 sess-1 自动恢复
  await svc.handleOpenFilePreview('/opt/s1/one.html');
  await flushMicrotasks();
  assert.equal(state.openFiles.length, 1);
  assert.equal(state.artifacts.length, 1);

  state.activeFocus = { type: 'session', sessionId: 'sess-2', gatewayId: 'gateway1' };
  state.activeSessionId = 'sess-2';
  svc.syncConversationScope();
  assert.equal(state.openFiles.length, 0);
  assert.equal(state.artifacts.length, 0);

  await svc.handleOpenFilePreview('/opt/s2/two.html');
  await flushMicrotasks();
  assert.equal(state.openFiles[0].path, '/opt/s2/two.html');

  state.activeFocus = { type: 'session', sessionId: 'sess-1', gatewayId: 'gateway1' };
  state.activeSessionId = 'sess-1';
  svc.syncConversationScope();
  assert.equal(state.openFiles[0].path, '/opt/s1/one.html');

  // Bot -> Forever Chat rekeyConversationScope 迁移激活态与预览代币，不丢失当前打开文件
  state.activeFocus = { type: 'bot', botName: 'bot-a', gatewayId: 'gateway1' };
  state.activeSessionId = '';
  svc.syncConversationScope();
  await svc.handleOpenFilePreview('/opt/bot/readme.md');
  assert.equal(resolveConversationScopeKey(state), 'gateway1::bot:bot-a');
  state.activeSessionId = 'fc-bot-a';
  svc.rekeyConversationScope('gateway1::bot:bot-a', 'gateway1::session:fc-bot-a');
  assert.equal(resolveConversationScopeKey(state), 'gateway1::session:fc-bot-a');
  assert.equal(state.openFiles[0].path, '/opt/bot/readme.md');

  // dropConversationScope 吊销当前/暂存作用域 token 并清空
  revoked.length = 0;
  svc.dropConversationScope('gateway1::session:sess-1');
  state.activeFocus = { type: 'session', sessionId: 'sess-1', gatewayId: 'gateway1' };
  state.activeSessionId = 'sess-1';
  svc.syncConversationScope();
  assert.equal(state.openFiles.length, 0);
  assert.ok(revoked.includes('t-sess-1'));

  // 直接测试 scopeStore LRU 24 上限淘汰及群聊/跨网关采集器分支
  const storeRevoked = [];
  const store = createFileViewerScopeStore({ revokeToken: (tok) => storeRevoked.push(tok) });
  store.ensureInitialized('gw1::session:s0');
  for (let i = 0; i <= 25; i += 1) {
    state.activeFocus = { type: 'session', sessionId: `lru-${i}`, gatewayId: 'gateway1' };
    state.activeSessionId = `lru-${i}`;
    state.openFiles = [{ path: `/f/${i}.html`, content: '<b>x</b>', preview: { previewToken: `lru-tok-${i}` } }];
    state.artifacts = [];
    store.syncConversationScope(state);
  }
  assert.ok(storeRevoked.length >= 1, 'LRU 超出 24 个作用域后必须主动吊销最久未用预览 token');

  const groupKey = resolveConversationScopeKey({
    activeGatewayId: 'gw2',
    activeSessionId: '',
    activeFocus: { type: 'group', roomId: 'room-9', gatewayId: 'gw2' },
  });
  assert.equal(groupKey, 'gw2::group:room-9');

  // collectScopedSessionFallbackPaths / collectScopedKnownAbsolutePaths 严禁收进他网关消息或文件
  const filteredPaths = collectScopedSessionFallbackPaths(
    {
      activeGatewayId: 'gateway1',
      gatewayCount: 2,
      activeFocus: { type: 'session', sessionId: 's1', gatewayId: 'gateway1' },
      openFiles: [
        { path: '/gw1/open.ts', origin: { gatewayId: 'gateway1', gatewayUrl: '', profile: '' }, content: '' },
        { path: '/gw2/leak.ts', origin: { gatewayId: 'gateway2', gatewayUrl: '', profile: '' }, content: '' },
      ],
      messages: [
        { id: 'm1', gatewayId: 'gateway1', toolCalls: [{ name: 'write_file', args: { path: '/gw1/written.ts' } }] },
        { id: 'm2', gatewayId: 'gateway2', toolCalls: [{ name: 'write_file', args: { path: '/gw2/secret.ts' } }] },
      ],
    },
    'gateway1',
  );
  assert.deepEqual(filteredPaths, ['/gw1/open.ts', '/gw1/written.ts']);
  const knownAbs = collectScopedKnownAbsolutePaths(
    {
      activeGatewayId: 'gateway1',
      gatewayCount: 2,
      activeFocus: { type: 'session', sessionId: 's1', gatewayId: 'gateway1' },
      openFiles: [{ path: '/gw1/open.ts', origin: { gatewayId: 'gateway1', gatewayUrl: '', profile: '' }, content: '' }],
      artifacts: [
        { id: 'a1', name: '/gw1/art.html', gatewayId: 'gateway1' },
        { id: 'a2', name: '/gw2/other.html', gatewayId: 'gateway2' },
      ],
      messages: [],
    },
    [{ id: 'd1', path: '/gw1/deliv.html', gatewayId: 'gateway1' }, { id: 'd2', path: '/gw2/deliv.html', gatewayId: 'gateway2' }],
    'gateway1',
  );
  assert.deepEqual(knownAbs, ['/gw1/open.ts', '/gw1/art.html', '/gw1/deliv.html']);

  // syncInspectorFilesHost：收起或切离 files 模式时必须立刻清空 #flux-inspector-files-host
  const hostEl = { innerHTML: '<iframe>stale</iframe>', childElementCount: 1 };
  const fakeRoot = { querySelector: (sel) => (sel === '#flux-inspector-files-host' ? hostEl : null) };
  assert.equal(syncInspectorFilesHost(fakeRoot, { ...state, inspectorCollapsed: true }, 'files', '<iframe>stale</iframe>'), null);
  assert.equal(hostEl.innerHTML, '');
  hostEl.innerHTML = '<iframe>stale</iframe>';
  assert.equal(syncInspectorFilesHost(fakeRoot, { ...state, inspectorCollapsed: false }, 'status', '<iframe>stale</iframe>'), null);
  assert.equal(hostEl.innerHTML, '');
  assert.equal(syncInspectorFilesHost({ querySelector: () => null }, { ...state, inspectorCollapsed: false }, 'files', 'prev'), 'prev');

  // TC-211: P4 profileDefaultCwd 容器感知收敛（HTML Tier1 workspaceRoot 与 Markdown workspaceRoot）+ revoked/missingGateway 守卫
  const regWorkspaces = [];
  const revokedPreviewToks = [];
  let allowDefaultCwdFail = true;
  const p4State = {
    inspectorCollapsed: false,
    inspectorFullscreen: false,
    activeInspectorTab: 'files',
    activeFilePath: '',
    activeFileTabKey: '',
    fileViewMode: 'raw',
    fileShowLineNumbers: false,
    fileSearchOpen: false,
    fileSearchQuery: '',
    openFiles: [],
    artifacts: [],
    gatewayUrl: 'http://192.168.50.106:9119',
    activeGatewayId: 'gateway1',
    gatewayCount: 2,
    gatewayConnected: true,
    profileName: 'newmediaboy',
    activeFocus: { type: 'bot', botName: 'newmediaboy', gatewayId: 'gateway1' },
    activeSessionId: 'sess-nmb',
    sessionCwds: { 'gateway1::sess-nmb': '/opt/data/profiles/newmediaboy' },
    sessions: [{ id: 'sess-nmb', botName: 'newmediaboy', gatewayId: 'gateway1', cwd: '/opt/data/profiles/newmediaboy' }],
    projects: [{ id: 'p-unrelated', path: '/srv/other', gatewayId: 'gateway1', archived: false }],
    messages: [],
    rightPodMode: { kind: 'files', returnTo: 'closed' },
    fileTreeState: { status: 'idle' },
  };
  const p4Svc = createFileViewerService({
    getState: () => p4State,
    render: () => {},
    getDesktopApi: () => ({
      httpProxy: async ({ path: ep }) => {
        if (ep.startsWith('/api/fs/default-cwd')) {
          if (allowDefaultCwdFail) {
            allowDefaultCwdFail = false;
            throw new Error('transient default-cwd failure');
          }
          return { cwd: '/opt/data' };
        }
        return { text: '<html><body><img src="../brand/masthead.png"></body></html>' };
      },
      registerPreviewSession: async (opts) => {
        regWorkspaces.push(opts.workspaceRoot);
        return { token: 'tok-p4', entryUrl: 'hermes-preview://tok-p4.preview/drafts/post.html' };
      },
      revokePreviewSession: async (tok) => revokedPreviewToks.push(tok),
      saveFile: async () => ({ success: true }),
    }),
    getGatewayClient: () => null,
    getGatewayUrlForGateway: () => 'http://192.168.50.106:9119',
    safeCopyText: async () => true,
    t: (k) => k,
  });

  // 先触发一次 transient failure 不缓存空值，紧接再打开触发 P4 容器收敛 -> /opt/data/projects/mp-langchao
  await p4Svc.handleOpenFilePreview('/opt/data/projects/mp-langchao/drafts/2026-11-27-t3code-推送稿.html');
  await flushMicrotasks();
  allowDefaultCwdFail = false;
  await p4Svc.handleOpenFilePreview('/opt/data/projects/mp-langchao/drafts/post-2.html');
  await flushMicrotasks();
  assert.ok(regWorkspaces.includes('/opt/data/projects/mp-langchao'));

  // missingGatewayInMultiMode：无归属网关时禁止用错误网关打开本地/远程未知文件
  p4State.activeGatewayId = '';
  p4State.activeFocus = { type: 'session', sessionId: 'no-gw' };
  p4State.activeSessionId = 'no-gw';
  p4Svc.syncConversationScope();
  await p4Svc.handleOpenFilePreview('/opt/data/secret.md');
  assert.equal(p4State.openFiles[0]?.source, 'fallback');

  // downloadMedia 覆盖 blob / http / path+gatewayId 分支
  await p4Svc.downloadMedia({ src: 'blob:https://app/1', name: 'shot.png' });
  await p4Svc.downloadMedia({ src: 'https://cdn.example.com/v.mp4', name: 'v.mp4' });
  await p4Svc.downloadMedia({ src: '/opt/a/pic.png', path: '/opt/a/pic.png', gatewayId: 'gateway1' });
});

test('TC-212: fileViewerScope 全分支（needsPreviewPreparation、rekey 合并桶/链式别名、stashed 覆盖吊销、findScoped/mediaScope/Blob 导出）', async () => {
  // 1. needsPreviewPreparation 各文件类型与阻断态
  assert.equal(needsPreviewPreparation(undefined), false);
  assert.equal(needsPreviewPreparation({ path: '/a.html', isLoading: true, content: '' }), false);
  assert.equal(needsPreviewPreparation({ path: '/a.html', content: '<p>x</p>' }), true);
  assert.equal(needsPreviewPreparation({ path: '/a.html', content: '<p>x</p>', preview: { frameUrl: 'hermes-preview://t.preview/a.html' } }), false);
  assert.equal(needsPreviewPreparation({ path: '/a.svg', content: '<svg/>' }), true);
  assert.equal(needsPreviewPreparation({ path: '/a.svg', content: '<svg/>', preview: { inlinedImageUrl: 'data:image/svg+xml;base64,AA' } }), false);
  assert.equal(needsPreviewPreparation({ path: '/a.md', content: '# h' }), true);
  assert.equal(needsPreviewPreparation({ path: '/a.md', content: '# h', preview: { workspaceRoot: '/ws' } }), false);
  assert.equal(needsPreviewPreparation({ path: '/a.txt', content: 'plain' }), false);

  // 2. rekeyScope 链式别名、桶合并、stashed 更新吊销旧 token 与 stray 占位清理
  const tokRevoked = [];
  const previewRekeys = [];
  const store = createFileViewerScopeStore({
    revokeToken: (t) => tokRevoked.push(t),
    onRekeyPreviewScope: (f, t) => previewRekeys.push([f, t]),
  });
  const baseState = {
    activeGatewayId: 'gw1',
    gatewayCount: 2,
    activeFocus: { type: 'session', sessionId: 's-dest', gatewayId: 'gw1' },
    activeSessionId: 's-dest',
    activeFilePath: '/d.html',
    activeFileTabKey: 'gw1::/d.html',
    openFiles: [{ path: '/d.html', tabKey: 'gw1::/d.html', content: 'dest', origin: { gatewayId: 'gw1', gatewayUrl: '', profile: '' }, preview: { previewToken: 'tok-dest-old' } }],
    artifacts: [{ id: 'art-d', name: '/d.html', gatewayId: 'gw1' }],
  };
  store.ensureInitialized('gw1::session:s-dest');
  store.bumpOpenGeneration('gw1::bot:b1', 'gw1::/b.html');

  // 切换到 bot:b1 并打开一个文件，之后再切回 s-other；先暂存 bot:b1 再链式 rekey b0 -> b1 -> s-dest
  baseState.activeFocus = { type: 'bot', botName: 'b1', gatewayId: 'gw1' };
  baseState.activeSessionId = '';
  store.syncConversationScope(baseState);
  baseState.openFiles = [{ path: '/b.html', tabKey: 'gw1::/b.html', content: 'b1', origin: { gatewayId: 'gw1', gatewayUrl: '', profile: '' } }];
  baseState.artifacts = [{ id: 'art-d', name: '/d.html', gatewayId: 'gw1' }, { id: 'art-b', name: '/b.html', gatewayId: 'gw1' }];
  baseState.activeFilePath = '/b.html';

  store.rekeyScope(baseState, 'gw1::bot:b0', 'gw1::bot:b1');
  assert.equal(store.resolveCanonicalScopeKey('gw1::bot:b0'), 'gw1::bot:b1');
  store.rekeyScope(baseState, 'gw1::bot:b1', 'gw1::session:s-dest');
  assert.equal(store.resolveCanonicalScopeKey('gw1::bot:b0'), 'gw1::session:s-dest');
  assert.ok(baseState.openFiles.some((f) => f.path === '/d.html') && baseState.openFiles.some((f) => f.path === '/b.html'));

  // 切走 s-dest 后再覆盖 upsertResolvedInStashedScope（替换已存在文件并吊销旧 token）
  baseState.activeFocus = { type: 'session', sessionId: 's-other', gatewayId: 'gw1' };
  baseState.activeSessionId = 's-other';
  store.syncConversationScope(baseState);
  assert.equal(store.findOpenFileInScope(baseState, 'gw1::session:s-missing', '/none'), undefined);
  assert.equal(store.findOpenFileInScope(baseState, 'gw1::session:s-dest', '/d.html')?.path, '/d.html');
  store.upsertResolvedInStashedScope(
    baseState,
    'gw1::session:s-dest',
    { path: '/d.html', tabKey: 'gw1::/d.html', content: 'dest-v2', origin: { gatewayId: 'gw1', gatewayUrl: '', profile: '' }, preview: { previewToken: 'tok-dest-new' } },
    { id: 'art-d2', name: '/d.html', gatewayId: 'gw1' },
  );
  assert.ok(tokRevoked.includes('tok-dest-old'));

  // 同属 stashed 状态下的两个桶 rekey 合并 + dropScope 清理 stashed 桶
  baseState.activeFocus = { type: 'session', sessionId: 's-stashed-src', gatewayId: 'gw1' };
  baseState.activeSessionId = 's-stashed-src';
  store.syncConversationScope(baseState);
  baseState.openFiles = [{ path: '/src.md', tabKey: 'gw1::/src.md', content: 'hi' }];
  baseState.activeFocus = { type: 'session', sessionId: 's-other', gatewayId: 'gw1' };
  baseState.activeSessionId = 's-other';
  store.syncConversationScope(baseState);
  store.rekeyScope(baseState, 'gw1::session:s-stashed-src', 'gw1::session:s-dest');
  assert.equal(store.findOpenFileInScope(baseState, 'gw1::session:s-dest', '/src.md')?.path, '/src.md');
  store.dropScope(baseState, 'gw1::session:s-dest');
  assert.equal(store.findOpenFileInScope(baseState, 'gw1::session:s-dest', '/src.md'), undefined);

  // removeStrayFromActiveState + findScopedActiveOpenFile / findScopedOpenFileByKeyOrPath / capturePreviewEntryOrigin
  baseState.openFiles = [{ path: '/loading.ts', tabKey: 'gw1::/loading.ts', isLoading: true, content: '' }];
  baseState.activeFilePath = '/loading.ts';
  baseState.activeFileTabKey = 'gw1::/loading.ts';
  store.removeStrayFromActiveState(baseState, 'gw1::/loading.ts', '/loading.ts');
  assert.equal(baseState.openFiles.length, 0);

  const lookupState = {
    activeGatewayId: 'gw1',
    gatewayCount: 2,
    activeFocus: { type: 'session', sessionId: 's1', gatewayId: 'gw1' },
    activeSessionId: 's1',
    activeFilePath: '/shared.ts',
    activeFileTabKey: '',
    openFiles: [
      { path: '/shared.ts', tabKey: 'gw2::/shared.ts', content: '2', origin: { gatewayId: 'gw2', gatewayUrl: '', profile: '' } },
      { path: '/shared.ts', tabKey: 'gw1::/shared.ts', content: '1', origin: { gatewayId: 'gw1', gatewayUrl: '', profile: '' } },
    ],
  };
  assert.equal(findScopedOpenFileByKeyOrPath(lookupState, '/shared.ts')?.tabKey, 'gw1::/shared.ts');
  assert.equal(findScopedActiveOpenFile(lookupState)?.tabKey, 'gw1::/shared.ts');

  const capOrigin = capturePreviewEntryOrigin(
    {
      ...baseState,
      activeSessionId: 's1',
      activeFocus: { type: 'session', sessionId: 's1', gatewayId: 'gw1' },
      sessions: [{ id: 's1', botName: 'b-from-sess', gatewayId: 'gw1' }],
      profiles: [{ name: 'b-from-sess', gatewayId: 'gw1' }],
      profileName: 'other',
    },
    () => 'http://gw1:9119',
    { gatewayId: 'gw1', sessionId: 's1' },
  );
  assert.equal(capOrigin.origin.profile, 'b-from-sess');
  assert.equal(resolveScopedMediaProfile(
    { activeGatewayId: 'gw1', gatewayCount: 2, activeSessionId: 's1', profileName: 'b-gw2', sessions: [{ id: 's1', botName: 'b-from-sess', gatewayId: 'gw1' }], profiles: [] },
    { gatewayId: 'gw1', sessionId: 's1' },
  ), 'b-from-sess');

  // 3. previewAssetCoordinator: rekeyScope、非激活 scope 跳过 render、SVG/Markdown 分支及 Blob 下载 fallback
  let bgRenders = 0;
  let activeScope = 'gw1::session:s2';
  const bgTokensRevoked = [];
  const coord = createPreviewAssetCoordinator({
    getState: () => ({
      activeGatewayId: 'gw1',
      gatewayCount: 2,
      activeFocus: { type: 'session', sessionId: 's1', gatewayId: 'gw1' },
      activeSessionId: 's1',
      gatewayUrl: 'http://gw1:9119',
      profileName: 'nmb',
      openFiles: [
        { path: '/opt/data/projects/a/doc.md', tabKey: 'gw1::/opt/data/projects/a/doc.md', content: '# md', source: 'gateway_api', origin: { gatewayId: 'gw1', gatewayUrl: 'http://gw1:9119', profile: 'nmb', sessionId: 's1' } },
      ],
      sessions: [],
      projects: [],
      sessionCwds: {},
      messages: [],
    }),
    render: () => { bgRenders += 1; },
    getDesktopApi: () => ({
      httpProxy: async ({ path: ep }) => (ep.startsWith('/api/fs/default-cwd') ? { cwd: '/opt/data' } : null),
      registerPreviewSession: async () => ({ token: 'tok-bg', entryUrl: 'hermes-preview://tok-bg.preview/a.html' }),
      revokePreviewSession: async (t) => bgTokensRevoked.push(t),
    }),
    getGatewayClient: () => null,
    getActiveScopeKey: () => activeScope,
    resolveCanonicalScopeKey: (k) => k,
    findOpenFileInScope: (_s, k) => ({
      path: '/opt/data/projects/a/doc.md',
      tabKey: k,
      content: '# md',
      source: 'gateway_api',
      origin: { gatewayId: 'gw1', gatewayUrl: 'http://gw1:9119', profile: 'nmb', sessionId: 's1' },
    }),
  });
  await coord.prepareOpenFilePreview('gw1::/opt/data/projects/a/doc.md', 'gw1::session:s1');
  assert.equal(bgRenders, 0, '非激活作用域完成后绝不可触发当前视图 render');
  coord.rekeyScope('gw1::session:s1', 'gw1::session:s-rekeyed');
  coord.revokeToken('');
  coord.revokeAll();
});

test('TC-213: fileViewerTransfer DOM Blob 下载降级覆盖 html/json/md 与 media 无名兜底', async () => {
  const prevDoc = globalThis.document;
  const prevCreateUrl = globalThis.URL.createObjectURL;
  const prevRevokeUrl = globalThis.URL.revokeObjectURL;
  const downloads = [];
  globalThis.URL.createObjectURL = () => 'blob:mock-1';
  globalThis.URL.revokeObjectURL = () => {};
  globalThis.document = {
    getElementById: () => null,
    createElement: () => ({ href: '', download: '', click() { downloads.push({ href: this.href, download: this.download }); } }),
    body: { appendChild() {}, removeChild() {} },
  };
  try {
    const state = {
      activeGatewayId: 'gw1',
      gatewayUrl: 'http://gw1:9119',
      profileName: 'default',
      activeSessionId: 's1',
      activeFilePath: '/a/page.html',
      activeFileTabKey: 'gw1::/a/page.html',
      openFiles: [
        { path: '/a/page.html', tabKey: 'gw1::/a/page.html', content: '<h1>hi</h1>', source: 'local_fs' },
        { path: '/a/data.json', tabKey: 'gw1::/a/data.json', content: '{"a":1}', source: 'local_fs' },
        { path: '/a/note.md', tabKey: 'gw1::/a/note.md', content: '# note', source: 'local_fs' },
      ],
      artifacts: [],
    };
    const svc = createFileViewerService({
      getState: () => state,
      render: () => {},
      getDesktopApi: () => undefined,
      getGatewayClient: () => null,
      safeCopyText: async () => true,
      t: (k) => k,
    });
    await svc.downloadFile('gw1::/a/page.html');
    await svc.downloadFile('gw1::/a/data.json');
    await svc.downloadFile('gw1::/a/note.md');
    await svc.downloadMedia({ src: 'data:image/' });
    assert.deepEqual(downloads.map((d) => d.download), ['page.html', 'data.json', 'note.md', 'media']);
  } finally {
    globalThis.document = prevDoc;
    globalThis.URL.createObjectURL = prevCreateUrl;
    globalThis.URL.revokeObjectURL = prevRevokeUrl;
  }
});
