import * as React from 'react';
import { createRoot } from 'react-dom/client';
import {
  FileCode2,
  FileText,
  Film,
  FolderOpen,
  Globe,
  Image as ImageIcon,
  LayoutGrid,
  List,
  Maximize2,
  Minimize2,
  Search,
  X,
} from 'lucide-react';
import {
  isRelaySyntheticUrl,
  normalizeWorkspacePath,
  type DeliverableItem,
  type DeliverableKind,
} from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import {
  buildDeliverableListItems,
  type DeliverableListRowVM,
} from '../../lib/deliverableViewModel.js';
import {
  filterDeliverableRows,
  type ArtifactsCategoryFilter,
  type ArtifactsViewMode,
} from '../../lib/inspectorViewHelpers.js';
import { createShellMountUpdater } from '../mount-shell-components.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { Tooltip } from '../primitives/Tooltip.js';
import {
  BatchActionBar,
  MediaActionButtons,
  SelectionCheckBadge,
  SelectionModeToggle,
} from '../patterns/BatchActionBar.js';
import { EmptyState } from '../patterns/EmptyState.js';
import { FilterTabs } from '../patterns/FilterTabs.js';
import { RightInspectorShell } from '../patterns/RightInspectorShell.js';

export interface ArtifactsPaneSnapshot {
  readonly isOpen: boolean;
  readonly isFullscreen?: boolean;
  readonly deliverables: readonly DeliverableItem[];
  readonly activeFilePath?: string;
  readonly filterQuery: string;
  readonly categoryFilter: ArtifactsCategoryFilter;
  readonly viewMode: ArtifactsViewMode;
  readonly selectMode: boolean;
  readonly selectedPaths: readonly string[];
}

export interface ArtifactsPaneActions {
  readonly onChangeFilterQuery: (query: string) => void;
  readonly onChangeCategoryFilter: (category: ArtifactsCategoryFilter) => void;
  readonly onToggleViewMode: () => void;
  readonly onToggleSelectMode: () => void;
  readonly onToggleSelectAll: () => void;
  readonly onToggleItemSelected: (filePath: string) => void;
  readonly onOpenArtifact: (filePath: string, kind: DeliverableKind) => void;
  readonly onDownloadItem: (item: DeliverableItem) => void;
  readonly onDownloadBatch: (items: readonly DeliverableItem[]) => void;
  readonly onToggleFullscreen?: () => void;
  readonly onClose: () => void;
  readonly resolveMediaUrl?: (path: string, gatewayId?: string) => Promise<string | null>;
}

export interface ArtifactsPaneProps {
  readonly snapshot: ArtifactsPaneSnapshot;
  readonly actions: ArtifactsPaneActions;
}

function renderArtifactKindIcon(kind: DeliverableKind, size = 15): React.ReactElement {
  if (kind === 'image') return <ImageIcon size={size} aria-hidden="true" />;
  if (kind === 'video') return <Film size={size} aria-hidden="true" />;
  if (kind === 'html') return <Globe size={size} aria-hidden="true" />;
  if (kind === 'markdown' || kind === 'document') return <FileText size={size} aria-hidden="true" />;
  return <FileCode2 size={size} aria-hidden="true" />;
}

function isDirectMediaUrl(url?: string): boolean {
  if (!url) return false;
  return /^(https?:|data:|blob:|asset:)/i.test(url) && !isRelaySyntheticUrl(url);
}

/**
 * 桌面右侧成果物面板（React 持久化挂点 `#react-artifacts-host`，与 `RightInspectorShell` 统一视觉契约）。
 */
