/**
 * 右侧「文件树浏览 + 文件预览」一体工具窗纯视图辅助渲染器 (packages/ui/src/lib/inspectorViewHelpers.ts)
 *
 * 【设计意图 (Why)】
 *   依据 Pitfall P-025 与 `ui/no-new-template-export` 规则，将 InspectionPod 的子视图拼装
 *   （工作区文件树面板、多标签文件栏、源码/Markdown/HTML/Diff/图片内容渲染）抽离到 `lib/`，
 *   保持 `InspectionPod.ts` 远低于 979 行上限，同时严格共用 Design Tokens 与 i18n 字典。
 *
 * 【约束与规则 (Rules)】
 *   1. 全量消费 `--fs-*` 字号、`--radius-*` 圆角与颜色语义 Token，零硬编码色相与中文文案；
 *   2. 复用 `renderFileTypeIcon` Material 文件图标体系，禁止另起炉灶手绘扩展名色块；
 *   3. 保持 `.line-number` 不可选中（`user-select: none`）与 `.line-code` 可复制选中（`user-select: text`）。
 */

import {
  detectPreviewAssetMime,
  encodeUtf8ToBase64,
  filterFileTree,
  formatFileSize,
  isImageExtension,
  isVideoExtension,
  normalizeWorkspacePath,
  splitSkillMarkdownFrontmatter,
  type FileTreeLoadState,
  type FileTreeNode,
} from '@hermes-flux/core';
import { renderMarkdown, highlightCodeSyntax } from '../components/MiddlePod/MiddlePod.js';
import { renderFileTypeIcon } from './fileTypeIcons.js';
import type { DeliverableListRowVM } from './deliverableViewModel.js';
import { t } from '../i18n/index.js';

export type InspectorTab = 'artifacts' | 'automation' | 'browser' | 'git' | 'memory' | 'preview';
export type FileViewMode = 'rendered' | 'raw';

export interface OpenFilePreviewProjection {
  /** HTML 特权协议会话 URL（Tier 1 优先挂载 `iframe[src]`） */
  frameUrl?: string;
  /** 特权预览会话令牌（关闭页签时清理） */
  previewToken?: string;
  /** 非破坏性内联派生 HTML（Tier 2 无协议宿主回退为 `iframe[srcdoc]`） */
  inlinedHtml?: string;
  /** SVG 相对 `<image>` 内联后的派生 data URL */
  inlinedImageUrl?: string;
  /** Markdown 已异步水合的子资源映射（resolvedPath -> URL） */
  resolvedAssets?: Record<string, string>;
  /** 用于相对引用边界校验的工作区根目录 */
  workspaceRoot?: string;
  /** 异步水合代次戳，避免切文件后竞态覆盖 */
  revision?: number;
  /** 入口基准路径未能消解或退化为根作用域时的显式告警原因 */
  unresolvedBaseWarning?: string;
  /** 路径多义时可供用户手动选择的真实绝对路径候选 */
  unresolvedCandidates?: string[];
  /** Tier 2 内联打包未能拉取的相对资源条数 */
  failedAssetCount?: number;
}

export interface OpenFileOrigin {
  gatewayId: string;
  gatewayUrl: string;
  profile: string;
  sessionId?: string;
}

export interface OpenFileItem {
  id?: string;
  path: string;
  tabKey?: string;
  origin?: OpenFileOrigin;
  content: string;
  language?: string;
  isDiff?: boolean;
  isVideo?: boolean;
  isBinary?: boolean;
  isTooLarge?: boolean;
  isLoading?: boolean;
  byteSize?: number;
  source?: 'session_tool' | 'local_fs' | 'remote_http' | 'gateway_api' | 'fallback';
  preview?: OpenFilePreviewProjection;
}

export function escapeInspectorHtml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export function detectFileLanguage(path: string): string {
  const ext = (path.split('.').pop() || '').toLowerCase();
  switch (ext) {
    case 'ts':
    case 'tsx':
      return 'typescript';
    case 'js':
    case 'jsx':
    case 'mjs':
      return 'javascript';
    case 'json':
      return 'json';
    case 'css':
      return 'css';
    case 'md':
    case 'markdown':
      return 'markdown';
    case 'py':
      return 'python';
    case 'html':
    case 'htm':
      return 'html';
    default:
      return 'text';
  }
}

export function renderFileTab(file: OpenFileItem, isActive: boolean): string {
  const fileName = file.path.split(/[/\\]/).pop() || file.path;
  const tabKey = file.tabKey || file.path;
  const icon = renderFileTypeIcon(file.path, 'inspector-tab-file-icon');

  return `
    <div class="inspector-file-tab ${isActive ? 'tab-active' : ''}" data-file-tab="${escapeInspectorHtml(tabKey)}" title="${escapeInspectorHtml(file.path)}">
      ${icon}
      <span class="file-tab-label">${escapeInspectorHtml(fileName)}</span>
      <button type="button" class="btn-close-file-tab" data-close-tab="${escapeInspectorHtml(tabKey)}" title="${t('inspector.closeTab')}">
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
    </div>
  `;
}

