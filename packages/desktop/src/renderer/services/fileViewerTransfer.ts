/**
 * 文件下载与媒体导出执行器 (File Viewer Transfer Helper)
 *
 * 【设计意图 (Why)】
 *   把桌面/Web 通用保存逻辑、`downloadFile` 与 `downloadMedia` 从 `fileViewerService.ts` 中拆分，
 *   固化按来源 `origin` 路由远端网关下载地址，防止多网关下错拼 `gatewayUrl` 或 `profile`，并维持单文件 <= 1500 行。
 */

import { buildGatewayDownloadUrl } from '@hermes-flux/core';
import type { I18nKey } from '@hermes-flux/ui';
import type { HermesDesktopBridge } from '../../preload/index.js';
import { resolveFocusedGatewayId } from '../gateway/multiGatewayCoordinator.js';
import type { AppState } from '../state/appState.js';
import { resolveScopedMediaProfile, type OpenFileOrigin } from './mediaScope.js';
import { findScopedActiveOpenFile, findScopedOpenFileByKeyOrPath } from './fileViewerScope.js';

export interface FileViewerTransferDeps {
  getState: () => AppState;
  getDesktopApi: () => HermesDesktopBridge | undefined;
  resolveFocusedGatewayUrl: (s: AppState) => string;
  resolveOriginGatewayUrl: (origin: OpenFileOrigin) => string;
  readEffectiveProfile: (s: AppState, gatewayId?: string) => string | undefined;
  t: (key: I18nKey) => string;
}

export interface FileViewerTransferHelper {
  downloadFile(targetPath?: string): Promise<void>;
  downloadMedia(item: { src: string; path?: string; name?: string; gatewayId?: string }): Promise<void>;
}

/** 创建文件下载与媒体导出处理器。 */
export function createFileViewerTransferHelper(deps: FileViewerTransferDeps): FileViewerTransferHelper {
  const { getState, getDesktopApi, resolveFocusedGatewayUrl, resolveOriginGatewayUrl, readEffectiveProfile, t } = deps;

  async function executeSaveDownload(opts: {
    fileName: string;
    content: string;
    isBase64: boolean;
    sourcePath?: string;
    remoteUrl?: string;
  }): Promise<void> {
    const desktopApi = getDesktopApi();
    const isBlobContent = !opts.remoteUrl && opts.content.startsWith('blob:');
    const isCapacitorRuntime =
      typeof window !== 'undefined' &&
      Boolean((window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.());
    if (desktopApi?.saveFile && (!isBlobContent || isCapacitorRuntime)) {
      try {
        const res = await desktopApi.saveFile({
          fileName: opts.fileName,
          content: opts.remoteUrl || opts.content,
          isBase64: opts.isBase64,
          sourcePath: opts.sourcePath,
          remoteUrl: opts.remoteUrl || undefined,
        });
        if (res.success && typeof document !== 'undefined') {
          const btnDownload = document.getElementById('btn-file-download');
          if (btnDownload) {
            btnDownload.style.color = 'var(--accent)';
            setTimeout(() => {
              btnDownload.style.color = '';
            }, 1200);
          }
        }
        return;
      } catch (e) {
        console.warn('[Desktop Save] Native save dialog failed, fallback to blob:', e);
      }
    }

    if (typeof document !== 'undefined') {
      if (opts.isBase64 || opts.remoteUrl || opts.content.startsWith('blob:')) {
        const a = document.createElement('a');
        a.href = opts.remoteUrl || opts.content;
        a.download = opts.fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      } else {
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

      const btnDownload = document.getElementById('btn-file-download');
      if (btnDownload) {
        btnDownload.style.color = 'var(--accent)';
        setTimeout(() => {
          btnDownload.style.color = '';
        }, 1200);
      }
    }
  }

  async function downloadFile(targetPath?: string): Promise<void> {
    const state = getState();
    const activeFile = targetPath
      ? findScopedOpenFileByKeyOrPath(state, targetPath)
      : findScopedActiveOpenFile(state);
    if (!activeFile) return;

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

    await executeSaveDownload({
      fileName: rawFileName,
      content: isBlobUrl
        ? activeFile.content
        : activeFile.isLoading || activeFile.isBinary || activeFile.isTooLarge || isStreamProtocolUrl
          ? remoteUrl || ''
          : activeFile.content,
      isBase64: isDataUrl,
      sourcePath: localSourcePath,
      remoteUrl: remoteUrl || undefined,
    });
  }

  async function downloadMedia(item: { src: string; path?: string; name?: string; gatewayId?: string }): Promise<void> {
    const state = getState();
    const targetPath = (item.path || '').trim();
    const matchedOpen = targetPath ? findScopedOpenFileByKeyOrPath(state, targetPath) : undefined;
    if (matchedOpen) {
      await downloadFile(matchedOpen.tabKey || targetPath);
      return;
    }

    const src = (item.src || '').trim();
    if (!src && !targetPath) return;

    const rawFileName =
      (item.name || '').trim() ||
      (targetPath || src).split('?')[0].split(/[/\\]/).pop() ||
      'media';

    if (src.startsWith('data:')) {
      await executeSaveDownload({
        fileName: rawFileName,
        content: src,
        isBase64: true,
      });
      return;
    }

    if (src.startsWith('http://') || src.startsWith('https://')) {
      await executeSaveDownload({
        fileName: rawFileName,
        content: src,
        isBase64: false,
        remoteUrl: src,
      });
      return;
    }

    if (src.startsWith('blob:')) {
      await executeSaveDownload({
        fileName: rawFileName,
        content: src,
        isBase64: false,
      });
      return;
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
      await executeSaveDownload({
        fileName: rawFileName,
        content: remoteUrl,
        isBase64: false,
        remoteUrl,
      });
      return;
    }

    if (targetPath) {
      await executeSaveDownload({
        fileName: rawFileName,
        content: '',
        isBase64: false,
        sourcePath: targetPath,
      });
    }
  }

  return { downloadFile, downloadMedia };
}