export function ArtifactsPane({
  snapshot,
  actions,
}: ArtifactsPaneProps): React.ReactElement | null {
  const [resolvedUrls, setResolvedUrls] = React.useState<Record<string, string>>({});
  const rows = React.useMemo(
    () => buildDeliverableListItems(snapshot.deliverables),
    [snapshot.deliverables],
  );
  const rawByPath = React.useMemo(() => {
    const map = new Map<string, DeliverableItem>();
    for (const item of snapshot.deliverables) {
      map.set(normalizeWorkspacePath(item.path), item);
    }
    return map;
  }, [snapshot.deliverables]);

  const failedUrlsRef = React.useRef<Set<string>>(new Set());

  React.useEffect(() => {
    if (!snapshot.isOpen) {
      failedUrlsRef.current.clear();
    }
  }, [snapshot.isOpen, actions.resolveMediaUrl]);

  React.useEffect(() => {
    if (!snapshot.isOpen || !actions.resolveMediaUrl) return;
    const pending = rows.filter(
      (r) =>
        r.kind === 'image' &&
        !isDirectMediaUrl(r.previewUrl) &&
        !resolvedUrls[r.path] &&
        !failedUrlsRef.current.has(r.path),
    );
    if (pending.length === 0) return;

    let cancelled = false;
    void (async () => {
      const updates: Record<string, string> = {};
      await Promise.all(
        pending.slice(0, 24).map(async (item) => {
          try {
            const url = await actions.resolveMediaUrl?.(item.path, item.gatewayId);
            if (url && isDirectMediaUrl(url) && !cancelled) {
              updates[item.path] = url;
            } else if (!cancelled) {
              failedUrlsRef.current.add(item.path);
            }
          // gate-degrade: 单张缩略图加载失败回退图标占位
          } catch {
            if (!cancelled) failedUrlsRef.current.add(item.path);
          }
        }),
      );
      if (!cancelled && Object.keys(updates).length > 0) {
        setResolvedUrls((prev) => ({ ...prev, ...updates }));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [snapshot.isOpen, rows, actions.resolveMediaUrl, resolvedUrls]);

  if (!snapshot.isOpen) return null;

  const visible = filterDeliverableRows(rows, snapshot.filterQuery, snapshot.categoryFilter);
  const activeNorm = snapshot.activeFilePath ? normalizeWorkspacePath(snapshot.activeFilePath) : '';
  const selectedSet = new Set(snapshot.selectedPaths.map((p) => normalizeWorkspacePath(p)));

  const countAll = rows.length;
  const countImg = rows.filter((d) => d.kind === 'image').length;
  const countDoc = rows.filter((d) => d.kind !== 'image' && d.kind !== 'video').length;
  const countVid = rows.filter((d) => d.kind === 'video').length;

  const allVisibleSelected =
    visible.length > 0 && visible.every((item) => selectedSet.has(normalizeWorkspacePath(item.path)));

  const handleRowActivate = (row: DeliverableListRowVM): void => {
    if (snapshot.selectMode) {
      actions.onToggleItemSelected(row.path);
      return;
    }
    actions.onOpenArtifact(row.path, row.kind);
  };

  const handleDownloadRow = (row: DeliverableListRowVM): void => {
    const raw = rawByPath.get(normalizeWorkspacePath(row.path));
    if (raw) {
      actions.onDownloadItem(raw);
      return;
    }
    actions.onDownloadBatch([
      {
        id: row.id,
        kind: row.kind,
        path: row.path,
        name: row.name,
        messageId: row.id,
        source: 'tool_write',
        previewUrl: row.previewUrl,
        gatewayId: row.gatewayId,
      },
    ]);
  };

  const selectedItemsForDownload = snapshot.deliverables.filter((item) =>
    selectedSet.has(normalizeWorkspacePath(item.path)),
  );

  const headerActions = (
    <div className="flex shrink-0 items-center gap-1">
      <Tooltip content={t('inspector.artifactsSelectMode')} placement="bottom">
        <SelectionModeToggle
          iconOnly
          active={snapshot.selectMode}
          onToggle={actions.onToggleSelectMode}
          label={t('inspector.artifactsSelectMode')}
          activeLabel={t('inspector.artifactsSelectMode')}
          testId="desktop-artifacts-select-toggle"
        />
      </Tooltip>

      <Tooltip
        content={
          snapshot.viewMode === 'grid'
            ? t('inspector.artifactsViewList')
            : t('inspector.artifactsViewGrid')
        }
        placement="bottom"
      >
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          data-testid="desktop-artifacts-view-toggle"
          aria-label={
            snapshot.viewMode === 'grid'
              ? t('inspector.artifactsViewList')
              : t('inspector.artifactsViewGrid')
          }
          onClick={actions.onToggleViewMode}
        >
          {snapshot.viewMode === 'grid' ? (
            <List size={14} aria-hidden="true" />
          ) : (
            <LayoutGrid size={14} aria-hidden="true" />
          )}
        </Button>
      </Tooltip>

      {actions.onToggleFullscreen ? (
        <Tooltip
          content={
            snapshot.isFullscreen
              ? t('inspector.exitFullscreen')
              : t('inspector.enterFullscreen')
          }
          placement="bottom"
        >
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            data-testid="desktop-artifacts-fullscreen-btn"
            aria-label={
              snapshot.isFullscreen
                ? t('inspector.exitFullscreen')
                : t('inspector.enterFullscreen')
            }
            aria-pressed={Boolean(snapshot.isFullscreen)}
            onClick={actions.onToggleFullscreen}
          >
            {snapshot.isFullscreen ? (
              <Minimize2 size={14} aria-hidden="true" />
            ) : (
              <Maximize2 size={14} aria-hidden="true" />
            )}
          </Button>
        </Tooltip>
      ) : null}

      <Tooltip content={t('inspector.collapse')} placement="bottom">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          data-testid="desktop-artifacts-close-btn"
          aria-label={t('inspector.collapse')}
          onClick={actions.onClose}
        >
          <X size={14} aria-hidden="true" />
        </Button>
      </Tooltip>
    </div>
  );

  const utilityBar =
    rows.length > 0 ? (
      <FilterTabs
        value={snapshot.categoryFilter}
        onChange={actions.onChangeCategoryFilter}
        variant="underline"
        ariaLabel={t('inspector.artifactsTitle')}
        options={[
          { id: 'all', label: t('inspector.artifactsCatAll'), count: countAll },
          { id: 'image', label: t('inspector.artifactsCatImage'), count: countImg },
          { id: 'doc', label: t('inspector.artifactsCatDoc'), count: countDoc },
          ...(countVid > 0
            ? [{ id: 'video' as const, label: t('inspector.artifactsCatVideo'), count: countVid }]
            : []),
        ]}
        trailing={
          <div className="flex w-28 items-center gap-1 rounded-inner px-1">
            <Search size={12} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <Input
              id="inspector-artifacts-filter-input"
              variant="ghost"
              size="xs"
              data-testid="desktop-artifacts-search-input"
              value={snapshot.filterQuery}
              placeholder={t('inspector.artifactsFilterPlaceholder')}
              aria-label={t('inspector.artifactsFilterPlaceholder')}
              onChange={(e) => actions.onChangeFilterQuery(e.currentTarget.value)}
              className="h-6 min-w-0 flex-1 px-0 text-caption"
            />
          </div>
        }
      />
    ) : undefined;

  const batchFooter =
    snapshot.selectMode && rows.length > 0 ? (
      <BatchActionBar
        placement="footer"
        density="desktop"
        testId="desktop-artifacts-batch-bar"
        selectAllTestId="desktop-artifacts-select-all-btn"
        downloadTestId="desktop-artifacts-batch-download-btn"
        selectedCount={selectedItemsForDownload.length}
        totalCount={visible.length}
        allSelected={allVisibleSelected}
        onToggleSelectAll={actions.onToggleSelectAll}
        selectAllLabel={t('inspector.artifactsSelectAll')}
        clearSelectionLabel={t('inspector.artifactsClearSelect')}
        selectedCountLabel={t('inspector.artifactsSelectedCount', {
          count: String(selectedItemsForDownload.length),
        })}
        onDownload={() => actions.onDownloadBatch(selectedItemsForDownload)}
        downloadLabel={t('inspector.artifactsBatchDownload', {
          count: String(selectedItemsForDownload.length),
        })}
      />
    ) : undefined;

  return (
    <RightInspectorShell
      mode={snapshot.isFullscreen ? 'fullscreen' : 'docked'}
      bordered={!snapshot.isFullscreen}
      data-testid="desktop-artifacts-pane"
      leadingIcon={<FolderOpen size={14} aria-hidden="true" />}
      title={t('inspector.artifactsTitle')}
      summary={t('inspector.artifactsCount', { count: String(rows.length) })}
      actions={headerActions}
      utilityBar={utilityBar}
      footer={batchFooter}
    >
      {rows.length === 0 ? (
        <EmptyState
          size="compact"
          icon={<FolderOpen size={18} aria-hidden="true" />}
          title={t('inspector.artifactsEmpty')}
          description={t('inspector.artifactsEmptySub')}
        />
      ) : visible.length === 0 ? (
        <EmptyState
          size="compact"
          title={t('inspector.artifactsNoMatch')}
          data-testid="desktop-artifacts-list"
        />
      ) : snapshot.viewMode === 'grid' ? (
        <div
          data-testid="desktop-artifacts-grid"
          className="grid grid-cols-2 gap-2 p-3"
        >
          {visible.map((item) => {
            const norm = normalizeWorkspacePath(item.path);
            const isActive = activeNorm === norm;
            const isSelected = selectedSet.has(norm);
            const imgUrl =
              item.kind === 'image'
                ? resolvedUrls[item.path] || (isDirectMediaUrl(item.previewUrl) ? item.previewUrl : '')
                : '';

            return (
              <div
                key={item.id}
                role="button"
                tabIndex={0}
                aria-label={item.name}
                title={item.path}
                data-testid={`desktop-artifact-item-${item.id}`}
                data-artifact-file={item.path}
                data-artifact-kind={item.kind}
                data-selected={isSelected ? 'true' : 'false'}
                onClick={() => handleRowActivate(item)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    handleRowActivate(item);
                  }
                }}
                className={cn(
                  'group relative flex aspect-square cursor-pointer flex-col justify-between overflow-hidden rounded-card border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  isSelected || isActive
                    ? 'border-primary bg-card-active'
                    : 'border-border-subtle bg-panel hover:bg-card-hover',
                )}
              >
                {imgUrl ? (
                  <img
                    src={imgUrl}
                    alt={item.name}
                    className="h-full w-full object-cover"
                    loading="lazy"
                  />
                ) : (
                  <div className="flex flex-1 flex-col items-center justify-center gap-2 p-2 text-center">
                    <span className="flex size-9 items-center justify-center rounded-card border border-border-subtle bg-card text-secondary-foreground">
                      {renderArtifactKindIcon(item.kind, 16)}
                    </span>
                    <span className="line-clamp-2 break-all text-caption font-medium text-foreground">
                      {item.name}
                    </span>
                  </div>
                )}

                <div className="flex items-center justify-between gap-1 border-t border-border-subtle bg-card px-2 py-1">
                  <span className="min-w-0 truncate text-micro text-foreground">{item.name}</span>
                  <span className="shrink-0 font-code text-micro text-muted-foreground">
                    {item.extLabel}
                  </span>
                </div>

                {snapshot.selectMode ? (
                  <SelectionCheckBadge checked={isSelected} placement="overlay" size="md" />
                ) : (
                  <MediaActionButtons
                    variant="secondary"
                    revealOnHover
                    onDownload={() => handleDownloadRow(item)}
                    downloadLabel={`${t('inspector.download')} ${item.name}`}
                    downloadTooltip={t('inspector.download')}
                    tooltipPlacement="left"
                    className="absolute right-1 top-1"
                  />
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div data-testid="desktop-artifacts-list" className="flex flex-col">
          {visible.map((item) => {
            const norm = normalizeWorkspacePath(item.path);
            const isActive = activeNorm === norm;
            const isSelected = selectedSet.has(norm);
            const imgUrl =
              item.kind === 'image'
                ? resolvedUrls[item.path] || (isDirectMediaUrl(item.previewUrl) ? item.previewUrl : '')
                : '';

            return (
              <div
                key={item.id}
                role="button"
                tabIndex={0}
                aria-label={item.name}
                title={item.path}
                data-testid={`desktop-artifact-item-${item.id}`}
                data-artifact-file={item.path}
                data-artifact-kind={item.kind}
                data-selected={isSelected ? 'true' : 'false'}
                onClick={() => handleRowActivate(item)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    handleRowActivate(item);
                  }
                }}
                className={cn(
                  'group box-border flex min-h-12 cursor-pointer items-center gap-2 border-b border-border-subtle px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring',
                  isSelected || isActive ? 'bg-card-active' : 'hover:bg-card-hover',
                )}
              >
                {snapshot.selectMode ? (
                  <SelectionCheckBadge checked={isSelected} placement="inline" size="sm" />
                ) : null}

                <span className="flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-inner border border-border-subtle bg-panel text-secondary-foreground">
                  {imgUrl ? (
                    <img
                      src={imgUrl}
                      alt={item.name}
                      className="size-full object-cover"
                      loading="lazy"
                    />
                  ) : (
                    renderArtifactKindIcon(item.kind, 13)
                  )}
                </span>

                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-aux font-medium text-foreground">{item.name}</span>
                  <div className="flex items-center gap-2 text-micro text-muted-foreground">
                    <span className="font-code">{item.extLabel}</span>
                    {item.timeLabel ? (
                      <>
                        <span>·</span>
                        <span className="truncate">{item.timeLabel}</span>
                      </>
                    ) : null}
                  </div>
                </div>

                {!snapshot.selectMode ? (
                  <MediaActionButtons
                    variant="ghost"
                    revealOnHover
                    onDownload={() => handleDownloadRow(item)}
                    downloadLabel={`${t('inspector.download')} ${item.name}`}
                    downloadTooltip={t('inspector.download')}
                    tooltipPlacement="left"
                    className="shrink-0"
                  />
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </RightInspectorShell>
  );
}

/** 挂载桌面端右侧成果物清单宿主 (`#react-artifacts-host`)，返回驱动更新句柄。 */
export function mountArtifactsPane(
  host: HTMLElement,
  getSnapshot: () => ArtifactsPaneSnapshot,
  actions: ArtifactsPaneActions,
): () => void {
  const render = (): React.ReactElement => (
    <ArtifactsPane snapshot={getSnapshot()} actions={actions} />
  );
  const update = createShellMountUpdater(host, render(), createRoot);
  return () => update(render());
}
