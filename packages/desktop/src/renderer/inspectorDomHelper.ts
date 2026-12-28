/**
 * 右侧检查舱 Props 映射与竖向导轨 DOM 同步辅助模块 (InspectorDomHelper)
 *
 * 【设计意图 (Why)】
 *   把 `buildInspectorProps` 与 `#flux-inspector-rail` 竖向 Tab/计数徽标的增量 DOM 更新从
 *   `renderCoordinator.ts` 中拆分出来，维持主协调器简洁可读（< 1500 行）且无重复标志位逻辑。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 检查舱局部更新时绝不能整块替换 `#flux-inspector-rail` 的 outerHTML，否则破坏展开动画；
 *      仅按需增删 `.active-tab` 类名与 `.vertical-tab-badge` 计数角标；
 *   2. 严禁出现 `as any`，全部使用安全 classList/dataset 访问器。
 *
 * 【约束与规则 (Rules)】
 *   - 仅依赖 `@hermes-flux/core`、`@hermes-flux/ui` 与本地 `appState.ts`。
 */

import { extractPathBasename, type DeliverableItem } from '@hermes-flux/core';
import {
  buildDeliverableListItems,
  getLocale,
  mountInspectorFilesPane,
  t,
  type InspectionPodProps,
} from '@hermes-flux/ui';
import { resolveActiveWorkspaceCwd, type AppState } from './state/appState.js';

export type InspectionPodSnapshotProps = InspectionPodProps;

interface MountedInspectorFilesEntry {
  props: InspectionPodProps;
  update: () => void;
}

const inspectorFilesMounts = new WeakMap<HTMLElement, MountedInspectorFilesEntry>();

function buildVerticalRailHtml(
  activeTab: string,
  collapsed: boolean,
  podMode: string,
  deliverablesCount: number,
  automationActiveCount: number,
  kanbanAttentionCount: number,
  kanbanHasBlocked: boolean,
): string {
  const isPodFilesOpen = !collapsed && podMode === 'files';
  const isArtifactsActive = isPodFilesOpen && activeTab === 'artifacts';
  const isAutomationActive = isPodFilesOpen && activeTab === 'automation';
  const isKanbanActive = isPodFilesOpen && activeTab === 'kanban';
  const isFilesActive = isPodFilesOpen && !isArtifactsActive && !isAutomationActive && !isKanbanActive;
  const countBadge =
    deliverablesCount > 0
      ? `<span class="vertical-tab-badge" data-testid="desktop-artifacts-badge">${deliverablesCount > 99 ? '99+' : deliverablesCount}</span>`
      : '';
  const automationBadge =
    automationActiveCount > 0
      ? `<span class="vertical-tab-badge" data-testid="desktop-automation-badge">${automationActiveCount > 99 ? '99+' : automationActiveCount}</span>`
      : '';
  const kanbanBadge =
    kanbanAttentionCount > 0
      ? `<span class="vertical-tab-badge ${kanbanHasBlocked ? 'is-danger' : 'is-warning'}" data-testid="desktop-kanban-badge">${kanbanAttentionCount > 99 ? '99+' : kanbanAttentionCount}</span>`
      : '';
  return `
    <nav id="flux-inspector-rail" class="inspector-vertical-rail" aria-label="${t('inspector.filesRailTitle')}">
      <button type="button" class="vertical-tab-item ${isFilesActive ? 'active-tab' : ''}" data-tab="preview" title="${t('inspector.filesRailTitle')}" aria-pressed="${isFilesActive ? 'true' : 'false'}">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
      </button>
      <button type="button" class="vertical-tab-item ${isArtifactsActive ? 'active-tab' : ''}" data-tab="artifacts" title="${t('inspector.artifactsRailTitle')}" aria-pressed="${isArtifactsActive ? 'true' : 'false'}">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>
        ${countBadge}
      </button>
      <button type="button" class="vertical-tab-item ${isAutomationActive ? 'active-tab' : ''}" data-tab="automation" data-testid="desktop-automation-rail-btn" title="${t('automation.railTitle')}" aria-pressed="${isAutomationActive ? 'true' : 'false'}">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 7.5V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.5"/><path d="M16 2v4"/><path d="M8 2v4"/><path d="M3 10h5"/><path d="M17.5 17.5 16 16.3V14"/><circle cx="16" cy="16" r="6"/></svg>
        ${automationBadge}
      </button>
      <button type="button" class="vertical-tab-item ${isKanbanActive ? 'active-tab' : ''}" data-tab="kanban" data-testid="desktop-kanban-rail-btn" title="${t('kanban.railTitle')}" aria-pressed="${isKanbanActive ? 'true' : 'false'}">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 10.656V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12.344"/><path d="m9 11 3 3L22 4"/></svg>
        ${kanbanBadge}
      </button>
    </nav>
  `;
}

