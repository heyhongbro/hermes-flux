/**
 * 输入舱附件拾取与 DataURL 编码读取辅助（Input Attachment Picker Helpers）
 *
 * 【设计意图 (Why)】
 *   将浏览器原生文件选择弹窗与 FileReader DataURL 预读编码逻辑从 inputDockController 中拆出，
 *   降低单文件复杂度并保持输入舱交互控制器的高内聚与可测性。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 图片超出 10MB 时必须立即告警并跳过；非图片放宽至 50MB 并在拾取阶段仅暂存轻量 File 句柄，
 *      发送时再逐个读取并流式挂载（避免在移动端 WebView 内存内同时持有多个超大 Base64 字符串）；
 *   2. 隐藏 `<input type="file">` 无论选定或取消都必须先快照 `File[]` 再清理旧节点与自身 DOM。
 *
 * 【约束与规则 (Rules)】
 *   仅依赖 @hermes-flux/core 与 @hermes-flux/ui 纯导出，严禁反向依赖宿主控制器。
 */

import { inferAttachmentType } from '@hermes-flux/core';
import type { InputAttachmentItem } from '@hermes-flux/ui';

export const MAX_IMAGE_SIZE = 10 * 1024 * 1024; // 10MB
export const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50MB
const ATTACHMENT_PICKER_ATTR = 'data-flux-attachment-picker';

/**
 * 严格将 File/Blob 读取为完整 DataURL（读取失败或缺失 FileReader 时显式拒绝，绝不静默返回空串）。
 */
export function readFileAsDataUrlStrict(targetFile: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    if (typeof FileReader === 'undefined') {
      reject(new Error('FileReader is unavailable'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const raw = typeof reader.result === 'string' ? reader.result : '';
      if (!raw) {
        reject(new Error('Failed to read file data'));
        return;
      }
      if (raw === 'data:' || targetFile.size === 0) {
        const mime = (targetFile.type || '').trim() || 'application/octet-stream';
        resolve(raw === 'data:' ? `data:${mime};base64,` : raw);
        return;
      }
      resolve(raw);
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read file'));
    reader.readAsDataURL(targetFile);
  });
}

function readImagePreviewAsDataUrl(targetFile: File): Promise<string> {
  return readFileAsDataUrlStrict(targetFile).catch(() => '');
}

/**
 * 将 FileList 或 File[] 转换为统一输入舱附件列表（图片 >10MB 与文件 >50MB 分别触发单次告警并跳过）。
 */
export async function buildInputAttachmentsFromFiles(
  fileList: FileList | File[],
  existingAttachments: readonly InputAttachmentItem[],
  onImageTooLarge: () => void,
  onFileTooLarge?: () => void,
): Promise<InputAttachmentItem[]> {
  const files = Array.from(fileList);
  if (files.length === 0) return [];

  let imgIndex = existingAttachments.filter((a) => a.type === 'image').length;
  let docIndex = existingAttachments.filter((a) => a.type !== 'image').length;
  let imageOversizeNotified = false;
  let fileOversizeNotified = false;
  const newItems: InputAttachmentItem[] = [];

  for (const file of files) {
    const attType = inferAttachmentType(file.name, file.type);
    const isImg = attType === 'image';
    if (isImg) {
      if (file.size > MAX_IMAGE_SIZE) {
        if (!imageOversizeNotified) {
          imageOversizeNotified = true;
          onImageTooLarge();
        }
        continue;
      }
      imgIndex++;
      const previewUrl = await readImagePreviewAsDataUrl(file);
      newItems.push({
        id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: file.name || `image_${imgIndex}.png`,
        label: `Image ${imgIndex}`,
        type: 'image',
        previewUrl,
        sizeBytes: file.size,
        rawFile: file,
      });
    } else {
      if (file.size > MAX_FILE_SIZE) {
        if (!fileOversizeNotified) {
          fileOversizeNotified = true;
          onFileTooLarge?.();
        }
        continue;
      }
      docIndex++;
      newItems.push({
        id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: file.name || `file_${docIndex}`,
        label: `Doc ${docIndex}`,
        type: attType,
        sizeBytes: file.size,
        rawFile: file,
      });
    }
  }

  return newItems;
}

/**
 * 唤起浏览器原生多选文件弹窗，并在确认选定后回传快照 File[]。
 */
export function openBrowserAttachmentPicker(onPicked: (files: FileList | File[]) => void): void {
  if (typeof document === 'undefined' || !document.body) return;
  // Android WebView 部分机型按系统返回取消选文件时不触发 oncancel，新建前先清掉残留节点。
  const stalePickers = document.body.querySelectorAll?.(`input[${ATTACHMENT_PICKER_ATTR}="true"]`);
  if (stalePickers) {
    for (const stale of Array.from(stalePickers)) {
      stale.parentNode?.removeChild(stale);
    }
  }

  const inp = document.createElement('input');
  inp.type = 'file';
  inp.multiple = true;
  inp.setAttribute?.(ATTACHMENT_PICKER_ATTR, 'true');
  inp.style.cssText = 'position:fixed;opacity:0;pointer-events:none;width:0;height:0;';
  const cleanup = (): void => {
    inp.onchange = null;
    inp.oncancel = null;
    if (inp.parentNode) inp.parentNode.removeChild(inp);
  };
  inp.onchange = () => {
    // 必须先快照再清理 <input>，防止部分 Chromium/WebView 卸载节点后清空动态 FileList。
    const picked = inp.files ? Array.from(inp.files) : [];
    cleanup();
    if (picked.length > 0) {
      onPicked(picked);
    }
  };
  inp.oncancel = cleanup;
  document.body.appendChild(inp);
  inp.click();
}
