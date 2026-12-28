import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CURSOR_OVERLAY_SCRIPT } from '../preview/cursor-overlay.mjs';
import { assertSceneGeometry, buildBrowserFrozenClockScript } from '../preview/scene-helpers.mjs';
import { createSeededKanbanHandler } from '../preview/seeded-kanban-routes.mjs';
import { evaluateRelayLocalization } from '../preview/scenes/relay.mjs';
import { startSeededPreviewHarness } from '../preview/seeded-preview-harness.mjs';
import {
  PREVIEW_FIXED_NOW_MS,
  buildReviewPacket,
  evaluateSceneGeometry,
  parseCliArgs,
  parseGitNumstat,
  selectPreviewScenes,
  scanTextForSecrets,
  startBrowserLiveServer,
} from '../preview/record-pr-preview.mjs';
import {
  STICKY_MARKER_BEGIN,
  STICKY_MARKER_END,
  buildPlayerHtml,
  buildStickyCommentMarkdown,
  pruneClosedPreviewDirs,
  resolvePreviewBackend,
  signR2PutRequest,
  upsertStickyComment,
} from '../preview/publish-pr-preview.mjs';
import { auditWorkflow } from '../gates/verify-ci-workflow.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');

test('selectPreviewScenes uses shared scene-map, removes redundant i18n/chat fallback, and ranks primary vs collateral', () => {
  assert.deepEqual(selectPreviewScenes([]), []);
  assert.deepEqual(selectPreviewScenes(['README.md', 'scripts/gates/run.mjs']), []);
  assert.deepEqual(
    selectPreviewScenes([
      'packages/desktop/src/renderer/services/kanbanService.ts',
      'packages/ui/src/lib/utils.ts',
      'packages/mobile/src/capacitor-bridge.ts',
    ]),
    [],
  );

  const numstat = parseGitNumstat([
    '120\t15\tpackages/ui/src/components-react/kanban/KanbanWorkspace.tsx',
    '4\t1\tpackages/ui/src/i18n/messages/chrome.ts',
  ].join('\n'));

  const ranked = selectPreviewScenes(
    [
      'packages/ui/src/components-react/kanban/KanbanWorkspace.tsx',
      'packages/ui/src/i18n/messages/chrome.ts',
    ],
    { numstatMap: numstat },
  );
  assert.deepEqual(ranked.map((s) => s.id), ['chat', 'kanban', 'mobile-kanban']);
  assert.equal(ranked.find((s) => s.id === 'kanban')?.role, 'primary');
  assert.equal(ranked.find((s) => s.id === 'mobile-kanban')?.role, 'primary');
  assert.equal(ranked.find((s) => s.id === 'chat')?.role, 'collateral');

  const routed = selectPreviewScenes([
    'packages/ui/src/components-react/onboarding/OnboardingFlow.tsx',
    'packages/ui/src/components-react/settings/SettingsModal.tsx',
    'packages/ui/src/components-react/mobile/MobileHomeScreen.tsx',
    'packages/ui/src/i18n/messages/relayAccess.ts',
    'packages/ui/src/i18n/messages/chrome.ts',
  ]);
  assert.deepEqual(
    routed.map((s) => s.id),
    ['onboarding', 'chat', 'settings', 'relay', 'mobile'],
  );
  assert.equal(routed.some((s) => s.id === 'i18n'), false);

  const mobileScene = routed.find((s) => s.id === 'mobile');
  assert.deepEqual(mobileScene.viewport, { width: 390, height: 844 });
  assert.equal(mobileScene.isMobile, true);

  const inspectorRouted = selectPreviewScenes([
    'packages/ui/src/components-react/automation/MobileAutomationScreen.tsx',
    'packages/ui/src/components-react/inspector/ArtifactsPane.tsx',
  ]);
  assert.deepEqual(
    inspectorRouted.map((s) => s.id),
    ['inspector', 'mobile-automation'],
  );

  const packet = buildReviewPacket({
    sha: 'abc1234',
    outDir: '.preview-out',
    changedFiles: ['packages/ui/src/components-react/kanban/KanbanWorkspace.tsx'],
    diffHints: { changedComponents: ['KanbanWorkspace.tsx'], addedTestIds: ['kanban-workspace'], touchedStatesOrTabs: [] },
    scenes: [{ id: 'kanban', title: 'Kanban', role: 'primary', viewport: { width: 1280, height: 800 }, shots: [] }],
  });
  assert.equal(packet.generatedAt, new Date(PREVIEW_FIXED_NOW_MS).toISOString());
  assert.deepEqual(packet.primaryScenes, ['kanban']);
});