/** 渲染右侧检查舱持久外框与 4 个 React 宿主锚点（文件面板内容由 React `InspectorFilesPane` 挂载至 `#flux-inspector-files-host`）。 */
export function renderInspectionPodShellHtml(props: InspectionPodProps): string {
  const activeTab = props.activeTab || 'preview';
  const podMode = props.podMode ?? (props.collapsed ? 'closed' : 'files');
  const deliverables = props.deliverables ?? [];
  const hasOpenFiles = Boolean(
    (props.openFiles && props.openFiles.length > 0) ||
      (props.artifacts && props.artifacts.length > 0),
  );
  const isEmptyArtifactsView = activeTab === 'artifacts' && deliverables.length === 0 && !hasOpenFiles;
  const isFullscreen = Boolean(props.isFullscreen) && podMode !== 'closed';
  const podClasses = ['flux-inspector-pod'];
  if (props.collapsed) {
    podClasses.push('inspector-collapsed');
  } else if (isFullscreen) {
    podClasses.push('inspector-fullscreen');
  }
  const railHtml = buildVerticalRailHtml(
    activeTab,
    props.collapsed,
    podMode,
    deliverables.length,
    props.automationActiveCount ?? 0,
    props.kanbanAttentionCount ?? 0,
    Boolean(props.kanbanHasBlocked),
  );
  return `
    <div id="flux-inspector-shell" class="flux-inspector-shell ${isFullscreen ? 'inspector-shell-fullscreen' : ''}">
      <aside id="flux-inspector-pod" class="${podClasses.join(' ')}" data-pod-mode="${podMode}" data-inspector-tab="${activeTab}" data-has-open-files="${hasOpenFiles ? 'true' : 'false'}" data-artifacts-empty="${isEmptyArtifactsView ? 'true' : 'false'}">
        <div class="rail-resize-handle" data-rail-handle="right" role="separator" aria-orientation="vertical" tabindex="0" title="${t('inspector.resizeHandleTitle')}" style="position: absolute; left: 0; top: 0; bottom: 0; z-index: 60; cursor: col-resize;"></div>
        <div id="react-right-pod-host" data-flux-island=""></div>
        <div id="react-artifacts-host" data-flux-island=""></div>
        <div class="inspector-tree-resize-handle inspector-artifacts-resize-handle" data-inspector-tree-handle="true" data-artifacts-resize-handle="true" role="separator" aria-orientation="vertical" tabindex="0" title="${t('inspector.treeResizeHandleTitle')}"></div>
        <div id="flux-inspector-files-host"></div>
        <div id="react-automation-host" data-flux-island=""></div>
        <div id="react-kanban-host" data-flux-island=""></div>
      </aside>
      ${railHtml}
    </div>
  `;
}

let nextObjId = 1;
const objIds = new WeakMap<object, number>();
function refId(value: object | undefined | null): number {
  if (!value) return 0;
  let id = objIds.get(value);
  if (!id) {
    id = nextObjId++;
    objIds.set(value, id);
  }
  return id;
}

