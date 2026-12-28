import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import {
  classifyPreviewPath,
  resolvePreviewRouting,
  SHARED_UI_CANARY_SCENES,
} from '../preview/scene-map.mjs';
import {
  auditUiPreviewCoverage,
  main as runCoverageCli,
  scanJsxOpeningTags,
} from '../gates/verify-ui-preview-coverage.mjs';

function makeTempGitRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-ui-cov-'));
  const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const git = (args) =>
    execFileSync('git', args, {
      cwd: dir,
      env: cleanEnv,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();

  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.name', 'Test User']);
  git(['config', 'user.email', 'test@example.invalid']);
  fs.mkdirSync(path.join(dir, 'scripts/preview/scenes'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'scripts/preview/scenes/chat.mjs'),
    "export const chatScene = { id: 'chat', shots: [{ testId: 'known-chat-modal' }, { testId: 'known-chat-screen' }] };\n",
    'utf8',
  );
  fs.writeFileSync(path.join(dir, 'README.md'), '# init\n', 'utf8');
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'chore: init']);
  return { dir, git };
}

test('scene-map · 三桶分类覆盖 visual / sharedUi / nonVisual 并对未映射视觉模块 fail-closed', () => {
  assert.deepEqual(classifyPreviewPath('packages/ui/src/components-react/kanban/KanbanWorkspace.tsx'), {
    bucket: 'visual',
    scenes: ['kanban', 'mobile-kanban'],
    triggersFluxGallery: false,
  });
  assert.deepEqual(classifyPreviewPath('packages/ui/src/i18n/messages/kanban.ts'), {
    bucket: 'visual',
    scenes: ['kanban', 'mobile-kanban'],
    triggersFluxGallery: false,
  });
  assert.deepEqual(classifyPreviewPath('packages/ui/src/styles/kanban.css'), {
    bucket: 'visual',
    scenes: ['kanban', 'mobile-kanban'],
    triggersFluxGallery: false,
  });
  assert.deepEqual(classifyPreviewPath('scripts/preview/seeded-kanban-routes.mjs'), {
    bucket: 'visual',
    scenes: ['kanban', 'mobile-kanban'],
    triggersFluxGallery: false,
  });
  assert.deepEqual(classifyPreviewPath('scripts/gates/detect-ci-scope.mjs'), {
    bucket: 'infra',
    scenes: SHARED_UI_CANARY_SCENES,
    triggersFluxGallery: false,
  });
  assert.deepEqual(classifyPreviewPath('scripts/gates/lib/test-targets.mjs'), {
    bucket: 'infra',
    scenes: SHARED_UI_CANARY_SCENES,
    triggersFluxGallery: false,
  });
  assert.deepEqual(classifyPreviewPath('packages/ui/src/components-react/primitives/Button.tsx'), {
    bucket: 'sharedUi',
    scenes: SHARED_UI_CANARY_SCENES,
    triggersFluxGallery: true,
  });
  assert.deepEqual(classifyPreviewPath('packages/desktop/src/renderer/services/kanbanService.ts'), {
    bucket: 'nonVisual',
    scenes: [],
    triggersFluxGallery: false,
  });
  assert.deepEqual(classifyPreviewPath('packages/ui/src/lib/utils.ts'), {
    bucket: 'nonVisual',
    scenes: [],
    triggersFluxGallery: false,
  });
  assert.deepEqual(classifyPreviewPath('packages/mobile/src/capacitor-bridge.ts'), {
    bucket: 'nonVisual',
    scenes: [],
    triggersFluxGallery: false,
  });

  const unmappedDir = classifyPreviewPath('packages/ui/src/components-react/billing/BillingView.tsx');
  assert.equal(unmappedDir.bucket, 'unmapped');
  const unmappedCss = classifyPreviewPath('packages/ui/src/styles/billing.css');
  assert.equal(unmappedCss.bucket, 'unmapped');
  const unmappedDict = classifyPreviewPath('packages/ui/src/i18n/messages/billing.ts');
  assert.equal(unmappedDict.bucket, 'unmapped');

  const nonVisualRoute = resolvePreviewRouting([
    'packages/desktop/src/renderer/services/kanbanService.ts',
    'packages/ui/src/lib/utils.ts',
    'packages/mobile/src/mobileRelayBridge.ts',
  ]);
  assert.equal(nonVisualRoute.shouldRunUiPreview, false);
  assert.deepEqual(nonVisualRoute.sceneIds, []);
  assert.deepEqual(nonVisualRoute.unmapped, []);
});

