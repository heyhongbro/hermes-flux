/**
 * 文件预览派生资源协调器 (packages/desktop/src/renderer/services/previewAssetCoordinator.ts)
 *
 * 【设计意图 (Why)】
 *   统一编排 InspectionPod / MobileInspector 中 HTML、SVG、Markdown 三类可渲染文档的
 *   相对路径子资源解析与生命周期清理：
 *   1. HTML (`.html`/`.htm`)：Tier 1 向宿主注册 `hermes-preview://` 或 `/__preview/`
 *      特权预览会话，iframe 保持 `sandbox="allow-scripts"` 原生解析 `./`/`../`/`/`；
 *      若宿主不支持特权协议或注册失败，自动降级为 Tier 2 `buildInlinedHtmlPreview`
 *      生成只读派生 `srcdoc`；
 *   2. SVG (`.svg`)：通过 `buildInlinedSvgPreview` 将内部 `<image href>` 内联为派生 Data URL；
 *   3. Markdown (`.md`/`.markdown`)：委托共享内核 `handleMarkdownPreviewClick` 与
 *      `hydrateMarkdownPreviewAssets` 完成点击导航、灯箱与 DOM 异步水合。
 *   4. 优先消费 `openFile.origin` 固化的来源网关/profile/session，仅在旧快照缺失时回退当前聚焦。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 严格保持非破坏性：绝不修改 `openFile.content`、磁盘文件或远端文件，只更新 `openFile.preview`
 *      派生投影，确保 Raw 查看、复制、搜索与下载始终拿到原始源码；
 *   2. 快速切换/关闭页签竞态：每次异步解析绑定递增 revision 与原文快照，过期结果必须主动吊销
 *      刚生成的 `previewToken` 且不得回写旧状态；
 *   3. Markdown DOM 水合直接就地设置 `src`/`srcset` 属性，不触发 `render()`，防止滚动重置或闪屏。
 */

import {
  buildInlinedHtmlPreview,
  buildInlinedSvgPreview,
  isPathWithinScope,
  isPreviewAssetPathAllowed,
  isRootScopePreviewEntry,
  resolveDocumentDir,
  resolveDocumentPreviewWorkspaceRoot,
  resolveEffectivePreviewScopeRoot,
  resolveGatewayProfileDefaultCwd,
  resolvePreviewAsset,
  type HermesGatewayClient,
} from '@hermes-flux/core';
export { resolveEffectivePreviewScopeRoot as resolveEffectiveScopeRoot };
import {
  handleMarkdownPreviewClick,
  hydrateMarkdownPreviewAssets,
  SAFE_HYDRATE_MEDIA_URL_RE,
  type MediaLightboxItem,
  type OpenFileItem,
} from '@hermes-flux/ui';
import type { HermesDesktopBridge } from '../../preload/index.js';
import {
  resolveActiveWorkspaceCwd,
  resolveScopedEntityRuntimeKey,
  type AppState,
} from '../state/appState.js';
import { resolveFocusedGatewayId } from '../gateway/multiGatewayCoordinator.js';
import { resolveScopedMediaProfile, type MediaScopeContext, type OpenFileOrigin } from './mediaScope.js';

export interface PreviewAssetCoordinatorDeps {
  getState: () => AppState;
  render: () => void;
  getDesktopApi: () => HermesDesktopBridge | undefined;
  getGatewayClient: () => HermesGatewayClient | null;
  getClientForGateway?: (gatewayId?: string) => HermesGatewayClient | null;
  getGatewayUrl?: (gatewayId?: string) => string;
  getGatewayUrlForGateway?: (gatewayId?: string) => string;
  resolveMediaUrl?: (pathOrUrl: string, scope?: MediaScopeContext) => Promise<string | null>;
  onOpenFilePreview?: (targetPath: string, origin?: OpenFileOrigin) => Promise<void>;
  onOpenMediaLightbox?: (items: readonly MediaLightboxItem[], initialIndex: number) => void;
  findOpenFileInScope?: (scopeKey: string, keyOrPath: string) => OpenFileItem | undefined;
  getActiveScopeKey?: () => string | null;
  resolveCanonicalScopeKey?: (scopeKey: string) => string;
  getProjectRootsForGateway?: (gatewayId?: string) => readonly string[];
  maxBundledAssets?: number;
  maxBundledAssetBytes?: number;
  maxBundledTotalBytes?: number;
}

