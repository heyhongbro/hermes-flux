/**
 * 回合成果物画廊与交付卡片组件 (TurnDeliverables — Editorial Gallery)
 *
 * 【设计意图 (Why)】
 *   统一承接本回合所有 `MEDIA:` 产出，在最后一条助手消息时间戳页脚正上方呈现：
 *   1. 图片采用精致的 Editorial Gallery 自适应网格（1 张大图 / 2 张双栏 / 3+ 张三栏或移动端 2+1），
 *      底部微渐变叠层展示纯文件名与格式徽标，点击唤起 `MediaLightbox`；
 *   2. 文档 / HTML / 视频采用 2-line 柔色徽标卡，支持一键预览、单文件下载与移动端系统分享；
 *   3. 当本回合包含 >= 2 项成果物时提供「多选」模式，支持全选、批量下载与（移动端）批量分享。
 */

import * as React from 'react';
import {
  Check,
  ChevronRight,
  Download,
  FileCode2,
  FileText,
  Film,
  Globe,
  Image as ImageIcon,
  Inbox,
  ListChecks,
  RotateCw,
  Share2,
} from 'lucide-react';
import {
  extractTurnDeliverables,
  isRelaySyntheticUrl,
  normalizeDeliverableKey,
  type DeliverableItem,
} from '@hermes-flux/core';
import { formatDeliverableExtLabel, resolveDeliverableDisplayName } from '../../lib/deliverableViewModel.js';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import type { ConversationMessageVM } from './types.js';
import type { MediaLightboxItem } from './MediaLightbox.js';

export interface TurnDeliverablesProps {
  messages: readonly ConversationMessageVM[];
  /** 预计算后的回合成果物列表；省略时退化为直接从 messages 提取 */
  deliverables?: readonly DeliverableItem[];
  /** 回合完整图片列表，供点开图片卡片时传给 MediaLightbox 支持左右翻页 */
  allTurnImages?: readonly MediaLightboxItem[];
  isStreaming: boolean;
  /** 网关链路状态：从断连/重连恢复到 connected 时自动清理启动期 401 等瞬态失败并重新拉取缩略图 */
  connection?: 'connected' | 'connecting' | 'disconnected';
  resolveMediaUrl?: (pathOrUrl: string) => Promise<string | null>;
  onOpenFile?: (filePath: string, previewUrl?: string) => void;
  onOpenMediaLightbox?: (items: readonly MediaLightboxItem[], initialIndex: number) => void;
  onDownloadMediaItem?: (item: MediaLightboxItem) => void;
  onDownloadDeliverables?: (items: readonly DeliverableItem[]) => void;
  onShareDeliverables?: (items: readonly DeliverableItem[]) => void;
}

const DIRECT_URL_RE = /^(?:data:image\/|data:video\/|https?:\/\/|blob:|hermes-(?:media|preview):\/\/)/i;

function isDirectMediaUrl(val?: string): boolean {
  const trimmed = val?.trim();
  return Boolean(trimmed && DIRECT_URL_RE.test(trimmed) && !isRelaySyntheticUrl(trimmed));
}

function DeliverableFileIcon({ kind }: { kind: DeliverableItem['kind'] }): React.ReactElement {
  if (kind === 'html') return <Globe size={16} className="conv-deliverable-file__icon" aria-hidden="true" />;
  if (kind === 'video') return <Film size={16} className="conv-deliverable-file__icon" aria-hidden="true" />;
  if (kind === 'markdown' || kind === 'document') {
    return <FileText size={16} className="conv-deliverable-file__icon" aria-hidden="true" />;
  }
  return <FileCode2 size={16} className="conv-deliverable-file__icon" aria-hidden="true" />;
}

function resolveDocSubtitle(kind: DeliverableItem['kind'], extLabel: string): string {
  const kindText =
    kind === 'html'
      ? t('conversation.deliverableKindHtml')
      : kind === 'markdown' || kind === 'document'
        ? t('conversation.deliverableKindDoc')
        : kind === 'video'
          ? t('conversation.deliverableKindVideo')
          : t('conversation.deliverableKindFile');
  return extLabel ? `${extLabel} · ${kindText}` : kindText;
}