test('verify-ui-preview-coverage · 负例拦截：未映射新目录 / 缺 data-testid 弹框 / 未被 scenes 引用的新 Modal', () => {
  const corpus = "page.getByTestId('existing-modal'); page.getByTestId('existing-detail');";

  // 负例 1：未映射的新视觉目录
  const unmappedRes = auditUiPreviewCoverage({
    changedLines: new Map([['packages/ui/src/components-react/new-domain/Foo.tsx', new Set([1])]]),
    addedFiles: new Set(['packages/ui/src/components-react/new-domain/Foo.tsx']),
    readSource: () => 'export function Foo() { return <div data-testid="foo" />; }',
    referenceCorpus: corpus,
  });
  assert.equal(unmappedRes.ok, false);
  assert.equal(unmappedRes.violations[0].rule, 'ui-preview/unmapped-visual-module');

  // 负例 2：diff 中触及的 <ModalShell> 缺少字面量 data-testid（即便 footer 内子按钮有 testid 也必须拦截）
  const missingTestIdSrc = [
    'export function DemoModal() {',
    '  return (',
    '    <ModalShell',
    '      open',
    '      footer={<Button data-testid="existing-modal">OK</Button>}',
    '    >',
    '      <div>Body</div>',
    '    </ModalShell>',
    '  );',
    '}',
  ].join('\n');
  const missingRes = auditUiPreviewCoverage({
    changedLines: new Map([['packages/ui/src/components-react/conversation/DemoPanel.tsx', new Set([3, 4])]]),
    addedFiles: new Set(),
    readSource: () => missingTestIdSrc,
    referenceCorpus: corpus,
  });
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.violations[0].rule, 'ui-preview/overlay-missing-testid');
  assert.equal(missingRes.violations[0].line, 3);
  assert.equal(missingRes.violations[0].testId, '<missing>');

  // 负例 3：新增 *Modal.tsx 带了 data-testid，但未被 scenes/*.mjs 或 flux-gallery/settings 引用
  const unrefModalSrc = [
    'export function ExportModal() {',
    '  return (',
    '    <ModalShell open data-testid="orphan-export-modal">',
    '      <div>Export</div>',
    '    </ModalShell>',
    '  );',
    '}',
  ].join('\n');
  const unrefModalRes = auditUiPreviewCoverage({
    changedLines: new Map([['packages/ui/src/components-react/conversation/ExportModal.tsx', new Set([1, 2, 3, 4, 5])]]),
    addedFiles: new Set(['packages/ui/src/components-react/conversation/ExportModal.tsx']),
    readSource: () => unrefModalSrc,
    referenceCorpus: corpus,
  });
  assert.equal(unrefModalRes.ok, false);
  assert.equal(unrefModalRes.violations.length, 1);
  assert.equal(unrefModalRes.violations[0].rule, 'ui-preview/overlay-unreferenced-testid');
  assert.equal(unrefModalRes.violations[0].testId, 'orphan-export-modal');

  // 负例 4：新增非 ModalShell 深层文件（*Detail.tsx）未在 scenes 引用根 data-testid
  const unrefDetailSrc = 'export function FooDetail() {\n  return <div data-testid="orphan-detail">Detail</div>;\n}\n';
  const unrefDetailRes = auditUiPreviewCoverage({
    changedLines: new Map([['packages/ui/src/components-react/conversation/FooDetail.tsx', new Set([1, 2, 3])]]),
    addedFiles: new Set(['packages/ui/src/components-react/conversation/FooDetail.tsx']),
    readSource: () => unrefDetailSrc,
    referenceCorpus: corpus,
  });
  assert.equal(unrefDetailRes.ok, false);
  assert.equal(unrefDetailRes.violations[0].rule, 'ui-preview/new-deep-file-unreferenced-testid');
  assert.equal(unrefDetailRes.violations[0].testId, 'orphan-detail');
});

test('verify-ui-preview-coverage · 正例放行：合法映射 + 浮层 testid 被 scenes 引用 + primitives/ModalShell 豁免', () => {
  const corpus = "page.getByTestId('kanban-create-modal'); page.getByTestId('kanban-task-detail');";

  const okModalSrc = [
    'export function KanbanCreateModal() {',
    '  return (',
    '    <ModalShell open data-testid="kanban-create-modal">',
    '      <div>Form</div>',
    '    </ModalShell>',
    '  );',
    '}',
  ].join('\n');
  const okDetailSrc = 'export function KanbanTaskDetail() {\n  return <section data-testid="kanban-task-detail">Info</section>;\n}\n';
  const modalShellImplSrc = 'export function ModalShell() {\n  return <DialogContent>inner</DialogContent>;\n}\n';

  const res = auditUiPreviewCoverage({
    changedLines: new Map([
      ['packages/ui/src/components-react/kanban/KanbanCreateModal.tsx', new Set([3])],
      ['packages/ui/src/components-react/kanban/KanbanTaskDetail.tsx', new Set([1, 2])],
      ['packages/ui/src/components-react/patterns/ModalShell.tsx', new Set([2])],
      ['packages/ui/src/components-react/primitives/Dialog.tsx', new Set([2])],
    ]),
    addedFiles: new Set([
      'packages/ui/src/components-react/kanban/KanbanCreateModal.tsx',
      'packages/ui/src/components-react/kanban/KanbanTaskDetail.tsx',
    ]),
    readSource: (rel) => {
      if (rel.endsWith('KanbanCreateModal.tsx')) return okModalSrc;
      if (rel.endsWith('KanbanTaskDetail.tsx')) return okDetailSrc;
      return modalShellImplSrc;
    },
    referenceCorpus: corpus,
  });

  assert.equal(res.ok, true);
  assert.deepEqual(res.violations, []);

  // JSX 开标签扫描应能跨越多行并忽略表达式内部的尖括号
  const tags = scanJsxOpeningTags('<ModalShell open footer={<Button onClick={() => 1 > 0}>Hi</Button>} data-testid="ok-id">');
  assert.equal(tags[0].tagName, 'ModalShell');
  assert.match(tags[0].topAttrs, /data-testid="ok-id"/);
});

