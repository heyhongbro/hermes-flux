import * as React from 'react';
import {
  ArrowLeft,
  CalendarClock,
  SquareCheckBig,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Folder,
  Hash,
  Inbox,
  Link2,
  Maximize2,
  Minimize2,
  PanelLeft,
  Search,
  X,
} from 'lucide-react';
import type { FileTreeLoadState, RightPodMode } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import type { DeliverableListRowVM } from '../../lib/deliverableViewModel.js';
import {
  detectFileLanguage,
  renderFileTab,
  renderInspectorFileContent,
  renderInspectorFileTreePane,
  type ArtifactsCategoryFilter,
  type ArtifactsViewMode,
  type FileViewMode,
  type InspectorTab,
  type OpenFileItem,
  type OpenFilePreviewProjection,
} from '../../lib/inspectorViewHelpers.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';

export type { InspectorTab, FileViewMode, OpenFileItem, OpenFilePreviewProjection };

export interface InspectionPodProps {
  collapsed: boolean;
  podMode?: RightPodMode['kind'];
  innerOnly?: boolean;
  canReturnToStatus?: boolean;
  activeTab?: InspectorTab;
  gatewayConnected: boolean;
  isFullscreen?: boolean;
  openFiles?: OpenFileItem[];
  activeFilePath?: string;
  activeFileTabKey?: string;
  viewMode?: FileViewMode;
  showLineNumbers?: boolean;
  wordWrap?: boolean;
  searchOpen?: boolean;
  searchQuery?: string;
  fileTreeState?: FileTreeLoadState;
  fileTreeExpandedPaths?: readonly string[];
  fileTreeFilterQuery?: string;
  fileTreeCollapsed?: boolean;
  workspaceRoot?: string;
  workspaceRootName?: string;
  deliverables?: readonly DeliverableListRowVM[];
  automationActiveCount?: number;
  kanbanAttentionCount?: number;
  kanbanHasBlocked?: boolean;
  artifactsFilterQuery?: string;
  artifactsCategoryFilter?: ArtifactsCategoryFilter;
  artifactsViewMode?: ArtifactsViewMode;
  artifactsSelectMode?: boolean;
  artifactsSelectedPaths?: readonly string[];
  previewFile?: OpenFileItem;
  artifacts?: Array<{ id: string; name: string; type: string; size: string; preview?: string }>;
  browserFrame?: { url: string; title: string; screenshotUrl?: string };
  gitDiffs?: Array<{ file: string; additions: number; deletions: number; patch?: string }>;
  memories?: Array<{ category: string; content: string; updated?: string }>;
}

function resolveOpenFiles(props: InspectionPodProps): { files: OpenFileItem[]; currentFile?: OpenFileItem } {
  let files: OpenFileItem[] = [];
  if (props.openFiles && props.openFiles.length > 0) {
    files = [...props.openFiles];
  } else if (props.artifacts && props.artifacts.length > 0) {
    files = props.artifacts.map((a) => ({
      id: a.id,
      path: a.name,
      content: a.preview || '',
      language: detectFileLanguage(a.name),
    }));
  } else if (props.previewFile) {
    files = [
      {
        ...props.previewFile,
        language: props.previewFile.language || detectFileLanguage(props.previewFile.path),
      },
    ];
  }

  let currentFile: OpenFileItem | undefined;
  if (props.activeFileTabKey) {
    const byTabKey = files.find((f) => f.tabKey === props.activeFileTabKey);
    if (byTabKey && (!props.activeFilePath || byTabKey.path === props.activeFilePath)) {
      currentFile = byTabKey;
    }
  }
  if (!currentFile && props.activeFilePath) {
    currentFile = files.find((f) => f.tabKey === props.activeFilePath || f.path === props.activeFilePath);
  }
  if (!currentFile && files.length > 0) {
    currentFile = files[0];
  }
  return { files, currentFile };
}

export interface InspectorVerticalRailProps {
  activeTab: InspectorTab;
  collapsed: boolean;
  podMode?: RightPodMode['kind'];
  deliverablesCount?: number;
  automationActiveCount?: number;
  kanbanAttentionCount?: number;
  kanbanHasBlocked?: boolean;
}

/**
 * 右侧常驻无边框融合竖栏（`#flux-inspector-rail`）。
 */