function renderInspectorStatusCard(opts: {
  file: OpenFileItem;
  kindBadge: string;
  title: string;
  sub: string;
  testId?: string;
  candidates?: readonly string[];
}): string {
  const fileName = opts.file.path.split(/[/\\]/).pop() || opts.file.path;
  const dotIdx = fileName.lastIndexOf('.');
  const extLabel = dotIdx > 0 ? fileName.slice(dotIdx + 1).toUpperCase() : '';
  const sizeText = formatFileSize(opts.file.byteSize);
  const fileIcon = renderFileTypeIcon(opts.file.path, 'inspector-nonpreview-icon');
  const testAttr = opts.testId ? ` data-testid="${escapeInspectorHtml(opts.testId)}"` : '';
  const candidateList =
    opts.candidates && opts.candidates.length > 0
      ? `<div class="inspector-candidate-list" data-testid="inspector-unresolved-candidates">
          ${opts.candidates
            .map(
              (candidate) => `<button type="button" class="inspector-candidate-btn" data-open-file-candidate="${escapeInspectorHtml(
                candidate,
              )}" title="${escapeInspectorHtml(candidate)}">${escapeInspectorHtml(candidate)}</button>`,
            )
            .join('')}
        </div>`
      : '';

  return `
    <div class="inspector-nonpreview-card"${testAttr}>
      <div class="inspector-nonpreview-icon-wrap">
        ${fileIcon}
      </div>
      <div class="inspector-nonpreview-filename" title="${escapeInspectorHtml(opts.file.path)}">${escapeInspectorHtml(fileName)}</div>
      <div class="inspector-nonpreview-badges">
        <span class="inspector-nonpreview-badge">${escapeInspectorHtml(opts.kindBadge)}</span>
        ${extLabel ? `<span class="inspector-nonpreview-badge">${escapeInspectorHtml(extLabel)}</span>` : ''}
        ${sizeText ? `<span class="inspector-nonpreview-badge">${escapeInspectorHtml(sizeText)}</span>` : ''}
      </div>
      <div class="inspector-nonpreview-title">${escapeInspectorHtml(opts.title)}</div>
      ${opts.sub ? `<div class="inspector-nonpreview-sub">${escapeInspectorHtml(opts.sub)}</div>` : ''}
      ${candidateList}
      <button type="button" id="btn-preview-download-file" class="inspector-download-cta-btn">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
        <span>${escapeInspectorHtml(t('inspector.downloadFileBtn'))}</span>
      </button>
    </div>
  `;
}

export function renderInspectorFileContent(
  file: OpenFileItem,
  opts: {
    viewMode: FileViewMode;
    showLineNumbers: boolean;
    wordWrap: boolean;
    searchQuery: string;
    workspaceRoot?: string;
  },
): string {
  const cleanPath = file.path.split(/[?#]/)[0];
  const ext = (cleanPath.split('.').pop() || '').toLowerCase();
  const isMarkdown = ext === 'md' || ext === 'markdown';
  const detectedMime = detectPreviewAssetMime(cleanPath);
  const isAudio = Boolean(detectedMime && detectedMime.startsWith('audio/'));
  const isImage = isImageExtension(cleanPath) || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'ico', 'bmp'].includes(ext);
  const isVideo = Boolean(file.isVideo) || isVideoExtension(cleanPath);
  const effectiveWorkspaceRoot = file.preview?.workspaceRoot ?? opts.workspaceRoot;

  if (file.isLoading) {
    return renderInspectorStatusCard({
      file,
      kindBadge: isVideo ? t('inspector.largeFileBadge') : t('inspector.fileLoading'),
      title: isVideo ? t('inspector.videoLoading') : t('inspector.fileLoading'),
      sub: isVideo ? t('inspector.videoLoadingSub') : '',
      testId: 'inspector-file-loading',
    });
  }

  if (file.preview?.unresolvedBaseWarning && (opts.viewMode === 'rendered' || !file.content)) {
    return renderInspectorStatusCard({
      file,
      kindBadge: t('inspector.filePreview'),
      title: t('inspector.unresolvedPreviewTitle'),
      sub: t('inspector.unresolvedPreviewSub'),
      testId: 'inspector-unresolved-base-warning',
      candidates: file.preview.unresolvedCandidates,
    });
  }

  if (file.isBinary || file.isTooLarge) {
    return renderInspectorStatusCard({
      file,
      kindBadge: file.isBinary ? t('inspector.binaryBadge') : t('inspector.largeFileBadge'),
      title: file.isBinary ? t('inspector.binaryFileTitle') : t('inspector.largeFileTitle'),
      sub: file.isBinary ? t('inspector.binaryFileSub') : t('inspector.largeFileSub'),
    });
  }

  if (isVideo) {
    const trimmedContent = file.content.trim();
    const isReadyVideo =
      trimmedContent.startsWith('data:video/') ||
      trimmedContent.startsWith('http://') ||
      trimmedContent.startsWith('https://') ||
      trimmedContent.startsWith('blob:') ||
      trimmedContent.startsWith('hermes-media://') ||
      trimmedContent.startsWith('hermes-preview://');
    if (!isReadyVideo) {
      return renderInspectorStatusCard({
        file,
        kindBadge: t('inspector.largeFileBadge'),
        title: t('inspector.videoLoadError'),
        sub: t('inspector.videoLoadErrorSub'),
        testId: 'inspector-video-error',
      });
    }
    return `
      <div class="inspector-video-stage">
        <video controls playsinline preload="metadata" data-video-player="true" src="${escapeInspectorHtml(trimmedContent)}" class="inspector-video-player"></video>
        <div class="inspector-video-caption">${escapeInspectorHtml(file.path)}</div>
      </div>
    `;
  }

  if (isAudio) {
    const trimmedAudio = file.content.trim();
    const isReadyAudio =
      trimmedAudio.startsWith('data:audio/') ||
      trimmedAudio.startsWith('http://') ||
      trimmedAudio.startsWith('https://') ||
      trimmedAudio.startsWith('blob:') ||
      trimmedAudio.startsWith('hermes-media://') ||
      trimmedAudio.startsWith('hermes-preview://');
    if (!isReadyAudio) {
      return renderInspectorStatusCard({
        file,
        kindBadge: t('inspector.binaryBadge'),
        title: t('inspector.audioLoadError'),
        sub: t('inspector.audioLoadErrorSub'),
        testId: 'inspector-audio-error',
      });
    }
    return `
      <div class="inspector-video-stage">
        <audio controls preload="metadata" data-audio-player="true" src="${escapeInspectorHtml(trimmedAudio)}" class="inspector-audio-player"></audio>
        <div class="inspector-video-caption">${escapeInspectorHtml(file.path)}</div>
      </div>
    `;
  }

  const showRawSvgSource =
    ext === 'svg' &&
    opts.viewMode === 'raw' &&
    !file.content.trimStart().toLowerCase().startsWith('data:');

  if (isImage && !showRawSvgSource) {
    const trimmedImg = file.content.trim();
    const isReadyData =
      trimmedImg.startsWith('data:') ||
      trimmedImg.startsWith('http://') ||
      trimmedImg.startsWith('https://') ||
      trimmedImg.startsWith('blob:') ||
      trimmedImg.startsWith('hermes-preview://');
    const svgTextUrl =
      ext === 'svg' && !isReadyData && trimmedImg.includes('<svg')
        ? `data:image/svg+xml;base64,${encodeUtf8ToBase64(file.content)}`
        : '';
    const imageSrc = file.preview?.inlinedImageUrl || (isReadyData ? trimmedImg : svgTextUrl);

    if (!imageSrc) {
      return `
        <div style="flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; background: var(--card); background: color-mix(in oklab, var(--card) 92%, var(--foreground) 8%); border-radius: var(--radius-panel); padding: 32px 20px; overflow: auto; text-align: center;">
          <div style="width: 44px; height: 44px; border-radius: var(--radius-panel); background: var(--primary-subtle); display: flex; align-items: center; justify-content: center; margin-bottom: 12px; color: var(--primary);">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
          </div>
          <div style="font-size: var(--fs-body); font-weight: 600; color: var(--foreground); margin-bottom: 6px;">${t('inspector.imageLoadError')}</div>
          <div style="font-size: var(--fs-aux); color: var(--muted-foreground); max-width: 320px; line-height: 1.5; margin-bottom: 16px;">${t('inspector.imageLoadErrorSub')}</div>
          <div style="font-size: var(--fs-caption); color: var(--muted-foreground); font-family: var(--font-mono); background: var(--input); padding: 4px 10px; border-radius: var(--radius-inner); max-width: 90%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeInspectorHtml(file.path)}</div>
        </div>
      `;
    }

    return `
      <div style="flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; background: var(--card); background: color-mix(in oklab, var(--card) 92%, var(--foreground) 8%); border-radius: var(--radius-panel); padding: 20px; overflow: auto;">
        <img src="${escapeInspectorHtml(imageSrc)}" alt="${escapeInspectorHtml(file.path)}" style="max-width: 100%; max-height: 100%; object-fit: contain; border-radius: var(--radius-inner);" onerror="this.parentElement.innerHTML='<div style=\\'padding: 30px; text-align: center; color: var(--muted-foreground); font-size: var(--fs-aux);\\'>${t('inspector.imageLoadError')}</div>'" />
        <div style="margin-top: 12px; font-size: var(--fs-caption); color: var(--muted-foreground); font-family: var(--font-mono);">${escapeInspectorHtml(file.path)}</div>
      </div>
    `;
  }

  if (isMarkdown && opts.viewMode === 'rendered') {
    const { frontmatter, body } = splitSkillMarkdownFrontmatter(file.content);
    const frontmatterHtml =
      frontmatter.length > 0
        ? `<dl class="flux-doc-frontmatter">${frontmatter
            .map(
              ({ key, value }) =>
                `<div class="flux-doc-frontmatter__item"><dt class="flux-doc-frontmatter__key">${escapeInspectorHtml(key)}</dt><dd class="flux-doc-frontmatter__val">${escapeInspectorHtml(value)}</dd></div>`,
            )
            .join('')}</dl>`
        : '';
    const renderedMdHtml = renderMarkdown(body, {
      documentBasePath: file.path,
      workspaceRoot: effectiveWorkspaceRoot,
      resolvedAssetUrls: file.preview?.resolvedAssets,
    });
    const rootAttr = effectiveWorkspaceRoot
      ? ` data-workspace-root="${escapeInspectorHtml(effectiveWorkspaceRoot)}"`
      : '';
    const tabKeyAttr = file.tabKey
      ? ` data-doc-tab-key="${escapeInspectorHtml(file.tabKey)}"`
      : '';
    return `
      <div class="inspector-rendered-markdown" data-doc-path="${escapeInspectorHtml(file.path)}"${tabKeyAttr}${rootAttr}>
        <div class="flux-doc-markdown__inner conv-markdown flux-doc-markdown">
          ${frontmatterHtml}${renderedMdHtml}
        </div>
      </div>
    `;
  }

  if (opts.viewMode === 'rendered' && (ext === 'html' || ext === 'htm')) {
    const frameSourceAttr = file.preview?.frameUrl
      ? `src="${escapeInspectorHtml(file.preview.frameUrl)}"`
      : `srcdoc="${escapeInspectorHtml(file.preview?.inlinedHtml ?? file.content)}"`;
    const failedCount = !file.preview?.frameUrl ? (file.preview?.failedAssetCount ?? 0) : 0;
    const partialBanner =
      failedCount > 0
        ? `<div class="inspector-preview-partial-banner" data-testid="inspector-preview-partial-banner" style="padding: 6px 12px; font-size: var(--fs-caption); color: var(--muted-foreground); background: var(--primary-subtle);">${escapeInspectorHtml(
            t('inspector.previewPartialAssets', { count: String(failedCount) }),
          )}</div>`
        : '';
    return `
      <div style="flex: 1; display: flex; flex-direction: column; background: var(--card); border-radius: var(--radius-panel); overflow: hidden;">
        ${partialBanner}
        <!-- iframe 内是待预览的用户 HTML 文档，其文档根必须为不透明白纸底 -->
        <!-- gate-theme-allow: 白色属于被预览的用户文档底色，不属于应用主题面 -->
        <iframe ${frameSourceAttr} sandbox="allow-scripts" style="flex: 1; border: none; width: 100%; height: 100%; background: #ffffff;"></iframe>
      </div>
    `;
  }

  const isDiff = Boolean(file.isDiff || file.content.startsWith('---') || file.content.includes('\n@@ '));
  const rawLines = file.content.split('\n');
  const prefixRegex = /^\s*(\d+)[:|]\s?(.*)$/;
  let hasEmbeddedLineNums = rawLines.length > 3;
  if (hasEmbeddedLineNums) {
    let matchCount = 0;
    for (let i = 0; i < Math.min(rawLines.length, 10); i++) {
      if (prefixRegex.test(rawLines[i])) matchCount++;
    }
    hasEmbeddedLineNums = matchCount >= 3;
  }

  const escapedQuery = opts.searchQuery.trim()
    ? escapeInspectorHtml(opts.searchQuery.trim()).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    : '';

  const linesHtml = rawLines.map((rawLine, idx) => {
    let line = rawLine;
    let customLineNum = idx + 1;

    if (hasEmbeddedLineNums) {
      const m = prefixRegex.exec(rawLine);
      if (m) {
        customLineNum = parseInt(m[1], 10);
        line = m[2];
      }
    }

    const lineNum = customLineNum;
    let lineBg = 'transparent';
    let lineTextColor = 'var(--foreground)';

    const isNoticeLine =
      line.includes(t('inspector.remoteNotice')) || line.includes(t('inspector.loadingNotice'));
    if (isNoticeLine) {
      lineTextColor = 'var(--muted-foreground)';
      lineBg = 'var(--primary-subtle)';
    }

    if (isDiff) {
      if (line.startsWith('+') && !line.startsWith('+++')) {
        lineBg = 'color-mix(in srgb, var(--success) 12%, transparent)';
        lineTextColor = 'var(--success)';
      } else if (line.startsWith('-') && !line.startsWith('---')) {
        lineBg = 'color-mix(in srgb, var(--destructive) 12%, transparent)';
        lineTextColor = 'var(--destructive)';
      } else if (line.startsWith('@@')) {
        lineBg = 'var(--primary-subtle)';
        lineTextColor = 'color-mix(in srgb, var(--primary) 65%, var(--foreground))';
      }
    }

    let formattedLine = isDiff || isNoticeLine ? escapeInspectorHtml(line) : highlightCodeSyntax(line);

    if (isNoticeLine) {
      formattedLine = `<span style="display: inline-flex; align-items: center; gap: 6px; color: var(--primary); font-style: italic;"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="flex-shrink: 0;"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>${formattedLine}</span>`;
    }

    if (escapedQuery) {
      const regex = new RegExp(`(${escapedQuery})`, 'gi');
      formattedLine = formattedLine.replace(
        regex,
        '<mark style="background: var(--primary); color: var(--primary-foreground); border-radius: var(--radius-inner); padding: 0 2px;">$1</mark>',
      );
    }

    return `
      <tr style="background: ${lineBg};">
        ${
          opts.showLineNumbers
            ? `<td class="line-number" style="
                 width: 42px;
                 min-width: 42px;
                 text-align: right;
                 padding: 0 10px 0 0;
                 color: var(--muted-foreground);
                 user-select: none;
                 opacity: 0.6;
                 font-size: var(--fs-caption);
                 font-family: var(--font-mono);
                 vertical-align: top;
               ">${lineNum}</td>`
            : ''
        }
        <td class="line-code" style="
          padding: 0 6px;
          white-space: ${opts.wordWrap ? 'pre-wrap' : 'pre'};
          word-break: ${opts.wordWrap ? 'break-all' : 'normal'};
          font-family: var(--font-mono);
          font-size: var(--fs-aux);
          line-height: 1.6;
          color: ${lineTextColor};
          user-select: text;
        ">${formattedLine || ' '}</td>
      </tr>
    `;
  }).join('');

  return `
    <div style="
      flex: 1;
      display: flex;
      flex-direction: column;
      background: var(--card);
      border-radius: var(--radius-panel);
      overflow: hidden;
      user-select: text;
    ">
      <div style="
        flex: 1;
        overflow: auto;
        padding: 10px 12px;
        background: var(--code);
      ">
        <table style="border-collapse: collapse; width: 100%; table-layout: fixed;">
          <tbody>
            ${linesHtml}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

