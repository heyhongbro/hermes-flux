/**
 * 文件下载与媒体导出执行器 (File Viewer Transfer Helper)
 *
 * 【设计意图 (Why)】
 *   把桌面/Web 通用保存逻辑、`downloadFile` 与 `downloadMedia` 从 `fileViewerService.ts` 中拆分，
 *   固化按来源 `origin` 路由远端网关下载地址，防止多网关下错拼 `gatewayUrl` 或 `profile`，并维持单文件 <= 1500 行。
 */

import {
  buildGatewayDownloadUrl,
  type SaveFileItemOptions,
} from '@hermes-flux/core';
import type { I18nKey } from '@hermes-flux/ui';
import type { HermesDesktopBridge } from '../../preload/index.js';
import { resolveFocusedGatewayId } from '../gateway/multiGatewayCoordinator.js';
import type { AppState } from '../state/appState.js';
import { resolveScopedMediaProfile, type OpenFileOrigin } from './mediaScope.js';
import { findScopedActiveOpenFile, findScopedOpenFileByKeyOrPath } from './fileViewerScope.js';

export interface DeliverableTransferItem {
  src?: string;
  path?: string;
  name?: string;
  gatewayId?: string;
}

export interface FileViewerTransferDeps {
  getState: () => AppState;
  getDesktopApi: () => HermesDesktopBridge | undefined;
  resolveFocusedGatewayUrl: (s: AppState) => string;
  resolveOriginGatewayUrl: (origin: OpenFileOrigin) => string;
  readEffectiveProfile: (s: AppState, gatewayId?: string) => string | undefined;
  t: (key: I18nKey, vars?: Record<string, string>) => string;
  showToast?: (message: string, durationMs?: number) => void;
}

export interface FileViewerTransferHelper {
  downloadFile(targetPath?: string): Promise<void>;
  downloadMedia(item: DeliverableTransferItem): Promise<void>;
  downloadBatch(items: readonly DeliverableTransferItem[]): Promise<void>;
  shareFile(targetPath?: string): Promise<void>;
  shareItems(items: readonly DeliverableTransferItem[]): Promise<void>;
}