test('evaluateSceneGeometry enforces 2-bar header, 348px non-overflow, and mobile 44px touch targets', () => {
  const cleanDesktop = evaluateSceneGeometry({
    inspectorShells: [
      {
        testId: 'automation-dashboard',
        headerMode: 'default',
        scrollWidth: 348,
        clientWidth: 348,
        right: 1240,
        headerHeight: 40,
        utilityHeight: 36,
        overflowingHeaderChildren: [],
      },
    ],
  });
  assert.equal(cleanDesktop.ok, true);
  assert.deepEqual(cleanDesktop.violations, []);

  const brokenDesktop = evaluateSceneGeometry({
    inspectorShells: [
      {
        testId: 'automation-dashboard',
        headerMode: 'default',
        scrollWidth: 412,
        clientWidth: 348,
        right: 1240,
        headerHeight: 56,
        utilityHeight: 44,
        overflowingHeaderChildren: [{ label: 'new-job', right: 1268 }],
      },
    ],
  });
  assert.equal(brokenDesktop.ok, false);
  assert.equal(brokenDesktop.violations.length, 5);

  const mobileWithSwitchHalo = evaluateSceneGeometry(
    {
      mobileTouchTargets: [
        { label: 'cron-toggle-job1', effectiveWidth: 60, effectiveHeight: 44 },
        { label: 'mobile-auto-filter-btn', effectiveWidth: 84, effectiveHeight: 44 },
      ],
    },
    { isMobile: true },
  );
  assert.equal(mobileWithSwitchHalo.ok, true);

  const undersizedMobile = evaluateSceneGeometry(
    {
      mobileTouchTargets: [
        { label: 'mobile-auto-filter-btn', effectiveWidth: 72, effectiveHeight: 40 },
      ],
    },
    { isMobile: true },
  );
  assert.equal(undersizedMobile.ok, false);
  assert.match(undersizedMobile.violations[0], /below 44px minimum/);
});

test('scanTextForSecrets catches realistic secret patterns and allows normal bilingual UI copy', () => {
  const cleanUiText = [
    'Hermes Flux 工作区 · 已连接本地网关',
    'Bearer short',
    'sk-short',
    'Model: gpt-4o-mini | Route: Cloud Relay (38 ms)',
    '工作区架构分析报告 · Zero blocking violations',
  ].join('\n');
  const cleanRes = scanTextForSecrets(cleanUiText);
  assert.equal(cleanRes.ok, true);
  assert.deepEqual(cleanRes.findings, []);

  const leakedText = [
    'OPENAI_API_KEY=sk-proj-1234567890abcdefghij123456',
    'TOKEN=ghp_abcdefghijklmnopqrstuvwxyz123456',
    'BREVO=xkeysib-1234567890abcdef1234567890abcdef-xyz',
    'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig1234',
    '-----BEGIN RSA PRIVATE KEY-----',
  ].join('\n');
  const leakRes = scanTextForSecrets(leakedText);
  assert.equal(leakRes.ok, false);
  const foundPatterns = new Set(leakRes.findings.map((f) => f.pattern));
  assert.ok(foundPatterns.has('openai-or-api-sk-key'));
  assert.ok(foundPatterns.has('github-pat'));
  assert.ok(foundPatterns.has('brevo-api-key'));
  assert.ok(foundPatterns.has('bearer-token'));
  assert.ok(foundPatterns.has('private-key-pem'));
});

test('buildStickyCommentMarkdown renders markers, inline PNG/GIF links without <video>, and graceful R2 fallback', () => {
  const scenes = [
    {
      id: 'chat',
      title: 'Chat Workspace (Desktop)',
      viewport: { width: 1280, height: 800 },
      screenshots: { 'zh-CN': 'chat-zh-CN.png', 'en-US': 'chat-en-US.png' },
      gif: 'chat.gif',
      video: 'chat.mp4',
    },
  ];

  const uploadedMd = buildStickyCommentMarkdown({
    sha: 'abcdef1234567890',
    runUrl: 'https://github.com/org/repo/actions/runs/42',
    scenes,
    assetsBaseUrl: 'https://preview.example.com/pr-7/abcdef1234567890',
  });
  assert.ok(uploadedMd.startsWith(STICKY_MARKER_BEGIN));
  assert.ok(uploadedMd.endsWith(STICKY_MARKER_END));
  assert.equal(/<video\b/i.test(uploadedMd), false);
  assert.ok(uploadedMd.includes('![Chat Workspace (Desktop) (zh-CN)](https://preview.example.com/pr-7/abcdef1234567890/chat-zh-CN.png)'));
  assert.ok(uploadedMd.includes('![Chat Workspace (Desktop) (en-US)](https://preview.example.com/pr-7/abcdef1234567890/chat-en-US.png)'));
  assert.ok(uploadedMd.includes('[![Chat Workspace (Desktop) walkthrough](https://preview.example.com/pr-7/abcdef1234567890/chat.gif)](https://preview.example.com/pr-7/abcdef1234567890/chat.mp4)'));

  const fallbackMd = buildStickyCommentMarkdown({
    sha: 'abcdef1234567890',
    runUrl: 'https://github.com/org/repo/actions/runs/42',
    scenes,
    assetsBaseUrl: '',
    skippedUploadReason: 'Cloudflare R2 secrets are not configured; skipped remote upload.',
  });
  assert.ok(fallbackMd.includes(STICKY_MARKER_BEGIN));
  assert.ok(fallbackMd.includes(STICKY_MARKER_END));
  assert.equal(/<video\b/i.test(fallbackMd), false);
  assert.ok(fallbackMd.includes('Cloudflare R2 secrets are not configured'));
  assert.ok(fallbackMd.includes('https://github.com/org/repo/actions/runs/42'));
});

