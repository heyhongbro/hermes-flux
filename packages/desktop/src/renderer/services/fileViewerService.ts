/**
 * Hermes Flux D16 工作区文件树浏览与多标签文件查看器服务 (File Viewer Service)
 *
 * 【设计意图 (Why)】
 * 统一管理右侧「文件树浏览 + 文件预览」一体化工具窗状态机与交互事件：
 *   1. 工作区文件树四级级联加载 (`local_fs -> gateway_api -> gateway_rpc -> session_cache`) 与按层懒加载；
 *   2. 同窗多标签文件查看、Raw/Rendered 视图切换、行号、搜索、外部打开、复制与下载；
 *   3. 常驻右侧融合竖栏点击展开/收起工具窗双向联动，100% 单向依赖注入。
 *
 * 【防范的历史坑 (Pitfall)】
 * 1. HTML 原型文档预览必须默认启用 rendered 视图，避免所见即所得变成 HTML 源码展示；
 * 2. 关闭最后一张打开标签页时：若左侧文件树尚未就绪或已折叠，自动收起检查舱（兼容历史行为）；
 *    若左侧文件树已加载且正在浏览，保留工具窗让用户继续点选其他文件；
 * 3. 会话/工程快速切换导致目录异步加载乱序返回时，必须用代数令牌 (`treeLoadGeneration`) 丢弃旧响应。
 *
 * 【约束与规则 (Rules)】
 * - 纯单向依赖，严禁反向 import index.ts；
 * - 0 as any，所有状态变更只写 AppState，严格保持单向数据流。
 */

import {
  InteractiveService,
  collectAncestorDirectoryPaths,
  detectPreviewAssetMime,
  isVideoExtension,
  mergeDirectoryChildren,
  normalizeWorkspacePath,
  reduceRightPodMode,
  resolveDocumentPreviewWorkspaceRoot,
  resolveFileContent,
  resolvePreviewAsset,
  resolvePreviewDocumentPath,
  resolveWorkspaceDirectory,
  type DeliverableItem,
  type DeliverableKind,
  type FileTreeNode,
  type HermesGatewayClient,
  type IRpcCaller,
  type RightPodMode,
} from '@hermes-flux/core';
import { createFileViewerTransferHelper, type DeliverableTransferItem } from './fileViewerTransfer.js';
import {
  createArtifactsPaneController,
  resolveArtifactPreviewDispatch,
  type ArtifactsPaneController,
} from './artifactsPaneController.js';
import { bindInspectorTreeResizeHandle } from '../bootstrap/appBootstrap.js';
import {
  type InspectorTab,
  type I18nKey,
  type MediaLightboxItem,
} from '@hermes-flux/ui';
import {
  resolveActiveViewportKey,
  resolveActiveWorkspaceCwd,
  type AppState,
} from '../state/appState.js';
import { resolveFocusedGatewayId } from '../gateway/multiGatewayCoordinator.js';
import type { HermesDesktopBridge } from '../../preload/index.js';
import { createPreviewAssetCoordinator, resolveEffectiveScopeRoot } from './previewAssetCoordinator.js';
import {
  buildOpenFileTabKey,
  resolveScopedMediaProfile,
  type MediaScopeContext,
  type OpenFileOrigin,
} from './mediaScope.js';
import {
  capturePreviewEntryOrigin,
  collectScopedKnownAbsolutePaths,
  collectScopedSessionFallbackPaths,
  createFileViewerScopeStore,
  findScopedActiveOpenFile,
  findScopedOpenFileByKeyOrPath,
  resolveConversationScopeKey,
} from './fileViewerScope.js';

export interface FileViewerServiceDeps {
  getState: () => AppState;
  render: () => void;
  getDesktopApi: () => HermesDesktopBridge | undefined;
  getGatewayClient: () => HermesGatewayClient | null;
  getClientForGateway?: (gatewayId?: string) => HermesGatewayClient | null;
  getGatewayUrl?: (gatewayId?: string) => string;
  getGatewayUrlForGateway?: (gatewayId?: string) => string;
  resolveMediaUrl?: (pathOrUrl: string, scope?: MediaScopeContext) => Promise<string | null>;
  safeCopyText: (text: string) => Promise<boolean>;
  t: (key: I18nKey) => string;
  showToast?: (message: string, durationMs?: number) => void;
  onBackFromFiles?: () => void;
  onInspectorStateChange?: () => void;
  onMobileOpenFile?: (filePath: string, previewUrl?: string) => Promise<boolean>;
  onOpenMediaLightbox?: (items: readonly MediaLightboxItem[], initialIndex: number) => void;
  getSessionDeliverables?: () => readonly DeliverableItem[];
  onAutomationTabOpened?: () => void;
  onAutomationTabClosed?: () => void;
  onKanbanTabOpened?: () => void;
  onKanbanTabClosed?: () => void;
}

export interface FileViewerService {
  handleOpenFilePreview(
    filePath: string,
    previewUrl?: string,
    options?: { skipMobileRedirect?: boolean; origin?: Partial<OpenFileOrigin> },
  ): Promise<void>;
  syncConversationScope(): void;
  rekeyConversationScope(fromKey: string, toKey: string): void;
  dropConversationScope(scopeKey: string): void;
  switchFileTab(targetPath: string): void;
  closeFileTab(targetPath: string): void;
  toggleViewMode(): void;
  toggleFileSearch(): void;
  closeFileSearch(): void;
  setFileSearchQuery(query: string): void;
  toggleLineNumbers(): void;
  openFileExternal(): void;
  copyFileContent(): Promise<void>;
  copyFilePath(): Promise<void>;
  downloadFile(targetPath?: string): Promise<void>;
  downloadMedia(item: DeliverableTransferItem): Promise<void>;
  downloadBatch(items: readonly DeliverableTransferItem[]): Promise<void>;
  shareFile(targetPath?: string): Promise<void>;
  shareItems(items: readonly DeliverableTransferItem[]): Promise<void>;
  closeInspector(): void;
  toggleInspectorFullscreen(): void;
  switchInspectorTab(tab: InspectorTab): void;
  toggleInspectorRailTab(tab: InspectorTab): void;
  loadFileTree(force?: boolean): Promise<void>;
  toggleDirectory(dirPath: string): Promise<void>;
  setFileTreeFilter(query: string): void;
  setArtifactsFilter(query: string): void;
  artifactsController: ArtifactsPaneController;
  openArtifact(filePath: string, kind: DeliverableKind | string): void;
  toggleFileTreePane(): void;
  bindEvents(): void;
}

const interactiveService = new InteractiveService();

function findTreeNodeByPath(nodes: readonly FileTreeNode[], targetDir: string): FileTreeNode | undefined {
  const norm = normalizeWorkspacePath(targetDir);
  for (const node of nodes) {
    if (normalizeWorkspacePath(node.path) === norm) return node;
    if (node.children) {
      const hit = findTreeNodeByPath(node.children, norm);
      if (hit) return hit;
    }
  }
  return undefined;
}