export function InspectorVerticalRail({
  activeTab,
  collapsed,
  podMode,
  deliverablesCount = 0,
  automationActiveCount = 0,
  kanbanAttentionCount = 0,
  kanbanHasBlocked = false,
}: InspectorVerticalRailProps): React.ReactElement {
  const effectiveMode = podMode ?? (collapsed ? 'closed' : 'files');
  const isPodFilesOpen = !collapsed && effectiveMode === 'files';
  const isArtifactsActive = isPodFilesOpen && activeTab === 'artifacts';
  const isAutomationActive = isPodFilesOpen && activeTab === 'automation';
  const isKanbanActive = isPodFilesOpen && activeTab === 'kanban';
  const isFilesActive = isPodFilesOpen && !isArtifactsActive && !isAutomationActive && !isKanbanActive;

  return (
    <nav id="flux-inspector-rail" className="inspector-vertical-rail" aria-label={t('inspector.filesRailTitle')}>
      <button
        type="button"
        className={`vertical-tab-item ${isFilesActive ? 'active-tab' : ''}`}
        data-tab="preview"
        title={t('inspector.filesRailTitle')}
        aria-pressed={isFilesActive ? 'true' : 'false'}
      >
        <Folder size={16} strokeWidth={1.8} aria-hidden="true" />
      </button>
      <button
        type="button"
        className={`vertical-tab-item ${isArtifactsActive ? 'active-tab' : ''}`}
        data-tab="artifacts"
        title={t('inspector.artifactsRailTitle')}
        aria-pressed={isArtifactsActive ? 'true' : 'false'}
      >
        <Inbox size={16} strokeWidth={1.8} aria-hidden="true" />
        {deliverablesCount > 0 ? (
          <span className="vertical-tab-badge" data-testid="desktop-artifacts-badge">
            {deliverablesCount > 99 ? '99+' : deliverablesCount}
          </span>
        ) : null}
      </button>
      <button
        type="button"
        className={`vertical-tab-item ${isAutomationActive ? 'active-tab' : ''}`}
        data-tab="automation"
        data-testid="desktop-automation-rail-btn"
        title={t('automation.railTitle')}
        aria-pressed={isAutomationActive ? 'true' : 'false'}
      >
        <CalendarClock size={16} strokeWidth={1.8} aria-hidden="true" />
        {automationActiveCount > 0 ? (
          <span className="vertical-tab-badge" data-testid="desktop-automation-badge">
            {automationActiveCount > 99 ? '99+' : automationActiveCount}
          </span>
        ) : null}
      </button>
      <button
        type="button"
        className={`vertical-tab-item ${isKanbanActive ? 'active-tab' : ''}`}
        data-tab="kanban"
        data-testid="desktop-kanban-rail-btn"
        title={t('kanban.railTitle')}
        aria-pressed={isKanbanActive ? 'true' : 'false'}
      >
        <SquareCheckBig size={16} strokeWidth={1.8} aria-hidden="true" />
        {kanbanAttentionCount > 0 ? (
          <span
            className={`vertical-tab-badge ${kanbanHasBlocked ? 'is-danger' : 'is-warning'}`}
            data-testid="desktop-kanban-badge"
          >
            {kanbanAttentionCount > 99 ? '99+' : kanbanAttentionCount}
          </span>
        ) : null}
      </button>
    </nav>
  );
}

/**
 * 右侧悬浮工具窗内的文件树 + 多标签预览区域（挂载于 `#flux-inspector-files-host`）。
 *
 * 【设计意图 (Why)】
 *   外层 `#flux-inspector-pod` 承载展开/收起动画与 3 个独立持久 React 岛
 *   （`#react-right-pod-host`、`#react-artifacts-host`、`#react-automation-host`），
 *   仅本子树随 `files` 状态增量更新并在收起/切换至非文件态时返回 `null` 以卸载隐藏 `<iframe>`。
 */