test('upsertStickyComment creates new comment when missing and PATCHes existing sticky comment', async () => {
  const calls = [];
  const createFetch = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body });
    if (init.method === 'GET') {
      return new Response(JSON.stringify([{ id: 10, body: 'unrelated comment' }]), { status: 200 });
    }
    return new Response(JSON.stringify({ id: 99 }), { status: 201 });
  };

  const createdRes = await upsertStickyComment({
    apiFetch: createFetch,
    owner: 'acme',
    repo: 'hermes-flux',
    prNumber: 12,
    body: `${STICKY_MARKER_BEGIN}\nhi\n${STICKY_MARKER_END}`,
    token: 'test-token',
  });
  assert.deepEqual(createdRes, { action: 'created', commentId: 99 });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[1].url, 'https://api.github.com/repos/acme/hermes-flux/issues/12/comments');

  const patchCalls = [];
  const updateFetch = async (url, init) => {
    patchCalls.push({ url, method: init.method, body: init.body });
    if (init.method === 'GET') {
      return new Response(
        JSON.stringify([
          { id: 10, body: 'unrelated' },
          { id: 77, body: `old\n${STICKY_MARKER_BEGIN}\nold\n${STICKY_MARKER_END}` },
        ]),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify({ id: 77 }), { status: 200 });
  };

  const updatedRes = await upsertStickyComment({
    apiFetch: updateFetch,
    owner: 'acme',
    repo: 'hermes-flux',
    prNumber: 12,
    body: `${STICKY_MARKER_BEGIN}\nupdated\n${STICKY_MARKER_END}`,
    token: 'test-token',
  });
  assert.deepEqual(updatedRes, { action: 'updated', commentId: 77 });
  assert.equal(patchCalls.length, 2);
  assert.equal(patchCalls[1].method, 'PATCH');
  assert.equal(patchCalls[1].url, 'https://api.github.com/repos/acme/hermes-flux/issues/comments/77');
});

test('signR2PutRequest generates deterministic AWS SigV4 signature and headers', () => {
  const req1 = signR2PutRequest({
    endpoint: 'https://1234567890.r2.cloudflarestorage.com',
    bucket: 'hermes-previews',
    key: 'pr-5/deadbeef/chat-zh-CN.png',
    body: Buffer.from('png-bytes', 'utf8'),
    contentType: 'image/png',
    cacheControl: 'public, max-age=604800, immutable',
    robotsTag: 'noindex, nofollow',
    accessKeyId: 'AKIAEXAMPLEKEYID',
    secretAccessKey: 'example-secret-access-key',
    region: 'auto',
    now: new Date('2026-01-15T12:34:56.000Z'),
  });

  const req2 = signR2PutRequest({
    endpoint: 'https://1234567890.r2.cloudflarestorage.com/',
    bucket: 'hermes-previews',
    key: '/pr-5/deadbeef/chat-zh-CN.png',
    body: Buffer.from('png-bytes', 'utf8'),
    contentType: 'image/png',
    cacheControl: 'public, max-age=604800, immutable',
    robotsTag: 'noindex, nofollow',
    accessKeyId: 'AKIAEXAMPLEKEYID',
    secretAccessKey: 'example-secret-access-key',
    region: 'auto',
    now: new Date('2026-01-15T12:34:56.000Z'),
  });

  assert.equal(req1.url, 'https://1234567890.r2.cloudflarestorage.com/hermes-previews/pr-5/deadbeef/chat-zh-CN.png');
  assert.equal(req1.method, 'PUT');
  assert.equal(req1.amzDate, '20260115T123456Z');
  assert.equal(req1.dateStamp, '20260115');
  assert.equal(req1.signedHeaders, 'cache-control;content-type;host;x-amz-content-sha256;x-amz-date;x-robots-tag');
  assert.match(req1.signature, /^[0-9a-f]{64}$/);
  assert.equal(req1.signature, req2.signature);
  assert.equal(req1.authorization, req2.authorization);
  assert.equal(req1.headers['X-Robots-Tag'], 'noindex, nofollow');
  assert.equal(req1.headers['Cache-Control'], 'public, max-age=604800, immutable');
});