export interface FileTreePaneRenderOptions {
  fileTreeState: FileTreeLoadState;
  expandedPaths: readonly string[];
  activeFilePath: string;
  filterQuery: string;
  workspaceRootName?: string;
}

function renderTreeNodesRecursive(
  nodes: readonly FileTreeNode[],
  depth: number,
  expandedSet: ReadonlySet<string>,
  activePath: string,
  forceExpandAll: boolean,
): string {
  return nodes
    .map((node) => {
      const normPath = normalizeWorkspacePath(node.path);
      const isHiddenEntry = node.name.startsWith('.');
      if (node.isDirectory) {
        const isExpanded = forceExpandAll || expandedSet.has(normPath);
        const padLeft = 8 + depth * 12;
        const chevron = isExpanded
          ? `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink: 0;"><polyline points="6 9 12 15 18 9"/></svg>`
          : `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink: 0;"><polyline points="9 18 15 12 9 6"/></svg>`;
        const folderIcon = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink: 0; opacity: 0.75;"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`;
        const childrenHtml =
          isExpanded && node.children && node.children.length > 0
            ? renderTreeNodesRecursive(node.children, depth + 1, expandedSet, activePath, forceExpandAll)
            : '';
        return `
          <button type="button" class="inspector-tree-row inspector-tree-dir ${isExpanded ? 'expanded' : ''} ${isHiddenEntry ? 'is-hidden-entry' : ''}" data-tree-dir="${escapeInspectorHtml(normPath)}" title="${escapeInspectorHtml(normPath)}" aria-expanded="${isExpanded ? 'true' : 'false'}" style="padding-left: ${padLeft}px;">
            <span class="inspector-tree-chevron">${chevron}</span>
            ${folderIcon}
            <span class="inspector-tree-label">${escapeInspectorHtml(node.name)}</span>
          </button>
          ${childrenHtml}
        `;
      }

      const isActive = Boolean(activePath) && activePath === normPath;
      const padLeft = 20 + depth * 12;
      const icon = renderFileTypeIcon(node.path, 'inspector-tree-file-icon');
      return `
        <button type="button" class="inspector-tree-row inspector-tree-file ${isActive ? 'active' : ''} ${isHiddenEntry ? 'is-hidden-entry' : ''}" data-tree-file="${escapeInspectorHtml(normPath)}" title="${escapeInspectorHtml(normPath)}" style="padding-left: ${padLeft}px;">
          ${icon}
          <span class="inspector-tree-label">${escapeInspectorHtml(node.name)}</span>
        </button>
      `;
    })
    .join('');
}

