/**
 * 移动端无顶栏检查舱右屏 (MobileInspectorScreen)
 *
 * 【设计意图 (Why)】
 *   提供与桌面右栏同源的产出检视能力，并按竖屏体验极简化：
 *   1. 无顶栏，顶部悬浮单排四栏纯哑光分段胶囊（`成果物 | 变更 | 文件 | 记忆/成员`）与右上角显式
 *      返回对话舞台悬浮钮，既支持任意空白区右滑返回，也提供一眼可见的切回入口；
 *   2. `文件` Tab 直接与桌面 `InspectionPod` 对齐，复用 `@hermes-flux/core` 工作区文件树过滤与懒加载，
 *      点按目录展开、点按文件滑入全屏阅读器（支持代码/Markdown/图片预览、复制与导出下载）；
 *   3. `记忆` Tab（非群聊下）挂载对标官方 App 的认知星图 `MobileConstellationPanel`，
 *      群聊聚焦下保持展示群成员清单；
 *   4. 代码与 Diff 横向滚动区显式声明 `data-gesture-ignore="pan-x"`，避免左右阅读长代码时
 *      误触发三屏手势返回对话舞台。
 */

import * as React from 'react';
import {
  Check,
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
  ListChecks,
  PanelRightClose,
  RotateCw,
  Search,
  Share2,
  Sparkles,
  Users,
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
import { MobileConstellationPanel } from './MobileConstellationPanel.js';
import { MobileFloatingBackBar } from './MobileMenuPrimitives.js';
import type { OpenFileItem } from '../../lib/inspectorViewHelpers.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { EmptyState } from '../patterns/EmptyState.js';
import { FilterTabs } from '../patterns/FilterTabs.js';
import type { MobileInspectorArtifactItem, MobileInspectorReaderItem } from './types.js';
import { MarkdownBlock } from '../conversation/MarkdownBlock.js';
import type { MediaLightboxItem } from '../conversation/MediaLightbox.js';
import { resolveDeliverableDisplayName } from '../../lib/deliverableViewModel.js';

export interface MobileInspectorScreenProps {
  activeFocus: LeftRailActiveFocus;
  activeTab: MobileInspectorTab;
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
  memories: Array<{ category: string; content: string; updated?: string }>;
  inspectorBotProfile?: string;
  inspectorBotLabel?: string;
  learningState: LearningLoadState;
  learningDetail: LearningDetailState;
  groupMembers: Array<{ name: string; displayName: string; avatar?: string }>;
  onSelectTab: (tab: MobileInspectorTab) => void;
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
  onRefreshLearning: (profile?: string) => void;
  onLoadLearningDetail: (id: string, profile?: string) => void;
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
  inspectorBotProfile,
  inspectorBotLabel,
  learningState,
  learningDetail,
  groupMembers,
  onSelectTab,
  onOpenItem,
  onCloseReader,
  onCopyText,
  onBackToStage,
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
  onEnsureLearning,
  onRefreshLearning,
  onLoadLearningDetail,
  onEditLearningNode,
  onDeleteLearningNode,
  onInspectSkill,
  onNotify,
}: MobileInspectorScreenProps): React.ReactElement {
  const [readerViewMode, setReaderViewMode] = React.useState<'rendered' | 'raw'>('rendered');
  const [artifactCategory, setArtifactCategory] = React.useState<'all' | 'image' | 'doc' | 'video'>('all');
  const [artifactSelectMode, setArtifactSelectMode] = React.useState(false);
  const [selectedArtifactIds, setSelectedArtifactIds] = React.useState<Record<string, boolean>>({});
  const [artifactThumbUrls, setArtifactThumbUrls] = React.useState<Record<string, string>>({});
  const readerItemKey = `${readerItem?.kind ?? ''}:${readerItem?.filePath ?? ''}:${readerItem?.title ?? ''}`;
  React.useEffect(() => {
    setReaderViewMode('rendered');
  }, [readerItemKey]);

  React.useEffect(() => {
    if (artifacts.length === 0) {
      setArtifactSelectMode(false);
      setSelectedArtifactIds({});
    }
  }, [artifacts.length]);

  React.useEffect(() => {
    if (activeTab !== 'artifacts' || !resolveMediaUrl) return;
    const pendingImages = artifacts.filter(
      (a) =>
        a.kind === 'image' &&
        Boolean(a.path) &&
        !artifactThumbUrls[a.path!] &&
        !isDirectMobileMediaUrl(a.previewUrl),
    );
    if (pendingImages.length === 0) return;
    let cancelled = false;
    for (const imgArt of pendingImages) {
      const targetPath = imgArt.path!;
      void resolveMediaUrl(targetPath)
        .then((resolved) => {
          if (cancelled || !resolved || !isDirectMobileMediaUrl(resolved)) return;
          setArtifactThumbUrls((prev) => (prev[targetPath] === resolved ? prev : { ...prev, [targetPath]: resolved }));
        })
        .catch(() => {
          // gate-degrade: 缩略图加载失败保留占位图标，不影响列表与灯箱打开
        });
    }
    return () => {
      cancelled = true;
    };
  }, [activeTab, artifacts, resolveMediaUrl, artifactThumbUrls]);

  const isGroup = activeFocus.type === 'group';
  const tabs: Array<{ id: MobileInspectorTab; label: string }> = [
    { id: 'artifacts', label: t('mobile.inspector.tabArtifacts') },
    { id: 'diffs', label: t('mobile.inspector.tabDiffs') },
    { id: 'files', label: t('mobile.inspector.tabFiles') },
    { id: 'memory', label: isGroup ? t('mobile.inspector.tabMembers') : t('mobile.inspector.tabMemory') },
  ];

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
      const catChips: Array<{ id: 'all' | 'image' | 'doc' | 'video'; label: string; count?: number }> = [
        { id: 'all', label: t('inspector.artifactsCatAll'), count: artifacts.length > 0 ? artifacts.length : undefined },
        { id: 'image', label: t('inspector.artifactsCatImage'), count: imageCount > 0 ? imageCount : undefined },
        { id: 'doc', label: t('inspector.artifactsCatDoc'), count: docCount > 0 ? docCount : undefined },
        { id: 'video', label: t('inspector.artifactsCatVideo'), count: videoCount > 0 ? videoCount : undefined },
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
            <FilterTabs
              ariaLabel={t('mobile.inspector.tabArtifacts')}
              variant="segmented"
              density="mobile"
              value={artifactCategory}
              options={catChips}
              onChange={setArtifactCategory}
              className="min-w-0 flex-1"
              trailing={
                onDownloadArtifacts || onShareArtifacts ? (
                  <Button
                    type="button"
                    variant={artifactSelectMode ? 'secondary' : 'ghost'}
                    size="sm"
                    density="mobile"
                    data-testid="mobile-artifacts-select-toggle"
                    aria-pressed={artifactSelectMode}
                    onClick={() => {
                      setArtifactSelectMode((prev) => {
                        if (prev) setSelectedArtifactIds({});
                        return !prev;
                      });
                    }}
                  >
                    <ListChecks size={14} aria-hidden="true" />
                    <span>{artifactSelectMode ? t('conversation.deliverableSelectDone') : t('conversation.deliverableSelect')}</span>
                  </Button>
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
                            <span className={`m-artifact-check ${isSelected ? 'is-checked' : ''}`} aria-hidden="true">
                              {isSelected ? <Check size={12} strokeWidth={2.5} /> : null}
                            </span>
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
                              <span className={`m-artifact-check ${isSelected ? 'is-checked' : ''}`} aria-hidden="true">
                                {isSelected ? <Check size={12} strokeWidth={2.5} /> : null}
                              </span>
                            ) : null}
                          </button>
                          {!artifactSelectMode && (onDownloadArtifacts || onShareArtifacts) ? (
                            <div className="m-artifact-doc__actions">
                              {onDownloadArtifacts ? (
                                <button
                                  type="button"
                                  className="m-artifact-doc__action"
                                  aria-label={t('mobile.inspector.downloadFile')}
                                  onClick={() => onDownloadArtifacts([art])}
                                >
                                  <Download size={15} aria-hidden="true" />
                                </button>
                              ) : null}
                              {onShareArtifacts ? (
                                <button
                                  type="button"
                                  className="m-artifact-doc__action"
                                  aria-label={t('mobile.inspector.shareFile')}
                                  onClick={() => onShareArtifacts([art])}
                                >
                                  <Share2 size={15} aria-hidden="true" />
                                </button>
                              ) : null}
                            </div>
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
            <div className="m-artifacts-batch-bar m-no-swipe" data-testid="mobile-artifacts-batch-bar">
              <button
                type="button"
                className="m-artifacts-batch-link"
                data-testid="mobile-artifacts-select-all"
                onClick={() => {
                  if (allVisibleSelected) {
                    setSelectedArtifactIds({});
                  } else {
                    const next: Record<string, boolean> = {};
                    for (const a of visibleArtifacts) next[a.id] = true;
                    setSelectedArtifactIds(next);
                  }
                }}
              >
                {allVisibleSelected ? t('conversation.deliverableClearSelection') : t('conversation.deliverableSelectAll')}
              </button>
              <div className="m-artifacts-batch-actions">
                {onDownloadArtifacts ? (
                  <button
                    type="button"
                    className="m-artifacts-batch-btn m-artifacts-batch-btn--primary"
                    data-testid="mobile-artifacts-batch-download"
                    disabled={selectedList.length === 0}
                    onClick={() => {
                      onDownloadArtifacts(selectedList);
                      setArtifactSelectMode(false);
                      setSelectedArtifactIds({});
                    }}
                  >
                    <Download size={14} aria-hidden="true" />
                    <span>{t('mobile.inspector.batchDownload', { count: String(selectedList.length) })}</span>
                  </button>
                ) : null}
                {onShareArtifacts ? (
                  <button
                    type="button"
                    className="m-artifacts-batch-btn"
                    data-testid="mobile-artifacts-batch-share"
                    disabled={selectedList.length === 0}
                    onClick={() => {
                      onShareArtifacts(selectedList);
                    }}
                  >
                    <Share2 size={14} aria-hidden="true" />
                    <span>{t('mobile.inspector.batchShare', { count: String(selectedList.length) })}</span>
                  </button>
                ) : null}
              </div>
            </div>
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

    if (isGroup) {
      if (groupMembers.length === 0) {
        return <EmptyState size="compact" title={t('mobile.inspector.emptyMembers')} />;
      }
      return (
        <div className="m-inspector__cards">
          {groupMembers.map((member) => (
            <div key={member.name} className="m-inspector-card m-inspector-card--static">
              <Users size={16} className="m-inspector-card__icon" aria-hidden="true" />
              <span className="m-inspector-card__body">
                <span className="m-inspector-card__title">{member.displayName}</span>
                <span className="m-inspector-card__meta">{member.name}</span>
              </span>
            </div>
          ))}
        </div>
      );
    }

    const resolvedBotProfile =
      inspectorBotProfile ||
      (activeFocus.type === 'bot' ? activeFocus.botName : '') ||
      'default';

    return (
      <MobileConstellationPanel
        targetProfile={resolvedBotProfile}
        targetBotLabel={inspectorBotLabel}
        learningState={learningState}
        learningDetail={learningDetail}
        onEnsureLoaded={onEnsureLearning}
        onRefresh={onRefreshLearning}
        onSelectNodeDetail={onLoadLearningDetail}
        onSaveEdit={onEditLearningNode}
        onDeleteNode={onDeleteLearningNode}
        onInspectSkill={onInspectSkill}
        onCopyText={onCopyText}
        onNotify={onNotify}
        footerHint={t('mobile.memory.footerHint')}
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

  return (
    <section
      className="m-pane m-inspector"
      data-testid="mobile-inspector-pane"
      aria-label={t('mobile.inspector.tabFiles')}
    >
      <div className="m-inspector__seg-wrap m-no-swipe">
        <FilterTabs
          ariaLabel={t('mobile.inspector.tabFiles')}
          variant="segmented"
          density="mobile"
          value={activeTab}
          options={tabs}
          onChange={onSelectTab}
          className="pointer-events-auto min-w-0 flex-1"
          trailing={
            onBackToStage ? (
              <Button
                type="button"
                variant="secondary"
                size="icon"
                density="mobile"
                className="shrink-0 rounded-full shadow-card"
                data-testid="mobile-inspector-back-stage"
                aria-label={t('mobile.inspector.backToStageAria')}
                onClick={onBackToStage}
              >
                <PanelRightClose size={18} strokeWidth={1.85} />
              </Button>
            ) : null
          }
        />
      </div>

      <div className="m-inspector__viewport">
        <div className="m-inspector__list-scroll">{renderListBody()}</div>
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