function buildFilesPaneFingerprint(props: InspectionPodProps): string {
  const filesKey = (props.openFiles ?? [])
    .map((f) => `${refId(f)}:${f.tabKey || f.path}:${f.language || ''}:${f.content?.length ?? 0}:${f.isLoading ? 1 : 0}:${f.isBinary ? 1 : 0}:${f.isTooLarge ? 1 : 0}:${f.isDiff ? 1 : 0}:${f.isVideo ? 1 : 0}:${refId(f.preview)}:${f.preview?.revision ?? 0}:${f.preview?.frameUrl ? 1 : 0}:${f.preview?.inlinedHtml ? 1 : 0}`)
    .join('|');
  const treeKey = `${refId(props.fileTreeState)}:${props.fileTreeState?.status ?? 'idle'}`;
  return [
    getLocale(),
    props.gatewayConnected ? 1 : 0,
    props.activeTab || 'preview',
    props.podMode || 'files',
    props.canReturnToStatus ? 1 : 0,
    props.isFullscreen ? 1 : 0,
    props.activeFilePath || '',
    props.activeFileTabKey || '',
    props.viewMode || 'rendered',
    props.showLineNumbers ? 1 : 0,
    props.wordWrap ? 1 : 0,
    props.searchOpen ? 1 : 0,
    props.searchQuery || '',
    props.fileTreeCollapsed ? 1 : 0,
    props.fileTreeFilterQuery || '',
    refId(props.fileTreeExpandedPaths),
    (props.fileTreeExpandedPaths ?? []).join(','),
    props.workspaceRoot || '',
    props.workspaceRootName || '',
    refId(props.deliverables),
    (props.deliverables ?? []).length,
    refId(props.artifacts),
    refId(props.previewFile),
    treeKey,
    filesKey,
  ].join('::');
}

function getAutomationActiveCount(state: AppState): number {
  return state.automationJobsState?.status === 'ready'
    ? state.automationJobsState.data.filter((j) => j.enabled).length
    : 0;
}

function getKanbanAttentionMeta(state: AppState): { count: number; hasBlocked: boolean } {
  if (state.kanbanTasksState?.status !== 'ready') return { count: 0, hasBlocked: false };
  let count = 0;
  let hasBlocked = false;
  for (const item of state.kanbanTasksState.data) {
    if (item.status === 'review') count += 1;
    else if (item.status === 'blocked') {
      count += 1;
      hasBlocked = true;
    }
  }
  return { count, hasBlocked };
}

/** 安全切换元素 CSS 类名（兼容轻量测试 DOM 桩）。 */
export function setInspectorClassFlag(el: Element | null | undefined, cls: string, on: boolean): void {
  if (!el?.classList) return;
  if (typeof el.classList.toggle === 'function') {
    el.classList.toggle(cls, on);
  } else if (on) {
    el.classList.add(cls);
  } else {
    el.classList.remove(cls);
  }
}

/** 安全同步检查舱当前容器模式属性。 */
export function setInspectorPodModeAttr(el: HTMLElement, mode: string): void {
  if (el.dataset) el.dataset.podMode = mode;
  el.setAttribute?.('data-pod-mode', mode);
}