/**
 * 渲染同窗左侧「工作区文件树浏览器」分栏。
 */
export function renderInspectorFileTreePane(opts: FileTreePaneRenderOptions): string {
  const expandedSet = new Set(opts.expandedPaths.map((p) => normalizeWorkspacePath(p)));
  const normActive = normalizeWorkspacePath(opts.activeFilePath);
  const query = opts.filterQuery || '';
  const hasFilter = query.trim().length > 0;
  const headerTitle = opts.workspaceRootName || t('inspector.fileTreeTitle');

  let listBodyHtml = '';
  if (opts.fileTreeState.status === 'loading' || opts.fileTreeState.status === 'idle') {
    listBodyHtml = `<div class="inspector-tree-status">${t('inspector.fileTreeLoading')}</div>`;
  } else if (opts.fileTreeState.status === 'error') {
    listBodyHtml = `
      <div class="inspector-tree-status inspector-tree-error">
        <div>${t('inspector.fileTreeError')}</div>
        <div class="inspector-tree-error-detail">${escapeInspectorHtml(opts.fileTreeState.message)}</div>
        <button type="button" id="btn-file-tree-retry" class="inspector-tree-retry-btn">${t('inspector.fileTreeRetry')}</button>
      </div>
    `;
  } else if (opts.fileTreeState.nodes.length === 0) {
    listBodyHtml = `<div class="inspector-tree-status">${t('inspector.fileTreeEmpty')}</div>`;
  } else {
    const visibleNodes = filterFileTree(opts.fileTreeState.nodes, query);
    if (visibleNodes.length === 0) {
      listBodyHtml = `<div class="inspector-tree-status">${t('inspector.fileTreeNoMatch')}</div>`;
    } else {
      listBodyHtml = renderTreeNodesRecursive(visibleNodes, 0, expandedSet, normActive, hasFilter);
    }
  }

  return `
    <div class="inspector-file-tree-pane">
      <div class="inspector-tree-header">
        <div class="inspector-tree-title" title="${escapeInspectorHtml(headerTitle)}">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink: 0; opacity: 0.75;"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
          <span class="inspector-tree-title-text">${escapeInspectorHtml(headerTitle)}</span>
        </div>
        <div class="inspector-tree-actions">
          <button type="button" id="btn-file-tree-refresh" class="icon-btn" title="${t('inspector.fileTreeRefresh')}">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
          <button type="button" id="btn-file-tree-toggle" class="icon-btn" title="${t('inspector.fileTreeCollapse')}">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="9" y1="3" x2="9" y2="21"/></svg>
          </button>
        </div>
      </div>

      <div class="inspector-tree-search-wrap">
        <div class="inspector-tree-search-box">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="inspector-tree-search-icon"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input id="inspector-tree-filter-input" class="inspector-tree-filter-input" type="text" placeholder="${t('inspector.fileTreeFilterPlaceholder')}" value="${escapeInspectorHtml(query)}" autocomplete="off" spellcheck="false" />
        </div>
      </div>

      <div class="inspector-tree-list" role="tree" aria-label="${t('inspector.fileTreeTitle')}">
        ${listBodyHtml}
      </div>
    </div>
  `;
}