export const TurnDeliverables = React.memo(function TurnDeliverables({
  messages,
  deliverables: precomputed,
  allTurnImages,
  isStreaming,
  connection,
  resolveMediaUrl,
  onOpenFile,
  onOpenMediaLightbox,
  onDownloadMediaItem,
  onDownloadDeliverables,
  onShareDeliverables,
}: TurnDeliverablesProps): React.ReactElement | null {
  const deliverables = React.useMemo(() => {
    if (precomputed) return precomputed;
    const inputs = messages.map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      toolCalls: m.toolCalls?.map((tc) => ({
        id: tc.id,
        name: tc.name,
        status: tc.status,
        args: tc.args,
        rawArgs: tc.rawArgs,
        output: tc.output,
        imagePath: tc.imagePath,
        inlineDiff: tc.inlineDiff,
      })),
      attachments: m.attachments?.map((att) => ({
        id: att.id,
        name: att.name,
        type: att.type,
        previewUrl: att.previewUrl,
      })),
    }));
    return extractTurnDeliverables(inputs);
  }, [precomputed, messages]);

  const images = React.useMemo(() => deliverables.filter((d) => d.kind === 'image'), [deliverables]);
  const videos = React.useMemo(() => deliverables.filter((d) => d.kind === 'video'), [deliverables]);
  const files = React.useMemo(
    () => deliverables.filter((d) => d.kind !== 'image' && d.kind !== 'video'),
    [deliverables],
  );

  const [mediaUrls, setMediaUrls] = React.useState<Record<string, string>>({});
  const [failedMedia, setFailedMedia] = React.useState<Record<string, boolean>>({});
  const [fallbackTriedMedia, setFallbackTriedMedia] = React.useState<Record<string, boolean>>({});
  const [loadingVideos, setLoadingVideos] = React.useState<Record<string, boolean>>({});
  const loadingVideosRef = React.useRef<Record<string, boolean>>({});
  const [expandedVideos, setExpandedVideos] = React.useState<Record<string, boolean>>({});
  const [retryToken, setRetryToken] = React.useState(0);
  const [selectMode, setSelectMode] = React.useState(false);
  const [selectedKeys, setSelectedKeys] = React.useState<Record<string, boolean>>({});
  const prevConnectionRef = React.useRef(connection);

  React.useEffect(() => {
    const prev = prevConnectionRef.current;
    prevConnectionRef.current = connection;
    if (connection === 'connected' && prev !== undefined && prev !== 'connected') {
      setFailedMedia({});
      setFallbackTriedMedia({});
      setRetryToken((n) => n + 1);
    }
  }, [connection]);

  React.useEffect(() => {
    if (deliverables.length === 0) {
      setSelectMode(false);
      setSelectedKeys({});
    }
  }, [deliverables.length]);

  React.useEffect(() => {
    if (!resolveMediaUrl || isStreaming) return;
    const pending = images.filter((item) => {
      if (mediaUrls[item.path] || failedMedia[item.path]) return false;
      if (isDirectMediaUrl(item.previewUrl)) return false;
      if (isDirectMediaUrl(item.path)) return false;
      return true;
    });
    if (pending.length === 0) return;

    let cancelled = false;
    for (const item of pending) {
      void resolveMediaUrl(item.path)
        .then((resolved) => {
          if (cancelled) return;
          if (resolved && isDirectMediaUrl(resolved)) {
            setMediaUrls((prev) => ({ ...prev, [item.path]: resolved }));
          } else {
            setFailedMedia((prev) => ({ ...prev, [item.path]: true }));
          }
        })
        .catch(() => {
          if (cancelled) return;
          setFailedMedia((prev) => ({ ...prev, [item.path]: true }));
        });
    }
    return () => {
      cancelled = true;
    };
  }, [images, resolveMediaUrl, isStreaming, mediaUrls, failedMedia, retryToken]);

  const requestVideoUrl = React.useCallback(
    (targetPath: string, resolver: NonNullable<TurnDeliverablesProps['resolveMediaUrl']>) => {
      if (loadingVideosRef.current[targetPath]) return;
      loadingVideosRef.current[targetPath] = true;
      setFailedMedia((prev) => {
        if (!prev[targetPath]) return prev;
        const next = { ...prev };
        delete next[targetPath];
        return next;
      });
      setLoadingVideos((prev) => ({ ...prev, [targetPath]: true }));
      void resolver(targetPath)
        .then((resolved) => {
          delete loadingVideosRef.current[targetPath];
          setLoadingVideos((prev) => {
            const next = { ...prev };
            delete next[targetPath];
            return next;
          });
          if (resolved && isDirectMediaUrl(resolved)) {
            setMediaUrls((prev) => ({ ...prev, [targetPath]: resolved }));
          } else {
            setFailedMedia((prev) => ({ ...prev, [targetPath]: true }));
          }
        })
        .catch(() => {
          delete loadingVideosRef.current[targetPath];
          setLoadingVideos((prev) => {
            const next = { ...prev };
            delete next[targetPath];
            return next;
          });
          setFailedMedia((prev) => ({ ...prev, [targetPath]: true }));
        });
    },
    [],
  );

  if (deliverables.length === 0) return null;

  const resolveDisplayUrl = (item: DeliverableItem): string => {
    if (failedMedia[item.path]) return '';
    if (mediaUrls[item.path]) return mediaUrls[item.path];
    if (isDirectMediaUrl(item.previewUrl)) return item.previewUrl as string;
    if (isDirectMediaUrl(item.path)) return item.path;
    return '';
  };

  const handleRetryMedia = (targetPath: string): void => {
    setFailedMedia((prev) => {
      const next = { ...prev };
      delete next[targetPath];
      return next;
    });
    setFallbackTriedMedia((prev) => {
      const next = { ...prev };
      delete next[targetPath];
      return next;
    });
    setRetryToken((n) => n + 1);
  };

  const toggleItemSelected = (itemPath: string): void => {
    const key = normalizeDeliverableKey(itemPath);
    setSelectedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const selectedItems = deliverables.filter((d) => Boolean(selectedKeys[normalizeDeliverableKey(d.path)]));
  const allSelected = deliverables.length > 0 && selectedItems.length === deliverables.length;
  const canBatch = Boolean(onDownloadDeliverables || onShareDeliverables) && deliverables.length >= 2;

  const triggerSingleDownload = (item: DeliverableItem, resolvedUrl?: string): void => {
    if (onDownloadDeliverables) {
      onDownloadDeliverables([item]);
      return;
    }
    if (onDownloadMediaItem) {
      onDownloadMediaItem({
        id: item.id,
        src: resolvedUrl || item.previewUrl || item.path,
        path: item.path,
        name: resolveDeliverableDisplayName(item.path, item.name),
      });
    }
  };

  const fallbackLightboxItems: MediaLightboxItem[] = images.map((img) => ({
    id: img.id,
    src: resolveDisplayUrl(img) || img.path,
    path: img.path,
    name: resolveDeliverableDisplayName(img.path, img.name),
    alt: resolveDeliverableDisplayName(img.path, img.name),
  }));
  const lightboxItems: MediaLightboxItem[] = (allTurnImages && allTurnImages.length > 0
    ? allTurnImages
    : fallbackLightboxItems
  ).map((it) => {
    const matchingMedia = it.path && mediaUrls[it.path] ? mediaUrls[it.path] : undefined;
    return matchingMedia ? { ...it, src: matchingMedia } : it;
  });

  const countAttr = images.length === 1 ? '1' : images.length === 2 ? '2' : 'multi';

  return (
    <div className="conv-deliverables" data-testid="turn-deliverables" data-select-mode={selectMode ? 'true' : 'false'}>
      <div className="conv-deliverables__header">
        <span className="conv-deliverables__title">
          <Inbox size={13} aria-hidden="true" />
          <span>{t('conversation.deliverablesCount', { count: String(deliverables.length) })}</span>
        </span>
        {canBatch ? (
          <Button
            type="button"
            variant={selectMode ? 'default' : 'secondary'}
            size="xs"
            className="conv-deliverables__select-btn"
            data-testid="turn-deliverables-select-toggle"
            aria-pressed={selectMode}
            onClick={() => {
              setSelectMode((prev) => {
                if (prev) setSelectedKeys({});
                return !prev;
              });
            }}
          >
            <ListChecks size={13} aria-hidden="true" />
            <span>{selectMode ? t('conversation.deliverableSelectDone') : t('conversation.deliverableSelect')}</span>
          </Button>
        ) : null}
      </div>

      {selectMode ? (
        <div className="conv-deliverables__batch-bar" data-testid="turn-deliverables-batch-bar">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="conv-deliverables__batch-link"
            data-testid="turn-deliverables-select-all"
            onClick={() => {
              if (allSelected) {
                setSelectedKeys({});
              } else {
                const next: Record<string, boolean> = {};
                for (const d of deliverables) next[normalizeDeliverableKey(d.path)] = true;
                setSelectedKeys(next);
              }
            }}
          >
            {allSelected ? t('conversation.deliverableClearSelection') : t('conversation.deliverableSelectAll')}
          </Button>
          <span className="conv-deliverables__batch-count">
            {t('conversation.deliverableSelectedCount', { count: String(selectedItems.length) })}
          </span>
          <div className="conv-deliverables__batch-actions">
            {onDownloadDeliverables ? (
              <Button
                type="button"
                variant="default"
                size="xs"
                className="conv-deliverables__batch-btn"
                data-testid="turn-deliverables-batch-download"
                disabled={selectedItems.length === 0}
                onClick={() => {
                  onDownloadDeliverables(selectedItems);
                  setSelectMode(false);
                  setSelectedKeys({});
                }}
              >
                <Download size={12} aria-hidden="true" />
                <span>{t('conversation.deliverableBatchDownload')}</span>
              </Button>
            ) : null}
            {onShareDeliverables ? (
              <Button
                type="button"
                variant="secondary"
                size="xs"
                className="conv-deliverables__batch-btn"
                data-testid="turn-deliverables-batch-share"
                disabled={selectedItems.length === 0}
                onClick={() => {
                  onShareDeliverables(selectedItems);
                }}
              >
                <Share2 size={12} aria-hidden="true" />
                <span>{t('conversation.deliverableBatchShare')}</span>
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="conv-deliverables__cards" data-testid="turn-deliverables-list">
        {images.length > 0 ? (
          <div
            className="conv-deliverables__images"
            data-count={countAttr}
            data-image-total={String(images.length)}
            data-testid="turn-deliverables-images"
          >
            {images.map((img) => {
              const url = resolveDisplayUrl(img);
              const failed = Boolean(failedMedia[img.path]) && !url;
              const displayName = resolveDeliverableDisplayName(img.path, img.name);
              const extLabel = formatDeliverableExtLabel(displayName, 'image');
              const imgKey = normalizeDeliverableKey(img.path);
              const isSelected = Boolean(selectedKeys[imgKey]);
              const lbIndex = Math.max(
                0,
                lightboxItems.findIndex((it) => normalizeDeliverableKey(it.path || it.src) === imgKey),
              );

              if (failed) {
                return (
                  <div
                    key={img.id}
                    className="conv-deliverable-tile-wrap conv-deliverable-tile-wrap--failed"
                    title={img.path}
                  >
                    <div className="conv-deliverable-tile conv-deliverable-tile--failed">
                      <ImageIcon size={20} className="conv-deliverable-file__icon" aria-hidden="true" />
                      <span className="conv-deliverable-tile__failed-name">{displayName}</span>
                      <div className="conv-deliverable-tile__failed-actions">
                        {resolveMediaUrl ? (
                          <Button
                            type="button"
                            variant="secondary"
                            size="xs"
                            className="conv-deliverable-retry-btn"
                            onClick={() => handleRetryMedia(img.path)}
                          >
                            <RotateCw size={12} aria-hidden="true" />
                            <span>{t('conversation.deliverableRetry')}</span>
                          </Button>
                        ) : null}
                        {onOpenFile ? (
                          <Button
                            type="button"
                            variant="secondary"
                            size="xs"
                            className="conv-deliverable-retry-btn"
                            onClick={() => onOpenFile(img.path, img.previewUrl)}
                          >
                            <span>{t('conversation.deliverableOpen')}</span>
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              }

              return (
                <div
                  key={img.id}
                  className="conv-deliverable-tile-wrap"
                  data-selected={isSelected ? 'true' : 'false'}
                >
                  <button
                    type="button"
                    className="conv-deliverable-tile"
                    data-testid="turn-deliverable-image"
                    aria-label={t('conversation.attachmentPreview', { name: displayName })}
                    title={img.path}
                    onClick={() => {
                      if (selectMode) {
                        toggleItemSelected(img.path);
                        return;
                      }
                      if (onOpenMediaLightbox) {
                        onOpenMediaLightbox(lightboxItems, lbIndex);
                      } else {
                        onOpenFile?.(img.path, img.previewUrl);
                      }
                    }}
                  >
                    {url ? (
                      <img
                        className="conv-deliverable-tile__img"
                        src={url}
                        alt={displayName}
                        loading="lazy"
                        onError={() => {
                          const targetKey = img.path;
                          const canFallback =
                            Boolean(resolveMediaUrl) &&
                            !fallbackTriedMedia[targetKey] &&
                            !mediaUrls[targetKey];
                          if (resolveMediaUrl && canFallback) {
                            setFallbackTriedMedia((prev) => ({ ...prev, [targetKey]: true }));
                            const targetCandidate = img.path || img.previewUrl || '';
                            void resolveMediaUrl(targetCandidate)
                              .then((resolved) => {
                                if (resolved && isDirectMediaUrl(resolved) && resolved !== url) {
                                  setMediaUrls((prev) => ({ ...prev, [targetKey]: resolved }));
                                  return;
                                }
                                setFailedMedia((prev) => ({ ...prev, [targetKey]: true }));
                              })
                              .catch(() => {
                                setFailedMedia((prev) => ({ ...prev, [targetKey]: true }));
                              });
                            return;
                          }
                          setMediaUrls((prev) => {
                            if (!(targetKey in prev)) return prev;
                            const next = { ...prev };
                            delete next[targetKey];
                            return next;
                          });
                          setFailedMedia((prev) => ({ ...prev, [targetKey]: true }));
                        }}
                      />
                    ) : (
                      <span className="conv-deliverable-tile__placeholder" aria-hidden="true">
                        <ImageIcon size={22} />
                      </span>
                    )}
                    <span className="conv-deliverable-tile__scrim">
                      <span className="conv-deliverable-tile__name">{displayName}</span>
                      {extLabel ? <span className="conv-deliverable-tile__ext">{extLabel}</span> : null}
                    </span>
                  </button>
                  {selectMode ? (
                    <span
                      className="conv-deliverable-tile__check"
                      data-checked={isSelected ? 'true' : 'false'}
                      aria-hidden="true"
                    >
                      {isSelected ? <Check size={12} strokeWidth={2.5} /> : null}
                    </span>
                  ) : onDownloadDeliverables || onDownloadMediaItem ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="icon-xs"
                      className="conv-deliverable-tile__quick-dl rounded-full"
                      aria-label={t('conversation.deliverableDownload')}
                      title={t('conversation.deliverableDownload')}
                      onClick={(event) => {
                        event.stopPropagation();
                        triggerSingleDownload(img, url);
                      }}
                    >
                      <Download size={13} aria-hidden="true" />
                    </Button>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}

        {videos.map((vid) => {
          const url = resolveDisplayUrl(vid);
          const isVideoLoading = Boolean(loadingVideos[vid.path]);
          const failed = Boolean(failedMedia[vid.path]) && !url && !isVideoLoading;
          const displayName = resolveDeliverableDisplayName(vid.path, vid.name);
          const extLabel = formatDeliverableExtLabel(displayName, 'video');
          const isExpanded = Boolean(expandedVideos[vid.id]);
          const vidKey = normalizeDeliverableKey(vid.path);
          const isSelected = Boolean(selectedKeys[vidKey]);
          const retryVideoHandler =
            isDirectMediaUrl(vid.previewUrl) || isDirectMediaUrl(vid.path)
              ? () => handleRetryMedia(vid.path)
              : resolveMediaUrl
                ? () => requestVideoUrl(vid.path, resolveMediaUrl)
                : null;
          return (
            <div key={vid.id} className="conv-deliverable-video-wrap" data-testid="turn-deliverable-video">
              <div
                className="conv-deliverable-doc-wrap conv-deliverable-doc-wrap--video"
                data-selected={isSelected ? 'true' : 'false'}
                title={vid.path}
              >
                <button
                  type="button"
                  className="conv-deliverable-doc-card conv-deliverable-video__trigger"
                  onClick={() => {
                    if (selectMode) {
                      toggleItemSelected(vid.path);
                      return;
                    }
                    if (url) {
                      setExpandedVideos((prev) => ({ ...prev, [vid.id]: !prev[vid.id] }));
                      return;
                    }
                    if (resolveMediaUrl) {
                      setExpandedVideos((prev) => ({ ...prev, [vid.id]: !prev[vid.id] }));
                      if (!isVideoLoading) {
                        requestVideoUrl(vid.path, resolveMediaUrl);
                      }
                      return;
                    }
                    onOpenFile?.(vid.path, vid.previewUrl);
                  }}
                >
                  <span className="conv-deliverable-doc__badge conv-deliverable-doc__badge--video">
                    <DeliverableFileIcon kind="video" />
                  </span>
                  <span className="conv-deliverable-doc__body">
                    <span className="conv-deliverable-doc__name">{displayName}</span>
                    <span className="conv-deliverable-doc__sub">{resolveDocSubtitle('video', extLabel)}</span>
                  </span>
                </button>
                {selectMode ? (
                  <span
                    className="conv-deliverable-doc__check"
                    data-checked={isSelected ? 'true' : 'false'}
                    aria-hidden="true"
                  >
                    {isSelected ? <Check size={12} strokeWidth={2.5} /> : null}
                  </span>
                ) : (
                  <div className="conv-deliverable-doc__actions">
                    {failed && retryVideoHandler ? (
                      <Button
                        type="button"
                        variant="secondary"
                        size="xs"
                        className="conv-deliverable-retry-btn"
                        onClick={() => {
                          setExpandedVideos((prev) => ({ ...prev, [vid.id]: true }));
                          retryVideoHandler();
                        }}
                      >
                        <RotateCw size={12} aria-hidden="true" />
                        <span>{t('conversation.deliverableRetry')}</span>
                      </Button>
                    ) : null}
                    {onShareDeliverables ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        className="conv-deliverable-doc__action-btn"
                        title={t('conversation.deliverableShare')}
                        aria-label={t('conversation.deliverableShare')}
                        onClick={() => onShareDeliverables([vid])}
                      >
                        <Share2 size={13} aria-hidden="true" />
                      </Button>
                    ) : null}
                    {onOpenFile ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        className="conv-deliverable-doc__action-btn"
                        data-testid="turn-deliverable-video-open"
                        title={t('conversation.deliverableOpen')}
                        onClick={() => onOpenFile(vid.path, url || vid.previewUrl)}
                      >
                        <Download size={13} aria-hidden="true" />
                      </Button>
                    ) : null}
                  </div>
                )}
              </div>
              {isExpanded && url ? (
                <video
                  className="conv-deliverable-video__player"
                  controls
                  playsInline
                  preload="metadata"
                  src={url}
                  onError={() => {
                    setMediaUrls((prev) => {
                      if (!(vid.path in prev)) return prev;
                      const next = { ...prev };
                      delete next[vid.path];
                      return next;
                    });
                    setFailedMedia((prev) => ({ ...prev, [vid.path]: true }));
                  }}
                />
              ) : isExpanded && isVideoLoading ? (
                <div className="conv-deliverable-video__loading" data-testid="turn-deliverable-video-loading">
                  <span>{t('inspector.videoLoading')}</span>
                  <span className="conv-deliverable-video__loading-sub">{t('inspector.videoLoadingSub')}</span>
                </div>
              ) : isExpanded && failed ? (
                <div className="conv-deliverable-video__loading" data-testid="turn-deliverable-video-error">
                  <span>{t('inspector.videoLoadError')}</span>
                  <span className="conv-deliverable-video__loading-sub">{t('inspector.videoLoadErrorSub')}</span>
                </div>
              ) : null}
            </div>
          );
        })}

        {files.length > 0 ? (
          <div className="conv-deliverables__docs" data-testid="turn-deliverables-docs">
            {files.map((file) => {
              const displayName = resolveDeliverableDisplayName(file.path, file.name);
              const extLabel = formatDeliverableExtLabel(displayName, file.kind);
              const fileKey = normalizeDeliverableKey(file.path);
              const isSelected = Boolean(selectedKeys[fileKey]);
              const badgeTone =
                file.kind === 'html'
                  ? 'html'
                  : file.kind === 'markdown' || file.kind === 'document'
                    ? 'doc'
                    : 'code';
              return (
                <div
                  key={file.id}
                  className="conv-deliverable-doc-wrap"
                  data-selected={isSelected ? 'true' : 'false'}
                >
                  <button
                    type="button"
                    className="conv-deliverable-doc-card"
                    data-preview-file={file.path}
                    data-testid="turn-deliverable-file"
                    title={file.path}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      if (selectMode) {
                        toggleItemSelected(file.path);
                        return;
                      }
                      onOpenFile?.(file.path, file.previewUrl);
                    }}
                  >
                    <span className={`conv-deliverable-doc__badge conv-deliverable-doc__badge--${badgeTone}`}>
                      <DeliverableFileIcon kind={file.kind} />
                    </span>
                    <span className="conv-deliverable-doc__body">
                      <span className="conv-deliverable-doc__name">{displayName}</span>
                      <span className="conv-deliverable-doc__sub">{resolveDocSubtitle(file.kind, extLabel)}</span>
                    </span>
                    {!selectMode ? (
                      <ChevronRight size={14} className="conv-deliverable-doc__chevron" aria-hidden="true" />
                    ) : null}
                  </button>
                  {selectMode ? (
                    <span
                      className="conv-deliverable-doc__check"
                      data-checked={isSelected ? 'true' : 'false'}
                      aria-hidden="true"
                    >
                      {isSelected ? <Check size={12} strokeWidth={2.5} /> : null}
                    </span>
                  ) : onDownloadDeliverables || onShareDeliverables ? (
                    <div className="conv-deliverable-doc__actions">
                      {onDownloadDeliverables ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          className="conv-deliverable-doc__action-btn"
                          title={t('conversation.deliverableDownload')}
                          aria-label={t('conversation.deliverableDownload')}
                          onClick={(event) => {
                            event.stopPropagation();
                            onDownloadDeliverables([file]);
                          }}
                        >
                          <Download size={13} aria-hidden="true" />
                        </Button>
                      ) : null}
                      {onShareDeliverables ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          className="conv-deliverable-doc__action-btn"
                          title={t('conversation.deliverableShare')}
                          aria-label={t('conversation.deliverableShare')}
                          onClick={(event) => {
                            event.stopPropagation();
                            onShareDeliverables([file]);
                          }}
                        >
                          <Share2 size={13} aria-hidden="true" />
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </div>
  );
});