export interface PreviewAssetCoordinator {
  prepareOpenFilePreview(filePathOrTabKey: string, scopeKey?: string): Promise<void>;
  revokeOpenFilePreview(filePathOrTabKey: string, scopeKey?: string): void;
  revokeToken(token: string): void;
  rekeyScope(fromKey: string, toKey: string): void;
  revokeAll(): void;
  bindMarkdownContainer(mdEl: HTMLElement): void;
}

export function createPreviewAssetCoordinator(
  deps: PreviewAssetCoordinatorDeps,
): PreviewAssetCoordinator {
  const previewTokens = new Map<string, string>();
  const prepareRevisions = new Map<string, number>();
  const profileDefaultCwdCache = new Map<string, Promise<string>>();

  const findOpenFile = (state: AppState, targetKeyOrPath: string) =>
    state.openFiles.find((f) => f.tabKey === targetKeyOrPath) ??
    state.openFiles.find((f) => f.path === targetKeyOrPath);

  const resolveGatewayUrlById = (gatewayId?: string): string => {
    const fromScoped = deps.getGatewayUrlForGateway?.(gatewayId);
    if (fromScoped) return fromScoped;
    const fromLegacy = deps.getGatewayUrl?.(gatewayId);
    return fromLegacy || '';
  };

  const resolveFocusedGatewayUrl = (state: AppState): string | undefined => {
    const focusedGw = resolveFocusedGatewayId(state);
    const resolved = resolveGatewayUrlById(focusedGw);
    const url = (resolved || state.gatewayUrl || '').trim();
    return url || undefined;
  };

  const resolveOriginContext = (
    state: AppState,
    origin: { gatewayId: string; gatewayUrl: string; profile: string; sessionId?: string } | undefined,
  ): {
    gatewayUrl?: string;
    profile?: string;
    sessionId?: string;
    scope?: MediaScopeContext;
  } => {
    if (!origin) {
      const focusedGw = resolveFocusedGatewayId(state);
      return {
        gatewayUrl: resolveFocusedGatewayUrl(state),
        profile: resolveScopedMediaProfile(state, focusedGw),
        sessionId: state.activeSessionId || undefined,
      };
    }
    const dynamicUrl = origin.gatewayId ? resolveGatewayUrlById(origin.gatewayId) : '';
    const gatewayUrl = (dynamicUrl || origin.gatewayUrl || '').trim() || undefined;
    const profile = resolveScopedMediaProfile(state, origin);
    const sessionId = origin.sessionId || undefined;
    return {
      gatewayUrl,
      profile,
      sessionId,
      scope: {
        gatewayId: origin.gatewayId,
        gatewayUrl: gatewayUrl || origin.gatewayUrl,
        profile: origin.profile,
        ...(origin.sessionId !== undefined ? { sessionId: origin.sessionId } : {}),
      },
    };
  };

  const resolveSessionWorkspaceRoot = (state: AppState, origin?: OpenFileOrigin): string => {
    const focusedGw = resolveFocusedGatewayId(state);
    if (origin?.gatewayId && (state.gatewayCount ?? 1) >= 2 && origin.gatewayId !== focusedGw) {
      if (origin.sessionId) {
        const scopedSid = resolveScopedEntityRuntimeKey(origin.sessionId, origin.gatewayId, state.gatewayCount);
        const recorded = state.sessionCwds?.[scopedSid];
        if (recorded) return recorded;
        const sess =
          state.sessions?.find((s) => s.id === origin.sessionId && (!s.gatewayId || s.gatewayId === origin.gatewayId)) ??
          state.archivedSessions?.find((s) => s.id === origin.sessionId && (!s.gatewayId || s.gatewayId === origin.gatewayId));
        if (sess?.cwd) return sess.cwd;
      }
      return '';
    }
    const cwd = resolveActiveWorkspaceCwd(state);
    if (cwd) return cwd;
    return state.fileTreeState?.status === 'ready' ? state.fileTreeState.rootPath || '' : '';
  };

  const collectProjectRootsForGateway = (state: AppState, gatewayId?: string): readonly string[] => {
    if (deps.getProjectRootsForGateway) {
      return deps.getProjectRootsForGateway(gatewayId);
    }
    const projects = Array.isArray(state.projects) ? state.projects : [];
    const allowCross = !gatewayId || (state.gatewayCount ?? 1) < 2;
    return projects
      .filter((p) => !p.archived && p.path && (allowCross || !p.gatewayId || p.gatewayId === gatewayId))
      .map((p) => p.path as string);
  };

  const hasContainingRoot = (docPath: string, roots: readonly (string | undefined)[]): boolean => {
    const clean = (docPath || '').split(/[?#]/)[0].trim();
    if (!clean || isRootScopePreviewEntry(clean)) return false;
    const docDir = resolveDocumentDir(clean);
    if (!docDir) return false;
    return roots.some((raw) => Boolean(raw && isPathWithinScope(raw, docDir)));
  };

  const fetchProfileDefaultCwdCached = async (
    desktopApi: HermesDesktopBridge | undefined,
    gatewayUrl: string | undefined,
    profile: string | undefined,
  ): Promise<string> => {
    const httpProxy = desktopApi?.httpProxy;
    const baseUrl = (gatewayUrl || '').trim().replace(/\/+$/, '');
    const prof = (profile || '').trim();
    if (!httpProxy || !baseUrl || !prof) return '';
    const cacheKey = `${baseUrl}::${prof.toLowerCase()}`;
    const cached = profileDefaultCwdCache.get(cacheKey);
    if (cached) return cached;
    const pending = resolveGatewayProfileDefaultCwd(httpProxy, baseUrl, prof)
      .then((cwd) => {
        if (!cwd) profileDefaultCwdCache.delete(cacheKey);
        return cwd;
      })
      .catch((err) => {
        profileDefaultCwdCache.delete(cacheKey);
        console.warn('[previewAssetCoordinator] resolveGatewayProfileDefaultCwd failed:', err);
        return '';
      });
    profileDefaultCwdCache.set(cacheKey, pending);
    return pending;
  };

  const readMessagesSafely = (state: AppState, gatewayId?: string): AppState['messages'] | undefined => {
    try {
      const msgs = state.messages;
      if (!msgs || !gatewayId || (state.gatewayCount ?? 1) < 2) return msgs;
      return msgs.filter((m) => !m.gatewayId || m.gatewayId === gatewayId);
    // gate-degrade: 若异常状态的 state.messages getter 抛错，降级为 undefined
    } catch {
      return undefined;
    }
  };

  function revokeTokenSilently(token: string): void {
    if (!token) return;
    const api = deps.getDesktopApi();
    if (typeof api?.revokePreviewSession === 'function') {
      void api.revokePreviewSession(token).catch((err) => {
        console.warn('[previewAssetCoordinator] revokePreviewSession failed:', err);
      });
    }
  }

  function revokeToken(token: string): void {
    if (!token) return;
    for (const [k, v] of previewTokens.entries()) {
      if (v === token) previewTokens.delete(k);
    }
    revokeTokenSilently(token);
  }

  function revokeKey(coordKey: string): string | undefined {
    if (!coordKey) return undefined;
    prepareRevisions.set(coordKey, (prepareRevisions.get(coordKey) ?? 0) + 1);
    const activeToken = previewTokens.get(coordKey);
    if (activeToken) {
      previewTokens.delete(coordKey);
      revokeTokenSilently(activeToken);
      return activeToken;
    }
    return undefined;
  }

  function toScopedCoordKey(rawKey: string, scopeKey?: string): string {
    return scopeKey ? `${scopeKey}::${rawKey}` : rawKey;
  }

  function rekeyScope(fromKey: string, toKey: string): void {
    if (!fromKey || !toKey || fromKey === toKey) return;
    const prefix = `${fromKey}::`;
    for (const [k, tok] of Array.from(previewTokens.entries())) {
      if (k.startsWith(prefix)) {
        previewTokens.delete(k);
        previewTokens.set(`${toKey}::${k.slice(prefix.length)}`, tok);
      }
    }
    for (const [k, rev] of Array.from(prepareRevisions.entries())) {
      if (k.startsWith(prefix)) {
        prepareRevisions.delete(k);
        const nextKey = `${toKey}::${k.slice(prefix.length)}`;
        prepareRevisions.set(nextKey, Math.max(rev, prepareRevisions.get(nextKey) ?? 0));
      }
    }
  }

  function revokeOpenFilePreview(filePathOrTabKey: string, scopeKey?: string): void {
    if (!filePathOrTabKey) return;
    const revokedTokens = new Set<string>();
    const first = revokeKey(toScopedCoordKey(filePathOrTabKey, scopeKey));
    if (first) revokedTokens.add(first);
    const matched =
      scopeKey && deps.findOpenFileInScope
        ? deps.findOpenFileInScope(scopeKey, filePathOrTabKey)
        : findOpenFile(deps.getState(), filePathOrTabKey);
    if (matched) {
      if (matched.tabKey && matched.tabKey !== filePathOrTabKey) {
        const second = revokeKey(toScopedCoordKey(matched.tabKey, scopeKey));
        if (second) revokedTokens.add(second);
      }
      if (matched.path && matched.path !== filePathOrTabKey) {
        const third = revokeKey(toScopedCoordKey(matched.path, scopeKey));
        if (third) revokedTokens.add(third);
      }
      if (matched.preview?.previewToken && !revokedTokens.has(matched.preview.previewToken)) {
        revokeToken(matched.preview.previewToken);
      }
    }
  }

  function revokeAll(): void {
    for (const coordKey of Array.from(previewTokens.keys())) {
      revokeKey(coordKey);
    }
  }

  async function prepareOpenFilePreview(filePathOrTabKey: string, scopeKey?: string): Promise<void> {
    if (!filePathOrTabKey) return;
    const state = deps.getState();
    const openFile =
      scopeKey && deps.findOpenFileInScope
        ? deps.findOpenFileInScope(scopeKey, filePathOrTabKey)
        : findOpenFile(state, filePathOrTabKey);
    if (
      !openFile ||
      openFile.isLoading ||
      openFile.isBinary ||
      openFile.isTooLarge ||
      openFile.isVideo ||
      openFile.source === 'fallback'
    ) {
      return;
    }

    const docPath = openFile.path;
    const baseKey = openFile.tabKey || docPath;
    const resolveCurrentScopeKey = (): string | undefined =>
      scopeKey ? (deps.resolveCanonicalScopeKey?.(scopeKey) ?? scopeKey) : undefined;
    const resolveCurrentCoordKey = (): string => toScopedCoordKey(baseKey, resolveCurrentScopeKey());
    const coordKey = resolveCurrentCoordKey();
    const isScopeStillActive = (): boolean => {
      const curScope = resolveCurrentScopeKey();
      if (!curScope || !deps.getActiveScopeKey) return true;
      const active = deps.getActiveScopeKey();
      return active === null || active === curScope;
    };
    const cleanPath = docPath.split(/[?#]/)[0];
    const dotIdx = cleanPath.lastIndexOf('.');
    const ext = dotIdx >= 0 ? cleanPath.slice(dotIdx + 1).toLowerCase() : '';
    const isHtml = ext === 'html' || ext === 'htm';
    const isSvg = ext === 'svg';
    const isMarkdown = ext === 'md' || ext === 'markdown';
    if (!isHtml && !isSvg && !isMarkdown) return;

    const rev = (prepareRevisions.get(coordKey) ?? 0) + 1;
    prepareRevisions.set(coordKey, rev);

    const sessionWorkspaceRoot = resolveSessionWorkspaceRoot(state, openFile.origin);
    const originGatewayId = openFile.origin?.gatewayId || resolveFocusedGatewayId(state);
    const projectRoots = collectProjectRootsForGateway(state, originGatewayId);
    const entryContent = openFile.content;
    const entrySource = openFile.source;
    const originCtx = resolveOriginContext(state, openFile.origin);
    const gatewayUrl = originCtx.gatewayUrl;
    const profile = originCtx.profile;
    const sessionId = originCtx.sessionId;
    const desktopApi = deps.getDesktopApi();

    let profileDefaultCwd = '';
    let fetchedDefaultCwdAsync = false;
    if (
      !isRootScopePreviewEntry(docPath, sessionWorkspaceRoot) &&
      !hasContainingRoot(docPath, [sessionWorkspaceRoot, ...projectRoots]) &&
      desktopApi?.httpProxy &&
      gatewayUrl &&
      profile
    ) {
      fetchedDefaultCwdAsync = true;
      profileDefaultCwd = await fetchProfileDefaultCwdCached(desktopApi, gatewayUrl, profile);
    }

    const latestCoordKey = resolveCurrentCoordKey();
    const latestScopeKey = resolveCurrentScopeKey();
    const workspaceRoot = resolveDocumentPreviewWorkspaceRoot({
      docPath,
      sessionWorkspaceRoot,
      projectRoots,
      profileDefaultCwd: profileDefaultCwd || undefined,
    });

    const findCurrentTarget = () => {
      if (prepareRevisions.get(latestCoordKey) !== rev) return undefined;
      const curState = deps.getState();
      const target =
        latestScopeKey && deps.findOpenFileInScope
          ? deps.findOpenFileInScope(latestScopeKey, baseKey)
          : findOpenFile(curState, baseKey);
      if (!target || target.content !== entryContent) return undefined;
      return target;
    };

    if (isMarkdown) {
      const target = findCurrentTarget();
      if (!target) return;
      const prevWs = target.preview?.workspaceRoot;
      target.preview = {
        ...target.preview,
        workspaceRoot: workspaceRoot || prevWs,
        revision: rev,
      };
      if (fetchedDefaultCwdAsync && workspaceRoot && workspaceRoot !== prevWs && isScopeStillActive()) {
        deps.render();
      }
      return;
    }

    if (!entryContent.trim()) return;

    if (isHtml) {
      if (typeof desktopApi?.registerPreviewSession === 'function') {
        try {
          const effectiveWorkspaceRoot =
            isRootScopePreviewEntry(docPath, workspaceRoot || sessionWorkspaceRoot)
              ? sessionWorkspaceRoot
              : workspaceRoot || sessionWorkspaceRoot;
          const reg = await desktopApi.registerPreviewSession({
            entryPath: docPath,
            entryContent,
            workspaceRoot: effectiveWorkspaceRoot || undefined,
            gatewayUrl,
            profile,
            sessionId,
            source: entrySource,
          });
          const postCoordKey = resolveCurrentCoordKey();
          if (reg && 'entryUrl' in reg && reg.entryUrl) {
            const currentTarget = findCurrentTarget();
            if (!currentTarget) {
              revokeTokenSilently(reg.token);
              return;
            }
            const prevToken = previewTokens.get(postCoordKey);
            if (prevToken && prevToken !== reg.token) {
              revokeTokenSilently(prevToken);
            }
            previewTokens.set(postCoordKey, reg.token);
            currentTarget.preview = {
              ...currentTarget.preview,
              frameUrl: reg.entryUrl,
              previewToken: reg.token,
              inlinedHtml: undefined,
              unresolvedBaseWarning: undefined,
              workspaceRoot: workspaceRoot || undefined,
              revision: rev,
            };
            if (isScopeStillActive()) deps.render();
            return;
          }
          const isRootScopeRejected =
            (reg !== null &&
              typeof reg === 'object' &&
              'ok' in reg &&
              reg.ok === false &&
              reg.reason === 'root-scope') ||
            (reg === null && isRootScopePreviewEntry(docPath, effectiveWorkspaceRoot));
          if (isRootScopeRejected) {
            const currentTarget = findCurrentTarget();
            if (currentTarget) {
              currentTarget.preview = {
                ...currentTarget.preview,
                frameUrl: undefined,
                previewToken: undefined,
                inlinedHtml: undefined,
                unresolvedBaseWarning: 'root-scope',
                revision: rev,
              };
            }
            console.warn('[preview] unresolved document base', {
              raw: docPath,
              cwd: resolveActiveWorkspaceCwd(state),
              workspaceRoot: effectiveWorkspaceRoot,
            });
            if (isScopeStillActive()) deps.render();
            return;
          }
        } catch (err) {
          console.warn('[previewAssetCoordinator] registerPreviewSession failed, falling back to Tier 2:', err);
        }
      }

      if (prepareRevisions.get(resolveCurrentCoordKey()) !== rev) return;

      const bundled = await buildInlinedHtmlPreview(entryContent, {
        documentPath: docPath,
        workspaceRoot: workspaceRoot || undefined,
        enforceWorkspaceScope: Boolean(workspaceRoot),
        platformBridge: desktopApi ?? null,
        gatewayUrl,
        profile,
        sessionId,
        sourceHint: entrySource,
        messages: readMessagesSafely(deps.getState(), originGatewayId),
        maxAssets: deps.maxBundledAssets,
        maxAssetBytes: deps.maxBundledAssetBytes,
        maxTotalBytes: deps.maxBundledTotalBytes,
      });

      const currentTarget = findCurrentTarget();
      if (!currentTarget) return;
      if (bundled.inlinedCount > 0 || bundled.failedRefs.length > 0 || bundled.html !== entryContent) {
        currentTarget.preview = {
          ...currentTarget.preview,
          frameUrl: undefined,
          previewToken: undefined,
          inlinedHtml: bundled.html,
          failedAssetCount: bundled.failedRefs.length || undefined,
          workspaceRoot: workspaceRoot || undefined,
          revision: rev,
        };
        if (isScopeStillActive()) deps.render();
      }
      return;
    }

    const svgResult = await buildInlinedSvgPreview(entryContent, {
      documentPath: docPath,
      workspaceRoot: workspaceRoot || undefined,
      enforceWorkspaceScope: Boolean(workspaceRoot),
      platformBridge: desktopApi ?? null,
      gatewayUrl,
      profile,
      sessionId,
      sourceHint: entrySource,
      messages: readMessagesSafely(deps.getState(), originGatewayId),
      maxAssets: deps.maxBundledAssets,
      maxAssetBytes: deps.maxBundledAssetBytes,
      maxTotalBytes: deps.maxBundledTotalBytes,
    });
    const currentTarget = findCurrentTarget();
    if (!currentTarget || !svgResult || (svgResult.inlinedCount <= 0 && svgResult.failedRefs.length === 0)) return;
    currentTarget.preview = {
      ...currentTarget.preview,
      inlinedImageUrl: svgResult.dataUrl,
      workspaceRoot: workspaceRoot || undefined,
      revision: rev,
    };
    if (isScopeStillActive()) deps.render();
  }

  function bindMarkdownContainer(mdEl: HTMLElement): void {
    const readAttr = (name: string): string =>
      typeof mdEl.getAttribute === 'function' ? mdEl.getAttribute(name) || '' : '';
    const docTabKey = readAttr('data-doc-tab-key');
    const docPath = readAttr('data-doc-path');
    const lookupKey = docTabKey || docPath;
    const state = deps.getState();
    const initialOpenFile = lookupKey ? findOpenFile(state, lookupKey) : undefined;

    mdEl.onclick = (e) => {
      handleMarkdownPreviewClick(e, mdEl, {
        onOpenFile: deps.onOpenFilePreview
          ? (nextFile) => {
              const latest = lookupKey ? findOpenFile(deps.getState(), lookupKey) : undefined;
              void deps.onOpenFilePreview!(nextFile, latest?.origin ?? initialOpenFile?.origin);
            }
          : undefined,
        onOpenMediaLightbox: deps.onOpenMediaLightbox,
      });
    };
    const initialContent = initialOpenFile?.content;
    const explicitRoot = readAttr('data-workspace-root') || initialOpenFile?.preview?.workspaceRoot;
    const fallbackRoot = explicitRoot
      ? explicitRoot
      : resolveDocumentPreviewWorkspaceRoot({
          docPath,
          sessionWorkspaceRoot: resolveSessionWorkspaceRoot(state, initialOpenFile?.origin),
          projectRoots: collectProjectRootsForGateway(
            state,
            initialOpenFile?.origin?.gatewayId || resolveFocusedGatewayId(state),
          ),
        });
    const workspaceRoot = resolveEffectivePreviewScopeRoot(docPath, fallbackRoot);

    const isStale = (): boolean => {
      if (!lookupKey) return false;
      const curFile = findOpenFile(deps.getState(), lookupKey);
      return !curFile || curFile.content !== initialContent;
    };

    hydrateMarkdownPreviewAssets({
      root: mdEl,
      isCancelled: isStale,
      resolveAssetUrl: async (assetPath, allowVideoStreamUrl) => {
        if (
          !isPreviewAssetPathAllowed(assetPath, {
            workspaceRoot: workspaceRoot || undefined,
            enforceWorkspaceScope: Boolean(docPath || workspaceRoot),
          })
        ) {
          return null;
        }
        const latestState = deps.getState();
        const curFile = lookupKey ? findOpenFile(latestState, lookupKey) : undefined;
        const cachedUrl = curFile?.preview?.resolvedAssets?.[assetPath];
        if (cachedUrl && SAFE_HYDRATE_MEDIA_URL_RE.test(cachedUrl)) {
          return cachedUrl;
        }
        const activeOrigin = curFile?.origin ?? initialOpenFile?.origin;
        const originCtx = resolveOriginContext(latestState, activeOrigin);
        try {
          if (!allowVideoStreamUrl && deps.resolveMediaUrl) {
            const mediaHit = originCtx.scope
              ? await deps.resolveMediaUrl(assetPath, originCtx.scope)
              : await deps.resolveMediaUrl(assetPath);
            if (mediaHit && SAFE_HYDRATE_MEDIA_URL_RE.test(mediaHit)) {
              recordResolvedAsset(lookupKey, workspaceRoot, assetPath, mediaHit);
              return mediaHit;
            }
          }
          const res = await resolvePreviewAsset(assetPath, {
            platformBridge: deps.getDesktopApi() ?? null,
            gatewayUrl: originCtx.gatewayUrl,
            profile: originCtx.profile,
            sessionId: originCtx.sessionId,
            workspaceRoot: workspaceRoot || undefined,
            enforceWorkspaceScope: Boolean(workspaceRoot),
            messages: readMessagesSafely(latestState, activeOrigin?.gatewayId),
            sourceHint: curFile?.source,
            allowVideoStreamUrl,
          });
          const candidateUrl = res.ok && res.dataUrl ? res.dataUrl : '';
          if (candidateUrl && SAFE_HYDRATE_MEDIA_URL_RE.test(candidateUrl)) {
            recordResolvedAsset(lookupKey, workspaceRoot, assetPath, candidateUrl);
            return candidateUrl;
          }
          return null;
        } catch (err) {
          console.warn('[previewAssetCoordinator] asset hydration failed:', assetPath, err);
          return null;
        }
      },
    });
  }

  function recordResolvedAsset(
    lookupKey: string,
    workspaceRoot: string,
    assetPath: string,
    finalUrl: string,
  ): void {
    if (!lookupKey) return;
    const targetFile = findOpenFile(deps.getState(), lookupKey);
    if (!targetFile) return;
    targetFile.preview = {
      ...targetFile.preview,
      workspaceRoot: workspaceRoot || targetFile.preview?.workspaceRoot,
      resolvedAssets: {
        ...targetFile.preview?.resolvedAssets,
        [assetPath]: finalUrl,
      },
    };
  }

  return {
    prepareOpenFilePreview,
    revokeOpenFilePreview,
    revokeToken,
    rekeyScope,
    revokeAll,
    bindMarkdownContainer,
  };
}
