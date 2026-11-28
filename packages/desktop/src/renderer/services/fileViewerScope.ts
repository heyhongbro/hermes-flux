/**
 * 文件查看器对话作用域隔离与桶调度器 (File Viewer Scope Store)
 *
 * 【设计意图 (Why)】
 *   将右侧检查舱的 `openFiles`、`activeFilePath`、`activeFileTabKey` 与 `artifacts` 按
 *   「会话 / Bot / 群聊」对话作用域 `${gatewayId}::session:${id}` / `${gatewayId}::group:${id}`
 *   进行物理分桶隔离与 LRU 调度：
 *   1. Session 1 打开的文件只属于 Session 1，切入 Session 2 自动切到 Session 2 自己的标签列表；
 *   2. 同网关不同会话、或跨网关会话绝不共享 `openFiles`、`artifacts`、`knownAbsolutePaths` 或预览 token；
 *   3. 抽离独立模块确保 `fileViewerService.ts` 严格满足单文件 <= 1500 行工程门禁。
 */

import { normalizeWorkspacePath, type DeliverableItem } from '@hermes-flux/core';
import { collectTouchedFiles, type OpenFileItem } from '@hermes-flux/ui';
import type { AppState } from '../state/appState.js';
import { resolveFocusedGatewayId } from '../gateway/multiGatewayCoordinator.js';
import {
  buildOpenFileTabKey,
  resolveScopedMediaProfile,
  type OpenFileOrigin,
} from './mediaScope.js';

export const MAX_CONVERSATION_FILE_SCOPES = 24;

export interface ConversationFileBucket {
  openFiles: AppState['openFiles'];
  activeFilePath: string;
  activeFileTabKey?: string;
  artifacts: AppState['artifacts'];
}

export interface SyncConversationScopeResult {
  changed: boolean;
  prevScopeKey: string | null;
  nextScopeKey: string;
  activeOpenFileToPrepare?: OpenFileItem;
}

/** 计算当前交互实体（会话 / Bot 主工位 / 群聊）的唯一对话作用域键。 */
export function resolveConversationScopeKey(
  state: Pick<AppState, 'activeGatewayId' | 'activeSessionId'> & {
    activeFocus?: AppState['activeFocus'] | null;
  },
): string {
  const gw = resolveFocusedGatewayId(state) || '';
  const focus = state.activeFocus;
  if (focus?.type === 'group') {
    return `${gw}::group:${focus.roomId || ''}`;
  }
  if (focus?.type === 'bot') {
    const sid = (state.activeSessionId || '').trim();
    return sid ? `${gw}::session:${sid}` : `${gw}::bot:${focus.botName || ''}`;
  }
  return `${gw}::session:${(state.activeSessionId || '').trim()}`;
}

function isEmptyTransientSessionKey(scopeKey: string): boolean {
  return scopeKey.endsWith('::session:');
}

function isGatewayAllowedForItem(
  itemGatewayId: string | undefined,
  targetGatewayId: string | undefined,
  gatewayCount = 1,
): boolean {
  if (!targetGatewayId || gatewayCount < 2) return true;
  return !itemGatewayId || itemGatewayId === targetGatewayId;
}

/** 按复合 tabKey 优先、同网关安全回落查找已打开文件。 */
export function findScopedOpenFileByKeyOrPath(
  state: Pick<AppState, 'openFiles' | 'activeGatewayId' | 'gatewayCount'> & {
    activeFocus?: AppState['activeFocus'] | null;
  },
  targetKeyOrPath: string,
): AppState['openFiles'][number] | undefined {
  const byTabKey = state.openFiles.find((f) => f.tabKey === targetKeyOrPath);
  if (byTabKey) return byTabKey;
  const focusedGw = resolveFocusedGatewayId(state);
  const gwCount = state.gatewayCount ?? 1;
  return state.openFiles.find(
    (f) => f.path === targetKeyOrPath && isGatewayAllowedForItem(f.origin?.gatewayId, focusedGw, gwCount),
  );
}

