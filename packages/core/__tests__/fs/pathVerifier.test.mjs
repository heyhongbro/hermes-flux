/**
 * 成果物父目录批量物理存在性核验单元测试
 * (packages/core/__tests__/fs/pathVerifier.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createDirectoryPathVerifier, groupPathsByParentDir } from '../../dist/fs/pathVerifier.js';

test('groupPathsByParentDir: 按父目录折叠候选路径并解析 cwd 相对路径，过滤占位与 OS 系统路径', () => {
  const grouped = groupPathsByParentDir(
    [
      '/opt/data/drafts/a.html',
      '/opt/data/drafts/b.md',
      '/opt/data/drafts/a.html',
      '/opt/data/drafts/img/timeline.png',
      'reports/summary.md',
      '/etc/hosts',
      '/path/to/fake.png',
      '/usr/bin/node',
    ],
    '/opt/workspace',
  );

  assert.equal(grouped.size, 3);
  assert.deepEqual(grouped.get('/opt/data/drafts'), ['/opt/data/drafts/a.html', '/opt/data/drafts/b.md']);
  assert.deepEqual(grouped.get('/opt/data/drafts/img'), ['/opt/data/drafts/img/timeline.png']);
  assert.deepEqual(grouped.get('/opt/workspace/reports'), ['reports/summary.md']);
  assert.equal(grouped.has('/etc'), false);
  assert.equal(grouped.has('/path/to'), false);
  assert.equal(grouped.has('/usr/bin'), false);
});

test('createDirectoryPathVerifier: 同父目录批量仅发起 1 次探针、LRU 缓存复用与并发合并', async () => {
  const listCalls = [];
  const verifier = createDirectoryPathVerifier({
    getPlatformBridge: () => ({
      async listDirectory(dirPath) {
        listCalls.push(dirPath);
        await new Promise((r) => setTimeout(r, 10));
        if (dirPath === '/opt/data/drafts') {
          return [
            { name: 'release-report.html', path: `${dirPath}/release-report.html`, isDirectory: false },
            { name: 'summary-post.md', path: `${dirPath}/summary-post.md`, isDirectory: false },
            { name: 'subdir.png', path: `${dirPath}/subdir.png`, isDirectory: true },
          ];
        }
        if (dirPath === '/opt/data/drafts/img') {
          return [{ name: 'release-timeline.png', path: `${dirPath}/release-timeline.png`, isDirectory: false }];
        }
        if (dirPath === '/opt/ws/rel') {
          return [{ name: 'chart.png', path: `${dirPath}/chart.png`, isDirectory: false }];
        }
        return [];
      },
      async httpProxy() {
        throw new Error('should not hit httpProxy when listDirectory handles local_fs');
      },
    }),
  });

  // 并发调用同一目录下多个文件：每个目录仅 1 次物理列举请求，且目录项 (subdir.png) 严禁当文件放行
  const [res1, res2] = await Promise.all([
    verifier.verifyPathsExist(
      [
        '/opt/data/drafts/release-report.html',
        '/opt/data/drafts/summary-post.md',
        '/opt/data/drafts/subdir.png',
        '/opt/data/drafts/missing.md',
        '/opt/data/drafts/img/release-timeline.png',
        'rel/chart.png',
      ],
      { cwd: '/opt/ws' },
    ),
    verifier.verifyPathsExist(['/opt/data/drafts/release-report.html'], { cwd: '/opt/ws' }),
  ]);

  assert.deepEqual(res1, [
    '/opt/data/drafts/release-report.html',
    '/opt/data/drafts/summary-post.md',
    '/opt/data/drafts/img/release-timeline.png',
    'rel/chart.png',
  ]);
  assert.deepEqual(res2, ['/opt/data/drafts/release-report.html']);
  assert.equal(listCalls.filter((d) => d === '/opt/data/drafts').length, 1, '同父目录多候选与并发探测只能触发 1 次 listDirectory');

  // 再次验证命中 LRU 缓存，不新增 listDirectory 调用
  const beforeCount = listCalls.length;
  const cachedRes = await verifier.verifyPathsExist(['/opt/data/drafts/img/release-timeline.png'], { cwd: '/opt/ws' });
  assert.deepEqual(cachedRes, ['/opt/data/drafts/img/release-timeline.png']);
  assert.equal(listCalls.length, beforeCount);

  // clear() 后重新触发物理列举
  verifier.clear();
  await verifier.verifyPathsExist(['/opt/data/drafts/img/release-timeline.png'], { cwd: '/opt/ws' });
  assert.equal(listCalls.length, beforeCount + 1);
});

test('createDirectoryPathVerifier: 远端 gateway_api 实证放行，缺失桥接/异常处理降级为空，禁 session_cache 自证', async () => {
  // 1. 远端 gateway_api
  const remoteVerifier = createDirectoryPathVerifier({
    getPlatformBridge: () => ({
      async httpProxy(opts) {
        if (opts.path.startsWith('/api/files')) {
          return {
            entries: [
              { name: 'release-timeline.png', type: 'file' },
              { name: 'folder', type: 'directory' },
            ],
          };
        }
        return { error: 'unsupported' };
      },
    }),
  });
  const remoteOut = await remoteVerifier.verifyPathsExist(
    ['/opt/out/release-timeline.png', '/opt/out/folder'],
    { gatewayUrl: 'https://gw.example.com', profile: 'default' },
  );
  assert.deepEqual(remoteOut, ['/opt/out/release-timeline.png']);

  // 2. 超过 128 个目录时正确淘汰最久未用 LRU 键并保持边界稳定
  const lruCalls = [];
  const lruVerifier = createDirectoryPathVerifier({
    getPlatformBridge: () => ({
      async listDirectory(dirPath) {
        lruCalls.push(dirPath);
        return [{ name: 'ok.png', path: `${dirPath}/ok.png`, isDirectory: false }];
      },
    }),
  });
  for (let i = 0; i < 130; i += 1) {
    await lruVerifier.verifyPathsExist([`/lru/d${i}/ok.png`]);
  }
  assert.equal(lruCalls.length, 130);
  // 最早的 d0 已被淘汰，重查会再次发起物理探测；最新的 d129 仍在缓存内
  await lruVerifier.verifyPathsExist(['/lru/d129/ok.png']);
  assert.equal(lruCalls.length, 130);
  await lruVerifier.verifyPathsExist(['/lru/d0/ok.png']);
  assert.equal(lruCalls.length, 131);

  // 3. 无桥接或桥接抛异常时安全返回空数组
  const noBridge = createDirectoryPathVerifier({ getPlatformBridge: () => null });
  assert.deepEqual(await noBridge.verifyPathsExist(['/opt/out/a.png']), []);

  const errBridge = createDirectoryPathVerifier({
    getPlatformBridge: () => ({
      async listDirectory() {
        throw new Error('permission denied');
      },
    }),
  });
  assert.deepEqual(await errBridge.verifyPathsExist(['/opt/out/a.png']), []);

  // 4. resolvePathsModifiedAt: 空列表、null/undefined、无效路径、非正数/非法 mtime 与相对路径双向键
  const mtimeVerifier = createDirectoryPathVerifier({
    getPlatformBridge: () => ({
      async listDirectory(dirPath) {
        if (dirPath === '/opt/ws/rel') {
          return [{ name: 'rel.png', path: '/opt/ws/rel/rel.png', isDirectory: false, modifiedAt: 1700000999000 }];
        }
        return [
          { name: 'with-time.png', path: '/opt/out/with-time.png', isDirectory: false, modifiedAt: 1700000888000 },
          { name: 'zero-time.png', path: '/opt/out/zero-time.png', isDirectory: false, modifiedAt: 0 },
          { name: 'neg-time.png', path: '/opt/out/neg-time.png', isDirectory: false, modifiedAt: -10 },
          { name: 'nan-time.png', path: '/opt/out/nan-time.png', isDirectory: false, modifiedAt: Number.NaN },
          { name: 'str-time.png', path: '/opt/out/str-time.png', isDirectory: false, modifiedAt: '1700000111' },
          { name: 'no-time.png', path: '/opt/out/no-time.png', isDirectory: false },
          { name: 'dir-time', path: '/opt/out/dir-time', isDirectory: true, modifiedAt: 1700000777000 },
        ];
      },
    }),
  });
  assert.deepEqual(await mtimeVerifier.resolvePathsModifiedAt([]), {});
  assert.deepEqual(await mtimeVerifier.resolvePathsModifiedAt(null), {});
  assert.deepEqual(await mtimeVerifier.resolvePathsModifiedAt(undefined), {});
  assert.deepEqual(await mtimeVerifier.resolvePathsModifiedAt(['/etc/hosts']), {});
  assert.deepEqual(
    await mtimeVerifier.resolvePathsModifiedAt([
      '/opt/out/with-time.png',
      '/opt/out/zero-time.png',
      '/opt/out/neg-time.png',
      '/opt/out/nan-time.png',
      '/opt/out/str-time.png',
      '/opt/out/no-time.png',
      '/opt/out/missing.png',
      '/etc/passwd',
      'rel/rel.png',
    ], { cwd: '/opt/ws' }),
    {
      '/opt/out/with-time.png': 1700000888000,
      'rel/rel.png': 1700000999000,
      '/opt/ws/rel/rel.png': 1700000999000,
    },
  );
  assert.deepEqual(await noBridge.resolvePathsModifiedAt(['/opt/out/a.png']), {});
});
