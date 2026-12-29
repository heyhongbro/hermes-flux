/**
 * 移动端无顶栏检查舱右屏 (MobileInspectorScreen)
 *
 * 【设计意图 (Why)】
 *   提供与桌面右栏同源的产出检视能力，并按竖屏体验极简化：
 *   1. 无顶栏，顶部悬浮单排四栏等分下划线 Tab（基于 primitives/Tabs：`子代理/成员 | 成果物 | 变更 | 文件`）占满全宽，
 *      搭配可复用 CollectionFilterBar 轻量下拉菜单筛选，支持任意空白区右滑或系统返回手势切回对话舞台；
 *   2. `子代理` Tab 直接与桌面 `SubagentStore` 同源，支持运行中置顶、已结束折叠及全屏执行流详情页；
 *      群聊聚焦下展示实时群成员活跃清单（缺省回退静态成员）；
 *   3. `文件` Tab 直接与桌面 `InspectionPod` 对齐，复用 `@hermes-flux/core` 工作区文件树过滤与懒加载，
 *      点按目录展开、点按文件滑入全屏阅读器（支持代码/Markdown/图片预览、复制与导出下载）；
 *   4. 代码与 Diff 横向滚动区显式声明 `data-gesture-ignore="pan-x"`，避免左右阅读长代码时
 *      误触发三屏手势返回对话舞台。
 */

import * as React from 'react';
import {
  ChevronDown,
  ChevronRight,
  Code,
  Copy,
  Download,
  Eye,
  FileCode2,
  FileDiff,
  FileText,
  Film,
  Folder,
  FolderOpen,
  Globe,
  Image as ImageIcon,
  RotateCw,
  Search,
  Share2,
  Sparkles,
} from 'lucide-react';
import {
  detectPreviewAssetMime,
  encodeUtf8ToBase64,
  filterFileTree,
  formatFileSize,
  isImageExtension,
  isRelaySyntheticUrl,
  isVideoExtension,
  normalizeWorkspacePath,
  splitSkillMarkdownFrontmatter,
  type FileTreeLoadState,
  type FileTreeNode,
  type LearningDetailState,
  type LearningLoadState,
} from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import type { LeftRailActiveFocus } from '../leftRailModel.js';
import type { SettingsActions } from '../settings/settingsModel.js';
import type { MobileInspectorTab } from './mobileShellModel.js';
import { MobileInspectorSubagentsPane } from './MobileInspectorSubagentsPane.js';
import { MobileFloatingBackBar } from './MobileMenuPrimitives.js';
import { SubagentDetailView } from '../status/SubagentDetailView.js';
import type { RightPodActions, RightPodSnapshot } from '../status/types.js';
import type { OpenFileItem } from '../../lib/inspectorViewHelpers.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import {
  BatchActionBar,
  MediaActionButtons,
  SelectionCheckBadge,
  SelectionModeToggle,
} from '../patterns/BatchActionBar.js';
import { CollectionFilterBar } from '../patterns/CollectionFilterBar.js';
import { EmptyState } from '../patterns/EmptyState.js';
import { FilterTabs } from '../patterns/FilterTabs.js';
import type { MobileInspectorArtifactItem, MobileInspectorReaderItem } from './types.js';
import { MarkdownBlock } from '../conversation/MarkdownBlock.js';
import type { MediaLightboxItem } from '../conversation/MediaLightbox.js';
import { resolveDeliverableDisplayName } from '../../lib/deliverableViewModel.js';

export interface MobileInspectorScreenProps {
  activeFocus: LeftRailActiveFocus;
  activeTab: MobileInspectorTab;
  subagentDetailOpen?: boolean;
  subagentStatus?: RightPodSnapshot | null;
  readerOpen: boolean;
  readerItem: MobileInspectorReaderItem | null;
  artifacts: MobileInspectorArtifactItem[];
  gitDiffs: Array<{ file: string; additions: number; deletions: number; patch?: string }>;
  openFiles: OpenFileItem[];
  fileTreeState: FileTreeLoadState;
  fileTreeExpandedPaths: string[];
  fileTreeFilterQuery: string;
  activeFilePath: string;
  workspaceRoot?: string;
  workspaceRootName?: string;
  resolveMediaUrl?: (pathOrUrl: string) => Promise<string | null>;
  memories?: Array<{ category: string; content: string; updated?: string }>;
  inspectorBotProfile?: string;
  inspectorBotLabel?: string;
  learningState?: LearningLoadState;
  learningDetail?: LearningDetailState;
  groupMembers: Array<{ name: string; displayName: string; avatar?: string }>;
  onSelectTab: (tab: MobileInspectorTab) => void;
  onOpenSubagent?: (subagentId: string) => void;
  onCloseSubagentDetail?: () => void;
  onInterruptSubagent?: (subagentId: string) => void;
  onSteerSubagent?: (subagentId: string, instruction: string) => Promise<boolean | void> | boolean | void;
  onCopySubagentText?: (text: string) => Promise<boolean | void> | boolean | void;
  onQuoteSubagentToMain?: (text: string) => void;
  onOpenSubagentFile?: (filePath: string) => void;
  onOpenItem: (item: MobileInspectorReaderItem) => void;
  onCloseReader: () => void;
  onCopyText: (text: string) => void;
  onBackToStage?: () => void;
  onLoadFileTree: (force?: boolean) => void;
  onToggleFileTreeDir: (dirPath: string) => void;
  onFilterFileTree: (query: string) => void;
  onOpenWorkspaceFile: (filePath: string) => void;
  onOpenArtifactFile?: (filePath: string, previewUrl?: string) => void;
  onDownloadInspectorFile: () => void;
  onShareInspectorFile?: () => void;
  onDownloadArtifacts?: (items: readonly MobileInspectorArtifactItem[]) => void;
  onShareArtifacts?: (items: readonly MobileInspectorArtifactItem[]) => void;
  onOpenMediaLightbox?: (items: readonly MediaLightboxItem[], initialIndex: number) => void;
  onEnsureLearning?: (profile: string) => void;
  onRefreshLearning?: (profile?: string) => void;
  onLoadLearningDetail?: (id: string, profile?: string) => void;
  onEditLearningNode?: (id: string, content: string, profile?: string) => Promise<{ ok: boolean; message?: string }>;
  onDeleteLearningNode?: (id: string, profile?: string) => Promise<{ ok: boolean; message?: string }>;
  onInspectSkill?: SettingsActions['onInspectSkill'];
  onNotify?: SettingsActions['onNotify'];
}