export function createFileViewerService(deps: FileViewerServiceDeps): FileViewerService {
  const { getState, render, getDesktopApi, getGatewayClient, safeCopyText, t } = deps;
  let treeLoadGeneration = 0;
  let loadedTreeScopeKey = '';
  let loadedTreeOrigin: OpenFileOrigin | null = null;
  let previewCoordinatorRef: ReturnType<typeof createPreviewAssetCoordinator> | null = null;

  const scopeStore = createFileViewerScopeStore({
    revokeToken: (token) => {
      previewCoordinatorRef?.revokeToken(token);
    },
    onRekeyPreviewScope: (fromKey, toKey) => {
      previewCoordinatorRef?.rekeyScope(fromKey, toKey);
    },
  });

  const previewCoordinator = createPreviewAssetCoordinator({
    getState,
    render,
    getDesktopApi,
    getGatewayClient,
    getClientForGateway: deps.getClientForGateway,
    getGatewayUrl: deps.getGatewayUrl,
    getGatewayUrlForGateway: deps.getGatewayUrlForGateway,
    resolveMediaUrl: deps.resolveMediaUrl,
    onOpenFilePreview: (nextPath, origin) => handleOpenFilePreview(nextPath, undefined, origin ? { origin } : undefined),
    onOpenMediaLightbox: deps.onOpenMediaLightbox,
    findOpenFileInScope: (scopeKey, keyOrPath) => scopeStore.findOpenFileInScope(getState(), scopeKey, keyOrPath),
    getActiveScopeKey: () => scopeStore.getCurrentScopeKey(),
    resolveCanonicalScopeKey: (scopeKey) => scopeStore.resolveCanonicalScopeKey(scopeKey),
    getProjectRootsForGateway: (gatewayId) => {
      const s = getState();
      const projects = Array.isArray(s.projects) ? s.projects : [];
      const allowCross = !gatewayId || (s.gatewayCount ?? 1) < 2;
      return projects
        .filter((p) => !p.archived && p.path && (allowCross || !p.gatewayId || p.gatewayId === gatewayId))
        .map((p) => p.path as string);
    },
  });
  previewCoordinatorRef = previewCoordinator;

  const readEffectiveProfile = (s: AppState, gatewayId?: string): string | undefined =>
    resolveScopedMediaProfile(s, gatewayId);

  const resolveGatewayUrlById = (s: AppState, gatewayId?: string): string => {
    if ((s.gatewayCount ?? 1) >= 2 && gatewayId !== undefined && !gatewayId) {
      return '';
    }
    const resolved =
      (gatewayId !== undefined ? deps.getGatewayUrlForGateway?.(gatewayId) : deps.getGatewayUrlForGateway?.()) ||
      deps.getGatewayUrl?.(gatewayId) ||
      '';
    return resolved || ((s.gatewayCount ?? 1) >= 2 && gatewayId ? '' : s.gatewayUrl || '');
  };

  const resolveOriginGatewayUrl = (origin: OpenFileOrigin): string => {
    const resolved = origin.gatewayId
      ? deps.getGatewayUrlForGateway?.(origin.gatewayId) || deps.getGatewayUrl?.(origin.gatewayId) || ''
      : '';
    return (resolved || origin.gatewayUrl || '').trim();
  };

  const resolveClientById = (s: AppState, gatewayId?: string): HermesGatewayClient | null => {
    if ((s.gatewayCount ?? 1) >= 2 && !gatewayId) return null;
    if (deps.getClientForGateway) {
      return gatewayId ? deps.getClientForGateway(gatewayId) : (deps.getClientForGateway() ?? getGatewayClient());
    }
    return getGatewayClient();
  };

  const resolveFocusedGatewayUrl = (s: AppState): string =>
    resolveGatewayUrlById(s, resolveFocusedGatewayId(s));

  const findOpenFileByKeyOrPath = (s: AppState, targetKeyOrPath: string) =>
    findScopedOpenFileByKeyOrPath(s, targetKeyOrPath);

  const findActiveOpenFile = (s: AppState) => findScopedActiveOpenFile(s);

  /**
   * 组合文件树缓存作用域键：网关实例、CWD、profile 或激活会话不同均视为不同作用域。
   */
  const computeFileTreeScopeKey = (s: AppState, targetCwd: string): string => {
    const gwKey = resolveFocusedGatewayId(s) || 'default';
    const normProfile = (readEffectiveProfile(s) || '').trim().toLowerCase();
    if (targetCwd) {
      return `gw:${gwKey}|cwd:${targetCwd}|profile:${normProfile}`;
    }
    return `gw:${gwKey}|empty|profile:${normProfile}|vp:${resolveActiveViewportKey(s)}`;
  };

  const readPodMode = (s: AppState): RightPodMode =>
    s.rightPodMode ?? (s.inspectorCollapsed ? { kind: 'closed' } : { kind: 'files', returnTo: 'closed' });

  function createRpcAdapter(client: HermesGatewayClient | null): IRpcCaller | null {
    if (!client) return null;
    return {
      request: <TResult = unknown, TParams = unknown>(
        method: string,
        params?: TParams,
        timeoutMs?: number,
      ): Promise<TResult> => client.call<TResult>(method, params, timeoutMs),
    };
  }

  function syncConversationScope(): void {
    const state = getState();
    artifactsPaneController.resetSelection();
    const res = scopeStore.syncConversationScope(state);
    if (res.activeOpenFileToPrepare) {
      const targetKey = res.activeOpenFileToPrepare.tabKey || res.activeOpenFileToPrepare.path;
      void previewCoordinator.prepareOpenFilePreview(targetKey, res.nextScopeKey);
    }
  }

  function rekeyConversationScope(fromKey: string, toKey: string): void {
    scopeStore.rekeyScope(getState(), fromKey, toKey);
  }

  function dropConversationScope(scopeKey: string): void {
    scopeStore.dropScope(getState(), scopeKey);
  }

  function expandAncestorsIfPresent(state: AppState, filePath: string, rootPath: string): void {
    const ancestors = collectAncestorDirectoryPaths(filePath, rootPath);
    if (ancestors.length === 0) return;
    const expanded = new Set((state.fileTreeExpandedPaths ?? []).map((p) => normalizeWorkspacePath(p)));
    for (const dir of ancestors) {
      expanded.add(dir);
    }
    state.fileTreeExpandedPaths = Array.from(expanded);
  }

  async function loadFileTree(force = false): Promise<void> {
    const state = getState();
    const targetCwd = resolveActiveWorkspaceCwd(state);
    const targetScopeKey = computeFileTreeScopeKey(state, targetCwd);
    const currentTree = state.fileTreeState ?? { status: 'idle' };

    const sameScope =
      loadedTreeScopeKey === targetScopeKey ||
      (loadedTreeScopeKey === '' && targetCwd !== '' && (state.fileTreeLoadedCwd ?? '') === targetCwd);
    if (!force && (currentTree.status === 'ready' || currentTree.status === 'loading') && sameScope) {
      return;
    }

    const scopeChanged = Boolean(loadedTreeScopeKey && loadedTreeScopeKey !== targetScopeKey);
    const expectedGen = ++treeLoadGeneration;
    loadedTreeScopeKey = targetScopeKey;
    const focusedGw = resolveFocusedGatewayId(state);
    const effectiveProfile = readEffectiveProfile(state, focusedGw);
    const resolvedTreeUrl = resolveGatewayUrlById(state, focusedGw);
    loadedTreeOrigin = {
      gatewayId: focusedGw || '',
      gatewayUrl: resolvedTreeUrl,
      profile: effectiveProfile || '',
      ...((state.activeSessionId || '').trim() ? { sessionId: (state.activeSessionId || '').trim() } : {}),
    };
    state.fileTreeLoadedCwd = targetCwd;
    if (scopeChanged) {
      state.fileTreeExpandedPaths = [];
    }
    state.fileTreeState = { status: 'loading' };
    render();

    const desktopApi = getDesktopApi();
    const rpc = createRpcAdapter(resolveClientById(state, focusedGw));

    const res = await resolveWorkspaceDirectory(targetCwd, {
      platformBridge: desktopApi ?? null,
      gatewayUrl: resolvedTreeUrl,
      profile: effectiveProfile,
      completePath: rpc
        ? async (dir) => {
            const completion = await interactiveService.getPathCompletions(
              rpc,
              '',
              dir,
              state.activeSessionId || undefined,
              effectiveProfile,
            );
            return (completion?.items ?? []).map((it) => it.text).filter(Boolean);
          }
        : undefined,
      fallbackPaths: collectScopedSessionFallbackPaths(state, focusedGw),
      rootPathForFallback: targetCwd,
    });

    if (expectedGen !== treeLoadGeneration) return;

    if ('error' in res) {
      state.fileTreeState = { status: 'error', message: res.error };
    } else {
      state.fileTreeLoadedCwd = targetCwd;
      state.fileTreeState = {
        status: 'ready',
        rootPath: res.rootPath,
        nodes: res.nodes,
        source: res.source,
      };
      if (state.activeFilePath) {
        expandAncestorsIfPresent(state, state.activeFilePath, res.rootPath);
      }
    }
    render();
  }

  async function toggleDirectory(dirPath: string): Promise<void> {
    const state = getState();
    const normDir = normalizeWorkspacePath(dirPath);
    if (!normDir) return;

    const currentExpanded = state.fileTreeExpandedPaths ?? [];
    const idx = currentExpanded.indexOf(normDir);
    if (idx >= 0) {
      state.fileTreeExpandedPaths = currentExpanded.filter((p) => p !== normDir);
      render();
      return;
    }

    state.fileTreeExpandedPaths = [...currentExpanded, normDir];
    render();

    const treeState = state.fileTreeState;
    if (!treeState || treeState.status !== 'ready') return;
    const node = findTreeNodeByPath(treeState.nodes, normDir);
    if (!node || !node.isDirectory || node.childrenLoaded) return;

    const expectedGen = treeLoadGeneration;
    const desktopApi = getDesktopApi();
    const treeGw = loadedTreeOrigin?.gatewayId || resolveFocusedGatewayId(state);
    const rpc = createRpcAdapter(resolveClientById(state, treeGw));
    const effectiveProfile = loadedTreeOrigin
      ? resolveScopedMediaProfile(state, loadedTreeOrigin)
      : readEffectiveProfile(state, treeGw);
    const treeSessionId = loadedTreeOrigin ? loadedTreeOrigin.sessionId : state.activeSessionId || undefined;
    const treeGatewayUrl = loadedTreeOrigin
      ? resolveOriginGatewayUrl(loadedTreeOrigin) || resolveGatewayUrlById(state, treeGw)
      : resolveGatewayUrlById(state, treeGw);

    const subRes = await resolveWorkspaceDirectory(normDir, {
      platformBridge: desktopApi ?? null,
      gatewayUrl: treeGatewayUrl,
      profile: effectiveProfile,
      completePath: rpc
        ? async (dir) => {
            const completion = await interactiveService.getPathCompletions(
              rpc,
              '',
              dir,
              treeSessionId,
              effectiveProfile,
            );
            return (completion?.items ?? []).map((it) => it.text).filter(Boolean);
          }
        : undefined,
    });

    if (expectedGen !== treeLoadGeneration) return;
    const latestTree = getState().fileTreeState;
    if (!latestTree || latestTree.status !== 'ready') return;

    if ('error' in subRes) {
      console.warn('[fileViewerService] load subdirectory failed:', normDir, subRes.error);
      getState().fileTreeState = {
        ...latestTree,
        nodes: mergeDirectoryChildren(latestTree.nodes, normDir, []),
      };
      render();
      return;
    }

    getState().fileTreeState = {
      ...latestTree,
      nodes: mergeDirectoryChildren(latestTree.nodes, normDir, subRes.nodes),
    };
    render();
  }

  function setFileTreeFilter(query: string): void {
    const state = getState();
    state.fileTreeFilterQuery = query;
    render();
    if (typeof document !== 'undefined') {
      const freshInput = document.getElementById('inspector-tree-filter-input') as HTMLInputElement | null;
      if (freshInput) {
        freshInput.focus();
        freshInput.selectionStart = freshInput.selectionEnd = freshInput.value.length;
      }
    }
  }

  function setArtifactsFilter(query: string): void {
    const state = getState();
    state.artifactsFilterQuery = query;
    render();
    if (typeof document !== 'undefined') {
      const freshInput = document.getElementById('inspector-artifacts-filter-input') as HTMLInputElement | null;
      if (freshInput) {
        freshInput.focus();
        freshInput.selectionStart = freshInput.selectionEnd = freshInput.value.length;
      }
    }
  }

  function toggleFileTreePane(): void {
    const state = getState();
    state.fileTreeCollapsed = !state.fileTreeCollapsed;
    render();
  }

  function toggleInspectorRailTab(tab: InspectorTab): void {
    const state = getState();
    const current = readPodMode(state);
    const isSameTab = state.activeInspectorTab === tab;
    if (current.kind !== 'files') {
      state.rightPodMode = reduceRightPodMode(current, { type: 'open-files', fromStatusBar: current.kind === 'status' });
      state.inspectorCollapsed = false; state.activeInspectorTab = tab; state.fileTreeCollapsed = false;
      if (tab === 'automation') { state.isAutomationOpen = true; state.isKanbanOpen = false; deps.onKanbanTabClosed?.(); deps.onInspectorStateChange?.(); deps.onAutomationTabOpened?.(); render(); return; }
      if (tab === 'kanban') { state.isKanbanOpen = true; state.isAutomationOpen = false; deps.onAutomationTabClosed?.(); deps.onInspectorStateChange?.(); deps.onKanbanTabOpened?.(); render(); return; }
      if (state.isAutomationOpen) { state.isAutomationOpen = false; deps.onAutomationTabClosed?.(); }
      if (state.isKanbanOpen) { state.isKanbanOpen = false; deps.onKanbanTabClosed?.(); }
      deps.onInspectorStateChange?.(); render();
      if (tab === 'preview') void loadFileTree();
      return;
    }
    if (isSameTab && !state.inspectorCollapsed) { closeInspector(); return; }
    const wasAutomation = state.isAutomationOpen || state.activeInspectorTab === 'automation';
    const wasKanban = state.isKanbanOpen || state.activeInspectorTab === 'kanban';
    state.inspectorCollapsed = false; state.activeInspectorTab = tab; state.fileTreeCollapsed = false;
    if (tab === 'automation') { state.isAutomationOpen = true; if (wasKanban) { state.isKanbanOpen = false; deps.onKanbanTabClosed?.(); } deps.onInspectorStateChange?.(); deps.onAutomationTabOpened?.(); render(); return; }
    if (tab === 'kanban') { state.isKanbanOpen = true; if (wasAutomation) { state.isAutomationOpen = false; deps.onAutomationTabClosed?.(); } deps.onInspectorStateChange?.(); deps.onKanbanTabOpened?.(); render(); return; }
    if (wasAutomation) { state.isAutomationOpen = false; deps.onAutomationTabClosed?.(); }
    if (wasKanban) { state.isKanbanOpen = false; deps.onKanbanTabClosed?.(); }
    deps.onInspectorStateChange?.(); render();
    if (tab === 'preview') void loadFileTree();
  }

  function revealDirectoryFromPreview(dirPath: string): void {
    const state = getState();
    const current = readPodMode(state);
    if (current.kind !== 'files') {
      state.rightPodMode = reduceRightPodMode(current, { type: 'open-files' });
    }
    state.inspectorCollapsed = false;
    state.activeInspectorTab = 'preview';
    state.fileTreeCollapsed = false;
    deps.onInspectorStateChange?.();
    const norm = normalizeWorkspacePath(dirPath);
    if (state.fileTreeState?.status === 'ready') {
      expandAncestorsIfPresent(state, norm, state.fileTreeState.rootPath);
      if (!(state.fileTreeExpandedPaths ?? []).includes(norm)) {
        void toggleDirectory(norm);
        return;
      }
    }
    render();
  }

  async function handleOpenFilePreview(
    filePath: string,
    previewUrl?: string,
    options?: { skipMobileRedirect?: boolean; origin?: Partial<OpenFileOrigin> },
  ): Promise<void> {
    const rawTarget = (filePath || previewUrl || '').trim();
    if (!rawTarget) return;

    const state = getState();
    // 入口同步捕获对话作用域与来源上下文快照，切走后绝不污染新会话或回读他网关
    const capturedScopeKey = resolveConversationScopeKey(state);
    scopeStore.syncConversationScope(state, capturedScopeKey);
    const { origin: capturedOrigin, missingGatewayInMultiMode } = capturePreviewEntryOrigin(
      state,
      resolveGatewayUrlById,
      options?.origin,
    );
    const capturedClient = resolveClientById(state, capturedOrigin.gatewayId || undefined);

    const cwd = resolveActiveWorkspaceCwd(state);
    const treeRoot = state.fileTreeState?.status === 'ready' ? state.fileTreeState.rootPath || '' : '';
    const workspaceRoot = cwd || treeRoot;

    const collectKnownAbsolutePaths = (): string[] =>
      collectScopedKnownAbsolutePaths(
        state,
        deps.getSessionDeliverables?.(),
        capturedOrigin.gatewayId || undefined,
      );

    const prelimResolution = resolvePreviewDocumentPath(rawTarget, {
      cwd: cwd || undefined,
      workspaceRoot: workspaceRoot || undefined,
    });
    const resolution =
      prelimResolution.kind === 'url' || prelimResolution.kind === 'absolute'
        ? prelimResolution
        : resolvePreviewDocumentPath(rawTarget, {
            cwd: cwd || undefined,
            workspaceRoot: workspaceRoot || undefined,
            knownAbsolutePaths: collectKnownAbsolutePaths(),
          });

    const slashRaw = rawTarget.replace(/\\/g, '/');
    const isSafeMultiSegRelative =
      !slashRaw.startsWith('/') &&
      !slashRaw.startsWith('~/') &&
      slashRaw !== '~' &&
      !slashRaw.startsWith('./') &&
      !slashRaw.startsWith('../') &&
      slashRaw !== '..' &&
      !/^[A-Za-z]:\//.test(slashRaw) &&
      slashRaw.includes('/') &&
      !slashRaw.split('/').some((seg) => seg === '..') &&
      !/^(?:https?:\/\/|data:|blob:|hermes-[a-z0-9-]+:\/\/)/i.test(rawTarget);

    if (resolution.kind === 'unresolved' && !(isSafeMultiSegRelative && resolution.reason === 'missing_base')) {
      if (!options?.skipMobileRedirect && deps.onMobileOpenFile) {
        const handled = await deps.onMobileOpenFile(rawTarget, previewUrl);
        if (handled) return;
      }
      const current = readPodMode(state);
      const wasOpenInArtifacts =
        !state.inspectorCollapsed && current.kind === 'files' && state.activeInspectorTab === 'artifacts';
      if (current.kind !== 'files') {
        state.rightPodMode = reduceRightPodMode(current, { type: 'open-files' });
      }
      state.inspectorCollapsed = false;
      if (!wasOpenInArtifacts) {
        state.activeInspectorTab = 'preview';
      }
      const unresolvedTabKey = buildOpenFileTabKey(capturedOrigin.gatewayId, rawTarget);
      state.activeFilePath = rawTarget;
      state.activeFileTabKey = unresolvedTabKey;
      const extUnresolved = (rawTarget.split(/[?#]/)[0].split('.').pop() || '').toLowerCase();
      if (extUnresolved === 'html' || extUnresolved === 'htm' || extUnresolved === 'md' || extUnresolved === 'markdown') {
        state.fileViewMode = 'rendered';
      }
      let placeholder =
        state.openFiles.find((f) => f.tabKey === unresolvedTabKey) ??
        state.openFiles.find(
          (f) => f.path === rawTarget && (!f.origin?.gatewayId || f.origin.gatewayId === capturedOrigin.gatewayId),
        );
      if (!placeholder) {
        placeholder = {
          id: `file-${Date.now()}`,
          path: rawTarget,
          tabKey: unresolvedTabKey,
          origin: capturedOrigin,
          content: '',
          isVideo: isVideoExtension(rawTarget),
          isBinary: false,
          isTooLarge: false,
          isLoading: false,
          source: 'fallback',
          preview: {
            unresolvedBaseWarning: resolution.reason,
            unresolvedCandidates: resolution.candidates,
          },
        };
        state.openFiles.push(placeholder);
      } else {
        placeholder.tabKey = unresolvedTabKey;
        placeholder.origin = capturedOrigin;
        placeholder.isLoading = false;
        placeholder.source = 'fallback';
        placeholder.preview = {
          ...placeholder.preview,
          frameUrl: undefined,
          previewToken: undefined,
          inlinedHtml: undefined,
          unresolvedBaseWarning: resolution.reason,
          unresolvedCandidates: resolution.candidates,
        };
      }
      console.warn('[preview] unresolved document base', {
        raw: rawTarget,
        cwd,
        workspaceRoot,
        reason: resolution.reason,
      });
      deps.onInspectorStateChange?.();
      render();
      return;
    }

    const target =
      resolution.kind === 'url'
        ? resolution.url
        : resolution.kind === 'resolved' && resolution.via !== 'knownAbs' && isSafeMultiSegRelative
          ? rawTarget
          : resolution.kind === 'resolved' || resolution.kind === 'absolute'
            ? resolution.path
            : rawTarget;

    if (!options?.skipMobileRedirect && deps.onMobileOpenFile) {
      const handled = await deps.onMobileOpenFile(target, previewUrl);
      if (handled) return;
    }

    const desktopApi = getDesktopApi();

    const isHttp = target.startsWith('http://') || target.startsWith('https://');
    const ext = (target.split(/[?#]/)[0].split('.').pop() || '').toLowerCase();
    const isHtml = ext === 'html' || ext === 'htm';
    const isMarkdown = ext === 'md' || ext === 'markdown';
    const isTargetVideo = isVideoExtension(target);

    // 0. 若目标在已加载文件树中证实为目录，转为展开目录而不误当文件打开
    const knownNode =
      state.fileTreeState?.status === 'ready'
        ? findTreeNodeByPath(state.fileTreeState.nodes, target)
        : undefined;
    if (knownNode?.isDirectory) {
      revealDirectoryFromPreview(target);
      return;
    }

    // 1. 立即展开检查舱并写入加载占位，确保点击大视频/慢文件 0ms 给出现场反馈（无“点击没反应”错觉）
    const prevActiveFilePath = state.activeFilePath;
    const prevActiveFileTabKey = state.activeFileTabKey;
    const current = readPodMode(state);
    const wasOpenInArtifacts =
      !state.inspectorCollapsed && current.kind === 'files' && state.activeInspectorTab === 'artifacts';
    if (current.kind !== 'files') {
      state.rightPodMode = reduceRightPodMode(current, { type: 'open-files' });
    }
    state.inspectorCollapsed = false;
    if (!wasOpenInArtifacts) {
      state.activeInspectorTab = 'preview';
    }
    const tabKey = buildOpenFileTabKey(capturedOrigin.gatewayId, target);
    state.activeFilePath = target;
    state.activeFileTabKey = tabKey;
    if (typeof window !== 'undefined' && window.innerWidth <= 768) {
      state.fileTreeCollapsed = true;
    }
    if (isHtml || isMarkdown) {
      state.fileViewMode = 'rendered';
    }

    const nextOpenGen = scopeStore.bumpOpenGeneration(capturedScopeKey, tabKey);
    const isCapturedScopeActive = (): boolean => {
      const canonicalCaptured = scopeStore.resolveCanonicalScopeKey(capturedScopeKey);
      const canonicalLive = scopeStore.resolveCanonicalScopeKey(resolveConversationScopeKey(getState()));
      return scopeStore.getCurrentScopeKey() === canonicalCaptured && canonicalLive === canonicalCaptured;
    };

    const treeSource =
      state.fileTreeState?.status === 'ready' ? state.fileTreeState.source : undefined;
    let existingOpenFile =
      state.openFiles.find((f) => f.tabKey === tabKey) ??
      state.openFiles.find(
        (f) => f.path === target && (!f.origin?.gatewayId || f.origin.gatewayId === capturedOrigin.gatewayId),
      );
    let insertedLoadingPlaceholder = false;
    if (!existingOpenFile) {
      existingOpenFile = {
        id: `file-${Date.now()}`,
        path: target,
        tabKey,
        origin: capturedOrigin,
        content: '',
        isVideo: isTargetVideo,
        isBinary: false,
        isTooLarge: false,
        isLoading: true,
        byteSize: knownNode?.size,
        source: treeSource === 'local_fs' && knownNode ? 'local_fs' : undefined,
      };
      state.openFiles.push(existingOpenFile);
      insertedLoadingPlaceholder = true;
    } else {
      existingOpenFile.tabKey = tabKey;
      existingOpenFile.origin = capturedOrigin;
      if (
        !existingOpenFile.content ||
        existingOpenFile.isLoading ||
        existingOpenFile.source === 'fallback'
      ) {
        existingOpenFile.isLoading = true;
        existingOpenFile.isBinary = false;
        existingOpenFile.isTooLarge = false;
        existingOpenFile.isVideo = existingOpenFile.isVideo ?? isTargetVideo;
        if (typeof knownNode?.size === 'number') {
          existingOpenFile.byteSize = knownNode.size;
        }
      }
    }

    deps.onInspectorStateChange?.();
    render();

    // 2. 统一调用底层通用文件解析服务组件 (resolveFileContent，带二进制、超大文件与视频流式地址守卫)
    const targetAudioMime = detectPreviewAssetMime(target);
    const isPlayableAudio = Boolean(targetAudioMime && targetAudioMime.startsWith('audio/'));
    let resolved: Awaited<ReturnType<typeof resolveFileContent>>;
    try {
      if (missingGatewayInMultiMode && !isHttp) {
        resolved = {
          content: `// ${target}\n\n${t('inspector.remoteNotice')}`,
          isImage: false,
          isVideo: isTargetVideo,
          isHtml: false,
          isBinary: false,
          isTooLarge: false,
          fromCache: false,
          source: 'fallback',
        };
      } else if (isPlayableAudio) {
        if (/^https?:\/\//i.test(target.trim())) {
          resolved = {
            content: target.trim(),
            isImage: false,
            isVideo: false,
            isHtml: false,
            isBinary: false,
            isTooLarge: false,
            fromCache: true,
            source: 'remote_http',
          };
        } else {
          const scopeRoot = resolveEffectiveScopeRoot(target, workspaceRoot || '');
          const audioAsset = await resolvePreviewAsset(target, {
            workspaceRoot: scopeRoot || undefined,
            enforceWorkspaceScope: true,
            platformBridge: desktopApi,
            gatewayUrl: capturedOrigin.gatewayUrl || undefined,
            profile: capturedOrigin.profile || undefined,
            sessionId: capturedOrigin.sessionId,
            sourceHint: existingOpenFile?.source,
            messages: state.messages,
          });
          resolved = {
            content: audioAsset.ok && audioAsset.dataUrl ? audioAsset.dataUrl : '',
            isImage: false,
            isVideo: false,
            isHtml: false,
            isBinary: false,
            isTooLarge: false,
            ...(audioAsset.byteSize || knownNode?.size
              ? { byteSize: audioAsset.byteSize || knownNode?.size }
              : {}),
            fromCache: false,
            source: audioAsset.source === 'error' ? 'fallback' : audioAsset.source,
          };
        }
      } else {
        resolved = await resolveFileContent(target, {
          platformBridge: desktopApi,
          gatewayClient: capturedClient,
          gatewayUrl: capturedOrigin.gatewayUrl,
          profile: capturedOrigin.profile || undefined,
          sessionId: capturedOrigin.sessionId,
          knownSize: knownNode?.size,
          messages: state.messages,
          fallbackNotice: isTargetVideo ? '' : `// ${target}\n\n${t('inspector.remoteNotice')}`,
        });
      }
    } catch {
      if (scopeStore.getOpenGeneration(capturedScopeKey, tabKey) !== nextOpenGen) return;
      if (!isCapturedScopeActive()) {
        if (insertedLoadingPlaceholder) {
          scopeStore.removeStrayFromActiveState(getState(), tabKey, target);
        }
        return;
      }
      const targetEntry = findOpenFileByKeyOrPath(state, tabKey);
      if (targetEntry) {
        targetEntry.isLoading = false;
        targetEntry.isVideo = isTargetVideo;
        targetEntry.source = 'fallback';
        targetEntry.content = isTargetVideo ? '' : `// ${target}\n\n${t('inspector.remoteNotice')}`;
      }
      render();
      return;
    }

    if (scopeStore.getOpenGeneration(capturedScopeKey, tabKey) !== nextOpenGen) {
      return;
    }

    const activeNow = isCapturedScopeActive();
    if (resolved.isDirectory) {
      if (!activeNow) {
        if (insertedLoadingPlaceholder) scopeStore.removeStrayFromActiveState(getState(), tabKey, target);
        return;
      }
      if (insertedLoadingPlaceholder) {
        state.openFiles = state.openFiles.filter((f) => (f.tabKey || f.path) !== tabKey);
      }
      state.activeFilePath = prevActiveFilePath;
      state.activeFileTabKey = prevActiveFileTabKey;
      revealDirectoryFromPreview(target);
      return;
    }

    // HTML / Markdown 单文件默认开启富渲染模式（仅非二进制/超大截断态）
    if (activeNow && (isHtml || isMarkdown) && !resolved.isBinary && !resolved.isTooLarge) {
      state.fileViewMode = 'rendered';
    }

    const isLocalTreeHit =
      resolved.source === 'local_fs' ||
      (resolved.source === 'fallback' &&
        treeSource === 'local_fs' &&
        (Boolean(knownNode) || !state.gatewayConnected));
    const effectiveSource = isLocalTreeHit ? ('local_fs' as const) : resolved.source;

    const extLower = (target.split(/[?#]/)[0].split('.').pop() || '').toLowerCase();
    const isRichPreviewDoc =
      extLower === 'md' || extLower === 'markdown' || extLower === 'html' || extLower === 'htm' || extLower === 'svg';
    const projectRoots = Array.isArray(state.projects)
      ? state.projects
          .filter(
            (p) =>
              !p.archived &&
              p.path &&
              (!capturedOrigin.gatewayId || (state.gatewayCount ?? 1) < 2 || !p.gatewayId || p.gatewayId === capturedOrigin.gatewayId),
          )
          .map((p) => p.path as string)
      : [];
    const initialScopeRoot = isRichPreviewDoc
      ? resolveDocumentPreviewWorkspaceRoot({
          docPath: target,
          sessionWorkspaceRoot: workspaceRoot,
          projectRoots,
        })
      : '';
    const initialPreview = initialScopeRoot ? { workspaceRoot: initialScopeRoot } : undefined;

    if (!activeNow) {
      if (insertedLoadingPlaceholder) {
        scopeStore.removeStrayFromActiveState(getState(), tabKey, target);
      }
      const stashedItem: AppState['openFiles'][number] = {
        id: existingOpenFile?.id || `file-${Date.now()}`,
        path: target,
        tabKey,
        origin: capturedOrigin,
        content: resolved.content,
        isVideo: resolved.isVideo,
        isBinary: resolved.isBinary,
        isTooLarge: resolved.isTooLarge,
        isLoading: false,
        byteSize: resolved.byteSize,
        source: effectiveSource,
        ...(initialPreview ? { preview: initialPreview } : {}),
      };
      const stashedArtifact: AppState['artifacts'][number] = {
        id: `art-${Date.now()}`,
        name: target,
        type: isHttp ? 'LINK' : 'FILE',
        size: '',
        preview: resolved.content,
        ...(capturedOrigin.gatewayId ? { gatewayId: capturedOrigin.gatewayId } : {}),
        ...(capturedOrigin.sessionId ? { sessionId: capturedOrigin.sessionId } : {}),
      };
      scopeStore.upsertResolvedInStashedScope(getState(), capturedScopeKey, stashedItem, stashedArtifact);
      if (!resolved.isBinary && !resolved.isTooLarge && !resolved.isVideo && effectiveSource !== 'fallback') {
        void previewCoordinator.prepareOpenFilePreview(tabKey, capturedScopeKey);
      }
      return;
    }

    // 3. 挂载到 state.openFiles（就地回填加载占位，不追加重复 Tab）
    existingOpenFile =
      state.openFiles.find((f) => f.tabKey === tabKey) ??
      state.openFiles.find(
        (f) => f.path === target && (!f.origin?.gatewayId || f.origin.gatewayId === capturedOrigin.gatewayId),
      );
    const contentChanged =
      !existingOpenFile ||
      existingOpenFile.content !== resolved.content ||
      existingOpenFile.source !== effectiveSource;
    if (contentChanged && existingOpenFile?.preview) {
      previewCoordinator.revokeOpenFilePreview(tabKey, capturedScopeKey);
      existingOpenFile.preview = undefined;
    }
    if (!existingOpenFile) {
      existingOpenFile = {
        id: `file-${Date.now()}`,
        path: target,
        tabKey,
        origin: capturedOrigin,
        content: resolved.content,
        isVideo: resolved.isVideo,
        isBinary: resolved.isBinary,
        isTooLarge: resolved.isTooLarge,
        isLoading: false,
        byteSize: resolved.byteSize,
        source: effectiveSource,
        ...(initialPreview ? { preview: initialPreview } : {}),
      };
      state.openFiles.push(existingOpenFile);
    } else {
      existingOpenFile.tabKey = tabKey;
      existingOpenFile.origin = capturedOrigin;
      existingOpenFile.content = resolved.content;
      existingOpenFile.isVideo = resolved.isVideo;
      existingOpenFile.isBinary = resolved.isBinary;
      existingOpenFile.isTooLarge = resolved.isTooLarge;
      existingOpenFile.isLoading = false;
      existingOpenFile.byteSize = resolved.byteSize;
      existingOpenFile.source = effectiveSource;
      if (initialPreview) {
        existingOpenFile.preview = {
          ...existingOpenFile.preview,
          workspaceRoot: initialPreview.workspaceRoot,
        };
      }
    }

    // 4. 挂载到 state.artifacts（按 gatewayId + name 隔离去重）
    const artGw = capturedOrigin.gatewayId || '';
    let existing = state.artifacts.find((a) => a.name === target && (a.gatewayId ?? '') === artGw);
    if (!existing) {
      existing = {
        id: `art-${Date.now()}`,
        name: target,
        type: isHttp ? 'LINK' : 'FILE',
        size: '',
        preview: resolved.content,
        ...(artGw ? { gatewayId: artGw } : {}),
        ...(capturedOrigin.sessionId ? { sessionId: capturedOrigin.sessionId } : {}),
      };
      state.artifacts.unshift(existing);
    } else {
      existing.preview = resolved.content;
      if (artGw) existing.gatewayId = artGw;
      if (capturedOrigin.sessionId) existing.sessionId = capturedOrigin.sessionId;
      state.artifacts = [
        existing,
        ...state.artifacts.filter((a) => !(a.name === target && (a.gatewayId ?? '') === artGw)),
      ];
    }

    if (state.fileTreeState?.status === 'ready') {
      expandAncestorsIfPresent(state, target, state.fileTreeState.rootPath);
    }

    render();

    if (!resolved.isBinary && !resolved.isTooLarge && !resolved.isVideo && effectiveSource !== 'fallback') {
      void previewCoordinator.prepareOpenFilePreview(tabKey, capturedScopeKey);
    }
  }

  function switchFileTab(targetPath: string): void {
    const state = getState();
    if (!targetPath) return;
    const matched = findOpenFileByKeyOrPath(state, targetPath);
    if (matched) {
      if (matched.path !== state.activeFilePath || matched.tabKey !== state.activeFileTabKey) {
        state.activeFilePath = matched.path;
        state.activeFileTabKey = matched.tabKey;
        render();
      }
      return;
    }
    if (targetPath !== state.activeFilePath) {
      state.activeFilePath = targetPath;
      state.activeFileTabKey = undefined;
      render();
    }
  }

  function closeFileTab(targetPath: string): void {
    const state = getState();
    if (!targetPath) return;
    let idx = state.openFiles.findIndex((f) => f.tabKey === targetPath);
    if (idx === -1) {
      const matched = findOpenFileByKeyOrPath(state, targetPath);
      if (matched) idx = state.openFiles.indexOf(matched);
    }
    const targetItem = idx !== -1 ? state.openFiles[idx] : undefined;
    const revokeKey = targetItem?.tabKey || targetPath;
    const activeScope = scopeStore.getCurrentScopeKey() ?? resolveConversationScopeKey(state);
    scopeStore.bumpOpenGeneration(activeScope, revokeKey);
    if (revokeKey !== targetPath) {
      scopeStore.bumpOpenGeneration(activeScope, targetPath);
    }
    previewCoordinator.revokeOpenFilePreview(revokeKey, activeScope);

    if (idx !== -1 && targetItem) {
      state.openFiles.splice(idx, 1);
      const itemGw = targetItem.origin?.gatewayId ?? '';
      // 仅当同网关无其余页签引用同路径时从 artifacts 剔除
      if (!state.openFiles.some((f) => f.path === targetItem.path && (f.origin?.gatewayId ?? '') === itemGw)) {
        state.artifacts = state.artifacts.filter(
          (a) => !(a.name === targetItem.path && (a.gatewayId ?? '') === itemGw),
        );
      }
      const closedWasActive = targetItem.tabKey
        ? state.activeFileTabKey === targetItem.tabKey || (!state.activeFileTabKey && state.activeFilePath === targetItem.path)
        : state.activeFilePath === targetItem.path;
      if (closedWasActive) {
        const nextActive = findActiveOpenFile(state);
        state.activeFilePath = nextActive?.path || '';
        state.activeFileTabKey = nextActive?.tabKey;
      }
      const keepTreeOpen =
        (state.fileTreeState?.status === 'ready' || state.activeInspectorTab === 'artifacts') &&
        !state.fileTreeCollapsed;
      if (state.openFiles.length === 0 && !keepTreeOpen) {
        state.rightPodMode = reduceRightPodMode(readPodMode(state), { type: 'close' });
        state.inspectorCollapsed = true;
        state.inspectorFullscreen = false;
        deps.onInspectorStateChange?.();
      }
      render();
    }
  }

  function toggleViewMode(): void {
    const state = getState();
    state.fileViewMode = state.fileViewMode === 'rendered' ? 'raw' : 'rendered';
    render();
  }

  function toggleFileSearch(): void {
    const state = getState();
    state.fileSearchOpen = !state.fileSearchOpen;
    if (!state.fileSearchOpen) {
      state.fileSearchQuery = '';
    }
    render();
    if (state.fileSearchOpen && typeof document !== 'undefined') {
      setTimeout(() => {
        document.getElementById('inspector-search-input')?.focus();
      }, 50);
    }
  }

  function closeFileSearch(): void {
    const state = getState();
    state.fileSearchOpen = false;
    state.fileSearchQuery = '';
    render();
  }

  function setFileSearchQuery(query: string): void {
    const state = getState();
    state.fileSearchQuery = query;
    render();
    if (typeof document !== 'undefined') {
      const freshInput = document.getElementById('inspector-search-input') as HTMLInputElement | null;
      if (freshInput) {
        freshInput.focus();
        freshInput.selectionStart = freshInput.selectionEnd = freshInput.value.length;
      }
    }
  }

  function toggleLineNumbers(): void {
    const state = getState();
    state.fileShowLineNumbers = !state.fileShowLineNumbers;
    render();
  }

  function openFileExternal(): void {
    const state = getState();
    const desktopApi = getDesktopApi();
    const activeFile = findActiveOpenFile(state);
    if (activeFile) {
      if (desktopApi?.openExternal) {
        void desktopApi.openExternal(activeFile.path, activeFile.content);
        if (typeof document !== 'undefined') {
          const btnOpenExternal = document.getElementById('btn-file-open-external');
          if (btnOpenExternal) {
            btnOpenExternal.style.color = 'var(--primary)';
            setTimeout(() => {
              btnOpenExternal.style.color = '';
            }, 1000);
          }
        }
      } else if (typeof navigator !== 'undefined' && navigator.clipboard) {
        void navigator.clipboard.writeText(activeFile.path);
      }
    }
  }

  async function copyFileContent(): Promise<void> {
    const state = getState();
    const activeFile = findActiveOpenFile(state);
    if (activeFile && !activeFile.isBinary && !activeFile.isTooLarge) {
      await safeCopyText(activeFile.content);
      if (typeof document !== 'undefined') {
        const btnCopyContent = document.getElementById('btn-file-copy-content');
        if (btnCopyContent) {
          btnCopyContent.style.color = 'var(--primary)';
          setTimeout(() => {
            btnCopyContent.style.color = '';
          }, 1200);
        }
      }
    }
  }

  async function copyFilePath(): Promise<void> {
    const state = getState();
    const activeFile = findActiveOpenFile(state);
    if (activeFile) {
      await safeCopyText(activeFile.path);
      if (typeof document !== 'undefined') {
        const btnCopyPath = document.getElementById('btn-file-copy-path');
        if (btnCopyPath) {
          btnCopyPath.style.color = 'var(--primary)';
          setTimeout(() => {
            btnCopyPath.style.color = '';
          }, 1200);
        }
      }
    }
  }

  const transferHelper = createFileViewerTransferHelper({
    getState,
    getDesktopApi,
    resolveFocusedGatewayUrl,
    resolveOriginGatewayUrl,
    readEffectiveProfile,
    t,
    showToast: deps.showToast,
  });
  const downloadFile = (targetPath?: string) => transferHelper.downloadFile(targetPath);
  const downloadMedia = (item: DeliverableTransferItem) =>
    transferHelper.downloadMedia(item);
  const downloadBatch = (items: readonly DeliverableTransferItem[]) =>
    transferHelper.downloadBatch(items);
  const shareFile = (targetPath?: string) => transferHelper.shareFile(targetPath);
  const shareItems = (items: readonly DeliverableTransferItem[]) =>
    transferHelper.shareItems(items);

  const openArtifact = (filePath: string, kind: DeliverableKind | string): void => {
    const dispatch = resolveArtifactPreviewDispatch(
      getState(),
      deps.getSessionDeliverables?.() ?? [],
      filePath,
      kind,
    );
    if (dispatch.type === 'lightbox' && deps.onOpenMediaLightbox) {
      deps.onOpenMediaLightbox(dispatch.list, dispatch.index);
      return;
    }
    const origin = dispatch.type === 'file' ? dispatch.origin : undefined;
    void handleOpenFilePreview(filePath, undefined, origin ? { origin } : undefined);
  };

  const artifactsPaneController = createArtifactsPaneController({
    getState,
    render,
    getSessionDeliverables: deps.getSessionDeliverables,
    resolveMediaUrl: deps.resolveMediaUrl,
    downloadBatch,
    onOpenArtifact: openArtifact,
  });

  function closeInspector(): void {
    const state = getState();
    const wasAutomation = state.isAutomationOpen;
    const wasKanban = state.isKanbanOpen;
    state.rightPodMode = reduceRightPodMode(readPodMode(state), { type: 'close' });
    state.inspectorCollapsed = true; state.inspectorFullscreen = false;
    if (wasAutomation) { state.isAutomationOpen = false; deps.onAutomationTabClosed?.(); }
    if (wasKanban) { state.isKanbanOpen = false; deps.onKanbanTabClosed?.(); }
    deps.onInspectorStateChange?.();
    render();
  }

  function toggleInspectorFullscreen(): void {
    const state = getState();
    state.inspectorFullscreen = !state.inspectorFullscreen;
    render();
  }

  function switchInspectorTab(tab: InspectorTab): void {
    const state = getState();
    if (tab) {
      state.activeInspectorTab = tab;
      render();
    }
  }

  function bindEvents(): void {
    if (typeof document === 'undefined') return;

    // 任一入口（顶栏开关 / Ctrl+\ / 链接点击）打开检查舱时自动按需懒加载工作区文件树
    const state = getState();
    const activeCwd = resolveActiveWorkspaceCwd(state);
    const activeScopeKey = computeFileTreeScopeKey(state, activeCwd);
    const treePhase = state.fileTreeState?.status ?? 'idle';
    if (
      readPodMode(state).kind === 'files' &&
      state.activeInspectorTab !== 'automation' &&
      treePhase !== 'loading' &&
      (treePhase === 'idle' ||
        (state.fileTreeLoadedCwd ?? '') !== activeCwd ||
        (loadedTreeScopeKey !== '' && loadedTreeScopeKey !== activeScopeKey))
    ) {
      void loadFileTree();
    }

    const toggleInspectorClose = document.getElementById('toggle-inspector-close-btn');
    const toggleInspectorFullscreenBtn = document.getElementById('toggle-inspector-fullscreen-btn');
    if (toggleInspectorClose) {
      toggleInspectorClose.onclick = () => closeInspector();
    }
    if (toggleInspectorFullscreenBtn) {
      toggleInspectorFullscreenBtn.onclick = () => toggleInspectorFullscreen();
    }

    // File Tree Explorer controls
    const btnRefreshTree = document.getElementById('btn-file-tree-refresh');
    if (btnRefreshTree) {
      btnRefreshTree.onclick = () => { void loadFileTree(true); };
    }
    const btnRetryTree = document.getElementById('btn-file-tree-retry');
    if (btnRetryTree) {
      btnRetryTree.onclick = () => { void loadFileTree(true); };
    }
    const btnCollapseTree = document.getElementById('btn-file-tree-toggle');
    if (btnCollapseTree) {
      btnCollapseTree.onclick = () => toggleFileTreePane();
    }
    const btnExpandTree = document.getElementById('btn-file-tree-expand');
    if (btnExpandTree) {
      btnExpandTree.onclick = () => toggleFileTreePane();
    }
    const treeFilterInput = document.getElementById('inspector-tree-filter-input') as HTMLInputElement | null;
    if (treeFilterInput) {
      treeFilterInput.oninput = () => setFileTreeFilter(treeFilterInput.value);
    }
    bindInspectorTreeResizeHandle();

    const hasReactArtifactsHost = Boolean(document.getElementById('react-artifacts-host'));
    if (!hasReactArtifactsHost) {
      const artifactsFilterInput = document.getElementById('inspector-artifacts-filter-input') as HTMLInputElement | null;
      if (artifactsFilterInput) {
        artifactsFilterInput.oninput = () => setArtifactsFilter(artifactsFilterInput.value);
      }
    }

    document.querySelectorAll<HTMLElement>('[data-open-file-candidate]').forEach((btn) => {
      btn.onclick = (event) => {
        event.preventDefault();
        const candidate = btn.dataset.openFileCandidate || '';
        const activeOrigin = findActiveOpenFile(getState())?.origin;
        if (candidate) void handleOpenFilePreview(candidate, undefined, activeOrigin ? { origin: activeOrigin } : undefined);
      };
    });

    if (!hasReactArtifactsHost) {
      artifactsPaneController.bindEvents();
    }

    document.querySelectorAll<HTMLElement>('[data-tree-dir]').forEach((dirEl) => {
      dirEl.onclick = () => {
        const dirPath = dirEl.dataset.treeDir;
        if (dirPath) void toggleDirectory(dirPath);
      };
    });

    document.querySelectorAll<HTMLElement>('[data-tree-file]').forEach((fileEl) => {
      fileEl.onclick = () => {
        const filePath = fileEl.dataset.treeFile;
        if (filePath) void handleOpenFilePreview(filePath, undefined, loadedTreeOrigin ? { origin: loadedTreeOrigin } : undefined);
      };
    });

    // File Tab Switch & Close
    document.querySelectorAll<HTMLElement>('.inspector-file-tab').forEach((tabEl) => {
      tabEl.onclick = (e) => {
        if ((e.target as HTMLElement).closest('.btn-close-file-tab')) return;
        const targetPath = tabEl.dataset.fileTab;
        if (targetPath) switchFileTab(targetPath);
      };
    });

    document.querySelectorAll<HTMLElement>('.btn-close-file-tab').forEach((btnEl) => {
      btnEl.onclick = (e) => {
        e.stopPropagation();
        const targetPath = btnEl.dataset.closeTab;
        if (targetPath) closeFileTab(targetPath);
      };
    });

    const btnToggleMode = document.getElementById('btn-file-toggle-mode');
    if (btnToggleMode) {
      btnToggleMode.onclick = () => toggleViewMode();
    }

    const btnSearch = document.getElementById('btn-file-search');
    if (btnSearch) {
      btnSearch.onclick = () => toggleFileSearch();
    }

    const btnCloseSearch = document.getElementById('btn-close-search');
    if (btnCloseSearch) {
      btnCloseSearch.onclick = () => closeFileSearch();
    }

    const inspectorSearchInput = document.getElementById('inspector-search-input') as HTMLInputElement | null;
    if (inspectorSearchInput) {
      inspectorSearchInput.oninput = () => setFileSearchQuery(inspectorSearchInput.value);
    }

    const btnToggleLineNo = document.getElementById('btn-file-toggle-lineno');
    if (btnToggleLineNo) {
      btnToggleLineNo.onclick = () => toggleLineNumbers();
    }

    const btnOpenExternal = document.getElementById('btn-file-open-external');
    if (btnOpenExternal) {
      btnOpenExternal.onclick = () => openFileExternal();
    }

    const btnCopyContent = document.getElementById('btn-file-copy-content');
    if (btnCopyContent) {
      btnCopyContent.onclick = () => copyFileContent();
    }

    const btnCopyPath = document.getElementById('btn-file-copy-path');
    if (btnCopyPath) {
      btnCopyPath.onclick = () => copyFilePath();
    }

    const btnDownload = document.getElementById('btn-file-download');
    if (btnDownload) {
      btnDownload.onclick = () => downloadFile();
    }

    const btnPreviewDownload = document.getElementById('btn-preview-download-file');
    if (btnPreviewDownload) {
      btnPreviewDownload.onclick = () => { void downloadFile(); };
    }

    document.querySelectorAll<HTMLElement>('.inspector-rendered-markdown').forEach((mdEl) => {
      previewCoordinator.bindMarkdownContainer(mdEl);
    });

    document.querySelectorAll<HTMLVideoElement>('[data-video-player="true"]').forEach((videoEl) => {
      videoEl.onerror = () => {
        const currentState = getState();
        const activeTarget = findActiveOpenFile(currentState);
        if (
          activeTarget &&
          !activeTarget.isLoading &&
          (activeTarget.isVideo || isVideoExtension(activeTarget.path))
        ) {
          activeTarget.content = '';
          activeTarget.isVideo = true;
          render();
        }
      };
    });

    const btnBackFromFiles = document.getElementById('btn-inspector-back-status');
    if (btnBackFromFiles) {
      btnBackFromFiles.onclick = () => {
        deps.onBackFromFiles?.();
      };
    }

    // 常驻右侧融合竖栏入口：点击展开/收起悬浮工具窗
    document.querySelectorAll<HTMLElement>('.vertical-tab-item').forEach((tab) => {
      tab.onclick = () => {
        const key = tab.dataset.tab as InspectorTab;
        if (key) toggleInspectorRailTab(key);
      };
    });
  }

  return {
    handleOpenFilePreview,
    syncConversationScope,
    rekeyConversationScope,
    dropConversationScope,
    switchFileTab,
    closeFileTab,
    toggleViewMode,
    toggleFileSearch,
    closeFileSearch,
    setFileSearchQuery,
    toggleLineNumbers,
    openFileExternal,
    copyFileContent,
    copyFilePath,
    downloadFile,
    downloadMedia,
    downloadBatch,
    shareFile,
    shareItems,
    closeInspector,
    toggleInspectorFullscreen,
    switchInspectorTab,
    toggleInspectorRailTab,
    loadFileTree,
    toggleDirectory,
    setFileTreeFilter,
    setArtifactsFilter,
    artifactsController: artifactsPaneController,
    openArtifact,
    toggleFileTreePane,
    bindEvents,
  };
}
