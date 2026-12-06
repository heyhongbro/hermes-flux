/**
 * 回合附件顺序读取与上传协同服务（Turn Attachment Uploader）
 *
 * 【设计意图 (Why)】
 *   1. 为桌面端与移动端（Android/iOS Capacitor WebView）统一实现“选定即轻量暂存 File 句柄、
 *      发送时逐个流式编码并串行上传”的附件管线，避免在拾取阶段把多个 10~50MB 文件同时转成
 *      Base64 字符串塞爆移动端 WebView 内存；
 *   2. 严格串联「读取 -> `image.attach_bytes` / `file.attach` -> 收集网关返回的 `ref_text`」，
 *      全部成功后再拼装 `prompt.submit` 文本清单，杜绝过去 `file.attach` 跳过或失败后仍向网关
 *      发送假附件清单导致 Hermes 提示“未收到文件”的静默丢包缺陷。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 大文件上传超过 5 秒会跨越默认 RPC/心跳看门狗窗口：每完成一个附件必须立即调用
 *      `onFileUploaded` 喂养回合看门狗；
 *   2. 上传循环内部每个 `await` 前后必须检查 `shouldAbort()`：一旦用户点击停止生成或网关断连切换，
 *      立即终止剩余文件读取与上传，严禁覆盖已切换会话的状态；
 *   3. 任意附件读取或网关挂载失败（包括返回 `attached: false` 或缺少可读数据源）必须 Fail-Fast 中止，
 *      绝不降级继续发送无实体内容的提示词。
 *
 * 【约束与规则 (Rules)】
 *   - 仅依赖 `@hermes-flux/core`、`@hermes-flux/ui` 与同层纯辅助模块 `inputAttachmentPicker`；
 *   - 严禁使用 `as any` / `: any`；每个大文件 `dataUrl` 严格限制在单次迭代块级作用域内以便及时 GC。
 */

import type {
  AttachedImageResult,
  FileAttachResult,
  MessageAttachmentItem,
} from '@hermes-flux/core';
import type { InputAttachmentItem } from '@hermes-flux/ui';
import { readFileAsDataUrlStrict } from '../events/inputAttachmentPicker.js';

export interface AttachmentRpcCaller {
  call<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T>;
}

export interface UploadTurnAttachmentsOptions {
  attachments: readonly InputAttachmentItem[];
  client: AttachmentRpcCaller;
  liveId: string;
  profile?: string;
  shouldAbort: () => boolean;
  onFileUploaded?: () => void;
  readFileAsDataUrl?: (file: File) => Promise<string>;
}

export type UploadTurnAttachmentsOutcome =
  | { status: 'ok'; manifestAttachments: MessageAttachmentItem[] }
  | { status: 'aborted' }
  | { status: 'failed'; failedName: string; error: unknown };

function extractBase64Segment(dataUrl: string): string {
  const commaIdx = dataUrl.indexOf(',');
  return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '';
}

function toBaseManifestItem(att: InputAttachmentItem, refText?: string): MessageAttachmentItem {
  return {
    id: att.id,
    name: att.name,
    ...(att.label ? { label: att.label } : {}),
    type: att.type,
    ...(att.previewUrl ? { previewUrl: att.previewUrl } : {}),
    ...(typeof att.sizeBytes === 'number' ? { sizeBytes: att.sizeBytes } : {}),
    ...(refText ? { refText } : {}),
  };
}

/**
 * 串行读取并上传本轮待发附件，返回携带 `refText` 的权威清单。
 */
export async function uploadTurnAttachments(
  options: UploadTurnAttachmentsOptions,
): Promise<UploadTurnAttachmentsOutcome> {
  const {
    attachments,
    client,
    liveId,
    profile,
    shouldAbort,
    onFileUploaded,
    readFileAsDataUrl = readFileAsDataUrlStrict,
  } = options;

  const manifestAttachments: MessageAttachmentItem[] = [];
  if (attachments.length === 0) {
    return { status: 'ok', manifestAttachments };
  }

  for (const att of attachments) {
    if (shouldAbort()) {
      return { status: 'aborted' };
    }

    try {
      if (att.type === 'image') {
        let base64Data = att.previewUrl?.startsWith('data:') ? extractBase64Segment(att.previewUrl) : '';
        if (!base64Data && att.rawFile) {
          const dataUrl = await readFileAsDataUrl(att.rawFile);
          if (shouldAbort()) return { status: 'aborted' };
          base64Data = extractBase64Segment(dataUrl);
        }
        if (!base64Data) {
          return { status: 'failed', failedName: att.name, error: new Error('Missing image data') };
        }

        const res = await client.call<AttachedImageResult>('image.attach_bytes', {
          session_id: liveId,
          ...(profile ? { profile } : {}),
          content_base64: base64Data,
          filename: att.name,
        });
        if (shouldAbort()) return { status: 'aborted' };
        if (res && res.attached === false) {
          return {
            status: 'failed',
            failedName: att.name,
            error: new Error(res.message || 'Gateway rejected image attachment'),
          };
        }
        manifestAttachments.push(toBaseManifestItem(att));
      } else {
        let res: FileAttachResult | undefined;
        {
          let dataUrl = '';
          if (att.contentBase64) {
            dataUrl = att.contentBase64.startsWith('data:')
              ? att.contentBase64
              : `data:application/octet-stream;base64,${att.contentBase64}`;
          } else if (att.rawFile) {
            dataUrl = await readFileAsDataUrl(att.rawFile);
            if (shouldAbort()) return { status: 'aborted' };
          }

          if (!dataUrl && !att.filePath) {
            return {
              status: 'failed',
              failedName: att.name,
              error: new Error('Missing readable file data'),
            };
          }

          res = await client.call<FileAttachResult>('file.attach', {
            session_id: liveId,
            profile: profile || undefined,
            name: att.name,
            ...(dataUrl ? { data_url: dataUrl } : { path: att.filePath }),
          });
        }
        if (shouldAbort()) return { status: 'aborted' };
        if (res && res.attached === false) {
          return {
            status: 'failed',
            failedName: att.name,
            error: new Error('Gateway rejected file attachment'),
          };
        }

        const refText = typeof res?.ref_text === 'string' && res.ref_text.trim() ? res.ref_text.trim() : undefined;
        manifestAttachments.push(toBaseManifestItem(att, refText));
      }

      onFileUploaded?.();
    } catch (error) {
      if (shouldAbort()) {
        return { status: 'aborted' };
      }
      return { status: 'failed', failedName: att.name, error };
    }
  }

  return { status: 'ok', manifestAttachments };
}