export type ArtifactsCategoryFilter = 'all' | 'image' | 'doc' | 'video';
export type ArtifactsViewMode = 'list' | 'grid';

export interface ArtifactsPaneRenderOptions {
  deliverables: readonly DeliverableListRowVM[];
  activeFilePath: string;
  filterQuery: string;
  categoryFilter?: ArtifactsCategoryFilter;
  viewMode?: ArtifactsViewMode;
  selectMode?: boolean;
  selectedPaths?: readonly string[];
}

export function matchesArtifactCategory(
  kind: DeliverableListRowVM['kind'],
  category: ArtifactsCategoryFilter,
): boolean {
  if (category === 'all') return true;
  if (category === 'image') return kind === 'image';
  if (category === 'video') return kind === 'video';
  return kind !== 'image' && kind !== 'video';
}

export function filterDeliverableRows(
  deliverables: readonly DeliverableListRowVM[],
  filterQuery: string,
  categoryFilter: ArtifactsCategoryFilter = 'all',
): DeliverableListRowVM[] {
  const needle = (filterQuery || '').trim().toLowerCase();
  return deliverables.filter((item) => {
    if (!matchesArtifactCategory(item.kind, categoryFilter)) return false;
    if (!needle) return true;
    return (
      item.name.toLowerCase().includes(needle) ||
      item.path.toLowerCase().includes(needle) ||
      item.extLabel.toLowerCase().includes(needle)
    );
  });
}

