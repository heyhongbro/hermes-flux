/**
 * PR #89 Kanban Workspace 桌面端 + 移动端 L1–L4 预览场景。
 * 审查基线：Design System 2.0 规范 + `docs/feature-trees/kanban-workspace.md`。
 * 若当前分支尚未包含 Kanban UI（如 `origin/main`），`isAvailable()` 返回 false 安全跳过。
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  connectDirectInUi,
  smoothClick,
  waitForConnPillDetach,
  waitForStableLayout,
} from '../scene-helpers.mjs';

function hasKanbanUi(repoRoot) {
  return fs.existsSync(path.join(repoRoot, 'packages/ui/src/components-react/kanban/KanbanWorkspace.tsx'));
}

const kanbanDesktopScene = {
  id: 'kanban',
  title: 'Kanban Workspace: Docked, Fullscreen, Detail & Modals (Desktop)',
  viewport: { width: 1280, height: 800 },
  isMobile: false,
  locales: ['zh-CN', 'en-US'],
  isAvailable: hasKanbanUi,
  async run(ctx) {
    const { page, liveUrl, harness, initialConnect, locale, capture } = ctx;
    if (initialConnect) {
      await connectDirectInUi(page, liveUrl, harness);
    }

    const railBtn = page.getByTestId('desktop-kanban-rail-btn');
    await railBtn.waitFor({ state: 'visible', timeout: 15_000 });
    await smoothClick(page, railBtn);
    await page.getByTestId('kanban-workspace').waitFor({ state: 'visible', timeout: 15_000 });
    await waitForStableLayout(page, 'kanban-workspace', 320);

    // L1: Docked kanban list (bilingual)
    await capture({
      shotId: 'docked',
      label: 'Kanban Docked List',
      level: 'L1',
      bilingual: true,
      testId: 'kanban-workspace',
    });

    if (locale !== 'zh-CN') return;

    // L2: Fullscreen board columns (默认视图为 tasks，全屏后需切换到 board 视图才会渲染 kanban-board-picker)
    await smoothClick(page, page.getByTestId('kanban-fullscreen-btn'));
    await smoothClick(page, page.getByTestId('kanban-view-board-btn'));
    await page.getByTestId('kanban-board-picker').waitFor({ state: 'visible', timeout: 10_000 });
    await capture({
      shotId: 'fullscreen',
      label: 'Kanban Fullscreen Board',
      level: 'L2',
      bilingual: false,
      testId: 'kanban-workspace',
    });

    // L3: Task detail drawer (running/review card)
    const firstCardOpen = page.getByTestId('kanban-card-open-btn').first();
    await smoothClick(page, firstCardOpen);
    await page.getByTestId('kanban-task-detail').waitFor({ state: 'visible', timeout: 10_000 });
    await capture({
      shotId: 'detail',
      label: 'Kanban Task Detail Drawer',
      level: 'L3',
      bilingual: false,
      testId: 'kanban-task-detail',
    });
    const drawerClose = page.getByTestId('kanban-drawer-close-btn');
    if ((await drawerClose.count()) > 0 && (await drawerClose.isVisible())) {
      await smoothClick(page, drawerClose);
    }

    // L4: Create task modal (PR #89 接入点 1: KanbanCreateModal <ModalShell data-testid="kanban-create-modal">)
    await smoothClick(page, page.getByTestId('kanban-new-btn'));
    const createModal = page.getByTestId('kanban-create-modal');
    await createModal.waitFor({ state: 'visible', timeout: 10_000 });
    await capture({
      shotId: 'create-modal',
      label: 'Kanban Create Task Modal',
      level: 'L4',
      bilingual: false,
      testId: 'kanban-create-modal',
    });
    await page.keyboard.press('Escape');
    await createModal.waitFor({ state: 'detached', timeout: 10_000 });

    // L4: Orchestration settings modal (PR #89 接入点 2: KanbanOrchestrationModal <ModalShell data-testid="kanban-orchestration-modal">)
    const orchBtn = page.getByTestId('kanban-fs-orch-btn');
    await smoothClick(page, orchBtn);
    const orchModal = page.getByTestId('kanban-orchestration-modal');
    await orchModal.waitFor({ state: 'visible', timeout: 10_000 });
    await capture({
      shotId: 'orchestration-modal',
      label: 'Kanban Orchestration Modal',
      level: 'L4',
      bilingual: false,
      testId: 'kanban-orchestration-modal',
    });
    await page.keyboard.press('Escape');
  },
};

const kanbanMobileScene = {
  id: 'mobile-kanban',
  title: 'Mobile Kanban Workspace, Filter Sheet & Detail (390x844)',
  viewport: { width: 390, height: 844 },
  isMobile: true,
  locales: ['zh-CN', 'en-US'],
  isAvailable: hasKanbanUi,
  async run(ctx) {
    const { page, liveUrl, harness, initialConnect, locale, capture } = ctx;
    if (initialConnect) {
      await connectDirectInUi(page, liveUrl, harness, { mobile: true });
    }
    await page.getByTestId('mobile-hub-menu-trigger').waitFor({ state: 'visible', timeout: 15_000 });
    await smoothClick(page, page.getByTestId('mobile-hub-menu-trigger'));
    await smoothClick(page, page.getByTestId('mobile-hub-menu-kanban'));
    await page.getByTestId('mobile-kanban-screen').waitFor({ state: 'visible', timeout: 15_000 });
    await waitForConnPillDetach(page);

    // L1: Mobile kanban list (bilingual)
    await capture({
      shotId: 'list',
      label: 'Mobile Kanban Screen',
      level: 'L1',
      bilingual: true,
      testId: 'mobile-kanban-screen',
    });

    if (locale !== 'zh-CN') return;

    // L2: Mobile filter sheet (PR #89 接入点 3: KanbanWorkspace <ModalShell data-testid="mobile-kanban-filter-sheet">)
    await smoothClick(page, page.getByTestId('mobile-kanban-filter-btn'));
    const filterSheet = page.getByTestId('mobile-kanban-filter-sheet');
    await filterSheet.waitFor({ state: 'visible', timeout: 10_000 });
    await capture({
      shotId: 'filter-sheet',
      label: 'Mobile Kanban Filter Sheet',
      level: 'L2',
      bilingual: false,
      testId: 'mobile-kanban-filter-sheet',
    });
    await page.keyboard.press('Escape');
    await filterSheet.waitFor({ state: 'detached', timeout: 10_000 });

    // L3: Mobile task detail + sticky footer
    await smoothClick(page, page.getByTestId('kanban-card-open-btn').first());
    await page.getByTestId('mobile-kanban-detail').waitFor({ state: 'visible', timeout: 10_000 });
    await capture({
      shotId: 'detail',
      label: 'Mobile Kanban Task Detail',
      level: 'L3',
      bilingual: false,
      testId: 'mobile-kanban-detail',
    });
    // 关闭详情页必须点详情页顶栏返回按钮（不能点底层列表的 mobile-kanban-back-btn，否则会退出整个看板）
    const detailBackBtn = page.getByTestId('mobile-kanban-detail').locator('header button').first();
    await smoothClick(page, detailBackBtn);
    await page.getByTestId('mobile-kanban-detail').waitFor({ state: 'hidden', timeout: 10_000 });

    // L4: Mobile create sheet
    await smoothClick(page, page.getByTestId('mobile-kanban-create-btn'));
    await page.getByTestId('kanban-create-modal').waitFor({ state: 'visible', timeout: 10_000 });
    await capture({
      shotId: 'create-sheet',
      label: 'Mobile Kanban Create Sheet',
      level: 'L4',
      bilingual: false,
      testId: 'kanban-create-modal',
    });
    await page.keyboard.press('Escape');
  },
};

export default [kanbanDesktopScene, kanbanMobileScene];
