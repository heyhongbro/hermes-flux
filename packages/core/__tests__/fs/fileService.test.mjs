import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isImageExtension,
  isVideoExtension,
  isDirectVideoStreamUrl,
  detectMediaMimeFromRequestPath,
  isBinaryExtension,
  hasBinaryNullBytes,
  formatFileSize,
  decodeDataUrlUtf8,
  normalizeHttpBaseUrl,
  buildGatewayDownloadUrl,
  evaluateFilePreviewGuard,
  MAX_PREVIEW_FILE_BYTES,
  MAX_PREVIEW_IMAGE_BYTES,
  MAX_PREVIEW_VIDEO_BYTES,
  isSpaFallbackHtml,
  extractFileContentFromSessionTools,
  resolveFileContent,
} from '../../dist/fs/fileService.js';

test('Unified File Service (packages/core/src/fs/fileService.ts)', async (t) => {
  await t.test('isImageExtension detects image formats reliably', () => {
    assert.equal(isImageExtension('/path/to/diagram.png'), true);
    assert.equal(isImageExtension('https://example.com/photo.jpg?w=800'), true);
    assert.equal(isImageExtension('icon.svg#symbol'), true);
    assert.equal(isImageExtension('document.pdf'), false);
    assert.equal(isImageExtension('index.html'), false);
  });

  await t.test('extractFileContentFromSessionTools extracts from write_file toolCalls', () => {
    const messages = [
      {
        toolCalls: [
          {
            name: 'write_file',
            args: JSON.stringify({
              path: '/opt/data/projects/hermes-flux/docs/prototypes/desktop-v4-workspace.html',
              content: '<!DOCTYPE html><html><body><h1>Prototype</h1></body></html>',
            }),
          },
        ],
      },
    ];

    const content = extractFileContentFromSessionTools(
      '/opt/data/projects/hermes-flux/docs/prototypes/desktop-v4-workspace.html',
      messages
    );
    assert.ok(content?.includes('<h1>Prototype</h1>'));

    // Should also match by basename
    const contentByBaseName = extractFileContentFromSessionTools('desktop-v4-workspace.html', messages);
    assert.ok(contentByBaseName?.includes('<h1>Prototype</h1>'));
  });

  await t.test('resolveFileContent falls back gracefully with explicit source indicator', async () => {
    const result = await resolveFileContent('/remote/path/unknown.ts', {
      messages: [],
      fallbackNotice: 'CUSTOM_FALLBACK',
    });

    assert.equal(result.source, 'fallback');
    assert.equal(result.fromCache, false);
    assert.equal(result.content, 'CUSTOM_FALLBACK');
  });

  await t.test('resolveFileContent prioritizes session tool output before network', async () => {
    let mockPalCalled = false;
    const mockBridge = {
      getSystemInfo: async () => ({
        platform: 'windows',
        arch: 'x64',
        osVersion: '10',
        appVersion: '1.0.0',
        isDesktop: true,
        isMobile: false,
        isWeb: false,
      }),
      minimize: async () => {},
      maximize: async () => {},
      unmaximize: async () => {},
      close: async () => {},
      isMaximized: async () => false,
      onWindowStateChange: () => () => {},
      openExternal: async () => {},
      readFile: async () => {
        mockPalCalled = true;
        return 'DISK_CONTENT';
      },
    };

    const messages = [
      {
        toolCalls: [
          {
            name: 'write',
            args: { path: 'src/main.ts', content: 'SESSION_CONTENT' },
          },
        ],
      },
    ];

    const result = await resolveFileContent('src/main.ts', {
      messages,
      platformBridge: mockBridge,
    });

    assert.equal(result.source, 'session_tool');
    assert.equal(result.fromCache, true);
    assert.equal(result.content, 'SESSION_CONTENT');
    assert.equal(mockPalCalled, false, 'Should extract from session cache without hitting physical disk');
  });

  await t.test('isSpaFallbackHtml detects SPA Dashboard HTML and protects code files', () => {
    const dashboardHtml = `<!doctype html>
<html lang="en">
<head>
<title>Hermes Agent - Dashboard</title>
<script>window.__HERMES_DASHBOARD_EMBEDDED_CHAT__=true;</script>
<body><div id="root"></div></body>
</html>`;

    // .py file receiving dashboard html must be rejected
    assert.equal(isSpaFallbackHtml(dashboardHtml, '/opt/hermes/gateway/session_recovery.py'), true);
    assert.equal(isSpaFallbackHtml(dashboardHtml, 'methods_profiles.py'), true);

    // Genuine python code must NOT be flagged as SPA html
    const pythonCode = `import os\n\ndef recover_session(session_id: str):\n    return True\n`;
    assert.equal(isSpaFallbackHtml(pythonCode, 'session_recovery.py'), false);

    // Regular clean HTML prototype must NOT be rejected unless it is the dashboard itself
    const cleanHtml = `<!DOCTYPE html><html><body><h1>Prototype</h1></body></html>`;
    assert.equal(isSpaFallbackHtml(cleanHtml, 'prototype.html'), false);
  });

  await t.test('resolveFileContent strictly discards SPA fallback and isolates different python files', async () => {
    const dashboardHtml = `<!doctype html><html><head><title>Hermes Agent - Dashboard</title></head><body><div id="root"></div></body></html>`;

    // Simulate gateway returning SPA dashboard html for 404 endpoints
    const mockBridge = {
      httpProxy: async () => dashboardHtml,
    };

    const messages = [
      {
        toolCalls: [
          {
            name: 'read_file',
            args: { path: '/opt/hermes/gateway/methods_profiles.py' },
            output: 'class ProfileMethods:\n    def list_profiles(self):\n        return []',
          },
          {
            name: 'read_file',
            args: { path: '/opt/hermes/gateway/session_recovery.py', offset: 308, limit: 50 },
            output: '308: def perform_recovery():\n309:     print("recovering")\n',
          },
        ],
      },
    ];

    // 1. Requesting methods_profiles.py should return python code, NOT dashboard html
    const resProfiles = await resolveFileContent('/opt/hermes/gateway/methods_profiles.py', {
      messages,
      platformBridge: mockBridge,
    });
    assert.notEqual(resProfiles.content, dashboardHtml, 'Must not return SPA dashboard html');
    assert.ok(resProfiles.content.includes('class ProfileMethods'), 'Must return methods_profiles code');

    // 2. Requesting session_recovery.py should return session_recovery slice, NOT dashboard html and NOT methods_profiles code
    const resRecovery = await resolveFileContent('/opt/hermes/gateway/session_recovery.py', {
      messages,
      platformBridge: mockBridge,
    });
    assert.notEqual(resRecovery.content, dashboardHtml, 'Must not return SPA dashboard html');
    assert.ok(resRecovery.content.includes('def perform_recovery'), 'Must return session_recovery code');
    assert.ok(!resRecovery.content.includes('class ProfileMethods'), 'Must not leak another file code');
  });

  await t.test('extractFileContentFromSessionTools stitches multiple read slices into a unified file view', () => {
    // 模拟真实场景：文件有 300+ 行，智能体先后分两次读取了前 50 行和第 200~210 行
    const messages = [
      {
        toolCalls: [
          {
            name: 'read_file',
            args: { path: '/opt/hermes/gateway/session_recovery.py', offset: 1, limit: 50 },
            output: ' 1: import os\n 2: import sys\n 3: def initialize_recovery():\n 4:     pass\n',
          },
          {
            name: 'read_file',
            args: { path: '/opt/hermes/gateway/session_recovery.py', offset: 200, limit: 20 },
            output: '200: def perform_recovery(session_id: str):\n201:     return True\n',
          },
        ],
      },
    ];

    const stitched = extractFileContentFromSessionTools(
      '/opt/hermes/gateway/session_recovery.py',
      messages
    );

    assert.ok(stitched, 'Must stitch multiple slices together');
    // 必须保留第 1 行与开头代码，绝不能因为后面读了 200 行而丢失前 50 行！
    assert.ok(stitched.includes('import os'), 'Must preserve line 1 from first slice');
    assert.ok(stitched.includes('def initialize_recovery'), 'Must preserve early functions');
    // 同时也必须包含后置切片内容
    assert.ok(stitched.includes('def perform_recovery'), 'Must preserve line 200 from second slice');
    // 代码本身必须 100% 纯净，严禁注入虚假的中文伪代码占位符
    assert.ok(!stitched.includes('会话工具切片读取'), 'Must NOT inject fake placeholder comments into source code');
  });

  await t.test('extractFileContentFromSessionTools prioritizes full write over late read slices', () => {
    // 如果工具先全量写入了 300 行文件，后面虽有局部切片读取，也绝不能被切片覆盖
    const fullContent = 'import time\n\n' + Array.from({ length: 300 }, (_, i) => `def func_${i}(): pass`).join('\n');
    const messages = [
      {
        toolCalls: [
          {
            name: 'write_file',
            args: { path: 'full_module.py', content: fullContent },
          },
          {
            name: 'read_file',
            args: { path: 'full_module.py', offset: 200 },
            output: '200: def func_200(): pass\n201: def func_201(): pass\n',
          },
        ],
      },
    ];

    const extracted = extractFileContentFromSessionTools('full_module.py', messages);
    assert.equal(extracted, fullContent, 'Full write must take absolute priority over late slice');
    assert.ok(extracted.includes('func_0'), 'Must contain func_0 (line 1 area)');
  });

  await t.test('extractFileContentFromSessionTools preserves clean code without injecting fake notice comments', () => {
    // 场景：会话中只有第 200~210 行切片，输出格式保留真实行号，绝不强行注入伪代码注释行
    const messages = [
      {
        toolCalls: [
          {
            name: 'read_file',
            args: { path: 'late_only.py', offset: 200 },
            output: '200: def late_action():\n201:     return 42\n',
          },
        ],
      },
    ];

    const extracted = extractFileContentFromSessionTools('late_only.py', messages);
    assert.ok(extracted, 'Must extract slice');
    assert.ok(extracted.includes('200: def late_action'), 'Must preserve clean code with original line number');
    assert.ok(!extracted.includes('会话工具切片读取'), 'Must never inject fake notice comments into code');
  });

  await t.test('二进制与超大文件守卫、体积格式化、DataURL UTF-8 解码与下载链接构造', async () => {
    const savedWarn = console.warn;
    console.warn = () => {};
    try {
      // 1. 扩展名与空字节检测
      assert.equal(isBinaryExtension(''), false);
      assert.equal(isBinaryExtension('folder/'), false);
      assert.equal(isBinaryExtension('.gitignore'), false);
      assert.equal(isBinaryExtension('/opt/data/workspace/app.exe?dl=1'), true);
      assert.equal(isBinaryExtension('/opt/data/workspace/archive.tar.gz'), true);
      assert.equal(isBinaryExtension('/opt/data/workspace/logo.png'), false);

      assert.equal(hasBinaryNullBytes(''), false);
      assert.equal(hasBinaryNullBytes('plain utf8 text'), false);
      assert.equal(hasBinaryNullBytes('ELF\x00\x01binary'), true);

      // 2. formatFileSize 阶梯
      assert.equal(formatFileSize(undefined), '');
      assert.equal(formatFileSize(-1), '');
      assert.equal(formatFileSize(512), '512 B');
      assert.equal(formatFileSize(2048), '2.0 KB');
      assert.equal(formatFileSize(3 * 1024 * 1024), '3.0 MB');
      assert.equal(formatFileSize(2 * 1024 * 1024 * 1024), '2.00 GB');

      // 3. decodeDataUrlUtf8
      assert.equal(decodeDataUrlUtf8('plain'), null);
      assert.equal(decodeDataUrlUtf8('data:text/plain'), null);
      assert.equal(decodeDataUrlUtf8('data:text/plain,hello%20world'), 'hello world');
      assert.equal(decodeDataUrlUtf8('data:text/plain,%ZZ'), null);
      assert.equal(decodeDataUrlUtf8('data:text/plain;base64,' + Buffer.from('你好 Hermes').toString('base64')), '你好 Hermes');
      assert.equal(decodeDataUrlUtf8('data:text/plain;base64,!!!invalid!!!'), null);

      // 4. normalizeHttpBaseUrl & buildGatewayDownloadUrl
      assert.equal(normalizeHttpBaseUrl(''), '');
      assert.equal(normalizeHttpBaseUrl('ws://127.0.0.1:9119/'), 'http://127.0.0.1:9119');
      assert.equal(normalizeHttpBaseUrl('wss://gw.example.com/'), 'https://gw.example.com');
      assert.equal(normalizeHttpBaseUrl('127.0.0.1:8080'), 'http://127.0.0.1:8080');
      assert.equal(normalizeHttpBaseUrl('gw.example.com'), 'https://gw.example.com');
      assert.equal(buildGatewayDownloadUrl('', '/a.exe'), '');
      assert.equal(
        buildGatewayDownloadUrl('wss://gw.example.com/', '/opt/data/app.exe', 'coder', 's-1'),
        'https://gw.example.com/api/fs/download?path=%2Fopt%2Fdata%2Fapp.exe&profile=coder&session_id=s-1',
      );

      // 5. evaluateFilePreviewGuard（含无 byteSize 的分支）
      assert.deepEqual(evaluateFilePreviewGuard({ filePath: '/ws/tool.exe', isImage: false }), { status: 'binary' });
      assert.deepEqual(evaluateFilePreviewGuard({ filePath: '/ws/big.txt', isImage: false, serverTruncated: true }), { status: 'too_large' });
      assert.equal(
        evaluateFilePreviewGuard({ filePath: '/ws/tool.exe', isImage: false, byteSize: 2048 }).status,
        'binary',
      );
      assert.equal(
        evaluateFilePreviewGuard({ filePath: '/ws/huge.log', isImage: false, byteSize: MAX_PREVIEW_FILE_BYTES + 1 }).status,
        'too_large',
      );
      assert.equal(
        evaluateFilePreviewGuard({ filePath: '/ws/giant.png', isImage: true, byteSize: MAX_PREVIEW_IMAGE_BYTES + 1 }).status,
        'too_large',
      );
      assert.equal(
        evaluateFilePreviewGuard({ filePath: '/ws/ok.png', isImage: true, byteSize: 4096 }).status,
        'ok',
      );

      // 6. resolveFileContent 前置阻断：已知 .exe（含无 knownSize 与 HTTP 链接）与超大文件绝不打网关
      const preHttpExe = await resolveFileContent('https://example.com/setup.exe');
      assert.equal(preHttpExe.isBinary, true);
      assert.equal(preHttpExe.source, 'remote_http');
      assert.equal(preHttpExe.byteSize, undefined);
      let networkHit = false;
      const preBlockedExe = await resolveFileContent('/ws/setup.exe', {
        gatewayUrl: 'https://gw.example.com',
        knownSize: 8192,
        platformBridge: {
          httpProxy: async () => {
            networkHit = true;
            return '';
          },
        },
      });
      assert.equal(networkHit, false);
      assert.equal(preBlockedExe.isBinary, true);
      assert.equal(preBlockedExe.source, 'fallback');
      assert.equal(preBlockedExe.byteSize, 8192);

      const preBlockedLarge = await resolveFileContent('/ws/dump.log', {
        gatewayUrl: 'https://gw.example.com',
        knownSize: MAX_PREVIEW_FILE_BYTES + 100,
        platformBridge: {
          httpProxy: async () => {
            networkHit = true;
            return '';
          },
        },
      });
      assert.equal(networkHit, false);
      assert.equal(preBlockedLarge.isTooLarge, true);

      // 7. 远程网关标准 /api/fs/read-text（正常文本、0 字节空文件、服务端 binary/truncated 标记）
      const okRemote = await resolveFileContent('/opt/data/workspace/SOUL.md', {
        gatewayUrl: 'https://gw.example.com',
        profile: 'default',
        sessionId: 'sess-1',
        platformBridge: {
          httpProxy: async ({ path: ep }) => {
            if (ep.startsWith('/api/fs/read-text?')) {
              return { binary: false, byteSize: 12, text: '# Soul Doc\n', truncated: false };
            }
            return null;
          },
        },
      });
      assert.equal(okRemote.source, 'gateway_api');
      assert.equal(okRemote.content, '# Soul Doc\n');

      const emptyRemote = await resolveFileContent('/opt/data/workspace/empty.txt', {
        gatewayUrl: 'https://gw.example.com',
        platformBridge: {
          httpProxy: async () => ({ binary: false, byteSize: 0, text: '', truncated: false }),
        },
      });
      assert.equal(emptyRemote.source, 'gateway_api');
      assert.equal(emptyRemote.content, '');

      const elfRemote = await resolveFileContent('/opt/data/workspace/mybin', {
        gatewayUrl: 'https://gw.example.com',
        platformBridge: {
          httpProxy: async () => ({ binary: true, byteSize: 65536, text: null, truncated: false }),
        },
      });
      assert.equal(elfRemote.isBinary, true);
      assert.equal(elfRemote.byteSize, 65536);

      const truncRemote = await resolveFileContent('/opt/data/workspace/big.log', {
        gatewayUrl: 'https://gw.example.com',
        platformBridge: {
          httpProxy: async () => ({ binary: false, byteSize: 5_000_000, text: 'head', truncated: true }),
        },
      });
      assert.equal(truncRemote.isTooLarge, true);

      // 8. /api/files/read Data URL 解码 + 体积阻断 + /api/files 目录识别 + 远程图片 Data URL
      const filesReadText = await resolveFileContent('/opt/data/workspace/readme.md', {
        gatewayUrl: 'https://gw.example.com',
        platformBridge: {
          httpProxy: async ({ path: ep }) => {
            if (ep.startsWith('/api/fs/read-text')) throw new Error('404');
            if (ep.startsWith('/api/files/read')) {
              return {
                size: 11,
                data_url: 'data:text/markdown;base64,' + Buffer.from('# From Read').toString('base64'),
              };
            }
            return null;
          },
        },
      });
      assert.equal(filesReadText.content, '# From Read');

      const filesReadTooLarge = await resolveFileContent('/opt/data/workspace/huge.md', {
        gatewayUrl: 'https://gw.example.com',
        platformBridge: {
          httpProxy: async ({ path: ep }) => {
            if (ep.startsWith('/api/fs/read-text')) throw new Error('404');
            if (ep.startsWith('/api/files/read')) {
              return { size: MAX_PREVIEW_FILE_BYTES + 1, data_url: 'data:text/plain;base64,QQ==' };
            }
            return null;
          },
        },
      });
      assert.equal(filesReadTooLarge.isTooLarge, true);

      const remoteDir = await resolveFileContent('/opt/data/workspace/memory', {
        gatewayUrl: 'https://gw.example.com',
        platformBridge: {
          httpProxy: async ({ path: ep }) => {
            if (ep.startsWith('/api/files?')) return { path: '/opt/data/workspace/memory', entries: [] };
            throw new Error('400');
          },
        },
      });
      assert.equal(remoteDir.isDirectory, true);

      const remoteImg = await resolveFileContent('/opt/data/workspace/shot.png', {
        gatewayUrl: 'https://gw.example.com',
        platformBridge: {
          httpProxy: async ({ path: ep }) => {
            if (ep.startsWith('/api/fs/read-data-url')) return { dataUrl: 'data:image/png;base64,AAAA' };
            return null;
          },
        },
      });
      assert.equal(remoteImg.isImage, true);
      assert.equal(remoteImg.content, 'data:image/png;base64,AAAA');

      const remoteImgFallback = await resolveFileContent('/opt/data/workspace/shot2.jpg', {
        gatewayUrl: 'https://gw.example.com',
        platformBridge: {
          httpProxy: async ({ path: ep }) => {
            if (ep.startsWith('/api/fs/read-data-url')) throw new Error('404');
            if (ep.startsWith('/api/files/read')) return { data_url: 'data:image/jpeg;base64,BBBB', size: 256 };
            return null;
          },
        },
      });
      assert.equal(remoteImgFallback.content, 'data:image/jpeg;base64,BBBB');

      const remoteImgDownload = await resolveFileContent('/opt/data/workspace/shot3.png', {
        gatewayUrl: 'https://gw.example.com',
        platformBridge: {
          httpProxy: async ({ path: ep }) => {
            if (ep.startsWith('/api/files/download')) return 'data:image/png;base64,CCCC';
            throw new Error('404');
          },
        },
      });
      assert.equal(remoteImgDownload.content, 'data:image/png;base64,CCCC');

      // 非 data:image/ 的字符串 data URL（如 data:text/html）不得被当作图片渲染
      const remoteHtmlDataRejected = await resolveFileContent('/opt/data/workspace/spoof.png', {
        gatewayUrl: 'https://gw.example.com',
        platformBridge: {
          httpProxy: async () => 'data:text/html;base64,PGh0bWw+',
        },
      });
      assert.equal(remoteHtmlDataRejected.source, 'fallback');

      // 同时支持对象响应中的 byteSize 字段（兼容 /api/fs/read-data-url 返回 rec.byteSize）
      const remoteImgByteSize = await resolveFileContent('/opt/data/workspace/sized.png', {
        gatewayUrl: 'https://gw.example.com',
        platformBridge: {
          httpProxy: async () => ({ dataUrl: 'data:image/png;base64,DDDD', byteSize: 512 }),
        },
      });
      assert.equal(remoteImgByteSize.byteSize, 512);

      const remoteImgAllFail = await resolveFileContent('/opt/data/workspace/missing.png', {
        gatewayUrl: 'https://gw.example.com',
        platformBridge: { httpProxy: async () => null },
      });
      assert.equal(remoteImgAllFail.source, 'fallback');

      // 图片支持 /api/fs/download?${fsQuery} 回退（带 profile + session_id）、octet-stream MIME 修正及同源网关 URL 代理
      const remoteImgFsDownload = await resolveFileContent('/opt/data/workspace/chart.webp', {
        gatewayUrl: 'https://gw.example.com',
        profile: 'coder',
        sessionId: 'sess-img',
        platformBridge: {
          httpProxy: async ({ path: ep }) => {
            if (ep === '/api/fs/download?path=%2Fopt%2Fdata%2Fworkspace%2Fchart.webp&profile=coder&session_id=sess-img') {
              return { dataUrl: 'data:application/octet-stream;base64,V0VCUA==' };
            }
            throw new Error('404');
          },
        },
      });
      assert.equal(remoteImgFsDownload.source, 'gateway_api');
      assert.equal(remoteImgFsDownload.content, 'data:image/webp;base64,V0VCUA==');

      const sameOriginProxyCalls = [];
      const sameOriginImg = await resolveFileContent('https://gw.example.com/media/chart.png?v=1', {
        gatewayUrl: 'wss://gw.example.com/',
        platformBridge: {
          httpProxy: async ({ path: ep }) => {
            sameOriginProxyCalls.push(ep);
            return 'data:image/png;base64,SAMEORIGIN';
          },
        },
      });
      assert.deepEqual(sameOriginProxyCalls, ['/media/chart.png?v=1']);
      assert.equal(sameOriginImg.source, 'gateway_api');
      assert.equal(sameOriginImg.content, 'data:image/png;base64,SAMEORIGIN');

      const localNullBin = await resolveFileContent('/ws/elf-bin', {
        platformBridge: { readFile: async () => 'ELF\x00data' },
      });
      assert.equal(localNullBin.isBinary, true);

      const httpLarge = await resolveFileContent('https://example.com/big.txt', {
        platformBridge: { httpProxy: async () => 'x'.repeat(MAX_PREVIEW_FILE_BYTES + 10) },
      });
      assert.equal(httpLarge.isTooLarge, true);

      const fallbackTextEndpoint = await resolveFileContent('/opt/data/workspace/plain.txt', {
        gatewayUrl: 'https://gw.example.com',
        platformBridge: {
          httpProxy: async ({ path: ep }) => {
            if (ep.startsWith('/api/files/download')) return 'downloaded plain body';
            if (ep.startsWith('/api/fs/download')) return { content: 'bad Cannot GET' };
            throw new Error('404');
          },
        },
      });
      assert.equal(fallbackTextEndpoint.content, 'downloaded plain body');

      // 9. 视频扩展名识别、50MB 体积守卫与网关/远程视频解析
      assert.equal(isVideoExtension('/out/demo.mp4'), true);
      assert.equal(isVideoExtension('https://cdn.example.com/clip.webm?v=1'), true);
      assert.equal(isVideoExtension('/out/demo.mov'), true);
      assert.equal(isVideoExtension('/out/archive.zip'), false);
      assert.equal(isBinaryExtension('/out/demo.mp4'), false);
      assert.equal(isBinaryExtension('/out/archive.zip'), true);

      assert.equal(
        evaluateFilePreviewGuard({ filePath: '/out/demo.mp4', isImage: false, isVideo: true, byteSize: 1024 }).status,
        'ok',
      );
      assert.equal(
        evaluateFilePreviewGuard({
          filePath: '/out/giant.mp4',
          isImage: false,
          isVideo: true,
          byteSize: MAX_PREVIEW_VIDEO_BYTES + 1,
        }).status,
        'too_large',
      );

      const remoteHttpVideo = await resolveFileContent('https://cdn.example.com/demo.mp4');
      assert.equal(remoteHttpVideo.isVideo, true);
      assert.equal(remoteHttpVideo.source, 'remote_http');
      assert.equal(remoteHttpVideo.content, 'https://cdn.example.com/demo.mp4');

      const gwVideo = await resolveFileContent('/opt/data/workspace/demo.mp4', {
        gatewayUrl: 'https://gw.example.com',
        platformBridge: {
          httpProxy: async ({ path: ep }) => {
            if (ep.startsWith('/api/fs/download')) return 'data:video/mp4;base64,AAAA';
            return null;
          },
        },
      });
      assert.equal(gwVideo.isVideo, true);
      assert.equal(gwVideo.isImage, false);
      assert.equal(gwVideo.content, 'data:video/mp4;base64,AAAA');

      // 10. HTTP 代理查询参数与 pathname 媒体 MIME 识别（覆盖 ?path=...&profile=... 场景）
      assert.equal(
        detectMediaMimeFromRequestPath('/api/fs/download?path=%2Ftmp%2Fdemo.mp4&profile=default&session_id=s1'),
        'video/mp4',
      );
      assert.equal(
        detectMediaMimeFromRequestPath('/api/fs/read-data-url?path=charts%2Fout.png&profile=default'),
        'image/png',
      );
      assert.equal(detectMediaMimeFromRequestPath('/api/files/download?path=/a/clip.mov'), 'video/quicktime');
      assert.equal(detectMediaMimeFromRequestPath('/a/preview.webp?v=2'), 'image/webp');
      assert.equal(detectMediaMimeFromRequestPath('/api/fs/download?path=index.html&profile=default'), null);
      assert.equal(detectMediaMimeFromRequestPath('/api/fs/download?profile=default'), null);
      assert.equal(detectMediaMimeFromRequestPath('/api/fs/download?path=%2Fws%2FREADME&profile=default'), null);
      assert.equal(detectMediaMimeFromRequestPath('http://[/invalid/clip.mp4'), 'video/mp4');
      assert.equal(isBinaryExtension('/ws/.gitignore'), false);
      assert.equal(isBinaryExtension('/ws/Makefile'), false);

      // 视频 fallback 与 preGuard 50MB 拦截分支
      const largeVideoBridge = await resolveFileContent('/ws/too-big.mp4', {
        knownSize: MAX_PREVIEW_VIDEO_BYTES + 10,
      });
      assert.equal(largeVideoBridge.isVideo, true);
      assert.equal(largeVideoBridge.isTooLarge, true);

      const fallbackVideo = await resolveFileContent('/remote/missing.mp4', {
        fallbackNotice: 'VIDEO_UNAVAILABLE',
      });
      assert.equal(fallbackVideo.source, 'fallback');
      assert.equal(fallbackVideo.isVideo, true);
      assert.equal(fallbackVideo.isImage, false);

      // 11. 桌面端 resolveMediaStreamUrl 直出零缓冲流式协议，豁免 50MB Base64 上限且不经过 httpProxy
      let proxyInvoked = false;
      const streamedLargeVideo = await resolveFileContent('/opt/data/workspace/huge-render.mp4', {
        gatewayUrl: 'https://gw.example.com:9119',
        profile: 'coder',
        sessionId: 'sess-9',
        knownSize: MAX_PREVIEW_VIDEO_BYTES + 2048,
        platformBridge: {
          resolveMediaStreamUrl: async (req) =>
            `hermes-media://gateway/?base=${encodeURIComponent(req.gatewayUrl || '')}&path=${encodeURIComponent(req.sourcePath)}&profile=${encodeURIComponent(req.profile || '')}&sessionId=${encodeURIComponent(req.sessionId || '')}&token=tok`,
          httpProxy: async () => {
            proxyInvoked = true;
            return null;
          },
        },
      });
      assert.equal(proxyInvoked, false, '命中 resolveMediaStreamUrl 后严禁再经由 httpProxy 拉取整文件缓冲');
      assert.equal(streamedLargeVideo.isVideo, true);
      assert.equal(Boolean(streamedLargeVideo.isTooLarge), false);
      assert.equal(streamedLargeVideo.source, 'gateway_api');
      assert.ok(streamedLargeVideo.content.startsWith('hermes-media://gateway/'));

      const streamedNullFallback = await resolveFileContent('/ws/huge-fallback.mp4', {
        knownSize: MAX_PREVIEW_VIDEO_BYTES + 2048,
        platformBridge: {
          resolveMediaStreamUrl: async () => null,
        },
      });
      assert.equal(isDirectVideoStreamUrl(''), false);
      assert.equal(isDirectVideoStreamUrl(null), false);
      assert.equal(streamedNullFallback.isTooLarge, true, 'resolveMediaStreamUrl 返回 null 时应正确退回原有守卫');

      // 同源判断遇到空串/非法 URL 时安全降级，不抛出异常
      const blankGwImg = await resolveFileContent('https://cdn.example.com/a.png', {
        gatewayUrl: '   ',
      });
      assert.equal(blankGwImg.source, 'remote_http');
      const invalidGwImg = await resolveFileContent('https://cdn.example.com/a.png', {
        gatewayUrl: 'http://[::invalid',
      });
      assert.equal(invalidGwImg.source, 'remote_http');
      const invalidTargetImg = await resolveFileContent('https://[::invalid/a.png', {
        gatewayUrl: 'https://gw.example.com',
      });
      assert.equal(invalidTargetImg.source, 'remote_http');

      // blob: 响应在图片规范化函数下直通
      const blobImg = await resolveFileContent('/ws/blob.png', {
        gatewayUrl: 'https://gw.example.com',
        platformBridge: {
          httpProxy: async ({ path: ep }) => (ep.startsWith('/api/fs/download') ? 'blob:https://gw.example.com/1' : null),
        },
      });
      assert.equal(blobImg.content, 'blob:https://gw.example.com/1');

      // 相对 /api/files/download?path=... 与带 query 参数的同源网关媒体 URL 走直连代理且支持 url/base64 content/大小写 Data URL
      const relPathsRequested = [];
      const relApiImg = await resolveFileContent('/api/files/download?path=%2Ftmp%2Fpic.png', {
        gatewayUrl: 'https://gw.example.com',
        platformBridge: {
          httpProxy: async ({ path: ep }) => {
            relPathsRequested.push(ep);
            return { url: '  DATA:IMAGE/PNG;base64,RELIMG  ' };
          },
        },
      });
      assert.deepEqual(relPathsRequested, ['/api/files/download?path=%2Ftmp%2Fpic.png']);
      assert.equal(relApiImg.isImage, true);
      assert.equal(relApiImg.content, 'DATA:IMAGE/PNG;base64,RELIMG');

      const base64ObjImg = await resolveFileContent('https://gw.example.com/api/files/download?path=%2Ftmp%2Fb.png', {
        gatewayUrl: 'https://gw.example.com',
        platformBridge: {
          httpProxy: async () => ({ encoding: 'base64', mimeType: 'image/png', content: 'QUJDRA==' }),
        },
      });
      assert.equal(base64ObjImg.isImage, true);
      assert.equal(base64ObjImg.content, 'data:image/png;base64,QUJDRA==');

      // 非法/空白 gatewayUrl 在带 httpProxy 时走 isSameOriginAsGateway catch 与空串降级
      const proxyNoGw = await resolveFileContent('https://cdn.example.com/no-gw.png', {
        gatewayUrl: '   ',
        platformBridge: { httpProxy: async () => null },
      });
      assert.equal(proxyNoGw.source, 'remote_http');
      const proxyBadTarget = await resolveFileContent('https://[::invalid/bad.png', {
        gatewayUrl: 'https://gw.example.com',
        platformBridge: { httpProxy: async () => null },
      });
      assert.equal(proxyBadTarget.source, 'remote_http');

      // 相对 /api 视频与内嵌 data: content 直接返回
      const relVideo = await resolveFileContent('/api/files/download?path=%2Ftmp%2Fclip.mp4', {
        gatewayUrl: 'https://gw.example.com',
        platformBridge: {
          httpProxy: async () => ({ content: 'data:video/mp4;base64,VVVV' }),
        },
      });
      assert.equal(relVideo.isVideo, true);
      assert.equal(relVideo.content, 'data:video/mp4;base64,VVVV');
    } finally {
      console.warn = savedWarn;
    }
  });

  await t.test('extractFileContentFromSessionTools 收紧 basename 兜底，禁止含目录段跨目录假命中 (TC-113~TC-115)', () => {
    const messages = [
      {
        toolCalls: [
          {
            name: 'write_file',
            args: JSON.stringify({
              path: '/opt/data/cache/scratch/html-demo/index.html',
              content: '<html><body>html-demo</body></html>',
            }),
          },
          {
            name: 'read_file',
            args: JSON.stringify({
              path: '/opt/data/cache/scratch/html-demo/style.css',
            }),
            output: 'body { color: red; }',
          },
        ],
      },
    ];

    // TC-113: 传入含目录段的其他路径时，禁止仅凭 basename 跨目录命中
    assert.equal(
      extractFileContentFromSessionTools('/opt/data/index.html', messages),
      null,
      'TC-113: write_file 禁止 /opt/data/index.html 跨目录命中 html-demo/index.html',
    );
    assert.equal(
      extractFileContentFromSessionTools('/opt/data/style.css', messages),
      null,
      'TC-113b: read_file 禁止 /opt/data/style.css 跨目录命中 html-demo/style.css',
    );

    // TC-114: 传入纯文件名（无目录段）仍允许 basename 兜底
    const bareHit = extractFileContentFromSessionTools('index.html', messages);
    assert.equal(bareHit, '<html><body>html-demo</body></html>', 'TC-114: 纯文件名仍可 basename 兜底');

    // TC-115: 精确路径匹配不受影响
    const exactHit = extractFileContentFromSessionTools('/opt/data/cache/scratch/html-demo/index.html', messages);
    assert.equal(exactHit, '<html><body>html-demo</body></html>', 'TC-115: 精确路径必须命中');

    // TC-116: isToolPathMatch 路径段边界守卫（禁止局部文件名后缀误命中）
    const boundaryMsgs = [
      {
        toolCalls: [
          {
            name: 'write_file',
            args: JSON.stringify({
              path: '/opt/bar.html',
              content: '<html>bar</html>',
            }),
          },
          {
            name: 'write_file',
            args: JSON.stringify({
              path: '/opt/foo-bar.html',
              content: '<html>foobar</html>',
            }),
          },
          {
            name: 'write_file',
            args: JSON.stringify({
              path: '/opt/sub/leaf.html',
              content: '<html>sub-leaf</html>',
            }),
          },
        ],
      },
    ];
    assert.equal(extractFileContentFromSessionTools('ar.html', boundaryMsgs), null);
    assert.equal(extractFileContentFromSessionTools('sub/bar.html', boundaryMsgs), null);
    assert.equal(extractFileContentFromSessionTools('/xsub/leaf.html', boundaryMsgs), null);
    assert.equal(extractFileContentFromSessionTools('sub/leaf.html', boundaryMsgs), '<html>sub-leaf</html>');
    assert.equal(extractFileContentFromSessionTools('/sub/leaf.html', boundaryMsgs), '<html>sub-leaf</html>');
  });
});