/** 构造传入 `InspectorFilesPane` / `renderInspectionPodShellHtml` 的完整只读视图 Props。 */
export function buildInspectorProps(
  state: AppState,
  collapsed: boolean,
  getSessionDeliverables?: () => readonly DeliverableItem[],
  automationActiveCount = getAutomationActiveCount(state),
): InspectionPodSnapshotProps {
  const cwd = resolveActiveWorkspaceCwd(state);
  const deliverables = getSessionDeliverables
    ? buildDeliverableListItems(getSessionDeliverables())
    : [];
  return {
    collapsed,
    podMode: state.rightPodMode?.kind ?? (collapsed ? 'closed' : 'files'),
    canReturnToStatus: state.rightPodMode?.kind === 'files' && state.rightPodMode?.returnTo === 'status',
    activeTab: state.activeInspectorTab,
    gatewayConnected: state.gatewayConnected,
    isFullscreen: state.inspectorFullscreen,
    openFiles: state.openFiles,
    activeFilePath: state.activeFilePath,
    activeFileTabKey: state.activeFileTabKey,
    viewMode: state.fileViewMode,
    showLineNumbers: state.fileShowLineNumbers,
    wordWrap: state.fileWordWrap,
    searchOpen: state.fileSearchOpen,
    searchQuery: state.fileSearchQuery,
    fileTreeState: state.fileTreeState ?? { status: 'idle' as const },
    fileTreeExpandedPaths: state.fileTreeExpandedPaths ?? [],
    fileTreeFilterQuery: state.fileTreeFilterQuery ?? '',
    fileTreeCollapsed: state.fileTreeCollapsed ?? false,
    workspaceRoot: cwd || (state.fileTreeState?.status === 'ready' ? state.fileTreeState.rootPath : undefined),
    workspaceRootName: extractPathBasename(
      cwd || (state.fileTreeState?.status === 'ready' ? state.fileTreeState.rootPath : ''),
    ),
    deliverables,
    automationActiveCount,
    kanbanAttentionCount: getKanbanAttentionMeta(state).count,
    kanbanHasBlocked: getKanbanAttentionMeta(state).hasBlocked,
    artifactsFilterQuery: state.artifactsFilterQuery ?? '',
    artifactsCategoryFilter: state.artifactsCategoryFilter ?? 'all',
    artifactsViewMode: state.artifactsViewMode ?? 'list',
    artifactsSelectMode: Boolean(state.artifactsSelectMode),
    artifactsSelectedPaths: state.artifactsSelectedPaths ?? [],
    artifacts: state.artifacts,
    browserFrame: state.browserFrame,
    gitDiffs: state.gitDiffs,
    memories: state.memories,
  };
}

function syncVerticalTabBadge(btn: Element, testId: string, count: number, extraClass?: string): void {
  if (typeof btn.querySelector !== 'function') return;
  let badge = btn.querySelector('.vertical-tab-badge') as HTMLElement | null;
  if (count > 0) {
    const label = count > 99 ? '99+' : String(count);
    if (!badge && typeof document !== 'undefined' && typeof btn.appendChild === 'function') {
      badge = document.createElement('span');
      badge.className = extraClass ? `vertical-tab-badge ${extraClass}` : 'vertical-tab-badge';
      badge.setAttribute('data-testid', testId);
      btn.appendChild(badge);
    }
    if (badge) {
      badge.className = extraClass ? `vertical-tab-badge ${extraClass}` : 'vertical-tab-badge';
      badge.textContent = label;
    }
  } else if (badge) {
    badge.remove();
  }
}

/** 增量同步右侧竖向导轨 `#flux-inspector-rail` 的激活 Tab 高亮与成果物/定时任务计数角标。 */
export function syncInspectorRailChrome(
  root: ParentNode,
  state: AppState,
  targetMode: string,
  deliverablesCount: number,
  automationActiveCount = getAutomationActiveCount(state),
): void {
  const inspectEl = root.querySelector('#flux-inspector-pod') as HTMLElement | null;
  const hasOpenFiles = Boolean((state.openFiles?.length ?? 0) > 0 || (state.artifacts?.length ?? 0) > 0);
  const isArtifactsEmpty =
    state.activeInspectorTab === 'artifacts' && deliverablesCount === 0 && !hasOpenFiles;
  if (inspectEl) {
    inspectEl.setAttribute?.('data-inspector-tab', state.activeInspectorTab);
    inspectEl.setAttribute?.('data-has-open-files', hasOpenFiles ? 'true' : 'false');
    inspectEl.setAttribute?.('data-artifacts-empty', isArtifactsEmpty ? 'true' : 'false');
  }
  const railEl = root.querySelector('#flux-inspector-rail');
  if (railEl) {
    railEl.setAttribute?.('aria-label', t('inspector.filesRailTitle'));
  }
  const rightHandle = root.querySelector('.rail-resize-handle[data-rail-handle="right"]');
  if (rightHandle) {
    rightHandle.setAttribute?.('title', t('inspector.resizeHandleTitle'));
  }
  const treeHandle = root.querySelector('.inspector-tree-resize-handle');
  if (treeHandle) {
    treeHandle.setAttribute?.('title', t('inspector.treeResizeHandleTitle'));
  }
  const isPodFilesOpen = !state.inspectorCollapsed && targetMode === 'files';
  root.querySelectorAll('#flux-inspector-rail .vertical-tab-item').forEach((btn) => {
    const btnEl = btn as Partial<HTMLElement>;
    const btnTab = typeof btn.getAttribute === 'function' ? btn.getAttribute('data-tab') : btnEl.dataset?.tab;
    const active =
      isPodFilesOpen &&
      (btnTab === 'artifacts'
        ? state.activeInspectorTab === 'artifacts'
        : btnTab === 'automation'
          ? state.activeInspectorTab === 'automation'
          : btnTab === 'kanban'
            ? state.activeInspectorTab === 'kanban'
            : state.activeInspectorTab !== 'artifacts' && state.activeInspectorTab !== 'automation' && state.activeInspectorTab !== 'kanban');
    setInspectorClassFlag(btn, 'active-tab', active);
    btn.setAttribute?.('aria-pressed', active ? 'true' : 'false');
    if (btnTab === 'artifacts') {
      btn.setAttribute?.('title', t('inspector.artifactsRailTitle'));
      syncVerticalTabBadge(btn, 'desktop-artifacts-badge', deliverablesCount);
    } else if (btnTab === 'automation') {
      btn.setAttribute?.('title', t('automation.railTitle'));
      syncVerticalTabBadge(btn, 'desktop-automation-badge', automationActiveCount);
    } else if (btnTab === 'kanban') {
      const meta = getKanbanAttentionMeta(state);
      btn.setAttribute?.('title', t('kanban.railTitle'));
      syncVerticalTabBadge(btn, 'desktop-kanban-badge', meta.count, meta.hasBlocked ? 'is-danger' : 'is-warning');
    } else {
      btn.setAttribute?.('title', t('inspector.filesRailTitle'));
    }
  });
}

