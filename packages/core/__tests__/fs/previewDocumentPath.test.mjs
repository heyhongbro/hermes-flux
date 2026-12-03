/**
 * 预览入口文档路径消解单测 (TC-101 ~ TC-112)
 * (packages/core/__tests__/fs/previewDocumentPath.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isRootScopePreviewEntry,
  matchUniqueKnownAbsolutePath,
  resolveDocumentPreviewWorkspaceRoot,
  resolvePreviewDocumentPath,
} from '../../dist/index.js';

const CASES = [
  {
    id: 'TC-101',
    name: '白名单根下多段 POSIX 绝对路径直接判定为 absolute',
    raw: '/opt/data/cache/scratch/html-demo/index.html',
    options: {},
    expected: {
      kind: 'absolute',
      path: '/opt/data/cache/scratch/html-demo/index.html',
    },
  },
  {
    id: 'TC-102a',
    name: 'https:// 协议 URL 原样返回 url',
    raw: 'https://x/a.png',
    options: {},
    expected: { kind: 'url', url: 'https://x/a.png' },
  },
  {
    id: 'TC-102b',
    name: 'data: 协议 URL 原样返回 url',
    raw: 'data:image/png;base64,AA',
    options: {},
    expected: { kind: 'url', url: 'data:image/png;base64,AA' },
  },
  {
    id: 'TC-102c',
    name: 'blob: 协议 URL 原样返回 url',
    raw: 'blob:https://x/1',
    options: {},
    expected: { kind: 'url', url: 'blob:https://x/1' },
  },
  {
    id: 'TC-102d',
    name: 'hermes-media:// 协议 URL 原样返回 url',
    raw: 'hermes-media://m/1',
    options: {},
    expected: { kind: 'url', url: 'hermes-media://m/1' },
  },
  {
    id: 'TC-103',
    name: '根相对单段 /index.html 必须优先命中 knownAbs 而非 cwd 拼接',
    raw: '/index.html',
    options: {
      knownAbsolutePaths: ['/opt/data/cache/scratch/html-demo/index.html'],
      cwd: '/opt/data',
    },
    expected: {
      kind: 'resolved',
      path: '/opt/data/cache/scratch/html-demo/index.html',
      via: 'knownAbs',
    },
  },
  {
    id: 'TC-104',
    name: '根相对单段 /index.html 在无 knownAbs 时回退 cwd 拼接',
    raw: '/index.html',
    options: {
      knownAbsolutePaths: [],
      cwd: '/srv/app',
    },
    expected: {
      kind: 'resolved',
      path: '/srv/app/index.html',
      via: 'cwd',
    },
  },
  {
    id: 'TC-105',
    name: '根相对单段 /index.html 无 knownAbs、无 cwd、无 workspaceRoot 返回 unresolved',
    raw: '/index.html',
    options: {},
    check: (res) => {
      assert.equal(res.kind, 'unresolved');
      assert.equal(res.raw, '/index.html');
      assert.ok(res.reason);
    },
  },
  {
    id: 'TC-106',
    name: '相对路径 ./img/a.png 使用 cwd 拼接消解',
    raw: './img/a.png',
    options: {
      cwd: '/srv/app/docs',
    },
    expected: {
      kind: 'resolved',
      path: '/srv/app/docs/img/a.png',
      via: 'cwd',
    },
  },
  {
    id: 'TC-107a',
    name: '~/a.png 有显式 homeDir 时展开为 resolved',
    raw: '~/a.png',
    options: {
      homeDir: '/home/u',
    },
    expected: {
      kind: 'resolved',
      path: '/home/u/a.png',
      via: 'cwd',
    },
  },
  {
    id: 'TC-107b',
    name: '~/a.png 无 homeDir 且无 knownAbs 时返回 unresolved（不得误拼 cwd）',
    raw: '~/a.png',
    options: {
      cwd: '/srv/app',
    },
    check: (res) => {
      assert.equal(res.kind, 'unresolved');
    },
  },
  {
    id: 'TC-107c',
    name: '~/a.png 无 homeDir 但有唯一 knownAbs 时命中 knownAbs',
    raw: '~/a.png',
    options: {
      knownAbsolutePaths: ['/home/u/a.png'],
    },
    expected: {
      kind: 'resolved',
      path: '/home/u/a.png',
      via: 'knownAbs',
    },
  },
  {
    id: 'TC-108',
    name: '盘符根单段 C:/index.html 无 workspaceRoot/knownAbs 时不得判定为 absolute',
    raw: 'C:/index.html',
    options: {},
    check: (res) => {
      assert.notEqual(res.kind, 'absolute');
      assert.equal(res.kind, 'unresolved');
    },
  },
  {
    id: 'TC-109a',
    name: '空字符串返回 unresolved',
    raw: '',
    options: {},
    check: (res) => {
      assert.equal(res.kind, 'unresolved');
    },
  },
  {
    id: 'TC-109b',
    name: '纯空白字符串返回 unresolved',
    raw: '   ',
    options: {},
    check: (res) => {
      assert.equal(res.kind, 'unresolved');
    },
  },
  {
    id: 'TC-110',
    name: 'knownAbs 命中多个同名候选时多义返回 unresolved（即使存在 cwd 也不猜）',
    raw: '/index.html',
    options: {
      knownAbsolutePaths: ['/a/index.html', '/b/index.html'],
      cwd: '/opt/data',
    },
    check: (res) => {
      assert.equal(res.kind, 'unresolved');
      assert.equal(res.reason, 'ambiguous_known_path');
      assert.deepEqual(res.candidates, ['/a/index.html', '/b/index.html']);
    },
  },
  {
    id: 'TC-110b',
    name: '多义候选用于用户手动选择：/index.html 命中 html-demo 与 html-min 时两个候选都返回',
    raw: '/index.html',
    options: {
      knownAbsolutePaths: [
        '/opt/data/cache/scratch/html-demo/index.html',
        '/opt/data/cache/scratch/html-min/index.html',
      ],
      cwd: '/opt/data',
    },
    check: (res) => {
      assert.equal(res.kind, 'unresolved');
      assert.deepEqual(res.candidates, [
        '/opt/data/cache/scratch/html-demo/index.html',
        '/opt/data/cache/scratch/html-min/index.html',
      ]);
    },
  },
  {
    id: 'TC-111',
    name: '向上穿越攻击 ../../etc/passwd 不得产出越界路径',
    raw: '../../etc/passwd',
    options: {
      cwd: '/srv/app/docs',
    },
    check: (res) => {
      assert.equal(res.kind, 'unresolved');
    },
  },
  {
    id: 'TC-112',
    name: '敏感系统路径 /etc/passwd 不得作为合法绝对入口放行',
    raw: '/etc/passwd',
    options: {
      cwd: '/srv/app',
    },
    check: (res) => {
      assert.equal(res.kind, 'unresolved');
    },
  },
  {
    id: 'EXTRA-DRIVE-MULTI',
    name: '盘符多段绝对路径 C:\\proj\\index.html 直接判定为 absolute',
    raw: 'C:\\proj\\index.html',
    options: {},
    expected: {
      kind: 'absolute',
      path: 'C:/proj/index.html',
    },
  },
  {
    id: 'EXTRA-WORKSPACE-FALLBACK',
    name: '无 cwd 时回退 workspaceRoot 拼接消解',
    raw: 'docs/guide.md',
    options: {
      workspaceRoot: '/srv/repo',
    },
    expected: {
      kind: 'resolved',
      path: '/srv/repo/docs/guide.md',
      via: 'workspace',
    },
  },
  {
    id: 'EXTRA-ROOT-ONLY',
    name: '纯 /、C:/、~、~/../etc/passwd、.env 与非字符串返回 unresolved',
    raw: '/',
    options: { cwd: '/srv/app' },
    check: (res) => assert.equal(res.kind, 'unresolved'),
  },
  {
    id: 'EXTRA-DRIVE-ROOT-ONLY',
    name: '纯盘符根 C:/ 返回 unresolved',
    raw: 'C:/',
    options: { cwd: '/srv/app' },
    check: (res) => assert.equal(res.kind, 'unresolved'),
  },
  {
    id: 'EXTRA-TILDE-ONLY',
    name: '纯 ~ 与 ~/../escape 返回 unresolved',
    raw: '~',
    options: { homeDir: '/home/u' },
    check: (res) => assert.equal(res.kind, 'unresolved'),
  },
  {
    id: 'EXTRA-TILDE-ESCAPE',
    name: '~/../etc/passwd 越出 homeDir 返回 unresolved',
    raw: '~/../etc/passwd',
    options: { homeDir: '/home/u' },
    check: (res) => assert.equal(res.kind, 'unresolved'),
  },
  {
    id: 'EXTRA-UNKNOWN-POSIX-MULTI',
    name: '非白名单 POSIX 多段路径走第 5 步 knownAbs/cwd 消解',
    raw: '/custom/sub/page.html',
    options: {
      knownAbsolutePaths: [
        'relative/ignored.html',
        '/etc/passwd',
        '/opt/data/.env',
        '/opt/data/custom/sub/page.html',
        '/opt/data/custom/sub/page.html',
      ],
    },
    expected: {
      kind: 'resolved',
      path: '/opt/data/custom/sub/page.html',
      via: 'knownAbs',
    },
  },
  {
    id: 'EXTRA-WS-ESCAPE',
    name: '仅 workspaceRoot 下 ../escape 越出作用域返回 unresolved',
    raw: '../escape.html',
    options: { workspaceRoot: '/srv/repo' },
    check: (res) => assert.equal(res.kind, 'unresolved'),
  },
  {
    id: 'EXTRA-DRIVE-SENSITIVE',
    name: 'Windows 系统敏感路径 C:/Windows/win.ini 返回 unresolved',
    raw: 'C:/Windows/win.ini',
    options: {},
    check: (res) => assert.equal(res.kind, 'unresolved'),
  },
  {
    id: 'EXTRA-ENV-SECRET',
    name: '含 .env 敏感段返回 unresolved',
    raw: '/opt/data/.env',
    options: {},
    check: (res) => assert.equal(res.kind, 'unresolved'),
  },
];

test('resolvePreviewDocumentPath 表驱动覆盖 TC-101 ~ TC-112 与边界分支', async (t) => {
  for (const tc of CASES) {
    await t.test(`${tc.id}: ${tc.name}`, () => {
      const result = resolvePreviewDocumentPath(tc.raw, tc.options);
      if (tc.expected) {
        assert.deepEqual(result, tc.expected);
      }
      if (tc.check) {
        tc.check(result);
      }
    });
  }

  await t.test('isRootScopePreviewEntry 与 matchUniqueKnownAbsolutePath 边界覆盖', () => {
    assert.equal(isRootScopePreviewEntry('', ''), false);
    assert.equal(isRootScopePreviewEntry('/index.html', '/opt/data'), true);
    assert.equal(isRootScopePreviewEntry('/opt/data/index.html', '/opt/data'), false);
    assert.equal(isRootScopePreviewEntry('/index.html', '/'), true);
    assert.deepEqual(matchUniqueKnownAbsolutePath('', ['/a/b.html']), { kind: 'none' });
    assert.deepEqual(matchUniqueKnownAbsolutePath('../a.html', ['/a/a.html']), { kind: 'none' });
    assert.deepEqual(
      matchUniqueKnownAbsolutePath('Sub/Page.html', ['C:\\Work\\Sub\\Page.html']),
      { kind: 'unique', path: 'C:/Work/Sub/Page.html' },
    );
    assert.equal(resolvePreviewDocumentPath(null).kind, 'unresolved');
    assert.equal(
      resolvePreviewDocumentPath('C:/sub/a.html', { workspaceRoot: 'c:/sub' }).kind,
      'absolute',
    );
    // 覆盖 knownAbsolutePaths 含非字符串元素、无效 baseDir（空白/相对/根路径/敏感路径/.env）及拼接后敏感路径拦截
    assert.equal(
      resolvePreviewDocumentPath('/page.html', {
        knownAbsolutePaths: [123, null, '/opt/data/sub/page.html'],
      }).path,
      '/opt/data/sub/page.html',
    );
    assert.equal(resolvePreviewDocumentPath('a.html', { cwd: '   ' }).reason, 'missing_base');
    assert.equal(resolvePreviewDocumentPath('a.html', { cwd: 'relative/base' }).reason, 'missing_base');
    assert.equal(resolvePreviewDocumentPath('a.html', { cwd: '/' }).reason, 'missing_base');
    assert.equal(resolvePreviewDocumentPath('a.html', { cwd: '/etc' }).reason, 'missing_base');
    assert.equal(resolvePreviewDocumentPath('a.html', { cwd: '/opt/.env' }).reason, 'missing_base');
    assert.equal(
      resolvePreviewDocumentPath('../../etc/passwd', { cwd: '/srv/app' }).reason,
      'path_escapes_scope',
    );
  });
});

test('resolveDocumentPreviewWorkspaceRoot: P1 -> P2 -> 容器感知 P4 收敛（禁止 P3 父目录猜测）', () => {
  // 无效 / 敏感 / NUL / 非字符串 / 相对路径边界
  assert.equal(resolveDocumentPreviewWorkspaceRoot({ docPath: '' }), '');
  assert.equal(resolveDocumentPreviewWorkspaceRoot({ docPath: null }), '');
  assert.equal(resolveDocumentPreviewWorkspaceRoot({ docPath: '/opt/data/.env' }), '');
  assert.equal(resolveDocumentPreviewWorkspaceRoot({ docPath: 'docs/sub/page.html', sessionWorkspaceRoot: '/srv/repo' }), '/srv/repo');

  // P1: sessionWorkspaceRoot 直接包含文档目录
  assert.equal(
    resolveDocumentPreviewWorkspaceRoot({
      docPath: '/srv/ws/drafts/post.html',
      sessionWorkspaceRoot: '/srv/ws',
      projectRoots: ['/srv'],
      profileDefaultCwd: '/srv',
    }),
    '/srv/ws',
  );

  // P2: sessionWorkspaceRoot 不包含时，优先匹配最长最具体的 projectRoot
  assert.equal(
    resolveDocumentPreviewWorkspaceRoot({
      docPath: '/opt/data/projects/alpha/docs/page.html',
      sessionWorkspaceRoot: '/opt/data/profiles/bot-a',
      projectRoots: ['/opt/data', '', '/opt/data/projects/alpha'],
      profileDefaultCwd: '/opt/data',
    }),
    '/opt/data/projects/alpha',
  );

  // P4 容器感知收敛：newmediaboy (/opt/data) + /opt/data/projects/mp-langchao/drafts/post.html -> /opt/data/projects/mp-langchao
  assert.equal(
    resolveDocumentPreviewWorkspaceRoot({
      docPath: '/opt/data/projects/mp-langchao/drafts/2026-11-27-t3code-推送稿.html',
      sessionWorkspaceRoot: '/opt/data/profiles/newmediaboy',
      projectRoots: [],
      profileDefaultCwd: '/opt/data',
    }),
    '/opt/data/projects/mp-langchao',
  );

  // P4 非容器目录收敛（一级子目录）：/opt/data + /opt/data/myproj/sub/index.html -> /opt/data/myproj
  assert.equal(
    resolveDocumentPreviewWorkspaceRoot({
      docPath: '/opt/data/myproj/sub/index.html',
      sessionWorkspaceRoot: '/opt/other',
      projectRoots: [],
      profileDefaultCwd: '/opt/data',
    }),
    '/opt/data/myproj',
  );

  // P4 文档直接位于 profileDefaultCwd 下或首层子目录中：返回 profileDefaultCwd
  assert.equal(
    resolveDocumentPreviewWorkspaceRoot({
      docPath: '/opt/data/index.html',
      profileDefaultCwd: '/opt/data',
    }),
    '/opt/data',
  );

  // P4b 路径自含容器收敛：无需 profileDefaultCwd 即可收敛到 profiles/skills 容器成员根
  assert.equal(
    resolveDocumentPreviewWorkspaceRoot({
      docPath: '/opt/data/profiles/newmediaboy/skills/creative/wechat-cover-studio/scripts/out/lesson02.html',
      sessionWorkspaceRoot: '/opt/data/projects/mp-langchao',
      projectRoots: ['/opt/data/projects/mp-langchao'],
    }),
    '/opt/data/profiles/newmediaboy',
  );
  assert.equal(
    resolveDocumentPreviewWorkspaceRoot({
      docPath: '/opt/data/skills/wechat-cover/scripts/out/lesson02.html',
      sessionWorkspaceRoot: '/opt/other',
    }),
    '/opt/data/skills/wechat-cover',
  );
  assert.equal(
    resolveDocumentPreviewWorkspaceRoot({
      docPath: 'C:/work/projects/alpha/docs/page.html',
      sessionWorkspaceRoot: 'D:/other',
    }),
    'C:/work/projects/alpha',
  );
  assert.equal(
    resolveDocumentPreviewWorkspaceRoot({
      docPath: 'C:/myproj/skills/sub.html',
      sessionWorkspaceRoot: 'D:/other',
    }),
    'C:/myproj/skills',
  );
  assert.equal(
    resolveDocumentPreviewWorkspaceRoot({
      docPath: 'C:/Windows/profiles/bot/sub/page.html',
    }),
    'C:/Windows/profiles/bot/sub',
  );
  assert.equal(
    resolveDocumentPreviewWorkspaceRoot({
      docPath: '/etc/profiles/bot/sub/page.html',
    }),
    '/etc/profiles/bot/sub',
  );
  assert.equal(
    resolveDocumentPreviewWorkspaceRoot({
      docPath: '/opt/data/sub/index.html',
      sessionWorkspaceRoot: '/other',
    }),
    '/opt/data/sub',
  );
  assert.equal(
    resolveDocumentPreviewWorkspaceRoot({
      docPath: '/profiles/bot/sub/index.html',
      sessionWorkspaceRoot: '/other',
    }),
    '/profiles/bot/sub',
  );
  assert.equal(
    resolveDocumentPreviewWorkspaceRoot({
      docPath: '/prefix/C:/skills/my-skill/page.html',
      sessionWorkspaceRoot: '/other',
    }),
    '/prefix/C:/skills/my-skill',
  );

  // 禁止 P3 父目录猜测：P1/P2/P4/P4b 均不包含时退回 Mode B（文档自身目录），根作用域与敏感根一律拒绝
  assert.equal(
    resolveDocumentPreviewWorkspaceRoot({
      docPath: '/opt/isolated/drafts/post.html',
      sessionWorkspaceRoot: '/srv/other',
      projectRoots: ['/var/proj'],
      profileDefaultCwd: '/opt/data',
    }),
    '/opt/isolated/drafts',
  );
  assert.equal(
    resolveDocumentPreviewWorkspaceRoot({
      docPath: '/index.html',
      sessionWorkspaceRoot: '/etc',
      projectRoots: ['/'],
      profileDefaultCwd: '/.env',
    }),
    '',
  );
});
