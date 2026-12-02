/**
 * 跨端成果物统一列表视图模型 (packages/ui/src/lib/deliverableViewModel.ts)
 *
 * 【设计意图 (Why)】
 *   依据 AGENTS.md「UI 高度抽象与组件复用」铁律：
 *   桌面端右侧「成果物侧边栏」与移动端「成果物 Tab」严禁各自拼接文件名、格式徽标或路径；
 *   统一经由本视图模型将 `DeliverableItem` 映射为“纯文件名 + 24px 类型图标/缩略图 + 短格式徽标”，
 *   确保两端渲染结构与口径 100% 同源、完整路径仅沉淀于悬停提示与打开动作。
 */

import { extractPathBasename, type DeliverableItem, type DeliverableKind } from '@hermes-flux/core';

export interface DeliverableListRowVM {
  id: string;
  /** 仅包含文件basename，严禁拼接父目录前缀 */
  name: string;
  /** 完整物理路径 / 媒体 URL，供 hover tooltip 与预览打开动作使用 */
  path: string;
  kind: DeliverableKind;
  /** 短格式徽标，如 HTML / MD / PNG / JPG / SVG / MP4 / PDF / FILE */
  extLabel: string;
  /** 兼容移动端 MobileInspectorArtifactItem 的类型标识 */
  type: string;
  size: string;
  modifiedAt?: number;
  timeLabel?: string;
  previewUrl?: string;
  gatewayId?: string;
}

/**
 * 格式化成果物编辑/创建时间（同一年份显示 `MM-DD HH:mm`，跨年显示 `YYYY-MM-DD HH:mm`）。
 */
export function formatDeliverableTime(
  modifiedAt?: number,
  fallbackLabel?: string,
  now: Date = new Date(),
): string {
  if (typeof modifiedAt === 'number' && Number.isFinite(modifiedAt) && modifiedAt > 0) {
    const ms = modifiedAt > 1e11 ? modifiedAt : modifiedAt * 1000;
    const date = new Date(ms);
    if (Number.isFinite(date.getTime())) {
      const mm = String(date.getMonth() + 1).padStart(2, '0');
      const dd = String(date.getDate()).padStart(2, '0');
      const hh = String(date.getHours()).padStart(2, '0');
      const min = String(date.getMinutes()).padStart(2, '0');
      if (date.getFullYear() === now.getFullYear()) {
        return `${mm}-${dd} ${hh}:${min}`;
      }
      return `${date.getFullYear()}-${mm}-${dd} ${hh}:${min}`;
    }
  }
  return (fallbackLabel || '').trim();
}

/**
 * 统一规范化短格式徽标文案。
 */
export function formatDeliverableExtLabel(nameOrPath: string, kind: DeliverableKind): string {
  const clean = (nameOrPath || '').split(/[?#]/)[0].trim();
  if (clean && !clean.startsWith('data:')) {
    const base = extractPathBasename(clean);
    const dotIdx = base.lastIndexOf('.');
    if (dotIdx > 0) {
      const ext = base.slice(dotIdx + 1).toLowerCase();
      if (ext === 'htm' || ext === 'html') return 'HTML';
      if (ext === 'md' || ext === 'markdown' || ext === 'mdx') return 'MD';
      if (ext === 'jpeg') return 'JPG';
      if (ext.length <= 6) return ext.toUpperCase();
    }
  }
  switch (kind) {
    case 'image':
      return 'IMG';
    case 'video':
      return 'VIDEO';
    case 'html':
      return 'HTML';
    case 'markdown':
      return 'MD';
    case 'document':
      return 'DOC';
    default:
      return 'FILE';
  }
}

/**
 * 提取干净的纯文件名（用于正文小卡片、桌面成果物侧边栏、移动端成果物列表）。
 */
export function resolveDeliverableDisplayName(pathOrName: string, fallback = 'file'): string {
  const raw = (pathOrName || '').trim();
  if (!raw) return fallback;
  if (raw.startsWith('data:')) return fallback;
  const clean = raw.split(/[?#]/)[0].replace(/\\/g, '/').replace(/\/+$/, '');
  const base = clean.split('/').pop() || clean;
  return base || fallback;
}

/**
 * 将核心领域 `DeliverableItem[]` 映射为桌面与移动端共用的统一成果物行模型。
 */
export function buildDeliverableListItems(
  items: readonly DeliverableItem[],
  now: Date = new Date(),
): DeliverableListRowVM[] {
  return items.map((item) => {
    const displayName = resolveDeliverableDisplayName(item.path, item.name || 'file');
    const extLabel = formatDeliverableExtLabel(displayName, item.kind);
    const timeLabel = formatDeliverableTime(item.modifiedAt, item.timestampLabel, now);
    return {
      id: item.id,
      name: displayName,
      path: item.path,
      kind: item.kind,
      extLabel,
      type: extLabel,
      size: '',
      ...(item.modifiedAt !== undefined ? { modifiedAt: item.modifiedAt } : {}),
      ...(timeLabel ? { timeLabel } : {}),
      ...(item.previewUrl ? { previewUrl: item.previewUrl } : {}),
      ...(item.gatewayId ? { gatewayId: item.gatewayId } : {}),
    };
  });
}