/**
 * 同步 `#flux-inspector-files-host` 内容；收起、切至非 `files` 模式或处于 `automation` 页签时立即清空宿主以卸载隐藏 `<iframe>`。
 */
export function syncInspectorFilesHost(
  root: ParentNode,
  state: AppState,
  targetMode: string,
  lastHtml: string | null,
  getSessionDeliverables?: () => readonly DeliverableItem[],
): string | null {
  const filesHost = root.querySelector('#flux-inspector-files-host') as HTMLElement | null;
  const hasOpenFiles = Boolean((state.openFiles?.length ?? 0) > 0 || (state.artifacts?.length ?? 0) > 0);
  if (
    state.inspectorCollapsed ||
    targetMode !== 'files' ||
    state.activeInspectorTab === 'automation' ||
    state.activeInspectorTab === 'kanban' ||
    (state.activeInspectorTab === 'artifacts' && !hasOpenFiles)
  ) {
    if (filesHost) {
      const mounted = inspectorFilesMounts.get(filesHost);
      if (mounted) {
        if (filesHost.isConnected) {
          mounted.props = { collapsed: true, gatewayConnected: state.gatewayConnected, innerOnly: true };
          mounted.update();
        } else {
          inspectorFilesMounts.delete(filesHost);
          filesHost.innerHTML = '';
        }
      } else if (filesHost.innerHTML !== '' || filesHost.childElementCount > 0) {
        filesHost.innerHTML = '';
      }
    }
    return null;
  }
  if (!filesHost) return lastHtml;
  const nextProps: InspectionPodProps = {
    ...buildInspectorProps(state, false, getSessionDeliverables),
    innerOnly: true,
  };
  const nextKey = buildFilesPaneFingerprint(nextProps);
  if (filesHost.isConnected) {
    const mounted = inspectorFilesMounts.get(filesHost);
    if (!mounted) {
      const entry: MountedInspectorFilesEntry = {
        props: nextProps,
        update: () => {},
      };
      entry.update = mountInspectorFilesPane(filesHost, () => entry.props);
      inspectorFilesMounts.set(filesHost, entry);
      return nextKey;
    }
    if (lastHtml !== nextKey || filesHost.childElementCount === 0) {
      mounted.props = nextProps;
      mounted.update();
      return nextKey;
    }
    return lastHtml;
  }
  return nextKey;
}
