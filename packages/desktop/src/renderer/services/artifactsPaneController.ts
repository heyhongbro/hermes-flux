/**
 * 桌面端右侧「成果物清单」交互与缩略图水合控制器 (ArtifactsPaneController)
 *
 * 【设计意图 (Why)】
 *   把分类筛选（全部/图片/文档/视频）、列表/网格切换、多选批量下载与图片缩略图异步水合
 *   从 `fileViewerService.ts` 中独立出来，维持单文件 <= 1500 行，并支持独立单元测试。
 */

import {
  normalizeDeliverableKey,
  normalizeWorkspacePath,
  type DeliverableItem,
} from '@hermes-flux/core';
import {
  buildDeliverableListItems,
  filterDeliverableRows,
  resolveDeliverableDisplayName,
  type ArtifactsCategoryFilter,
  type MediaLightboxItem,
} from '@hermes-flux/ui';
import type { AppState } from '../state/appState.js';
import type { DeliverableTransferItem } from './fileViewerTransfer.js';

type OpenFileOrigin = NonNullable<AppState['openFiles'][number]['origin']>;

export interface ArtifactsPaneControllerDeps {
  getState: () => AppState;
  render: () => void;
  getSessionDeliverables?: () => readonly DeliverableItem[];
  resolveMediaUrl?: (pathOrUrl: string) => Promise<string | null>;
  downloadBatch: (items: readonly DeliverableTransferItem[]) => Promise<void>;
  onOpenArtifact: (filePath: string, kind: string) => void;
}

export interface ArtifactsPaneController {
  setCategoryFilter(category: ArtifactsCategoryFilter): void;
  toggleViewMode(): void;
  toggleSelectMode(): void;
  toggleSelectAll(): void;
  toggleItemSelected(filePath: string): void;
  resetSelection(): void;
  hydrateThumbnails(): void;
  bindEvents(): void;
}

const MAX_THUMB_CACHE = 128;
const SAFE_THUMB_URL_RE = /^(?:data:image\/|https?:\/\/|blob:)/i;

/** 解析成果物点击目标：图片组装灯箱序列，其余解析可选网关来源后触发预览。 */
export function resolveArtifactPreviewDispatch(
  state: AppState,
  deliverables: readonly DeliverableItem[],
  filePath: string,
  kind: string,
):
  | { readonly type: 'lightbox'; readonly list: MediaLightboxItem[]; readonly index: number }
  | { readonly type: 'file'; readonly origin?: Partial<OpenFileOrigin> } {
  const matchedDeliv = deliverables.find((d) => d.path === filePath);
  const matchedArt = state.artifacts.find((a) => a.name === filePath);
  const explicitOrigin: Partial<OpenFileOrigin> | undefined =
    matchedDeliv?.gatewayId || matchedArt?.gatewayId
      ? {
          gatewayId: matchedDeliv?.gatewayId || matchedArt?.gatewayId,
          ...(matchedArt?.sessionId ? { sessionId: matchedArt.sessionId } : {}),
        }
      : undefined;

  if (kind === 'image') {
    const allImages = deliverables
      .filter((d) => d.kind === 'image')
      .map((d) => ({
        id: d.id,
        src: d.previewUrl || d.path,
        path: d.path,
        name: resolveDeliverableDisplayName(d.path, d.name),
        alt: resolveDeliverableDisplayName(d.path, d.name),
      }));
    const fallbackName = resolveDeliverableDisplayName(filePath);
    const list: MediaLightboxItem[] =
      allImages.length > 0
        ? allImages
        : [{ id: `art-img-${filePath}`, src: filePath, path: filePath, name: fallbackName, alt: fallbackName }];
    const key = normalizeDeliverableKey(filePath);
    const index = Math.max(0, list.findIndex((it) => normalizeDeliverableKey(it.path || it.src) === key));
    return { type: 'lightbox', list, index };
  }

  return { type: 'file', ...(explicitOrigin ? { origin: explicitOrigin } : {}) };
}