const DIRECT_MOBILE_MEDIA_URL_RE = /^(?:data:image\/|https?:\/\/|blob:)/i;

function isDirectMobileMediaUrl(url?: string): boolean {
  return Boolean(url && DIRECT_MOBILE_MEDIA_URL_RE.test(url) && !isRelaySyntheticUrl(url));
}

export function MobileInspectorScreen({
  activeFocus,
  activeTab,
  subagentDetailOpen = false,
  subagentStatus = null,
  readerOpen,
  readerItem,
  artifacts = [],
  gitDiffs,
  openFiles,
  fileTreeState,
  fileTreeExpandedPaths,
  fileTreeFilterQuery,
  activeFilePath,
  workspaceRoot,
  workspaceRootName,
  resolveMediaUrl,
  groupMembers,
  onSelectTab,
  onOpenSubagent,
  onCloseSubagentDetail,
  onInterruptSubagent,
  onSteerSubagent,
  onCopySubagentText,
  onQuoteSubagentToMain,
  onOpenSubagentFile,
  onOpenItem,
  onCloseReader,
  onCopyText,
  onLoadFileTree,
  onToggleFileTreeDir,
  onFilterFileTree,
  onOpenWorkspaceFile,
  onOpenArtifactFile,
  onDownloadInspectorFile,
  onShareInspectorFile,
  onDownloadArtifacts,
  onShareArtifacts,
  onOpenMediaLightbox,
}: MobileInspectorScreenProps): React.ReactElement {
  const [readerViewMode, setReaderViewMode] = React.useState<'rendered' | 'raw'>('rendered');
  const [artifactCategory, setArtifactCategory] = React.useState<'all' | 'image' | 'doc' | 'video'>('all');
  const [artifactSelectMode, setArtifactSelectMode] = React.useState(false);
  const [selectedArtifactIds, setSelectedArtifactIds] = React.useState<Record<string, boolean>>({});
  const [artifactThumbUrls, setArtifactThumbUrls] = React.useState<Record<string, string>>({});
  const failedThumbPathsRef = React.useRef<Set<string>>(new Set());
  const focusKey =
    activeFocus.type === 'session'
      ? `session:${activeFocus.gatewayId ?? ''}:${activeFocus.sessionId}`
      : activeFocus.type === 'group'
        ? `group:${activeFocus.gatewayId ?? ''}:${activeFocus.roomId}`
        : `bot:${activeFocus.gatewayId ?? ''}:${activeFocus.botName}`;
  const readerItemKey = `${readerItem?.kind ?? ''}:${readerItem?.filePath ?? ''}:${readerItem?.title ?? ''}`;
  React.useEffect(() => {
    setReaderViewMode('rendered');
  }, [readerItemKey]);

  React.useEffect(() => {
    setArtifactSelectMode(false);
    setSelectedArtifactIds((prev) => (Object.keys(prev).length === 0 ? prev : {}));
    setArtifactCategory('all');
    failedThumbPathsRef.current.clear();
  }, [focusKey]);

  React.useEffect(() => {
    failedThumbPathsRef.current.clear();
  }, [resolveMediaUrl]);

  React.useEffect(() => {
    if (artifacts.length === 0) {
      setArtifactSelectMode(false);
      setSelectedArtifactIds((prev) => (Object.keys(prev).length === 0 ? prev : {}));
    }
  }, [artifacts.length]);

  React.useEffect(() => {
    if (activeTab !== 'artifacts' || !resolveMediaUrl) return;
    const pendingImages = artifacts.filter(
      (a) =>
        a.kind === 'image' &&
        Boolean(a.path) &&
        !artifactThumbUrls[a.path!] &&
        !failedThumbPathsRef.current.has(a.path!) &&
        !isDirectMobileMediaUrl(a.previewUrl),
    );
    if (pendingImages.length === 0) return;
    let cancelled = false;
    for (const imgArt of pendingImages) {
      const targetPath = imgArt.path!;
      void resolveMediaUrl(targetPath)
        .then((resolved) => {
          if (cancelled) return;
          if (!resolved || !isDirectMobileMediaUrl(resolved)) {
            failedThumbPathsRef.current.add(targetPath);
            return;
          }
          setArtifactThumbUrls((prev) => (prev[targetPath] === resolved ? prev : { ...prev, [targetPath]: resolved }));
        })
        .catch(() => {
          // gate-degrade: 缩略图加载失败保留占位图标，不影响列表与灯箱打开
          if (!cancelled) failedThumbPathsRef.current.add(targetPath);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [activeTab, artifacts, resolveMediaUrl, artifactThumbUrls]);

  const isGroup = activeFocus.type === 'group';
  const tabs: Array<{ id: MobileInspectorTab; label: string }> = [
    { id: 'subagents', label: isGroup ? t('mobile.inspector.tabMembers') : t('mobile.inspector.tabSubagents') },
    { id: 'artifacts', label: t('mobile.inspector.tabArtifacts') },
    { id: 'diffs', label: t('mobile.inspector.tabDiffs') },
    { id: 'files', label: t('mobile.inspector.tabFiles') },
  ];

  const subagentDetailActions = React.useMemo<RightPodActions>(
    () => ({
      onClose: () => onCloseSubagentDetail?.(),
      onToggleFullscreen: () => {},
      onOpenFilesAtPath: (filePath?: string) => {
        if (!filePath) return;
        if (onOpenSubagentFile) {
          onOpenSubagentFile(filePath);
        } else {
          onOpenWorkspaceFile(filePath);
        }
      },
      onOpenSubagent: (subagentId: string) => onOpenSubagent?.(subagentId),
      onBackToStatus: () => onCloseSubagentDetail?.(),
      onInterruptSubagent: (subagentId: string) => onInterruptSubagent?.(subagentId),
      onSteerSubagent: (subagentId: string, instruction: string) =>
        onSteerSubagent?.(subagentId, instruction),
      onLoadBreakdown: () => {},
      onCopyText: (text: string) =>
        onCopySubagentText ? onCopySubagentText(text) : onCopyText(text),
      onQuoteToMain: (text: string) => onQuoteSubagentToMain?.(text),
    }),
    [
      onCloseSubagentDetail,
      onCopySubagentText,
      onCopyText,
      onInterruptSubagent,
      onOpenSubagent,
      onOpenSubagentFile,
      onOpenWorkspaceFile,
      onQuoteSubagentToMain,
      onSteerSubagent,
    ],
  );

  const expandedSet = React.useMemo(
    () => new Set(fileTreeExpandedPaths.map((p) => normalizeWorkspacePath(p))),
    [fileTreeExpandedPaths],
  );
  const normActiveFile = normalizeWorkspacePath(activeFilePath);

  const renderTreeNodes = (
    nodes: readonly FileTreeNode[],
    depth: number,
    forceExpandAll: boolean,
  ): React.ReactNode => {
    return nodes.map((node) => {
      const normPath = normalizeWorkspacePath(node.path);
      const paddingLeft = 10 + depth * 16;
      if (node.isDirectory) {
        const isExpanded = forceExpandAll || expandedSet.has(normPath);
        const FolderGlyph = isExpanded ? FolderOpen : Folder;
        const ChevronGlyph = isExpanded ? ChevronDown : ChevronRight;
        return (
          <React.Fragment key={normPath}>
            <button
              type="button"
              className="m-tree-row m-tree-row--dir"
              data-testid={`mobile-tree-dir-${normPath}`}
              aria-expanded={isExpanded}
              style={{ paddingLeft }}
              onClick={() => onToggleFileTreeDir(normPath)}
            >
              <ChevronGlyph size={14} className="m-tree-row__chevron" aria-hidden="true" />
              <FolderGlyph size={16} className="m-tree-row__icon" aria-hidden="true" />
              <span className="m-tree-row__name">{node.name}</span>
            </button>
            {isExpanded && node.children && node.children.length > 0
              ? renderTreeNodes(node.children, depth + 1, forceExpandAll)
              : null}
          </React.Fragment>
        );
      }

      const isActive = Boolean(normActiveFile) && normActiveFile === normPath;
      const FileGlyph = isImageExtension(node.path)
        ? ImageIcon
        : isVideoExtension(node.path)
          ? Film
          : FileCode2;
      const sizeText = formatFileSize(node.size);
      return (
        <button
          key={normPath}
          type="button"
          className="m-tree-row m-tree-row--file"
          data-testid={`mobile-tree-file-${normPath}`}
          data-active={isActive ? 'true' : 'false'}
          style={{ paddingLeft: paddingLeft + 14 }}
          onClick={() => onOpenWorkspaceFile(normPath)}
        >
          <FileGlyph size={16} className="m-tree-row__icon" aria-hidden="true" />
          <span className="m-tree-row__name">{node.name}</span>
          {sizeText ? <span className="m-tree-row__size">{sizeText}</span> : null}
        </button>
      );
    });
  };

  const renderFilesTab = (): React.ReactElement => {
    const query = fileTreeFilterQuery || '';
    const hasFilter = query.trim().length > 0;
    const headerTitle = workspaceRootName || t('inspector.fileTreeTitle');

    let treeBody: React.ReactNode = null;
    if (fileTreeState.status === 'loading' || fileTreeState.status === 'idle') {
      treeBody = (
        <EmptyState
          size="compact"
          data-testid="mobile-file-tree-loading"
          title={t('inspector.fileTreeLoading')}
        />
      );
    } else if (fileTreeState.status === 'error') {
      treeBody = (
        <EmptyState
          size="compact"
          tone="error"
          data-testid="mobile-file-tree-error"
          title={fileTreeState.message || t('inspector.fileTreeError')}
          actions={
            <Button
              type="button"
              variant="secondary"
              density="mobile"
              size="action"
              onClick={() => onLoadFileTree(true)}
            >
              {t('inspector.fileTreeRetry')}
            </Button>
          }
        />
      );
    } else if (fileTreeState.nodes.length === 0 && openFiles.length === 0) {
      treeBody = <EmptyState size="compact" title={t('inspector.fileTreeEmpty')} />;
    } else if (fileTreeState.nodes.length > 0) {
      const visibleNodes = filterFileTree(fileTreeState.nodes, query);
      if (visibleNodes.length === 0) {
        treeBody = <EmptyState size="compact" title={t('inspector.fileTreeNoMatch')} />;
      } else {
        treeBody = (
          <div className="m-inspector-tree__list" role="tree" aria-label={headerTitle}>
            {renderTreeNodes(visibleNodes, 0, hasFilter)}
          </div>
        );
      }
    } else {
      treeBody = (
        <div className="m-inspector__cards">
          {openFiles.map((file) => (
            <button
              key={file.tabKey || file.path}
              type="button"
              className="m-inspector-card"
              onClick={() =>
                onOpenItem({
                  kind: 'files',
                  title: file.path,
                  subtitle: file.language,
                  content: file.content,
                  language: file.language,
                  isDiff: file.isDiff,
                  isImage: isImageExtension(file.path),
                  isVideo: file.isVideo,
                  preview: file.preview,
                  filePath: file.path,
                  canDownload: true,
                })
              }
            >
              <FileCode2 size={16} className="m-inspector-card__icon" aria-hidden="true" />
              <span className="m-inspector-card__body">
                <span className="m-inspector-card__title">{file.path}</span>
                {file.language ? <span className="m-inspector-card__meta">{file.language}</span> : null}
              </span>
              <ChevronRight size={15} className="m-inspector-card__chevron" aria-hidden="true" />
            </button>
          ))}
        </div>
      );
    }

    return (
      <div className="m-inspector-tree" data-testid="mobile-inspector-files-pane">
        <div className="m-inspector-tree__bar">
          <div className="m-inspector-tree__root">
            <Folder size={15} aria-hidden="true" />
            <span className="m-inspector-tree__root-name">{headerTitle}</span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            density="mobile"
            data-testid="mobile-inspector-files-refresh"
            aria-label={t('inspector.fileTreeRefresh')}
            onClick={() => onLoadFileTree(true)}
          >
            <RotateCw size={15} />
          </Button>
        </div>

        <div className="m-inspector-tree__search m-no-swipe">
          <Search size={14} className="m-inspector-tree__search-icon" aria-hidden="true" />
          <Input
            type="search"
            variant="field"
            density="mobile"
            className="pl-9"
            data-testid="mobile-inspector-files-filter"
            value={query}
            placeholder={t('inspector.fileTreeFilterPlaceholder')}
            aria-label={t('inspector.fileTreeFilterPlaceholder')}
            onChange={(e) => onFilterFileTree(e.target.value)}
          />
        </div>

        {treeBody}
      </div>
    );
  };

  const renderListBody = (): React.ReactElement => {
    if (activeTab === 'artifacts') {
      if (artifacts.length === 0) {
        return <EmptyState size="compact" title={t('mobile.inspector.emptyArtifacts')} />;
      }

      const matchesCat = (art: MobileInspectorArtifactItem): boolean => {
        if (artifactCategory === 'all') return true;
        if (artifactCategory === 'image') return art.kind === 'image';
        if (artifactCategory === 'video') return art.kind === 'video';
        return art.kind !== 'image' && art.kind !== 'video';
      };

      const visibleArtifacts = artifacts.filter(matchesCat);
      const imageArtifacts = visibleArtifacts.filter((a) => a.kind === 'image');
      const otherArtifacts = visibleArtifacts.filter((a) => a.kind !== 'image');

      const imageCount = artifacts.filter((a) => a.kind === 'image').length;
      const videoCount = artifacts.filter((a) => a.kind === 'video').length;
      const docCount = artifacts.length - imageCount - videoCount;
      const filterOptions: Array<{ id: 'all' | 'image' | 'doc' | 'video'; label: string; count?: number }> = [
        { id: 'all', label: t('inspector.artifactsCatAll'), count: artifacts.length },
        ...(imageCount > 0 ? [{ id: 'image' as const, label: t('inspector.artifactsCatImage'), count: imageCount }] : []),
        ...(docCount > 0 ? [{ id: 'doc' as const, label: t('inspector.artifactsCatDoc'), count: docCount }] : []),
        ...(videoCount > 0 ? [{ id: 'video' as const, label: t('inspector.artifactsCatVideo'), count: videoCount }] : []),
      ];

      const toggleArtifactSelected = (id: string): void => {
        setSelectedArtifactIds((prev) => ({ ...prev, [id]: !prev[id] }));
      };

      const selectedList = visibleArtifacts.filter((a) => Boolean(selectedArtifactIds[a.id]));
      const allVisibleSelected = visibleArtifacts.length > 0 && selectedList.length === visibleArtifacts.length;

      const openArtifact = (art: MobileInspectorArtifactItem): void => {
        const targetPath = art.path || art.name;
        const displayName = resolveDeliverableDisplayName(art.path || art.name, art.name);
        const kind = art.kind;
        const metaParts = [art.type, art.timeLabel, art.size].filter(Boolean);
        if (kind === 'image' && onOpenMediaLightbox && (art.previewUrl || art.path)) {
          const imageArts = artifacts
            .filter((a) => a.kind === 'image' && Boolean(a.previewUrl || a.path))
            .map((a) => ({
              id: a.id,
              src: (a.path && artifactThumbUrls[a.path]) || a.previewUrl || a.path || a.name,
              path: a.path,
              name: resolveDeliverableDisplayName(a.path || a.name, a.name),
            }));
          const clickedIdx = imageArts.findIndex((i) => i.id === art.id);
          onOpenMediaLightbox(imageArts, Math.max(0, clickedIdx));
          return;
        }
        if (art.path) {
          if (onOpenArtifactFile) {
            onOpenArtifactFile(art.path, art.previewUrl);
          } else {
            onOpenWorkspaceFile(art.path);
          }
          return;
        }
        onOpenItem({
          kind: 'artifacts',
          title: displayName,
          subtitle: metaParts.join(' · '),
          content: art.preview || '',
          filePath: targetPath,
          isImage: kind === 'image' || isImageExtension(targetPath),
          isVideo: kind === 'video' || isVideoExtension(targetPath),
          canDownload: true,
        });
      };

      return (
        <div className="m-artifacts-pane" data-testid="mobile-artifacts-list" data-select-mode={artifactSelectMode ? 'true' : 'false'}>
          <div className="m-artifacts-toolbar m-no-swipe">
            <CollectionFilterBar
              value={artifactCategory}
              defaultValue="all"
              options={filterOptions}
              onChange={setArtifactCategory}
              ariaLabel={t('mobile.inspector.tabArtifacts')}
              resetAriaLabel={t('inspector.artifactsCatAll')}
              presentation="menu"
              density="mobile"
              triggerTestId="mobile-artifacts-filter-trigger"
              resetTestId="mobile-artifacts-filter-reset"
              className="min-w-0 flex-1"
              trailing={
                onDownloadArtifacts || onShareArtifacts ? (
                  <SelectionModeToggle
                    active={artifactSelectMode}
                    onToggle={() => {
                      setArtifactSelectMode((prev) => {
                        if (prev) setSelectedArtifactIds({});
                        return !prev;
                      });
                    }}
                    label={t('conversation.deliverableSelect')}
                    activeLabel={t('conversation.deliverableSelectDone')}
                    density="mobile"
                    testId="mobile-artifacts-select-toggle"
                  />
                ) : null
              }
            />
          </div>

          {visibleArtifacts.length === 0 ? (
            <EmptyState size="compact" title={t('inspector.artifactsNoMatch')} />
          ) : (
            <>
              {imageArtifacts.length > 0 ? (
                <div className="m-artifacts-section">
                  {otherArtifacts.length > 0 ? (
                    <div className="m-artifacts-section__title">{t('mobile.inspector.artifactsImagesHeading')}</div>
                  ) : null}
                  <div className="m-artifacts-img-grid">
                    {imageArtifacts.map((art) => {
                      const targetPath = art.path || art.name;
                      const displayName = resolveDeliverableDisplayName(art.path || art.name, art.name);
                      const thumbSrc =
                        (art.path && artifactThumbUrls[art.path]) ||
                        (isDirectMobileMediaUrl(art.previewUrl) ? art.previewUrl! : '');
                      const isSelected = Boolean(selectedArtifactIds[art.id]);
                      return (
                        <button
                          key={art.id}
                          type="button"
                          className={`m-artifact-img-tile ${isSelected ? 'is-selected' : ''}`}
                          data-testid="mobile-artifact-card"
                          data-selected={isSelected ? 'true' : 'false'}
                          title={targetPath}
                          aria-label={displayName}
                          onClick={() => {
                            if (artifactSelectMode) {
                              toggleArtifactSelected(art.id);
                              return;
                            }
                            openArtifact(art);
                          }}
                        >
                          {thumbSrc ? (
                            <img className="m-artifact-img-tile__img" src={thumbSrc} alt={displayName} loading="lazy" />
                          ) : (
                            <span className="m-artifact-img-tile__fallback" aria-hidden="true">
                              <ImageIcon size={20} />
                            </span>
                          )}
                          {artifactSelectMode ? (
                            <SelectionCheckBadge checked={isSelected} placement="overlay" size="md" />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {otherArtifacts.length > 0 ? (
                <div className="m-artifacts-section">
                  {imageArtifacts.length > 0 ? (
                    <div className="m-artifacts-section__title">{t('mobile.inspector.artifactsDocsHeading')}</div>
                  ) : null}
                  <div className="m-artifacts-doc-list">
                    {otherArtifacts.map((art) => {
                      const targetPath = art.path || art.name;
                      const displayName = resolveDeliverableDisplayName(art.path || art.name, art.name);
                      const kind = art.kind;
                      const ArtifactIcon =
                        kind === 'video'
                          ? Film
                          : kind === 'html'
                            ? Globe
                            : kind === 'markdown' || kind === 'document'
                              ? FileText
                              : Sparkles;
                      const badgeTone =
                        kind === 'html'
                          ? 'html'
                          : kind === 'video'
                            ? 'video'
                            : kind === 'markdown' || kind === 'document'
                              ? 'doc'
                              : 'code';
                      const metaParts = [art.type, art.timeLabel, art.size].filter(Boolean);
                      const isSelected = Boolean(selectedArtifactIds[art.id]);
                      return (
                        <div
                          key={art.id}
                          className={`m-artifact-doc-wrap ${isSelected ? 'is-selected' : ''}`}
                        >
                          <button
                            type="button"
                            className="m-inspector-card m-artifact-doc-card"
                            data-testid="mobile-artifact-card"
                            data-selected={isSelected ? 'true' : 'false'}
                            title={targetPath}
                            onClick={() => {
                              if (artifactSelectMode) {
                                toggleArtifactSelected(art.id);
                                return;
                              }
                              openArtifact(art);
                            }}
                          >
                            <span className={`m-artifact-badge m-artifact-badge--${badgeTone}`}>
                              <ArtifactIcon size={17} aria-hidden="true" />
                            </span>
                            <span className="m-inspector-card__body">
                              <span className="m-inspector-card__title">{displayName}</span>
                              {metaParts.length > 0 ? (
                                <span className="m-inspector-card__meta">{metaParts.join(' · ')}</span>
                              ) : null}
                            </span>
                            {artifactSelectMode ? (
                              <SelectionCheckBadge checked={isSelected} placement="inline" size="md" />
                            ) : null}
                          </button>
                          {!artifactSelectMode && (onDownloadArtifacts || onShareArtifacts) ? (
                            <MediaActionButtons
                              variant="ghost"
                              density="mobile"
                              onDownload={onDownloadArtifacts ? () => onDownloadArtifacts([art]) : undefined}
                              downloadLabel={t('mobile.inspector.downloadFile')}
                              downloadTestId="mobile-artifact-doc-download"
                              onShare={onShareArtifacts ? () => onShareArtifacts([art]) : undefined}
                              shareLabel={t('mobile.inspector.shareFile')}
                              shareTestId="mobile-artifact-doc-share"
                            />
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </>
          )}

          {artifactSelectMode ? (
            <BatchActionBar
              placement="sticky-bottom"
              density="mobile"
              className="m-no-swipe"
              testId="mobile-artifacts-batch-bar"
              selectAllTestId="mobile-artifacts-select-all"
              downloadTestId="mobile-artifacts-batch-download"
              shareTestId="mobile-artifacts-batch-share"
              selectedCount={selectedList.length}
              totalCount={visibleArtifacts.length}
              allSelected={allVisibleSelected}
              onToggleSelectAll={() => {
                if (allVisibleSelected) {
                  setSelectedArtifactIds({});
                } else {
                  const next: Record<string, boolean> = {};
                  for (const a of visibleArtifacts) next[a.id] = true;
                  setSelectedArtifactIds(next);
                }
              }}
              selectAllLabel={t('conversation.deliverableSelectAll')}
              clearSelectionLabel={t('conversation.deliverableClearSelection')}
              onDownload={
                onDownloadArtifacts
                  ? () => {
                      onDownloadArtifacts(selectedList);
                      setArtifactSelectMode(false);
                      setSelectedArtifactIds({});
                    }
                  : undefined
              }
              downloadLabel={t('mobile.inspector.batchDownload', { count: String(selectedList.length) })}
              onShare={
                onShareArtifacts
                  ? () => {
                      onShareArtifacts(selectedList);
                    }
                  : undefined
              }
              shareLabel={t('mobile.inspector.batchShare', { count: String(selectedList.length) })}
            />
          ) : null}
        </div>
      );
    }

    if (activeTab === 'diffs') {
      if (gitDiffs.length === 0) {
        return <EmptyState size="compact" title={t('mobile.inspector.emptyDiffs')} />;
      }
      return (
        <div className="m-inspector__cards">
          {gitDiffs.map((diff) => (
            <button
              key={diff.file}
              type="button"
              className="m-inspector-card"
              onClick={() =>
                onOpenItem({
                  kind: 'diffs',
                  title: diff.file,
                  subtitle: `+${diff.additions} / -${diff.deletions}`,
                  content: diff.patch || '',
                  isDiff: true,
                })
              }
            >
              <FileDiff size={16} className="m-inspector-card__icon" aria-hidden="true" />
              <span className="m-inspector-card__body">
                <span className="m-inspector-card__title">{diff.file}</span>
                <span className="m-inspector-card__diff-counts">
                  <span className="m-diff-add">+{diff.additions}</span>
                  <span className="m-diff-del">-{diff.deletions}</span>
                </span>
              </span>
              <ChevronRight size={15} className="m-inspector-card__chevron" aria-hidden="true" />
            </button>
          ))}
        </div>
      );
    }

    if (activeTab === 'files') {
      return renderFilesTab();
    }

    return (
      <MobileInspectorSubagentsPane
        focusKey={focusKey}
        isGroup={isGroup}
        statusSnapshot={subagentStatus}
        groupMembers={groupMembers}
        onOpenSubagent={onOpenSubagent}
        onInterruptSubagent={onInterruptSubagent}
      />
    );
  };

  const renderReaderBody = (item: MobileInspectorReaderItem): React.ReactNode => {
    const targetRef = (item.filePath || item.title || '').split(/[?#]/)[0];
    if (item.isLoading) {
      const isLoadingVideo = Boolean(item.isVideo) || isVideoExtension(targetRef);
      return (
        <div className="m-inspector__reader-loading" data-testid="mobile-inspector-loading">
          <div className="m-inspector__reader-loading-title">
            {isLoadingVideo ? t('inspector.videoLoading') : t('inspector.fileLoading')}
          </div>
          {isLoadingVideo ? (
            <p className="m-inspector__reader-notice">
              {t('inspector.videoLoadingSub')}
            </p>
          ) : null}
          {item.canDownload ? (
            <Button
              type="button"
              density="mobile"
              size="action"
              onClick={onDownloadInspectorFile}
            >
              <Download size={16} aria-hidden="true" />
              <span>{t('mobile.inspector.downloadFile')}</span>
            </Button>
          ) : null}
        </div>
      );
    }
    if (item.isBinary || item.isTooLarge) {
      return (
        <div className="m-inspector__tree-state">
          <p className="m-inspector__empty">
            {item.content || t('mobile.inspector.fileBinaryHint')}
          </p>
          {item.canDownload ? (
            <Button
              type="button"
              density="mobile"
              size="action"
              onClick={onDownloadInspectorFile}
            >
              <Download size={16} aria-hidden="true" />
              <span>{t('mobile.inspector.downloadFile')}</span>
            </Button>
          ) : null}
        </div>
      );
    }
    if (item.preview?.unresolvedBaseWarning && (readerViewMode === 'rendered' || !item.content)) {
      return (
        <div
          className="m-inspector__tree-state"
          role="alert"
          data-testid="mobile-inspector-unresolved-base-warning"
        >
          <div className="m-inspector__reader-loading-title">{t('inspector.unresolvedPreviewTitle')}</div>
          <p className="m-inspector__reader-notice">{t('inspector.unresolvedPreviewSub')}</p>
          {item.canDownload ? (
            <Button
              type="button"
              density="mobile"
              size="action"
              onClick={onDownloadInspectorFile}
            >
              <Download size={16} aria-hidden="true" />
              <span>{t('mobile.inspector.downloadFile')}</span>
            </Button>
          ) : null}
        </div>
      );
    }
    const lowerContent = item.content.trim().toLowerCase();
    const ext = (targetRef.split('.').pop() || '').toLowerCase();
    const isHtmlFile = !item.isDiff && (ext === 'html' || ext === 'htm');
    const isMarkdownFile = !item.isDiff && (ext === 'md' || ext === 'markdown');
    const targetMime = detectPreviewAssetMime(targetRef);
    const isAudioFile = !item.isDiff && Boolean(targetMime && targetMime.startsWith('audio/'));

    const isNotRelaySynthetic = !isRelaySyntheticUrl(item.content);
    const isSafeVideoSrc =
      isNotRelaySynthetic &&
      (lowerContent.startsWith('data:video/') ||
        lowerContent.startsWith('https://') ||
        lowerContent.startsWith('http://') ||
        lowerContent.startsWith('blob:') ||
        lowerContent.startsWith('hermes-media://') ||
        lowerContent.startsWith('hermes-preview://'));
    if (item.isVideo || isVideoExtension(targetRef) || lowerContent.startsWith('data:video/')) {
      if (!isSafeVideoSrc) {
        return (
          <div className="m-inspector__tree-state">
            <div className="m-inspector__reader-loading-title">{t('inspector.videoLoadError')}</div>
            <p className="m-inspector__reader-notice">
              {t('inspector.videoLoadErrorSub')}
            </p>
            {item.canDownload ? (
              <Button
                type="button"
                density="mobile"
                size="action"
                onClick={onDownloadInspectorFile}
              >
                <Download size={16} aria-hidden="true" />
                <span>{t('mobile.inspector.downloadFile')}</span>
              </Button>
            ) : null}
          </div>
        );
      }
      return (
        <div className="m-inspector__reader-video-wrap m-no-swipe" data-testid="mobile-inspector-video">
          <video
            className="m-inspector__reader-video"
            controls
            playsInline
            preload="metadata"
            src={item.content}
          />
        </div>
      );
    }

    const isSafeAudioSrc =
      isNotRelaySynthetic &&
      (lowerContent.startsWith('data:audio/') ||
        lowerContent.startsWith('https://') ||
        lowerContent.startsWith('http://') ||
        lowerContent.startsWith('blob:') ||
        lowerContent.startsWith('hermes-media://') ||
        lowerContent.startsWith('hermes-preview://'));
    if (isAudioFile || lowerContent.startsWith('data:audio/')) {
      if (!isSafeAudioSrc) {
        return (
          <div className="m-inspector__tree-state">
            <div className="m-inspector__reader-loading-title">{t('inspector.audioLoadError')}</div>
            <p className="m-inspector__reader-notice">{t('inspector.audioLoadErrorSub')}</p>
            {item.canDownload ? (
              <Button
                type="button"
                density="mobile"
                size="action"
                onClick={onDownloadInspectorFile}
              >
                <Download size={16} aria-hidden="true" />
                <span>{t('mobile.inspector.downloadFile')}</span>
              </Button>
            ) : null}
          </div>
        );
      }
      return (
        <div className="m-inspector__reader-video-wrap m-no-swipe" data-testid="mobile-inspector-audio">
          <audio controls preload="metadata" className="inspector-audio-player" src={item.content} />
        </div>
      );
    }

    const isSafeImageSrc =
      isNotRelaySynthetic &&
      (lowerContent.startsWith('data:image/') ||
        lowerContent.startsWith('https://') ||
        lowerContent.startsWith('http://') ||
        lowerContent.startsWith('blob:') ||
        lowerContent.startsWith('hermes-preview://'));
    const rawSvgDataUrl =
      ext === 'svg' && !isSafeImageSrc && item.content.includes('<svg')
        ? `data:image/svg+xml;base64,${encodeUtf8ToBase64(item.content)}`
        : '';
    const safeInlinedPreview =
      item.preview?.inlinedImageUrl && !isRelaySyntheticUrl(item.preview.inlinedImageUrl)
        ? item.preview.inlinedImageUrl
        : '';
    const resolvedReaderImageSrc =
      safeInlinedPreview || (isSafeImageSrc ? item.content : rawSvgDataUrl);
    const showRawSvgSource =
      ext === 'svg' && readerViewMode === 'raw' && !lowerContent.startsWith('data:');
    if (((item.isImage && Boolean(resolvedReaderImageSrc)) || lowerContent.startsWith('data:image/')) && !showRawSvgSource) {
      const displaySrc = resolvedReaderImageSrc;
      return (
        <div className="m-inspector__reader-image-wrap">
          <button
            type="button"
            className="m-inspector__reader-image-btn"
            aria-label={t('mobile.inspector.tapToZoom')}
            onClick={() =>
              onOpenMediaLightbox?.(
                [
                  {
                    id: item.filePath || item.title,
                    src: displaySrc,
                    path: item.filePath,
                    name: item.title,
                    alt: item.title,
                  },
                ],
                0,
              )
            }
          >
            <img className="m-inspector__reader-image" src={displaySrc} alt={item.title} />
          </button>
        </div>
      );
    }

    if (isHtmlFile && readerViewMode === 'rendered') {
      const iframeProps = item.preview?.frameUrl
        ? { src: item.preview.frameUrl }
        : { srcDoc: item.preview?.inlinedHtml ?? item.content };
      const failedCount = !item.preview?.frameUrl ? (item.preview?.failedAssetCount ?? 0) : 0;
      return (
        <div className="m-inspector__reader-html-wrap m-no-swipe" data-gesture-ignore="pan-x">
          {failedCount > 0 ? (
            <div className="m-inspector__reader-partial-banner" data-testid="mobile-preview-partial-banner">
              {t('inspector.previewPartialAssets', { count: String(failedCount) })}
            </div>
          ) : null}
          <iframe
            className="m-inspector__reader-iframe"
            data-testid="mobile-inspector-html-frame"
            sandbox="allow-scripts"
            {...iframeProps}
            title={item.title}
          />
        </div>
      );
    }

    if (isMarkdownFile && readerViewMode === 'rendered') {
      const { frontmatter, body } = splitSkillMarkdownFrontmatter(item.content);
      return (
        <div className="m-inspector__reader-code-wrap" data-gesture-ignore="pan-x">
          <div className="m-inspector__reader-markdown" data-testid="mobile-inspector-markdown">
            {frontmatter.length > 0 ? (
              <dl className="flux-doc-frontmatter">
                {frontmatter.map(({ key, value }, idx) => (
                  <div key={`${key}-${idx}`} className="flux-doc-frontmatter__item">
                    <dt className="flux-doc-frontmatter__key">{key}</dt>
                    <dd className="flux-doc-frontmatter__val">{value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
            <MarkdownBlock
              content={body}
              className="flux-doc-markdown"
              documentBasePath={item.filePath}
              workspaceRoot={item.preview?.workspaceRoot ?? workspaceRoot}
              resolvedAssetUrls={item.preview?.resolvedAssets}
              resolveMediaUrl={resolveMediaUrl}
              onOpenFile={(targetPath) => onOpenWorkspaceFile(targetPath)}
              onOpenMediaLightbox={onOpenMediaLightbox}
            />
          </div>
        </div>
      );
    }

    return (
      <div className="m-inspector__reader-code-wrap" data-gesture-ignore="pan-x">
        <pre className="m-inspector__reader-code">{item.content}</pre>
      </div>
    );
  };

  const readerRef = (readerItem?.filePath || readerItem?.title || '').split(/[?#]/)[0];
  const readerExt = (readerRef.split('.').pop() || '').toLowerCase();
  const readerMime = readerRef ? detectPreviewAssetMime(readerRef) : null;
  const isReaderAudio =
    Boolean(readerItem) &&
    !readerItem?.isDiff &&
    (Boolean(readerMime && readerMime.startsWith('audio/')) ||
      Boolean(readerItem?.content?.trimStart().toLowerCase().startsWith('data:audio/')));
  const isRawSvgText =
    readerExt === 'svg' && Boolean(readerItem?.content) && !readerItem!.content.trimStart().toLowerCase().startsWith('data:');
  const canToggleRichMode =
    Boolean(readerItem) &&
    !readerItem?.isLoading &&
    !readerItem?.isBinary &&
    !readerItem?.isTooLarge &&
    (!readerItem?.isImage || isRawSvgText) &&
    !readerItem?.isVideo &&
    !readerItem?.isDiff &&
    (readerExt === 'html' || readerExt === 'htm' || readerExt === 'md' || readerExt === 'markdown' || isRawSvgText);

  const showSubagentDetail = Boolean(
    subagentDetailOpen && !isGroup && subagentStatus && subagentStatus.selectedSubagent,
  );

  return (
    <section
      className="m-pane m-inspector"
      data-testid="mobile-inspector-pane"
      aria-label={t('mobile.stage.openInspectorAria')}
    >
      <div className="m-inspector__seg-wrap m-no-swipe">
        <FilterTabs
          ariaLabel={t('mobile.stage.openInspectorAria')}
          variant="underline"
          align="equal"
          indicator="label"
          hairline
          density="mobile"
          value={activeTab}
          options={tabs}
          onChange={onSelectTab}
          className="pointer-events-auto w-full min-w-0 flex-1"
        />
      </div>

      <div className="m-inspector__viewport">
        <div className="m-inspector__list-scroll">{renderListBody()}</div>
      </div>

      <div
        className="m-inspector__subagent-detail m-no-swipe"
        data-testid="mobile-inspector-subagent-detail"
        data-open={showSubagentDetail ? 'true' : 'false'}
      >
        {showSubagentDetail && subagentStatus ? (
          <SubagentDetailView
            density="mobile"
            snapshot={subagentStatus}
            actions={subagentDetailActions}
          />
        ) : null}
      </div>

      <div className="m-inspector__reader m-no-swipe" data-open={readerOpen ? 'true' : 'false'}>
        {readerItem ? (
          <>
            <MobileFloatingBackBar
              onBack={onCloseReader}
              backAriaLabel={t('mobile.inspector.backToList')}
              rightAction={
                <>
                  {canToggleRichMode ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="icon"
                      density="mobile"
                      className="rounded-full shadow-card"
                      data-testid="mobile-inspector-toggle-view"
                      aria-label={
                        readerViewMode === 'rendered'
                          ? t('mobile.inspector.viewRaw')
                          : t('mobile.inspector.viewRendered')
                      }
                      onClick={() => setReaderViewMode((m) => (m === 'rendered' ? 'raw' : 'rendered'))}
                    >
                      {readerViewMode === 'rendered' ? <Code size={16} /> : <Eye size={16} />}
                    </Button>
                  ) : null}
                  {readerItem.canDownload ? (
                    <>
                      {onShareInspectorFile ? (
                        <Button
                          type="button"
                          variant="secondary"
                          size="icon"
                          density="mobile"
                          className="rounded-full shadow-card"
                          data-testid="mobile-inspector-share"
                          aria-label={t('mobile.inspector.shareFile')}
                          onClick={onShareInspectorFile}
                        >
                          <Share2 size={16} />
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        variant="secondary"
                        size="icon"
                        density="mobile"
                        className="rounded-full shadow-card"
                        data-testid="mobile-inspector-download"
                        aria-label={t('mobile.inspector.downloadFile')}
                        onClick={onDownloadInspectorFile}
                      >
                        <Download size={16} />
                      </Button>
                    </>
                  ) : null}
                  {!readerItem.isLoading && (!readerItem.isImage || isRawSvgText) && !readerItem.isVideo && !isReaderAudio && !readerItem.isBinary && !readerItem.isTooLarge ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="icon"
                      density="mobile"
                      className="rounded-full shadow-card"
                      aria-label={t('mobile.inspector.copyContent')}
                      onClick={() => onCopyText(readerItem.content)}
                    >
                      <Copy size={16} />
                    </Button>
                  ) : null}
                </>
              }
            />
            <div className="m-inspector__reader-meta">
              <div className="m-inspector__reader-title">{readerItem.title}</div>
              {readerItem.subtitle ? (
                <div className="m-inspector__reader-sub">{readerItem.subtitle}</div>
              ) : null}
            </div>
            {renderReaderBody(readerItem)}
          </>
        ) : null}
      </div>
    </section>
  );
}
