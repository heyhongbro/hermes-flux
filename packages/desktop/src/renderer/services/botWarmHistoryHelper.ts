import {
  cleanMessageSnippet,
  normalizeTimestamp,
  projectDisplay,
  type SessionMessageRecord,
} from '@hermes-flux/core';

export interface WarmMessageSummary {
  readonly latestVisible?: { readonly preview: string; readonly timestamp: number };
  readonly maxRawTs: number;
  readonly nonUserPreviews: ReadonlySet<string>;
  readonly nonUserTimestamps: ReadonlySet<number>;
}

function readRawMessageText(msg: SessionMessageRecord): { text: string; displayContent?: string } {
  const rec = msg as Record<string, unknown>;
  const displayContent = typeof rec.display_content === 'string' && rec.display_content.length > 0
    ? rec.display_content
    : undefined;
  const parts = Array.isArray(rec.parts) ? (rec.parts as Array<{ type?: string; text?: string }>) : [];
  const textPart = parts.find((pt) => pt?.type === 'text' && typeof pt.text === 'string' && pt.text.trim().length > 0);
  if (textPart?.text) {
    return { text: textPart.text, displayContent };
  }
  if (typeof rec.text === 'string' && rec.text.length > 0) {
    return { text: rec.text, displayContent };
  }
  if (typeof rec.content === 'string' && rec.content.length > 0) {
    return { text: rec.content, displayContent };
  }
  if (Array.isArray(rec.content)) {
    const joined = (rec.content as Array<{ type?: string; text?: string }>)
      .filter((pt) => pt && (pt.type === 'text' || pt.type === undefined) && typeof pt.text === 'string')
      .map((pt) => pt.text!)
      .join('\n')
      .trim();
    if (joined) return { text: joined, displayContent };
  }
  const thought = typeof rec.thinking === 'string' && rec.thinking.trim()
    ? rec.thinking
    : typeof rec.thought === 'string' && rec.thought.trim()
      ? rec.thought
      : '';
  return { text: thought, displayContent };
}

const MAX_FUTURE_SKEW_MS = 24 * 60 * 60 * 1000;

function readMessageTimestampMs(rec: Record<string, unknown>): number {
  const candidates = [rec.created_at, rec.timestamp, rec.rawTimestamp];
  const nowLimit = Date.now() + MAX_FUTURE_SKEW_MS;
  for (const raw of candidates) {
    if (typeof raw !== 'number' && typeof raw !== 'string') continue;
    const ms = normalizeTimestamp(raw, 0);
    if (ms > 0 && ms <= nowLimit) return ms;
  }
  return 0;
}

/**
 * 从 `fetchSessionMessages(..., { order: 'latest' })` 原始列表中提取最新真实对话摘要与检查水位。
 * Hermes 的 `order=latest` 返回的是按时间正序排列的最近 N 条，因此需从末尾倒序扫描。
 */
export function extractWarmMessageSummary(messages: readonly SessionMessageRecord[]): WarmMessageSummary {
  let maxRawTs = 0;
  let bestVisibleTs = 0;
  let bestVisiblePreview = '';
  const nonUserPreviews = new Set<string>();
  const nonUserTimestamps = new Set<number>();

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const raw = messages[i];
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as Record<string, unknown>;
    const numTs = readMessageTimestampMs(rec);
    if (numTs > maxRawTs) maxRawTs = numTs;

    const role = typeof rec.role === 'string' ? rec.role.toLowerCase() : '';
    const rowKind = typeof rec.row_kind === 'string' ? rec.row_kind.toLowerCase() : '';
    const extracted = readRawMessageText(raw);
    const projected = projectDisplay({
      role: rec.role,
      displayKind: rec.display_kind ?? rec.displayKind,
      displayContent: extracted.displayContent,
      text: extracted.text,
      content: rec.content,
      metadata: rec.display_metadata ?? rec.displayMetadata,
    });
    const cleanText = cleanMessageSnippet(projected.text);

    if (role === 'tool' || role === 'function' || role === 'system' || rowKind === 'compaction' || projected.kind !== 'user') {
      if (cleanText) nonUserPreviews.add(cleanText);
      if (numTs > 0) nonUserTimestamps.add(numTs);
      continue;
    }

    if (!cleanText) continue;
    if (!bestVisiblePreview || (numTs > 0 && numTs > bestVisibleTs)) {
      bestVisiblePreview = cleanText;
      bestVisibleTs = numTs;
    }
  }

  return {
    ...(bestVisiblePreview ? { latestVisible: { preview: bestVisiblePreview, timestamp: bestVisibleTs } } : {}),
    maxRawTs,
    nonUserPreviews,
    nonUserTimestamps,
  };
}