function renderArtifactRowVisual(item: DeliverableListRowVM): string {
  const escapedPath = escapeInspectorHtml(item.path);
  if (item.kind === 'image') {
    const fallbackIcon = renderFileTypeIcon(item.path, 'inspector-artifact-thumb-fallback');
    if (item.previewUrl && /^(?:data:image\/|https?:\/\/|blob:)/i.test(item.previewUrl)) {
      return `<span class="inspector-artifact-thumb" data-artifact-thumb-path="${escapedPath}"><img src="${escapeInspectorHtml(
        item.previewUrl,
      )}" alt="" loading="lazy" /></span>`;
    }
    return `<span class="inspector-artifact-thumb" data-artifact-thumb-path="${escapedPath}">${fallbackIcon}</span>`;
  }
  const toneClass =
    item.kind === 'html'
      ? 'inspector-artifact-thumb--html'
      : item.kind === 'video'
        ? 'inspector-artifact-thumb--video'
        : item.kind === 'markdown' || item.kind === 'document'
          ? 'inspector-artifact-thumb--doc'
          : 'inspector-artifact-thumb--code';
  return `<span class="inspector-artifact-thumb ${toneClass}">${renderFileTypeIcon(
    item.path,
    'inspector-artifact-thumb-icon',
  )}</span>`;
}

/**
 * 渲染桌面端同窗左侧「本会话成果物列表」分栏。
 * 【规则】支持分类筛选、列表/网格切换、多选批量下载与缩略图槽位；完整路径仅作 title 提示。
 */
