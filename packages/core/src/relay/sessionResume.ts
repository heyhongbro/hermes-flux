export interface RelaySessionEvent {
  readonly seq: number;
  readonly eventId?: string;
  readonly kind?: string;
  readonly payload?: unknown;
}

export interface SessionEventsSinceClientLike {
  fetchSessionEventsSince(query: {
    sessionId: string;
    profile?: string;
    cursor: number;
  }): Promise<{ events: readonly RelaySessionEvent[] }>;
}

/**
 * 跨 POP 迁流或重连后，将断线期间的 `session.events.since` 增量事件与本地流合并：
 * 严格按 `seq` 升序排列并按 `seq` / `eventId` 去重，确保零丢帧、零重复气泡。
 */
export function mergeSessionEventsSince(
  existingEvents: readonly RelaySessionEvent[],
  fetchedEvents: readonly RelaySessionEvent[],
): RelaySessionEvent[] {
  const bySeq = new Map<number, RelaySessionEvent>();
  const seenIds = new Set<string>();

  for (const ev of existingEvents) {
    bySeq.set(ev.seq, ev);
    if (ev.eventId) seenIds.add(ev.eventId);
  }
  for (const ev of fetchedEvents) {
    if (ev.eventId && seenIds.has(ev.eventId)) continue;
    if (!bySeq.has(ev.seq)) {
      bySeq.set(ev.seq, ev);
      if (ev.eventId) seenIds.add(ev.eventId);
    }
  }

  return Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq);
}

export async function resumeSessionAfterMigration(opts: {
  client: SessionEventsSinceClientLike;
  sessionId: string;
  profile?: string;
  lastCursor: number;
  existingEvents: readonly RelaySessionEvent[];
}): Promise<RelaySessionEvent[]> {
  const res = await opts.client.fetchSessionEventsSince({
    sessionId: opts.sessionId,
    ...(opts.profile ? { profile: opts.profile } : {}),
    cursor: opts.lastCursor,
  });
  return mergeSessionEventsSince(opts.existingEvents, res.events);
}