test('CURSOR_OVERLAY_SCRIPT is syntactically valid, publish-pr-preview is self-contained, and pr-ui-preview.yml passes CI audit', () => {
  assert.doesNotThrow(() => new Function(CURSOR_OVERLAY_SCRIPT));

  // publish-pr-preview.mjs must keep zero relative imports for sparse-checkout
  const publishSrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts/preview/publish-pr-preview.mjs'), 'utf8');
  assert.equal(/^\s*import\s+.*from\s+['"]\.\.?\//m.test(publishSrc), false);

  const workflowPath = path.join(REPO_ROOT, '.github/workflows/pr-ui-preview.yml');
  const workflowSrc = fs.readFileSync(workflowPath, 'utf8');
  assert.equal(/\bpull_request_target\b/.test(workflowSrc), false);
  assert.ok(workflowSrc.includes('npm ci --ignore-scripts'));
  assert.ok(workflowSrc.includes('fonts-noto-cjk'));
  assert.ok(workflowSrc.includes('timeout-minutes:'));
  assert.ok(workflowSrc.includes('--no-build'));
  assert.ok(workflowSrc.includes('ui-preview-summary:'));
  assert.ok(workflowSrc.includes('force_preview:'));
  assert.ok(workflowSrc.includes('FORCE_UI_PREVIEW:'));
  // Ensure UI_PREVIEW == true takes precedence over labeled action (no bypass hole)
  assert.ok(workflowSrc.indexOf('elif [ "$UI_PREVIEW" = "true" ]; then') < workflowSrc.indexOf('elif [ "$EVENT_ACTION" = "labeled" ]'));

  const audit = auditWorkflow(workflowSrc);
  assert.deepEqual(audit.failures, []);
  assert.ok(audit.steps >= 10);

  // parseCliArgs enforces .html/.htm on --design
  assert.deepEqual(parseCliArgs(['--design=docs/mock.html', '--design=a.HTM']).designFiles, ['docs/mock.html', 'a.HTM']);
  assert.throws(() => parseCliArgs(['--design=docs/mock.png']), /only accepts \.html\/\.htm/i);
});

test('resolvePreviewBackend prefers R2, falls back to gh-pages ui-previews branch, and skips without credentials', () => {
  const r2Backend = resolvePreviewBackend({
    CLOUDFLARE_R2_ENDPOINT: 'https://acct.r2.cloudflarestorage.com',
    CLOUDFLARE_R2_BUCKET: 'bucket',
    CLOUDFLARE_R2_ACCESS_KEY_ID: 'key',
    CLOUDFLARE_R2_SECRET_ACCESS_KEY: 'secret',
    CLOUDFLARE_R2_PUBLIC_BASE_URL: 'https://preview.example.com',
    GITHUB_TOKEN: 'gh-tok',
    GITHUB_REPOSITORY: 'heyhongbro/hermes-flux',
  });
  assert.equal(r2Backend.mode, 'r2');

  const pagesBackend = resolvePreviewBackend({
    GITHUB_TOKEN: 'gh-tok',
    GITHUB_REPOSITORY: 'heyhongbro/hermes-flux',
  });
  assert.equal(pagesBackend.mode, 'gh-pages');
  assert.equal(pagesBackend.branch, 'ui-previews');
  assert.equal(pagesBackend.pagesBaseUrl, 'https://heyhongbro.github.io/hermes-flux');

  const skipped = resolvePreviewBackend({
    GITHUB_TOKEN: 'gh-tok',
    GITHUB_REPOSITORY: 'heyhongbro/hermes-flux',
    UI_PREVIEWS_DISABLE_BRANCH: '1',
  });
  assert.equal(skipped.mode, 'skip');
  assert.equal(resolvePreviewBackend({}).mode, 'skip');
});

test('pruneClosedPreviewDirs removes closed PR/Issue dirs and current dir while keeping open ones and root files', () => {
  const entries = ['.nojekyll', 'index.html', 'pr-10', 'pr-11', 'issue-20', 'issue-21', 'notes'];
  const pruned = pruneClosedPreviewDirs(entries, {
    openPrNumbers: new Set([10, 11]),
    openIssueNumbers: new Set([20]),
    currentDirName: 'pr-10',
  });
  assert.deepEqual(pruned, ['pr-10', 'issue-21']);
});

test('buildPlayerHtml escapes untrusted text and buildStickyCommentMarkdown links MP4 player when playerUrl is set', () => {
  const html = buildPlayerHtml({
    targetType: 'pr',
    targetNumber: 88,
    sha: 'abcdef1234567890',
    repoFull: 'heyhongbro/hermes-flux',
    summary: '<script>alert(1)</script>',
    scenes: [
      {
        id: 'chat',
        title: 'Chat <Main>',
        viewport: { width: 1280, height: 800 },
        screenshots: { 'zh-CN': 'chat-zh-CN.png' },
        video: 'chat.mp4',
      },
    ],
  });
  assert.equal(html.includes('<script>alert(1)</script>'), false);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('<video src="chat.mp4" controls autoplay muted playsinline poster="chat-zh-CN.png"></video>'));
  assert.ok(html.includes('https://github.com/heyhongbro/hermes-flux/pull/88'));

  const md = buildStickyCommentMarkdown({
    sha: 'abcdef1234567890',
    runUrl: 'https://github.com/heyhongbro/hermes-flux/actions/runs/99',
    assetsBaseUrl: 'https://heyhongbro.github.io/hermes-flux/pr-88/abcdef1',
    playerUrl: 'https://heyhongbro.github.io/hermes-flux/pr-88/abcdef1/index.html',
    scenes: [
      {
        id: 'chat',
        title: 'Chat Main',
        role: 'primary',
        viewport: { width: 1280, height: 800 },
        shots: [
          { id: 'workspace', label: 'Workspace', level: 'L1', locale: 'zh-CN', file: 'chat-workspace-zh-CN.png' },
          { id: 'workspace', label: 'Workspace', level: 'L1', locale: 'en-US', file: 'chat-workspace-en-US.png' },
          { id: 'modal-1', label: 'Modal 1', level: 'L4', locale: 'zh-CN', file: 'chat-modal-1-zh-CN.png' },
          { id: 'modal-2', label: 'Modal 2', level: 'L4', locale: 'zh-CN', file: 'chat-modal-2-zh-CN.png' },
          { id: 'modal-3', label: 'Modal 3', level: 'L4', locale: 'zh-CN', file: 'chat-modal-3-zh-CN.png' },
          { id: 'modal-4', label: 'Modal 4', level: 'L4', locale: 'zh-CN', file: 'chat-modal-4-zh-CN.png' },
          { id: 'modal-5', label: 'Modal 5', level: 'L4', locale: 'zh-CN', file: 'chat-modal-5-zh-CN.png' },
        ],
        video: 'chat.mp4',
      },
      {
        id: 'mobile',
        title: 'Mobile Home',
        role: 'collateral',
        viewport: { width: 390, height: 844 },
        shots: [
          { id: 'home', label: 'Home', level: 'L1', locale: 'zh-CN', file: 'mobile-home-zh-CN.png' },
        ],
      },
    ],
  });
  assert.ok(md.includes('[Watch full MP4 in Player](https://heyhongbro.github.io/hermes-flux/pr-88/abcdef1/index.html)'));
  assert.ok(md.includes('[![Chat Main preview](https://heyhongbro.github.io/hermes-flux/pr-88/abcdef1/chat-workspace-zh-CN.png)](https://heyhongbro.github.io/hermes-flux/pr-88/abcdef1/index.html)'));
  assert.ok(md.includes('| Scene | Role | Viewport | Shots | Media |'));
  assert.ok(md.includes('<details><summary>Collateral UI scenes (1)</summary>'));
  // Hard cap: total inline Markdown images (including poster/GIF) <= 6, and shots[0] is not duplicated when poster is shown
  const allInlineImgs = md.match(/!\[/g) || [];
  assert.equal(allInlineImgs.length, 6);
  assert.equal(md.split('chat-workspace-zh-CN.png').length - 1, 2); // once in coverage table, once as video poster (not duplicated)
  assert.equal(/<video\b/i.test(md), false);

  // GIF also counts against the 6-image budget
  const gifMd = buildStickyCommentMarkdown({
    sha: 'abcdef1234567890',
    runUrl: 'https://github.com/heyhongbro/hermes-flux/actions/runs/99',
    assetsBaseUrl: 'https://heyhongbro.github.io/hermes-flux/pr-88/abcdef1',
    playerUrl: 'https://heyhongbro.github.io/hermes-flux/pr-88/abcdef1/index.html',
    scenes: [
      {
        id: 'chat',
        title: 'Chat GIF Budget',
        role: 'primary',
        viewport: { width: 1280, height: 800 },
        gif: 'chat.gif',
        video: 'chat.mp4',
        shots: Array.from({ length: 8 }, (_, idx) => ({
          id: `s-${idx}`,
          label: `Shot ${idx}`,
          level: 'L1',
          locale: 'zh-CN',
          file: `chat-s-${idx}-zh-CN.png`,
        })),
      },
    ],
  });
  assert.equal((gifMd.match(/!\[/g) || []).length, 6);

  // Player HTML must render ALL shots[] (no dropped extraFiles)
  const playerAll = buildPlayerHtml({
    targetType: 'pr',
    targetNumber: 88,
    sha: 'abcdef1234567890',
    repoFull: 'heyhongbro/hermes-flux',
    scenes: [
      {
        id: 'inspector',
        title: 'Inspector',
        viewport: { width: 1280, height: 800 },
        shots: [
          { id: 'artifacts', label: 'Artifacts', level: 'L2', locale: 'zh-CN', file: 'inspector-artifacts-zh-CN.png' },
          { id: 'status', label: 'Status', level: 'L2', locale: 'zh-CN', file: 'inspector-status-zh-CN.png' },
          { id: 'automation', label: 'Automation', level: 'L1', locale: 'zh-CN', file: 'inspector-automation-zh-CN.png' },
        ],
      },
    ],
  });
  assert.ok(playerAll.includes('src="inspector-artifacts-zh-CN.png"'));
  assert.ok(playerAll.includes('src="inspector-status-zh-CN.png"'));
  assert.ok(playerAll.includes('src="inspector-automation-zh-CN.png"'));
});

test('issue-command-router.yml enforces maintainer allowlist and passes CI workflow audit', () => {
  const routerPath = path.join(REPO_ROOT, '.github/workflows/issue-command-router.yml');
  const routerSrc = fs.readFileSync(routerPath, 'utf8');
  assert.ok(routerSrc.includes("new Set(['heyhongbro'])"));
  assert.equal(/\bactions\/checkout\b/.test(routerSrc), false);
  assert.ok(routerSrc.includes('issue_comment:'));
  assert.ok(routerSrc.includes('timeout-minutes: 5'));
  assert.deepEqual(auditWorkflow(routerSrc).failures, []);
});

test('buildBrowserFrozenClockScript supports Date(), new Date(), Date.now(), and instanceof Date', () => {
  const sandbox = { Date };
  const fn = new Function('globalThis', 'Date', buildBrowserFrozenClockScript(PREVIEW_FIXED_NOW_MS));
  fn(sandbox, Date);
  const Frozen = sandbox.Date;
  assert.equal(Frozen.now(), PREVIEW_FIXED_NOW_MS);
  assert.equal(new Frozen().getTime(), PREVIEW_FIXED_NOW_MS);
  assert.equal(new Frozen(12345).getTime(), 12345);
  assert.equal(typeof Frozen(), 'string');
  assert.equal(Frozen(), new Date(PREVIEW_FIXED_NOW_MS).toString());
  assert.equal(new Frozen() instanceof Date, true);
});

test('createSeededKanbanHandler serves PR #89 /boards, /board columns, and singular /log endpoints', async () => {
  const fixedNowSec = Math.floor(PREVIEW_FIXED_NOW_MS / 1000);
  const handler = createSeededKanbanHandler({ tag: 'Test', fixedNowSec });
  const call = async (method, pathname) => {
    let status = 0;
    let payload = null;
    const handled = await handler(
      { method },
      {},
      new URL(`http://127.0.0.1${pathname}`),
      {
        hasValidCookie: () => true,
        readJsonReqBody: async () => ({}),
        sendJson: (_res, s, data) => {
          status = s;
          payload = data;
        },
      },
    );
    return { handled, status, payload };
  };

  const boardsRes = await call('GET', '/api/plugins/kanban/boards');
  assert.equal(boardsRes.handled, true);
  assert.equal(boardsRes.status, 200);
  assert.equal(boardsRes.payload.current, 'main');
  assert.equal(boardsRes.payload.total, 4);

  const boardRes = await call('GET', '/api/plugins/kanban/board');
  assert.equal(boardRes.handled, true);
  assert.equal(boardRes.status, 200);
  assert.ok(Array.isArray(boardRes.payload.columns));
  assert.deepEqual(boardRes.payload.assignees, ['default', 'architect']);
  assert.equal(boardRes.payload.now, fixedNowSec);
  const totalTasks = boardRes.payload.columns.reduce((sum, c) => sum + c.tasks.length, 0);
  assert.equal(totalTasks, 4);

  const logRes = await call('GET', '/api/plugins/kanban/tasks/Test-kb-run/log');
  assert.equal(logRes.handled, true);
  assert.equal(logRes.status, 200);
  assert.equal(logRes.payload.exists, true);
  assert.match(logRes.payload.content, /Starting seeded kanban worker/);

  const runningDetail = await call('GET', '/api/plugins/kanban/tasks/Test-kb-run');
  assert.equal(runningDetail.status, 200);
  assert.equal(runningDetail.payload.task.started_at, fixedNowSec - 120);
  assert.ok(runningDetail.payload.runs.length > 0);

  const backlogDetail = await call('GET', '/api/plugins/kanban/tasks/Test-kb-backlog');
  assert.equal(backlogDetail.status, 200);
  assert.deepEqual(backlogDetail.payload.comments, []);
  assert.deepEqual(backlogDetail.payload.attachments, []);
  assert.deepEqual(backlogDetail.payload.runs, []);
});

test('soft-geometry CLI flag, review-packet fields, evaluateSceneGeometry details[], and assertSceneGeometry strict vs soft', async () => {
  // 1. CLI parsing: strict default vs --soft-geometry opt-in
  assert.equal(parseCliArgs([]).softGeometry, false);
  assert.equal(parseCliArgs(['--changed']).softGeometry, false);
  assert.equal(parseCliArgs(['--changed', '--soft-geometry']).softGeometry, true);

  // 2. buildReviewPacket includes softGeometry & geometryViolations
  const sampleViolation = {
    scene: 'mobile',
    shot: 'list',
    locale: 'zh-CN',
    kind: 'mobile-touch-target',
    selector: 'mobile-filter-btn',
    measured: '72x40px',
    threshold: '>=44x44px',
    message: 'Mobile control "mobile-filter-btn" hit target 72x40px is below 44px minimum.',
  };
  const defaultPacket = buildReviewPacket({
    sha: 'deadbeef',
    outDir: '.preview-out',
    changedFiles: [],
    diffHints: { changedComponents: [], addedTestIds: [], touchedStatesOrTabs: [] },
    scenes: [],
  });
  assert.equal(defaultPacket.softGeometry, false);
  assert.deepEqual(defaultPacket.geometryViolations, []);

  const softPacket = buildReviewPacket({
    sha: 'deadbeef',
    outDir: '.preview-out',
    changedFiles: [],
    diffHints: { changedComponents: [], addedTestIds: [], touchedStatesOrTabs: [] },
    scenes: [],
    softGeometry: true,
    geometryViolations: [sampleViolation],
  });
  assert.equal(softPacket.softGeometry, true);
  assert.deepEqual(softPacket.geometryViolations, [sampleViolation]);

  // 3. evaluateSceneGeometry structured details[]
  const broken = evaluateSceneGeometry(
    {
      inspectorShells: [
        {
          testId: 'automation-dashboard',
          headerMode: 'default',
          scrollWidth: 410,
          clientWidth: 348,
          right: 1240,
          headerHeight: 52,
          utilityHeight: 42,
          overflowingHeaderChildren: [{ label: 'create-btn', right: 1260 }],
        },
      ],
      mobileTouchTargets: [{ label: 'mobile-filter-btn', effectiveWidth: 72, effectiveHeight: 40 }],
    },
    { isMobile: true },
  );
  assert.equal(broken.ok, false);
  assert.equal(broken.details.length, 6);
  assert.deepEqual(
    broken.details.map((d) => d.kind),
    [
      'inspector-horizontal-overflow',
      'inspector-header-height',
      'inspector-utility-height',
      'inspector-combined-chrome',
      'inspector-header-child-clip',
      'mobile-touch-target',
    ],
  );
  const mobileDetail = broken.details[5];
  assert.equal(mobileDetail.selector, 'mobile-filter-btn');
  assert.equal(mobileDetail.measured, '72x40px');
  assert.equal(mobileDetail.threshold, '>=44x44px');

  // 4. assertSceneGeometry: strict throws, soft records & warns without throwing
  const fakeBadPage = {
    evaluate: async () => ({
      inspectorShells: [],
      mobileTouchTargets: [{ label: 'tiny-btn', effectiveWidth: 32, effectiveHeight: 32 }],
    }),
  };
  const fakeCleanPage = {
    evaluate: async () => ({
      inspectorShells: [],
      mobileTouchTargets: [{ label: 'ok-btn', effectiveWidth: 44, effectiveHeight: 44 }],
    }),
  };
  const mobileScene = { id: 'mobile', isMobile: true };

  // Strict mode throws on violation
  await assert.rejects(
    () => assertSceneGeometry(fakeBadPage, mobileScene, 'zh-CN'),
    /DOM geometry assertion failed for scene "mobile"/,
  );

  // Strict mode returns [] when clean
  assert.deepEqual(await assertSceneGeometry(fakeCleanPage, mobileScene, 'zh-CN'), []);

  // Soft mode warns and records structured entries instead of throwing
  const collected = [];
  const origWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    const entries = await assertSceneGeometry(fakeBadPage, mobileScene, 'zh-CN', {
      soft: true,
      shotId: 'list',
      geometryViolations: collected,
    });
    assert.equal(entries.length, 1);
    assert.equal(collected.length, 1);
    assert.equal(collected[0].scene, 'mobile');
    assert.equal(collected[0].shot, 'list');
    assert.equal(collected[0].locale, 'zh-CN');
    assert.equal(collected[0].kind, 'mobile-touch-target');
    assert.equal(collected[0].selector, 'tiny-btn');
    assert.equal(collected[0].measured, '32x32px');
    assert.equal(collected[0].threshold, '>=44x44px');
    assert.ok(warnings.some((w) => w.includes('[soft-geometry]') && w.includes('mobile/list')));
  } finally {
    console.warn = origWarn;
  }
});

test('cross-scene isolation: live.resetState() clears Cloud Relay login, secrets, and rejects unauthorized resets', async () => {
  const harness = await startSeededPreviewHarness({ fixedNowMs: PREVIEW_FIXED_NOW_MS });
  const live = await startBrowserLiveServer(harness.controlPlaneUrl);
  try {
    const html = await (await fetch(`${live.baseUrl}/`)).text();
    const tokenMatch = /<meta name="flux-secret-token" content="([^"]+)"/.exec(html);
    assert.ok(tokenMatch && tokenMatch[1], 'Expected flux-secret-token meta tag from browser-live');
    const csrfHeaders = {
      'Content-Type': 'application/json',
      Origin: live.baseUrl,
      'Sec-Fetch-Site': 'same-origin',
      'X-Flux-Secret-Token': tokenMatch[1],
    };

    // Simulate Scene 5 (relay) signing into Cloud Relay and saving a gateway credential secret
    const loginRes = await fetch(`${live.baseUrl}/__relay/login`, {
      method: 'POST',
      headers: csrfHeaders,
      body: JSON.stringify({ email: harness.cloudEmail, password: harness.cloudPassword }),
    });
    assert.equal(loginRes.ok, true);
    const loginData = await loginRes.json();
    assert.equal(loginData.ok, true);

    const setRes = await fetch(`${live.baseUrl}/__secret/set`, {
      method: 'POST',
      headers: csrfHeaders,
      body: JSON.stringify({ key: 'gw:preview:password', value: harness.password }),
    });
    assert.equal(setRes.ok, true);

    const statusBefore = await (await fetch(`${live.baseUrl}/__relay/status`, { headers: csrfHeaders })).json();
    assert.equal(statusBefore.loggedIn, true);
    assert.equal(statusBefore.user?.email, harness.cloudEmail);
    const secretsBeforeRes = await fetch(`${live.baseUrl}/__secret/list`, { method: 'POST', headers: csrfHeaders, body: '{}' });
    assert.equal(secretsBeforeRes.ok, true);
    const secretsBefore = await secretsBeforeRes.json();
    assert.ok(secretsBefore.keys.includes('gw:preview:password'));

    // Unauthorized reset calls must be rejected (HTTP 403)
    const noTokenRes = await fetch(`${live.baseUrl}/__live/reset-state`, { method: 'POST' });
    assert.equal(noTokenRes.status, 403);
    const badTokenRes = await fetch(`${live.baseUrl}/__live/reset-state`, {
      method: 'POST',
      headers: { 'X-Flux-Preview-Reset-Token': 'wrong-token' },
    });
    assert.equal(badTokenRes.status, 403);

    // Authorized resetState() + harness.resetState() completely isolates the next scene (e.g. mobile)
    await live.resetState();
    harness.resetState();

    const statusAfter = await (await fetch(`${live.baseUrl}/__relay/status`, { headers: csrfHeaders })).json();
    assert.equal(statusAfter.loggedIn, false);
    assert.equal(statusAfter.user ?? null, null);
    const secretsAfterRes = await fetch(`${live.baseUrl}/__secret/list`, { method: 'POST', headers: csrfHeaders, body: '{}' });
    assert.equal(secretsAfterRes.ok, true);
    const secretsAfter = await secretsAfterRes.json();
    assert.deepEqual(secretsAfter.keys, []);
  } finally {
    await live.close();
    await harness.close();
  }
});