export function renderInspectorArtifactsPane(opts: ArtifactsPaneRenderOptions): string {
  const normActive = normalizeWorkspacePath(opts.activeFilePath);
  const query = opts.filterQuery || '';
  const category: ArtifactsCategoryFilter = opts.categoryFilter ?? 'all';
  const viewMode: ArtifactsViewMode = opts.viewMode ?? 'list';
  const selectMode = Boolean(opts.selectMode);
  const selectedNormSet = new Set((opts.selectedPaths ?? []).map((p) => normalizeWorkspacePath(p)));
  const visible = filterDeliverableRows(opts.deliverables, query, category);

  const countAll = opts.deliverables.length;
  const countImg = opts.deliverables.filter((d) => d.kind === 'image').length;
  const countDoc = opts.deliverables.filter((d) => d.kind !== 'image' && d.kind !== 'video').length;
  const countVid = opts.deliverables.filter((d) => d.kind === 'video').length;

  const categories: Array<{ id: ArtifactsCategoryFilter; label: string; count: number }> = [
    { id: 'all', label: t('inspector.artifactsCatAll'), count: countAll },
    { id: 'image', label: t('inspector.artifactsCatImage'), count: countImg },
    { id: 'doc', label: t('inspector.artifactsCatDoc'), count: countDoc },
    { id: 'video', label: t('inspector.artifactsCatVideo'), count: countVid },
  ];

  const chipsHtml =
    opts.deliverables.length > 0
      ? `<div class="inspector-artifact-chips" role="tablist" aria-label="${escapeInspectorHtml(
          t('inspector.artifactsTitle'),
        )}">
          ${categories
            .map(
              (c) => `<button type="button" class="inspector-artifact-chip ${
                category === c.id ? 'active' : ''
              }" data-artifact-category="${c.id}" aria-selected="${
                category === c.id ? 'true' : 'false'
              }"><span>${escapeInspectorHtml(c.label)}</span>${
                c.count > 0 ? `<span class="inspector-artifact-chip-num">${c.count}</span>` : ''
              }</button>`,
            )
            .join('')}
        </div>`
      : '';

  let listHtml = '';
  if (opts.deliverables.length === 0) {
    listHtml = `
      <div class="inspector-tree-status" data-testid="desktop-artifacts-empty">
        <svg class="inspector-artifacts-empty-icon" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>
        <div>${escapeInspectorHtml(t('inspector.artifactsEmpty'))}</div>
        <div class="inspector-tree-error-detail">${escapeInspectorHtml(t('inspector.artifactsEmptySub'))}</div>
      </div>
    `;
  } else if (visible.length === 0) {
    listHtml = `<div class="inspector-tree-status">${escapeInspectorHtml(t('inspector.artifactsNoMatch'))}</div>`;
  } else {
    listHtml = visible
      .map((item) => {
        const normPath = normalizeWorkspacePath(item.path);
        const isActive = Boolean(normActive) && (normActive === normPath || opts.activeFilePath === item.path);
        const isSelected = selectedNormSet.has(normPath) || (opts.selectedPaths ?? []).includes(item.path);
        const visual = renderArtifactRowVisual(item);
        const timeMeta = item.timeLabel
          ? `<span class="inspector-artifact-time" data-testid="desktop-artifact-time">${escapeInspectorHtml(
              item.timeLabel,
            )}</span>`
          : '';
        const extMeta = item.extLabel
          ? `<span class="inspector-artifact-ext">${escapeInspectorHtml(item.extLabel)}</span>`
          : '';
        const checkHtml = selectMode
          ? `<span class="inspector-artifact-check ${isSelected ? 'checked' : ''}" aria-hidden="true">${
              isSelected
                ? '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>'
                : ''
            }</span>`
          : `<span class="inspector-artifact-dl-btn" data-artifact-download="${escapeInspectorHtml(
              item.path,
            )}" role="button" tabindex="0" title="${escapeInspectorHtml(
              t('conversation.deliverableDownload'),
            )}" aria-label="${escapeInspectorHtml(
              t('conversation.deliverableDownload'),
            )}"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg></span>`;

        if (viewMode === 'grid') {
          const escapedName = escapeInspectorHtml(item.name);
          const escapedTitle = escapeInspectorHtml(item.path);
          const baseAttrs = `type="button" data-testid="desktop-artifact-row" data-artifact-file="${escapeInspectorHtml(
            item.path,
          )}" data-artifact-kind="${escapeInspectorHtml(item.kind)}" data-selected="${
            isSelected ? 'true' : 'false'
          }" title="${escapedTitle}" aria-label="${escapedName}"`;

          if (item.kind === 'image') {
            return `
            <button
              ${baseAttrs}
              class="inspector-artifact-grid-card inspector-artifact-grid-card--media ${isActive ? 'active' : ''} ${
                isSelected ? 'selected' : ''
              }"
            >
              <span class="inspector-artifact-grid-media">${visual}</span>
              <span class="inspector-artifact-grid-scrim"><span class="inspector-artifact-grid-caption">${escapedName}</span></span>
              ${checkHtml}
            </button>
          `;
          }

          if (item.kind === 'video') {
            const extPill = item.extLabel
              ? `<span class="inspector-artifact-grid-ext-pill">${escapeInspectorHtml(item.extLabel)}</span>`
              : '';
            return `
            <button
              ${baseAttrs}
              class="inspector-artifact-grid-card inspector-artifact-grid-card--media inspector-artifact-grid-card--video ${
                isActive ? 'active' : ''
              } ${isSelected ? 'selected' : ''}"
            >
              <span class="inspector-artifact-grid-media inspector-artifact-grid-media--video">
                <span class="inspector-artifact-grid-play" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg></span>
                ${extPill}
              </span>
              <span class="inspector-artifact-grid-scrim"><span class="inspector-artifact-grid-caption">${escapedName}</span></span>
              ${checkHtml}
            </button>
          `;
          }

          return `
            <button
              ${baseAttrs}
              class="inspector-artifact-grid-card inspector-artifact-grid-card--doc ${isActive ? 'active' : ''} ${
                isSelected ? 'selected' : ''
              }"
            >
              <span class="inspector-artifact-grid-doc-body">
                ${visual}
                <span class="inspector-artifact-grid-doc-name">${escapedName}</span>
              </span>
              ${checkHtml}
            </button>
          `;
        }

        return `
          <button
            type="button"
            class="inspector-tree-row inspector-tree-file inspector-artifact-row ${isActive ? 'active' : ''} ${
              isSelected ? 'selected' : ''
            }"
            data-testid="desktop-artifact-row"
            data-artifact-file="${escapeInspectorHtml(item.path)}"
            data-artifact-kind="${escapeInspectorHtml(item.kind)}"
            data-selected="${isSelected ? 'true' : 'false'}"
            title="${escapeInspectorHtml(item.path)}"
          >
            ${visual}
            <span class="inspector-artifact-row-main">
              <span class="inspector-artifact-name">${escapeInspectorHtml(item.name)}</span>
              <span class="inspector-artifact-sub">${extMeta}${timeMeta}</span>
            </span>
            ${checkHtml}
          </button>
        `;
      })
      .join('');
  }

  const selectedCount = visible.filter(
    (item) =>
      selectedNormSet.has(normalizeWorkspacePath(item.path)) || (opts.selectedPaths ?? []).includes(item.path),
  ).length;
  const allVisibleSelected = visible.length > 0 && selectedCount === visible.length;
  const batchBarHtml = selectMode
    ? `<div class="inspector-artifacts-batch-bar" data-testid="desktop-artifacts-batch-bar">
         <button type="button" id="btn-artifacts-select-all" class="inspector-artifacts-batch-link">
           ${escapeInspectorHtml(
             allVisibleSelected ? t('inspector.artifactsClearSelect') : t('inspector.artifactsSelectAll'),
           )}
         </button>
         <span class="inspector-artifacts-batch-count">${escapeInspectorHtml(
           t('inspector.artifactsSelectedCount', { count: String(selectedCount) }),
         )}</span>
         <button type="button" id="btn-artifacts-batch-download" class="inspector-artifacts-batch-btn" ${
           selectedCount === 0 ? 'disabled' : ''
         }>
           ${escapeInspectorHtml(t('inspector.artifactsBatchDownload', { count: String(selectedCount) }))}
         </button>
       </div>`
    : '';

  const listClass =
    viewMode === 'grid'
      ? 'inspector-tree-list inspector-artifacts-grid'
      : 'inspector-tree-list inspector-artifacts-list';

  const isEmptyDeliverables = opts.deliverables.length === 0;
  const headerActionsHtml = isEmptyDeliverables
    ? `
          <button type="button" id="btn-file-tree-toggle" class="icon-btn" title="${t('inspector.fileTreeCollapse')}">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="9" y1="3" x2="9" y2="21"/></svg>
          </button>`
    : `
          <span class="inspector-artifact-count">${opts.deliverables.length}</span>
          <button type="button" id="btn-artifacts-select-mode" data-testid="desktop-artifacts-select-toggle" class="icon-btn ${
            selectMode ? 'active' : ''
          }" title="${escapeInspectorHtml(t('inspector.artifactsSelectMode'))}" aria-pressed="${
            selectMode ? 'true' : 'false'
          }">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>
          </button>
          <button type="button" id="btn-artifacts-view-mode" data-testid="desktop-artifacts-view-toggle" class="icon-btn" title="${escapeInspectorHtml(
            viewMode === 'list' ? t('inspector.artifactsViewGrid') : t('inspector.artifactsViewList'),
          )}">
            ${
              viewMode === 'list'
                ? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>'
                : '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>'
            }
          </button>
          <button type="button" id="btn-file-tree-toggle" class="icon-btn" title="${t('inspector.fileTreeCollapse')}">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="9" y1="3" x2="9" y2="21"/></svg>
          </button>`;

  const searchBarHtml = isEmptyDeliverables
    ? ''
    : `
      <div class="inspector-tree-search-wrap">
        <div class="inspector-tree-search-box">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="inspector-tree-search-icon"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input id="inspector-artifacts-filter-input" class="inspector-tree-filter-input" type="text" placeholder="${escapeInspectorHtml(t('inspector.artifactsFilterPlaceholder'))}" value="${escapeInspectorHtml(query)}" autocomplete="off" spellcheck="false" />
        </div>
      </div>`;

  return `
    <div class="inspector-file-tree-pane inspector-artifacts-pane" data-testid="desktop-artifacts-pane" data-empty="${isEmptyDeliverables ? 'true' : 'false'}" data-view-mode="${viewMode}" data-select-mode="${
      selectMode ? 'true' : 'false'
    }">
      <div class="inspector-tree-header">
        <div class="inspector-tree-title" title="${escapeInspectorHtml(t('inspector.artifactsTitle'))}">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink: 0; opacity: 0.75;"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>
          <span class="inspector-tree-title-text">${escapeInspectorHtml(t('inspector.artifactsTitle'))}</span>
        </div>
        <div class="inspector-tree-actions">${headerActionsHtml}</div>
      </div>

      ${searchBarHtml}

      ${chipsHtml}

      <div class="${listClass}" role="list" data-testid="desktop-artifacts-list" aria-label="${escapeInspectorHtml(t('inspector.artifactsTitle'))}">
        ${listHtml}
      </div>

      ${batchBarHtml}
    </div>
  `;
}