/** 创建文件下载、批量导出与系统分享处理器。 */
export function createFileViewerTransferHelper(deps: FileViewerTransferDeps): FileViewerTransferHelper {
  const { getState, getDesktopApi, resolveFocusedGatewayUrl, resolveOriginGatewayUrl, readEffectiveProfile, t, showToast } = deps;

  function isNativeCapacitorRuntime(): boolean {
    return (
      typeof window !== 'undefined' &&
      Boolean((window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.())
    );
  }

  function resolveOpenFileSaveItem(targetPath?: string): SaveFileItemOptions | null {
    const state = getState();
    const activeFile = targetPath
      ? findScopedOpenFileByKeyOrPath(state, targetPath)
      : findScopedActiveOpenFile(state);
    if (!activeFile) return null;

    const rawFileName = activeFile.path.split(/[/\\]/).pop() || 'download.txt';
    const isDataUrl = activeFile.content.startsWith('data:');
    const isHttp = activeFile.path.startsWith('http://') || activeFile.path.startsWith('https://');
    const isLocalFile = activeFile.source === 'local_fs';
    const isBlobUrl = activeFile.content.startsWith('blob:');
    const isStreamProtocolUrl = activeFile.content.startsWith('hermes-media://');
    const isRemoteOrUnloaded =
      !isLocalFile &&
      !isBlobUrl &&
      Boolean(
        activeFile.isLoading ||
          activeFile.isBinary ||
          activeFile.isTooLarge ||
          isStreamProtocolUrl ||
          !activeFile.content.trim() ||
          activeFile.content.includes(t('inspector.remoteNotice')),
      );
    const targetOrigin = activeFile.origin;
    const downloadGatewayUrl = targetOrigin
      ? resolveOriginGatewayUrl(targetOrigin)
      : resolveFocusedGatewayUrl(state);
    const downloadProfile = targetOrigin
      ? resolveScopedMediaProfile(state, targetOrigin)
      : readEffectiveProfile(state, resolveFocusedGatewayId(state));
    const downloadSessionId = targetOrigin
      ? targetOrigin.sessionId || undefined
      : state.activeSessionId || undefined;
    const remoteUrl = isHttp
      ? activeFile.path
      : isRemoteOrUnloaded && downloadGatewayUrl
        ? buildGatewayDownloadUrl(
            downloadGatewayUrl,
            activeFile.path,
            downloadProfile,
            downloadSessionId,
          )
        : '';

    const localSourcePath = isLocalFile && !isHttp && !remoteUrl ? activeFile.path : undefined;
    const content = isBlobUrl
      ? activeFile.content
      : activeFile.isLoading || activeFile.isBinary || activeFile.isTooLarge || isStreamProtocolUrl
        ? remoteUrl || ''
        : activeFile.content;

    return {
      fileName: rawFileName,
      content: remoteUrl || content,
      isBase64: isDataUrl,
      sourcePath: localSourcePath,
      remoteUrl: remoteUrl || undefined,
    };
  }

  function resolveTransferSaveItem(item: DeliverableTransferItem): SaveFileItemOptions | null {
    const state = getState();
    const targetPath = (item.path || '').trim();
    const matchedOpen = targetPath ? findScopedOpenFileByKeyOrPath(state, targetPath) : undefined;
    if (matchedOpen) {
      return resolveOpenFileSaveItem(matchedOpen.tabKey || targetPath);
    }

    const src = (item.src || '').trim();
    if (!src && !targetPath) return null;

    const rawFileName =
      (item.name || '').trim() ||
      (targetPath || src).split('?')[0].split(/[/\\]/).pop() ||
      'media';

    if (src.startsWith('data:')) {
      return { fileName: rawFileName, content: src, isBase64: true };
    }
    if (src.startsWith('http://') || src.startsWith('https://')) {
      return { fileName: rawFileName, content: src, isBase64: false, remoteUrl: src };
    }
    if (src.startsWith('blob:')) {
      return { fileName: rawFileName, content: src, isBase64: false };
    }

    const targetGw = item.gatewayId || resolveFocusedGatewayId(state);
    const scopedUrl = item.gatewayId
      ? resolveOriginGatewayUrl({ gatewayId: item.gatewayId, gatewayUrl: '', profile: '' })
      : resolveFocusedGatewayUrl(state);
    if (targetPath && scopedUrl) {
      const remoteUrl = buildGatewayDownloadUrl(
        scopedUrl,
        targetPath,
        readEffectiveProfile(state, targetGw),
        state.activeSessionId || undefined,
      );
      return { fileName: rawFileName, content: remoteUrl, isBase64: false, remoteUrl };
    }

    if (targetPath) {
      return { fileName: rawFileName, content: '', isBase64: false, sourcePath: targetPath };
    }
    return null;
  }

  function highlightDownloadButton(): void {
    if (typeof document === 'undefined') return;
    const btnDownload = document.getElementById('btn-file-download');
    if (btnDownload) {
      btnDownload.style.color = 'var(--primary)';
      setTimeout(() => {
        btnDownload.style.color = '';
      }, 1200);
    }
  }

  function triggerBrowserAnchorDownload(opts: SaveFileItemOptions): void {
    if (typeof document === 'undefined') return;
    if (opts.isBase64 || opts.remoteUrl || opts.content.startsWith('blob:')) {
      const a = document.createElement('a');
      a.href = opts.remoteUrl || opts.content;
      a.download = opts.fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      return;
    }
    if (!opts.content) return;
    const ext = (opts.fileName.split('.').pop() || '').toLowerCase();
    let mime = 'text/plain;charset=utf-8';
    if (ext === 'html' || ext === 'htm') mime = 'text/html;charset=utf-8';
    else if (ext === 'json') mime = 'application/json;charset=utf-8';
    else if (ext === 'md' || ext === 'markdown') mime = 'text/markdown;charset=utf-8';

    const blob = new Blob([opts.content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = opts.fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  async function executeSaveDownload(opts: SaveFileItemOptions): Promise<void> {
    const desktopApi = getDesktopApi();
    const isBlobContent = !opts.remoteUrl && opts.content.startsWith('blob:');
    const isCapacitorRuntime = isNativeCapacitorRuntime();
    if (desktopApi?.saveFile && (!isBlobContent || isCapacitorRuntime)) {
      try {
        const res = await desktopApi.saveFile({
          fileName: opts.fileName,
          content: opts.remoteUrl || opts.content,
          isBase64: opts.isBase64,
          sourcePath: opts.sourcePath,
          remoteUrl: opts.remoteUrl || undefined,
        });
        if (res.success) {
          highlightDownloadButton();
          showToast?.(
            isCapacitorRuntime
              ? t('inspector.savedToDevice', { name: opts.fileName })
              : t('inspector.downloadDone', { name: opts.fileName }),
          );
        } else if (!res.canceled && res.error) {
          showToast?.(t('inspector.downloadFailed', { error: res.error }));
        }
        return;
      } catch (e) {
        console.warn('[Desktop Save] Native save dialog failed, fallback to blob:', e);
      }
    }

    if (typeof document !== 'undefined') {
      triggerBrowserAnchorDownload(opts);
      highlightDownloadButton();
      showToast?.(t('inspector.downloadDone', { name: opts.fileName }));
    }
  }

  async function downloadFile(targetPath?: string): Promise<void> {
    const resolved = resolveOpenFileSaveItem(targetPath);
    if (!resolved) return;
    await executeSaveDownload(resolved);
  }

  async function downloadMedia(item: DeliverableTransferItem): Promise<void> {
    const resolved = resolveTransferSaveItem(item);
    if (!resolved) return;
    await executeSaveDownload(resolved);
  }

  async function downloadBatch(items: readonly DeliverableTransferItem[]): Promise<void> {
    const resolvedItems = items
      .map((item) => resolveTransferSaveItem(item))
      .filter((item): item is SaveFileItemOptions => item !== null);
    if (resolvedItems.length === 0) return;
    if (resolvedItems.length === 1) {
      await executeSaveDownload(resolvedItems[0]);
      return;
    }

    const desktopApi = getDesktopApi();
    const isCapacitorRuntime = isNativeCapacitorRuntime();
    if (desktopApi?.saveFilesBatch) {
      try {
        const res = await desktopApi.saveFilesBatch({
          items: resolvedItems,
          title: t('inspector.artifactsBatchDownload', { count: String(resolvedItems.length) }),
        });
        if (res.canceled) return;
        if (res.success && res.failedCount === 0) {
          showToast?.(
            isCapacitorRuntime
              ? t('inspector.batchDownloadMobileDone', { count: String(res.savedCount) })
              : t('inspector.batchDownloadDone', { count: String(res.savedCount) }),
          );
        } else if (res.savedCount > 0 && res.failedCount > 0) {
          showToast?.(
            t('inspector.batchDownloadPartial', {
              saved: String(res.savedCount),
              failed: String(res.failedCount),
            }),
          );
        } else {
          showToast?.(t('inspector.downloadFailed', { error: res.error || 'unknown' }));
        }
        return;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        showToast?.(t('inspector.downloadFailed', { error: message || 'unknown' }));
        return;
      }
    }

    if (desktopApi?.saveFile) {
      let savedCount = 0;
      let failedCount = 0;
      let lastError = '';
      for (const item of resolvedItems) {
        try {
          const res = await desktopApi.saveFile({
            fileName: item.fileName,
            content: item.remoteUrl || item.content,
            isBase64: item.isBase64,
            sourcePath: item.sourcePath,
            remoteUrl: item.remoteUrl || undefined,
          });
          if (res.canceled) return;
          if (res.success) {
            savedCount += 1;
          } else {
            failedCount += 1;
            if (res.error) lastError = res.error;
          }
        } catch (err) {
          failedCount += 1;
          lastError = err instanceof Error ? err.message : String(err);
        }
      }
      if (savedCount > 0 && failedCount === 0) {
        showToast?.(
          isCapacitorRuntime
            ? t('inspector.batchDownloadMobileDone', { count: String(savedCount) })
            : t('inspector.batchDownloadDone', { count: String(savedCount) }),
        );
      } else if (savedCount > 0 && failedCount > 0) {
        showToast?.(
          t('inspector.batchDownloadPartial', { saved: String(savedCount), failed: String(failedCount) }),
        );
      } else {
        showToast?.(t('inspector.downloadFailed', { error: lastError || 'unknown' }));
      }
      return;
    }

    if (typeof document !== 'undefined') {
      for (const item of resolvedItems) {
        triggerBrowserAnchorDownload(item);
      }
      showToast?.(t('inspector.batchDownloadDone', { count: String(resolvedItems.length) }));
    }
  }

  async function executeShareItems(resolvedItems: readonly SaveFileItemOptions[]): Promise<void> {
    if (resolvedItems.length === 0) return;
    const shareTitle =
      resolvedItems.length === 1
        ? resolvedItems[0].fileName
        : t('inspector.shareBatchTitle', { count: String(resolvedItems.length) });
    const desktopApi = getDesktopApi();
    if (desktopApi?.shareFiles) {
      try {
        const res = await desktopApi.shareFiles({
          items: [...resolvedItems],
          title: shareTitle,
          dialogTitle: t('inspector.shareDialogTitle'),
        });
        if (!res.success && !res.canceled && res.error) {
          showToast?.(t('inspector.shareFailed', { error: res.error }));
        }
        return;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        showToast?.(t('inspector.shareFailed', { error: message || 'unknown' }));
        return;
      }
    }

    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        const webFiles: File[] = [];
        for (const item of resolvedItems) {
          if (item.content.startsWith('data:')) {
            const commaIdx = item.content.indexOf(',');
            const meta = commaIdx >= 0 ? item.content.slice(5, commaIdx) : '';
            const mime = meta.split(';')[0] || 'application/octet-stream';
            const b64 = commaIdx >= 0 ? item.content.slice(commaIdx + 1) : '';
            const bin = atob(b64);
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
            webFiles.push(new File([bytes], item.fileName, { type: mime }));
          } else if (item.content && !item.remoteUrl) {
            webFiles.push(new File([item.content], item.fileName, { type: 'text/plain;charset=utf-8' }));
          }
        }
        if (webFiles.length > 0 && (!navigator.canShare || navigator.canShare({ files: webFiles }))) {
          await navigator.share({ title: shareTitle, files: webFiles });
          return;
        }
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        showToast?.(t('inspector.shareFailed', { error: err instanceof Error ? err.message : String(err) }));
        return;
      }
    }

    showToast?.(t('inspector.shareUnsupported'));
  }

  async function shareFile(targetPath?: string): Promise<void> {
    const resolved = resolveOpenFileSaveItem(targetPath);
    if (!resolved) return;
    await executeShareItems([resolved]);
  }

  async function shareItems(items: readonly DeliverableTransferItem[]): Promise<void> {
    const resolvedItems = items
      .map((item) => resolveTransferSaveItem(item))
      .filter((item): item is SaveFileItemOptions => item !== null);
    if (resolvedItems.length === 0) return;
    await executeShareItems(resolvedItems);
  }

  return { downloadFile, downloadMedia, downloadBatch, shareFile, shareItems };
}