export function InspectorFilesPane(props: InspectionPodProps): React.ReactElement | null {
  const activeTab: InspectorTab = props.activeTab || 'preview';
  const searchQuery = props.searchQuery || '';
  const searchInputRef = React.useRef<HTMLInputElement | null>(null);

  // fileViewerService 通过原生 DOM oninput 读写 #inspector-search-input，保持非受控并在外部重置时同步值
  React.useEffect(() => {
    const el = searchInputRef.current;
    if (el && el.value !== searchQuery) {
      el.value = searchQuery;
    }
  }, [searchQuery, props.searchOpen]);

  if (props.collapsed || activeTab === 'automation' || activeTab === 'kanban') {
    return null;
  }

  const deliverables = props.deliverables ?? [];
  const { files, currentFile } = resolveOpenFiles(props);
  if (activeTab === 'artifacts' && files.length === 0) {
    return null;
  }

  const hasOpenFiles = Boolean(
    (props.openFiles && props.openFiles.length > 0) ||
      (props.artifacts && props.artifacts.length > 0),
  );
  const isEmptyArtifactsView = activeTab === 'artifacts' && deliverables.length === 0 && !hasOpenFiles;
  const podMode: RightPodMode['kind'] = props.podMode ?? (props.collapsed ? 'closed' : 'files');
  const isFullscreen = Boolean(props.isFullscreen) && podMode !== 'closed';
  const viewMode = props.viewMode || 'rendered';
  const showLineNumbers = props.showLineNumbers ?? true;
  const wordWrap = props.wordWrap ?? false;
  const searchOpen = Boolean(props.searchOpen);
  const treeCollapsed = Boolean(props.fileTreeCollapsed);
  const fileTreeState: FileTreeLoadState = props.fileTreeState ?? { status: 'idle' };
  const isNonPreview = Boolean(currentFile?.isBinary || currentFile?.isTooLarge || currentFile?.isLoading);
  const searchPlaceholder = t('inspector.searchPlaceholder');

  const treePaneHtml =
    activeTab === 'artifacts' || treeCollapsed
      ? ''
      : renderInspectorFileTreePane({
          fileTreeState,
          expandedPaths: props.fileTreeExpandedPaths ?? [],
          activeFilePath: currentFile?.path || props.activeFilePath || '',
          filterQuery: props.fileTreeFilterQuery || '',
          workspaceRootName: props.workspaceRootName,
        });

  const tabsHtml =
    files.length > 0
      ? files.map((file) => renderFileTab(file, currentFile === file)).join('')
      : '';

  const contentHtml = currentFile
    ? renderInspectorFileContent(currentFile, {
        viewMode,
        showLineNumbers,
        wordWrap,
        searchQuery,
        workspaceRoot: props.workspaceRoot,
      })
    : '';

  return (
    <div className="inspector-floating-window" data-artifacts-empty={isEmptyArtifactsView ? 'true' : 'false'}>
      {treePaneHtml ? (
        <div style={{ display: 'contents' }} dangerouslySetInnerHTML={{ __html: treePaneHtml }} />
      ) : null}
      {activeTab !== 'artifacts' && !treeCollapsed ? (
        <div
          className="inspector-tree-resize-handle"
          data-inspector-tree-handle="true"
          role="separator"
          aria-orientation="vertical"
          tabIndex={0}
          title={t('inspector.treeResizeHandleTitle')}
        />
      ) : null}

      <div className="inspector-work-pane" data-has-file={currentFile ? 'true' : 'false'}>
        <div className="inspector-tabs-bar">
          {activeTab !== 'artifacts' && treeCollapsed ? (
            <button
              type="button"
              id="btn-file-tree-expand"
              className="icon-btn"
              title={t('inspector.fileTreeExpand')}
              style={{ marginLeft: '4px' }}
            >
              <PanelLeft size={13} strokeWidth={1.8} aria-hidden="true" />
            </button>
          ) : null}
          {files.length > 0 ? (
            <div className="inspector-tabs-list" dangerouslySetInnerHTML={{ __html: tabsHtml }} />
          ) : (
            <div className="inspector-tabs-list">
              <div className="inspector-empty-tab-hint">{t('inspector.noOpenFiles')}</div>
            </div>
          )}

          <div className="inspector-pane-window-controls">
            {props.canReturnToStatus ? (
              <button
                type="button"
                id="btn-inspector-back-status"
                className="icon-btn"
                title={t('statusPod.backToStatus')}
                aria-label={t('statusPod.backToStatus')}
              >
                <ArrowLeft size={13} strokeWidth={2} aria-hidden="true" />
              </button>
            ) : null}
            <button
              type="button"
              id="toggle-inspector-fullscreen-btn"
              className="icon-btn"
              title={isFullscreen ? t('inspector.exitFullscreen') : t('inspector.enterFullscreen')}
            >
              {isFullscreen ? (
                <Minimize2 size={13} strokeWidth={2} aria-hidden="true" />
              ) : (
                <Maximize2 size={13} strokeWidth={2} aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              id="toggle-inspector-close-btn"
              className="icon-btn"
              title={t('inspector.collapse')}
            >
              <X size={12} strokeWidth={2} aria-hidden="true" />
            </button>
          </div>
        </div>

        {currentFile ? (
          <div className="inspector-action-toolbar">
            <div className="inspector-file-path" title={currentFile.path}>
              <span>{currentFile.path}</span>
            </div>

            <div className="inspector-toolbar-actions">
              <button
                type="button"
                id="btn-file-toggle-mode"
                className={`icon-btn ${viewMode === 'rendered' && !isNonPreview ? 'active-tool-btn' : ''}`}
                title={viewMode === 'rendered' ? t('inspector.viewRaw') : t('inspector.viewRendered')}
                disabled={isNonPreview}
              >
                <Eye size={13} strokeWidth={1.8} aria-hidden="true" />
              </button>
              <button
                type="button"
                id="btn-file-search"
                className={`icon-btn ${searchOpen && !isNonPreview ? 'active-tool-btn' : ''}`}
                title={t('inspector.findInFile')}
                disabled={isNonPreview}
              >
                <Search size={13} strokeWidth={1.8} aria-hidden="true" />
              </button>
              <button
                type="button"
                id="btn-file-toggle-lineno"
                className={`icon-btn ${showLineNumbers && !isNonPreview ? 'active-tool-btn' : ''}`}
                title={showLineNumbers ? t('inspector.hideLineNumbers') : t('inspector.showLineNumbers')}
                disabled={isNonPreview}
              >
                <Hash size={13} strokeWidth={1.8} aria-hidden="true" />
              </button>
              <button
                type="button"
                id="btn-file-open-external"
                className="icon-btn"
                title={t('inspector.openExternal')}
              >
                <ExternalLink size={13} strokeWidth={1.8} aria-hidden="true" />
              </button>
              <button
                type="button"
                id="btn-file-copy-content"
                className="icon-btn"
                title={t('inspector.copyContent')}
                disabled={isNonPreview}
              >
                <Copy size={13} strokeWidth={1.8} aria-hidden="true" />
              </button>
              <button
                type="button"
                id="btn-file-copy-path"
                className="icon-btn"
                title={t('inspector.copyPath')}
              >
                <Link2 size={13} strokeWidth={1.8} aria-hidden="true" />
              </button>
              <button
                type="button"
                id="btn-file-download"
                className="icon-btn"
                title={t('inspector.download')}
              >
                <Download size={13} strokeWidth={1.8} aria-hidden="true" />
              </button>
            </div>
          </div>
        ) : null}

        {searchOpen && !isNonPreview && currentFile ? (
          <div id="inspector-search-container" className="inspector-search-bar">
            <Search size={13} strokeWidth={2} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <Input
              ref={searchInputRef}
              id="inspector-search-input"
              className="min-w-0 flex-1"
              size="sm"
              type="text"
              defaultValue={searchQuery}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
            />
            <Button
              type="button"
              id="btn-close-search"
              variant="ghost"
              size="icon-xs"
              className="icon-btn"
              title={t('inspector.closeSearch')}
            >
              <X size={12} strokeWidth={2} aria-hidden="true" />
            </Button>
          </div>
        ) : null}

        {currentFile ? (
          <div className="inspector-content-pane" dangerouslySetInnerHTML={{ __html: contentHtml }} />
        ) : (
          <div className="inspector-content-pane">
            <div className="inspector-empty-preview">
              <FileText size={32} strokeWidth={1.5} className="opacity-40" aria-hidden="true" />
              <div className="inspector-empty-preview-title">{t('inspector.noFile')}</div>
              <div className="inspector-empty-preview-sub">{t('inspector.selectFilePrompt')}</div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * 右侧检查舱完整壳组件（用于 SSR 静态验收与测试）。
 */
export function InspectionPod(props: InspectionPodProps): React.ReactElement | null {
  if (props.innerOnly) {
    return <InspectorFilesPane {...props} />;
  }
  const activeTab: InspectorTab = props.activeTab || 'preview';
  const podMode: RightPodMode['kind'] = props.podMode ?? (props.collapsed ? 'closed' : 'files');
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

  return (
    <div id="flux-inspector-shell" className={`flux-inspector-shell ${isFullscreen ? 'inspector-shell-fullscreen' : ''}`}>
      <aside
        id="flux-inspector-pod"
        className={podClasses.join(' ')}
        data-pod-mode={podMode}
        data-inspector-tab={activeTab}
        data-has-open-files={hasOpenFiles ? 'true' : 'false'}
        data-artifacts-empty={isEmptyArtifactsView ? 'true' : 'false'}
      >
        <div
          className="rail-resize-handle"
          data-rail-handle="right"
          role="separator"
          aria-orientation="vertical"
          tabIndex={0}
          title={t('inspector.resizeHandleTitle')}
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            bottom: 0,
            zIndex: 60,
            cursor: 'col-resize',
          }}
        />
        <div id="react-right-pod-host" data-flux-island="" />
        <div id="react-artifacts-host" data-flux-island="" />
        <div
          className="inspector-tree-resize-handle inspector-artifacts-resize-handle"
          data-inspector-tree-handle="true"
          data-artifacts-resize-handle="true"
          role="separator"
          aria-orientation="vertical"
          tabIndex={0}
          title={t('inspector.treeResizeHandleTitle')}
        />
        <div id="flux-inspector-files-host">
          <InspectorFilesPane {...props} />
        </div>
        <div id="react-automation-host" data-flux-island="" />
      </aside>
      <InspectorVerticalRail
        activeTab={activeTab}
        collapsed={props.collapsed}
        podMode={podMode}
        deliverablesCount={deliverables.length}
        automationActiveCount={props.automationActiveCount ?? 0}
      />
    </div>
  );
}