test('verify-ui-preview-coverage · CLI --staged 与本地三源 diff 真实 Git 集成自证', () => {
  const { dir, git } = makeTempGitRepo();
  try {
    const fileRel = 'packages/ui/src/components-react/conversation/QuickModal.tsx';
    const fileAbs = path.join(dir, fileRel);
    fs.mkdirSync(path.dirname(fileAbs), { recursive: true });

    // 1. 未跟踪文件缺 data-testid -> 本地三源 diff 必拦
    fs.writeFileSync(fileAbs, 'export function QuickModal() { return <ModalShell open>Hi</ModalShell>; }\n', 'utf8');
    assert.equal(runCoverageCli([`--repo-root=${dir}`]), 1);

    // 2. 暂存带未引用 testid 的版本 -> --staged 必拦
    fs.writeFileSync(fileAbs, 'export function QuickModal() { return <ModalShell open data-testid="unref-quick-modal">Hi</ModalShell>; }\n', 'utf8');
    git(['add', fileRel]);
    assert.equal(runCoverageCli(['--staged', `--repo-root=${dir}`]), 1);

    // 3. 暂存带 scenes 已引用 testid 的版本（哪怕工作区后续改坏，--staged 只读暂存区 git show :file）-> 放行
    fs.writeFileSync(fileAbs, 'export function QuickModal() { return <ModalShell open data-testid="known-chat-modal">Hi</ModalShell>; }\n', 'utf8');
    git(['add', fileRel]);
    fs.writeFileSync(fileAbs, 'export function QuickModal() { return <ModalShell open>dirty-unstaged</ModalShell>; }\n', 'utf8');
    assert.equal(runCoverageCli(['--staged', `--repo-root=${dir}`]), 0);

    // 4. --staged 语料也必须来自暂存区：仅在工作区修改 scene（未 git add）不能让 --staged 误放行
    const sceneAbs = path.join(dir, 'scripts/preview/scenes/chat.mjs');
    fs.writeFileSync(
      sceneAbs,
      "export const chatScene = { id: 'chat', shots: [{ testId: 'known-chat-modal' }, { testId: 'unstaged-only-modal' }] };\n",
      'utf8',
    );
    fs.writeFileSync(fileAbs, 'export function QuickModal() { return <ModalShell open data-testid="unstaged-only-modal">Hi</ModalShell>; }\n', 'utf8');
    git(['add', fileRel]);
    assert.equal(runCoverageCli(['--staged', `--repo-root=${dir}`]), 1);
    git(['add', 'scripts/preview/scenes/chat.mjs']);
    assert.equal(runCoverageCli(['--staged', `--repo-root=${dir}`]), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verify-ui-preview-coverage · CLI --ci (merge-base) 模式真实 Git 集成自证', () => {
  const { dir, git } = makeTempGitRepo();
  try {
    git(['checkout', '-q', '-b', 'feat/ci-cov-test']);
    const fileRel = 'packages/ui/src/components-react/conversation/CiModal.tsx';
    const fileAbs = path.join(dir, fileRel);
    fs.mkdirSync(path.dirname(fileAbs), { recursive: true });

    // 1. 分支提交未引用的 Modal -> --ci --base=main 必拦
    fs.writeFileSync(fileAbs, 'export function CiModal() { return <ModalShell open data-testid="ci-unreferenced-modal">Hi</ModalShell>; }\n', 'utf8');
    git(['add', fileRel]);
    git(['commit', '-q', '-m', 'feat: add unreferenced modal']);
    assert.equal(runCoverageCli(['--ci', '--base=main', `--repo-root=${dir}`]), 1);

    // 2. 修复并提交已引用的 Modal，且即便工作区存在未提交的坏文件，--ci 只检查 merge-base...HEAD -> 放行
    fs.writeFileSync(fileAbs, 'export function CiModal() { return <ModalShell open data-testid="known-chat-modal">Hi</ModalShell>; }\n', 'utf8');
    git(['add', fileRel]);
    git(['commit', '-q', '-m', 'fix: wire known testid']);
    fs.writeFileSync(
      path.join(dir, 'packages/ui/src/components-react/conversation/UntrackedBrokenModal.tsx'),
      'export function Broken() { return <ModalShell open>no id</ModalShell>; }\n',
      'utf8',
    );
    assert.equal(runCoverageCli(['--ci', '--base=main', `--repo-root=${dir}`]), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