test('evaluateRelayLocalization validates zh-CN (with Relay badge) and en-US strictly and reports exact missing fields', () => {
  const zhOk = evaluateRelayLocalization({
    locale: 'zh-CN',
    settingsText: 'preview@hermesflux.test已同步 2 个网关 · 1 个中继在线 Studio Gateway 已连接 · Relay 管理',
    badgeText: 'Relay',
  });
  assert.equal(zhOk.ok, true);
  assert.deepEqual(zhOk.missing, []);

  const enOk = evaluateRelayLocalization({
    locale: 'en-US',
    settingsText: '2 synced Gateways · Studio Gateway Connected · Relay Manage',
    badgeText: 'Relay',
  });
  assert.equal(enOk.ok, true);
  assert.deepEqual(enOk.missing, []);

  // Transient connecting state in zh-CN must report missing conn("已连接") explicitly
  const zhTransientConnecting = evaluateRelayLocalization({
    locale: 'zh-CN',
    settingsText: '已同步 2 个网关 Studio Gateway 连接中 管理',
    badgeText: 'Relay',
  });
  assert.equal(zhTransientConnecting.ok, false);
  assert.deepEqual(zhTransientConnecting.missing, ['conn("已连接")']);

  // Wrong locale (en-US rendered while zh-CN expected) must fail on all 3 localized strings
  const zhWrongLocale = evaluateRelayLocalization({
    locale: 'zh-CN',
    settingsText: '2 synced Gateways Connected Manage',
    badgeText: 'Relay',
  });
  assert.equal(zhWrongLocale.ok, false);
  assert.deepEqual(zhWrongLocale.missing, ['conn("已连接")', 'summary("已同步")', 'manage("管理")']);
});