/** 创建桌面端成果物分栏控制器。 */
export function createArtifactsPaneController(deps: ArtifactsPaneControllerDeps): ArtifactsPaneController {
  const { getState, render, getSessionDeliverables, resolveMediaUrl, downloadBatch, onOpenArtifact } = deps;
  const thumbCache = new Map<string, string>();
  const inflightThumbs = new Set<string>();

  function setCachedThumb(pathKey: string, dataUrl: string): void {
    if (thumbCache.size >= MAX_THUMB_CACHE) {
      const oldest = thumbCache.keys().next().value;
      if (oldest !== undefined) thumbCache.delete(oldest);
    }
    thumbCache.set(pathKey, dataUrl);
  }

  function applyThumbToElement(host: Element, dataUrl: string): void {
    if (typeof document === 'undefined') return;
    const existingImg = host.querySelector('img');
    if (existingImg) {
      if (existingImg.getAttribute('src') !== dataUrl) {
        existingImg.setAttribute('src', dataUrl);
      }
      return;
    }
    host.innerHTML = '';
    const img = document.createElement('img');
    img.src = dataUrl;
    img.alt = '';
    img.loading = 'lazy';
    host.appendChild(img);
  }

  function hydrateThumbnails(): void {
    if (typeof document === 'undefined' || !resolveMediaUrl) return;
    const slots = document.querySelectorAll<HTMLElement>('[data-artifact-thumb-path]');
    slots.forEach((slot) => {
      const targetPath = slot.dataset.artifactThumbPath || '';
      if (!targetPath) return;
      const cached = thumbCache.get(targetPath);
      if (cached) {
        applyThumbToElement(slot, cached);
        return;
      }
      if (inflightThumbs.has(targetPath)) return;
      inflightThumbs.add(targetPath);
      void resolveMediaUrl(targetPath)
        .then((resolved) => {
          inflightThumbs.delete(targetPath);
          if (!resolved || !SAFE_THUMB_URL_RE.test(resolved)) return;
          setCachedThumb(targetPath, resolved);
          document.querySelectorAll<HTMLElement>('[data-artifact-thumb-path]').forEach((el) => {
            if (el.dataset.artifactThumbPath === targetPath) {
              applyThumbToElement(el, resolved);
            }
          });
        })
        .catch(() => {
          // gate-degrade: 缩略图加载失败保留默认图标，不阻断成果物列表交互
          inflightThumbs.delete(targetPath);
        });
    });
  }

  function getVisibleDeliverablePaths(): string[] {
    const state = getState();
    const rows = buildDeliverableListItems(getSessionDeliverables?.() ?? []);
    const visible = filterDeliverableRows(
      rows,
      state.artifactsFilterQuery ?? '',
      state.artifactsCategoryFilter ?? 'all',
    );
    return visible.map((r) => r.path);
  }

  function toTransferItems(paths: readonly string[]): DeliverableTransferItem[] {
    const sessionDelivs = getSessionDeliverables?.() ?? [];
    const byNorm = new Map<string, DeliverableItem>();
    for (const d of sessionDelivs) {
      byNorm.set(normalizeWorkspacePath(d.path), d);
    }
    return paths.map((p) => {
      const matched = byNorm.get(normalizeWorkspacePath(p));
      return {
        path: matched?.path || p,
        src: matched?.previewUrl || matched?.path || p,
        name: matched?.name,
        gatewayId: matched?.gatewayId,
      };
    });
  }

  function setCategoryFilter(category: ArtifactsCategoryFilter): void {
    const state = getState();
    state.artifactsCategoryFilter = category;
    render();
  }

  function toggleViewMode(): void {
    const state = getState();
    state.artifactsViewMode = state.artifactsViewMode === 'grid' ? 'list' : 'grid';
    render();
  }

  function toggleSelectMode(): void {
    const state = getState();
    state.artifactsSelectMode = !state.artifactsSelectMode;
    if (!state.artifactsSelectMode) {
      state.artifactsSelectedPaths = [];
    }
    render();
  }

  function resetSelection(): void {
    const state = getState();
    state.artifactsSelectMode = false;
    state.artifactsSelectedPaths = [];
  }

  function toggleItemSelected(filePath: string): void {
    const state = getState();
    const norm = normalizeWorkspacePath(filePath);
    const current = state.artifactsSelectedPaths ?? [];
    const exists = current.some((p) => normalizeWorkspacePath(p) === norm);
    state.artifactsSelectedPaths = exists
      ? current.filter((p) => normalizeWorkspacePath(p) !== norm)
      : [...current, filePath];
    render();
  }

  function toggleSelectAll(): void {
    const state = getState();
    const visiblePaths = getVisibleDeliverablePaths();
    const selectedNorms = new Set((state.artifactsSelectedPaths ?? []).map((p) => normalizeWorkspacePath(p)));
    const allSelected =
      visiblePaths.length > 0 && visiblePaths.every((p) => selectedNorms.has(normalizeWorkspacePath(p)));
    if (allSelected) {
      const visibleNorms = new Set(visiblePaths.map((p) => normalizeWorkspacePath(p)));
      state.artifactsSelectedPaths = (state.artifactsSelectedPaths ?? []).filter(
        (p) => !visibleNorms.has(normalizeWorkspacePath(p)),
      );
    } else {
      const merged = new Map<string, string>();
      for (const p of state.artifactsSelectedPaths ?? []) {
        merged.set(normalizeWorkspacePath(p), p);
      }
      for (const p of visiblePaths) {
        const norm = normalizeWorkspacePath(p);
        if (!merged.has(norm)) merged.set(norm, p);
      }
      state.artifactsSelectedPaths = Array.from(merged.values());
    }
    render();
  }

  function bindEvents(): void {
    if (typeof document === 'undefined') return;

    const btnSelectMode = document.getElementById('btn-artifacts-select-mode');
    if (btnSelectMode) {
      btnSelectMode.onclick = () => toggleSelectMode();
    }

    const btnViewMode = document.getElementById('btn-artifacts-view-mode');
    if (btnViewMode) {
      btnViewMode.onclick = () => toggleViewMode();
    }

    document.querySelectorAll<HTMLElement>('[data-artifact-category]').forEach((chip) => {
      chip.onclick = () => {
        const cat = chip.dataset.artifactCategory as ArtifactsCategoryFilter | undefined;
        if (cat) setCategoryFilter(cat);
      };
    });

    const btnSelectAll = document.getElementById('btn-artifacts-select-all');
    if (btnSelectAll) {
      btnSelectAll.onclick = () => toggleSelectAll();
    }

    const btnBatchDownload = document.getElementById('btn-artifacts-batch-download');
    if (btnBatchDownload) {
      btnBatchDownload.onclick = () => {
        const state = getState();
        const selected = state.artifactsSelectedPaths ?? [];
        if (selected.length === 0) return;
        const items = toTransferItems(selected);
        resetSelection();
        render();
        void downloadBatch(items);
      };
    }

    document.querySelectorAll<HTMLElement>('[data-artifact-download]').forEach((dlEl) => {
      dlEl.onclick = (event) => {
        event.preventDefault();
        event.stopPropagation();
        const filePath = dlEl.dataset.artifactDownload || '';
        if (filePath) {
          void downloadBatch(toTransferItems([filePath]));
        }
      };
    });

    document.querySelectorAll<HTMLElement>('[data-artifact-file]').forEach((artEl) => {
      artEl.onclick = (event) => {
        const target = (event?.target as HTMLElement | null) ?? null;
        if (target?.closest?.('[data-artifact-download]')) return;
        const filePath = artEl.dataset.artifactFile || '';
        const kind = artEl.dataset.artifactKind || '';
        if (!filePath) return;
        if (getState().artifactsSelectMode) {
          toggleItemSelected(filePath);
          return;
        }
        onOpenArtifact(filePath, kind);
      };
    });

    hydrateThumbnails();
  }

  return {
    setCategoryFilter,
    toggleViewMode,
    toggleSelectMode,
    toggleSelectAll,
    toggleItemSelected,
    resetSelection,
    hydrateThumbnails,
    bindEvents,
  };
}