/** 按激活焦点键查找当前查看器正在展示的打开文件（多网关下禁止跨网关误取首项）。 */
export function findScopedActiveOpenFile(
  state: Pick<AppState, 'openFiles' | 'activeFilePath' | 'activeFileTabKey' | 'activeGatewayId' | 'gatewayCount'> & {
    activeFocus?: AppState['activeFocus'] | null;
  },
): AppState['openFiles'][number] | undefined {
  if (state.activeFileTabKey) {
    const byTabKey = state.openFiles.find((f) => f.tabKey === state.activeFileTabKey);
    if (byTabKey && (!state.activeFilePath || byTabKey.path === state.activeFilePath)) {
      return byTabKey;
    }
  }
  const focusedGw = resolveFocusedGatewayId(state);
  const gwCount = state.gatewayCount ?? 1;
  return (
    state.openFiles.find(
      (f) => f.path === state.activeFilePath && isGatewayAllowedForItem(f.origin?.gatewayId, focusedGw, gwCount),
    ) ??
    state.openFiles.find((f) => isGatewayAllowedForItem(f.origin?.gatewayId, focusedGw, gwCount))
  );
}

/** 从仅属于目标网关的会话消息与已打开文件中提取回落文件树路径。 */
export function collectScopedSessionFallbackPaths(state: AppState, gatewayId?: string): string[] {
  const targetGw = gatewayId ?? resolveFocusedGatewayId(state);
  const gwCount = state.gatewayCount ?? 1;
  const toolSources = (state.messages ?? [])
    .filter((m) => isGatewayAllowedForItem(m.gatewayId, targetGw, gwCount))
    .flatMap((m) =>
      (m.toolCalls ?? []).map((tc) => ({
        name: tc.name,
        args: typeof tc.args === 'string' ? tc.args : JSON.stringify(tc.args ?? {}),
        output: typeof tc.output === 'string' ? tc.output : undefined,
      })),
    );
  const touched = collectTouchedFiles(toolSources);
  const opened = (state.openFiles ?? [])
    .filter((f) => isGatewayAllowedForItem(f.origin?.gatewayId, targetGw, gwCount))
    .map((f) => f.path);
  return Array.from(new Set([...opened, ...touched]));
}

/** 收集当前激活网关作用域下的全部已知绝对路径，用于预览入口唯一消解（严格防跨网关/跨会话污染）。 */
export function collectScopedKnownAbsolutePaths(
  state: AppState,
  deliverables: readonly DeliverableItem[] | undefined,
  gatewayId?: string,
): string[] {
  const targetGw = gatewayId ?? resolveFocusedGatewayId(state);
  const gwCount = state.gatewayCount ?? 1;
  const candidates: string[] = [];
  for (const f of state.openFiles ?? []) {
    if (f?.path && isGatewayAllowedForItem(f.origin?.gatewayId, targetGw, gwCount)) {
      candidates.push(f.path);
    }
  }
  for (const a of state.artifacts ?? []) {
    if (a?.name && isGatewayAllowedForItem(a.gatewayId, targetGw, gwCount)) {
      candidates.push(a.name);
    }
  }
  try {
    for (const d of deliverables ?? []) {
      if (d?.path && isGatewayAllowedForItem(d.gatewayId, targetGw, gwCount)) {
        candidates.push(d.path);
      }
    }
    candidates.push(...collectScopedSessionFallbackPaths(state, targetGw));
  // gate-degrade: 若测试或异常状态的 state.messages getter 抛错，降级仅用已打开文件与成果物路径消解
  } catch {
    // degraded gracefully
  }
  return Array.from(
    new Set(
      candidates
        .map((p) => normalizeWorkspacePath(p))
        .filter((p) => p.startsWith('/') || /^[A-Za-z]:\//.test(p)),
    ),
  );
}

/** 合并显式传入的 `origin` 与当前激活上下文快照；多网关下禁止无归属网关放行。 */
export function capturePreviewEntryOrigin(
  state: AppState,
  resolveGatewayUrlById: (s: AppState, gatewayId?: string) => string,
  explicitOrigin?: Partial<OpenFileOrigin>,
): { origin: OpenFileOrigin; missingGatewayInMultiMode: boolean } {
  const fallbackGw = resolveFocusedGatewayId(state) || '';
  const gatewayId = (explicitOrigin?.gatewayId !== undefined ? explicitOrigin.gatewayId : fallbackGw).trim();
  const profile =
    explicitOrigin?.profile !== undefined
      ? explicitOrigin.profile.trim()
      : resolveScopedMediaProfile(state, gatewayId || undefined) || '';
  const sessionId =
    explicitOrigin?.sessionId !== undefined
      ? explicitOrigin.sessionId.trim() || undefined
      : (state.activeSessionId || '').trim() || undefined;
  const resolvedUrl = resolveGatewayUrlById(state, gatewayId || undefined).trim();
  const gatewayUrl = (explicitOrigin?.gatewayUrl?.trim() || resolvedUrl || '').trim();
  const missingGatewayInMultiMode = (state.gatewayCount ?? 1) >= 2 && !gatewayId;
  return {
    origin: {
      gatewayId,
      gatewayUrl,
      profile,
      ...(sessionId ? { sessionId } : {}),
    },
    missingGatewayInMultiMode,
  };
}

/** 判断恢复的激活文件是否需要补做异步预览渲染准备（Tier 1/2 或 Markdown root）。 */
export function needsPreviewPreparation(file: OpenFileItem | undefined): boolean {
  if (!file || file.isLoading || file.isBinary || file.isTooLarge || file.isVideo || file.source === 'fallback') {
    return false;
  }
  const clean = (file.path || '').split(/[?#]/)[0];
  const dot = clean.lastIndexOf('.');
  const ext = dot >= 0 ? clean.slice(dot + 1).toLowerCase() : '';
  if (ext === 'html' || ext === 'htm') {
    return !file.preview?.frameUrl && !file.preview?.inlinedHtml && !file.preview?.unresolvedBaseWarning;
  }
  if (ext === 'svg') {
    return !file.preview?.inlinedImageUrl && !file.preview?.unresolvedBaseWarning;
  }
  if (ext === 'md' || ext === 'markdown') {
    return !file.preview?.workspaceRoot && !file.preview?.unresolvedBaseWarning;
  }
  return false;
}

function mergeBucketIntoTarget(existing: ConversationFileBucket, incoming: ConversationFileBucket): ConversationFileBucket {
  const seenKeys = new Set(existing.openFiles.map((f) => f.tabKey || f.path));
  const mergedFiles = [...existing.openFiles];
  for (const f of incoming.openFiles) {
    const key = f.tabKey || f.path;
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      mergedFiles.push(f);
    }
  }
  const seenArt = new Set(existing.artifacts.map((a) => `${a.gatewayId ?? ''}::${a.name}`));
  const mergedArtifacts = [...existing.artifacts];
  for (const a of incoming.artifacts) {
    const k = `${a.gatewayId ?? ''}::${a.name}`;
    if (!seenArt.has(k)) {
      seenArt.add(k);
      mergedArtifacts.push(a);
    }
  }
  return {
    openFiles: mergedFiles,
    activeFilePath: incoming.activeFilePath || existing.activeFilePath,
    activeFileTabKey: incoming.activeFileTabKey ?? existing.activeFileTabKey,
    artifacts: mergedArtifacts,
  };
}

export interface FileViewerScopeStore {
  getCurrentScopeKey(): string | null;
  resolveCanonicalScopeKey(scopeKey: string): string;
  ensureInitialized(scopeKey: string): void;
  syncConversationScope(state: AppState, nextScopeKey?: string): SyncConversationScopeResult;
  rekeyScope(state: AppState, fromKey: string, toKey: string): void;
  dropScope(state: AppState, rawScopeKey: string): void;
  bumpOpenGeneration(scopeKey: string, tabKey: string): number;
  getOpenGeneration(scopeKey: string, tabKey: string): number;
  findOpenFileInScope(state: AppState, scopeKey: string, keyOrPath: string): OpenFileItem | undefined;
  upsertResolvedInStashedScope(
    state: AppState,
    scopeKey: string,
    resolvedItem: AppState['openFiles'][number],
    artifact?: AppState['artifacts'][number],
  ): void;
  removeStrayFromActiveState(state: AppState, tabKey: string, targetPath: string): void;
  getBucketCount(): number;
}

/** 创建按对话作用域分桶隔离的 `openFiles`/`artifacts` 状态存储与 LRU 驱逐控制器。 */
export function createFileViewerScopeStore(deps: {
  revokeToken?: (token: string) => void;
  onRekeyPreviewScope?: (fromKey: string, toKey: string) => void;
}): FileViewerScopeStore {
  const buckets = new Map<string, ConversationFileBucket>();
  const rekeyAliases = new Map<string, string>();
  const openGenerations = new Map<string, number>();
  let currentScopeKey: string | null = null;

  const resolveCanonicalScopeKey = (rawKey: string): string => {
    let cur = rawKey;
    const seen = new Set<string>();
    while (rekeyAliases.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      cur = rekeyAliases.get(cur)!;
    }
    return cur;
  };

  const genMapKey = (scopeKey: string, tabKey: string): string =>
    `${resolveCanonicalScopeKey(scopeKey)}::${tabKey}`;

  const revokeBucketTokens = (bucket: ConversationFileBucket | undefined): void => {
    if (!bucket || !deps.revokeToken) return;
    for (const f of bucket.openFiles) {
      if (f.preview?.previewToken) {
        deps.revokeToken(f.preview.previewToken);
      }
    }
  };

  const evictLruIfNeeded = (protectedKey?: string): void => {
    while (buckets.size > MAX_CONVERSATION_FILE_SCOPES) {
      const oldestKey = buckets.keys().next().value as string | undefined;
      if (!oldestKey) break;
      if (oldestKey === protectedKey || oldestKey === currentScopeKey) {
        const val = buckets.get(oldestKey)!;
        buckets.delete(oldestKey);
        buckets.set(oldestKey, val);
        if (buckets.size === 1) break;
        continue;
      }
      const evicted = buckets.get(oldestKey);
      buckets.delete(oldestKey);
      revokeBucketTokens(evicted);
      const genPrefix = `${oldestKey}::`;
      for (const k of Array.from(openGenerations.keys())) {
        if (k.startsWith(genPrefix)) openGenerations.delete(k);
      }
    }
  };

  const ensureInitialized = (scopeKey: string): void => {
    if (currentScopeKey === null) {
      currentScopeKey = resolveCanonicalScopeKey(scopeKey);
    }
  };

  const syncConversationScope = (state: AppState, nextRawKey?: string): SyncConversationScopeResult => {
    const target = resolveCanonicalScopeKey(nextRawKey ?? resolveConversationScopeKey(state));
    if (currentScopeKey === null) {
      currentScopeKey = target;
      return { changed: false, prevScopeKey: null, nextScopeKey: target };
    }
    if (currentScopeKey === target) {
      return { changed: false, prevScopeKey: currentScopeKey, nextScopeKey: target };
    }

    const prevKey = currentScopeKey;
    if (!isEmptyTransientSessionKey(prevKey) && (state.openFiles.length > 0 || state.artifacts.length > 0)) {
      buckets.delete(prevKey);
      buckets.set(prevKey, {
        openFiles: [...state.openFiles],
        activeFilePath: state.activeFilePath || '',
        activeFileTabKey: state.activeFileTabKey,
        artifacts: [...state.artifacts],
      });
    } else {
      buckets.delete(prevKey);
    }

    const restored = buckets.get(target);
    if (restored) {
      buckets.delete(target);
      buckets.set(target, restored);
      state.openFiles = [...restored.openFiles];
      state.activeFilePath = restored.activeFilePath;
      state.activeFileTabKey = restored.activeFileTabKey;
      state.artifacts = [...restored.artifacts];
    } else {
      state.openFiles = [];
      state.activeFilePath = '';
      state.activeFileTabKey = undefined;
      state.artifacts = [];
    }

    currentScopeKey = target;
    evictLruIfNeeded(target);

    const active = findScopedActiveOpenFile(state);
    return {
      changed: true,
      prevScopeKey: prevKey,
      nextScopeKey: target,
      ...(needsPreviewPreparation(active) ? { activeOpenFileToPrepare: active } : {}),
    };
  };

  const rekeyScope = (state: AppState, rawFrom: string, rawTo: string): void => {
    const fromKey = resolveCanonicalScopeKey(rawFrom);
    const toKey = resolveCanonicalScopeKey(rawTo);
    if (!fromKey || !toKey || fromKey === toKey) return;

    rekeyAliases.set(fromKey, toKey);
    for (const [alias, target] of rekeyAliases.entries()) {
      if (target === fromKey) rekeyAliases.set(alias, toKey);
    }

    const fromPrefix = `${fromKey}::`;
    for (const [k, v] of Array.from(openGenerations.entries())) {
      if (k.startsWith(fromPrefix)) {
        const suffix = k.slice(fromPrefix.length);
        const destKey = `${toKey}::${suffix}`;
        openGenerations.set(destKey, Math.max(v, openGenerations.get(destKey) ?? 0));
        openGenerations.delete(k);
      }
    }
    deps.onRekeyPreviewScope?.(fromKey, toKey);

    if (currentScopeKey === fromKey) {
      currentScopeKey = toKey;
      const existingTo = buckets.get(toKey);
      if (existingTo) {
        const curBucket: ConversationFileBucket = {
          openFiles: [...state.openFiles],
          activeFilePath: state.activeFilePath || '',
          activeFileTabKey: state.activeFileTabKey,
          artifacts: [...state.artifacts],
        };
        const merged = mergeBucketIntoTarget(existingTo, curBucket);
        state.openFiles = merged.openFiles;
        state.activeFilePath = merged.activeFilePath;
        state.activeFileTabKey = merged.activeFileTabKey;
        state.artifacts = merged.artifacts;
        buckets.delete(toKey);
      }
      return;
    }

    const fromBucket = buckets.get(fromKey);
    if (fromBucket) {
      const existingTo = buckets.get(toKey);
      buckets.delete(fromKey);
      buckets.delete(toKey);
      buckets.set(toKey, existingTo ? mergeBucketIntoTarget(existingTo, fromBucket) : fromBucket);
    }
  };

  const dropScope = (state: AppState, rawScopeKey: string): void => {
    const scopeKey = resolveCanonicalScopeKey(rawScopeKey);
    if (!scopeKey) return;
    const prefix = `${scopeKey}::`;
    for (const k of Array.from(openGenerations.keys())) {
      if (k.startsWith(prefix)) openGenerations.delete(k);
    }
    if (currentScopeKey === scopeKey) {
      for (const f of state.openFiles) {
        if (f.preview?.previewToken) deps.revokeToken?.(f.preview.previewToken);
      }
      state.openFiles = [];
      state.activeFilePath = '';
      state.activeFileTabKey = undefined;
      state.artifacts = [];
    } else {
      const stashed = buckets.get(scopeKey);
      revokeBucketTokens(stashed);
      buckets.delete(scopeKey);
    }
  };

  const findOpenFileInScope = (state: AppState, rawScopeKey: string, keyOrPath: string): OpenFileItem | undefined => {
    const scopeKey = resolveCanonicalScopeKey(rawScopeKey);
    if (currentScopeKey === null || currentScopeKey === scopeKey) {
      return (
        state.openFiles.find((f) => f.tabKey === keyOrPath) ??
        state.openFiles.find((f) => f.path === keyOrPath)
      );
    }
    const bucket = buckets.get(scopeKey);
    if (!bucket) return undefined;
    return (
      bucket.openFiles.find((f) => f.tabKey === keyOrPath) ??
      bucket.openFiles.find((f) => f.path === keyOrPath)
    );
  };

  const removeStrayFromActiveState = (state: AppState, tabKey: string, targetPath: string): void => {
    const idx = state.openFiles.findIndex((f) => f.tabKey === tabKey && f.isLoading);
    if (idx !== -1) {
      state.openFiles.splice(idx, 1);
      if (state.activeFileTabKey === tabKey || state.activeFilePath === targetPath) {
        state.activeFilePath = state.openFiles[0]?.path || '';
        state.activeFileTabKey = state.openFiles[0]?.tabKey;
      }
    }
  };

  const upsertResolvedInStashedScope = (
    state: AppState,
    rawScopeKey: string,
    resolvedItem: AppState['openFiles'][number],
    artifact?: AppState['artifacts'][number],
  ): void => {
    const scopeKey = resolveCanonicalScopeKey(rawScopeKey);
    if (isEmptyTransientSessionKey(scopeKey)) return;
    if (currentScopeKey === scopeKey && resolveCanonicalScopeKey(resolveConversationScopeKey(state)) === scopeKey) {
      return;
    }
    const bucket = buckets.get(scopeKey) ?? {
      openFiles: [],
      activeFilePath: '',
      activeFileTabKey: undefined,
      artifacts: [],
    };
    const tabKey = resolvedItem.tabKey || buildOpenFileTabKey(resolvedItem.origin?.gatewayId, resolvedItem.path);
    const existingIdx = bucket.openFiles.findIndex(
      (f) => f.tabKey === tabKey || (f.path === resolvedItem.path && f.origin?.gatewayId === resolvedItem.origin?.gatewayId),
    );
    if (existingIdx !== -1) {
      const prev = bucket.openFiles[existingIdx];
      if (prev.preview?.previewToken && prev.preview.previewToken !== resolvedItem.preview?.previewToken) {
        deps.revokeToken?.(prev.preview.previewToken);
      }
      bucket.openFiles[existingIdx] = resolvedItem;
    } else {
      bucket.openFiles.push(resolvedItem);
    }
    bucket.activeFilePath = resolvedItem.path;
    bucket.activeFileTabKey = tabKey;

    if (artifact) {
      const artGw = artifact.gatewayId ?? '';
      bucket.artifacts = [
        artifact,
        ...bucket.artifacts.filter((a) => !((a.gatewayId ?? '') === artGw && a.name === artifact.name)),
      ];
    }
    buckets.delete(scopeKey);
    buckets.set(scopeKey, bucket);
    evictLruIfNeeded(scopeKey);
  };

  return {
    getCurrentScopeKey: () => currentScopeKey,
    resolveCanonicalScopeKey,
    ensureInitialized,
    syncConversationScope,
    rekeyScope,
    dropScope,
    bumpOpenGeneration: (scopeKey, tabKey) => {
      const k = genMapKey(scopeKey, tabKey);
      const next = (openGenerations.get(k) ?? 0) + 1;
      openGenerations.set(k, next);
      return next;
    },
    getOpenGeneration: (scopeKey, tabKey) => openGenerations.get(genMapKey(scopeKey, tabKey)) ?? 0,
    findOpenFileInScope,
    upsertResolvedInStashedScope,
    removeStrayFromActiveState,
    getBucketCount: () => buckets.size,
  };
}
