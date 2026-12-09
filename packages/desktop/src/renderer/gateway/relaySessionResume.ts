import {
  isRelaySyntheticUrl,
  resumeSessionAfterMigration,
  type RelaySessionEvent,
  type SessionEventsSinceClientLike,
} from '@hermes-flux/core';

export interface RawSessionEventsClient {
  fetchSessionEventsSince(query: {
    sessionId: string;
    profile?: string;
    cursor: number;
  }): Promise<{ events: readonly (RelaySessionEvent | Record<string, unknown>)[] }>;
}

export interface RelaySessionResumeDeps {
  readonly getGatewayUrl: () => string | undefined;
  readonly getActiveSessionId: () => string | undefined;
  readonly getActiveProfile?: () => string | undefined;
  readonly getClient: () => RawSessionEventsClient | null | undefined;
  readonly onMergedEvents?: (sessionId: string, merged: readonly RelaySessionEvent[]) => void;
}

export interface RelaySessionResumeCoordinator {
  recordEvent(sessionId: string, event: RelaySessionEvent): void;
  getLastCursor(sessionId: string): number;
  getEvents(sessionId: string): readonly RelaySessionEvent[];
  resumeIfRelayReconnected(sessionId?: string): Promise<RelaySessionEvent[] | null>;
}

function normalizeRawSessionEvent(raw: RelaySessionEvent | Record<string, unknown>): RelaySessionEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const rawSeq = rec.seq;
  if (typeof rawSeq !== 'number' || !Number.isFinite(rawSeq)) return null;
  const eventId =
    typeof rec.eventId === 'string'
      ? rec.eventId
      : typeof rec.event_id === 'string'
        ? rec.event_id
        : undefined;
  const kind = typeof rec.kind === 'string' ? rec.kind : undefined;
  return {
    seq: rawSeq,
    ...(eventId ? { eventId } : {}),
    ...(kind ? { kind } : {}),
    ...('payload' in rec ? { payload: rec.payload } : {}),
  };
}

/**
 * Relay 断连/跨 POP 迁流重连后的增量事件续传协调器：
 * 通过 `session.events.since` 拉取并按 `seq` / `eventId` 去重合并，确保零丢帧、零重复气泡。
 */
export function createRelaySessionResumeCoordinator(
  deps: RelaySessionResumeDeps,
): RelaySessionResumeCoordinator {
  const eventsBySession = new Map<string, RelaySessionEvent[]>();
  const cursorBySession = new Map<string, number>();

  return {
    recordEvent(sessionId: string, event: RelaySessionEvent): void {
      const sid = sessionId.trim();
      if (!sid || !Number.isFinite(event.seq)) return;
      const prev = eventsBySession.get(sid) ?? [];
      const next = [...prev, event];
      eventsBySession.set(sid, next.slice(-500));
      const cur = cursorBySession.get(sid) ?? 0;
      if (event.seq > cur) {
        cursorBySession.set(sid, event.seq);
      }
    },

    getLastCursor(sessionId: string): number {
      return cursorBySession.get(sessionId.trim()) ?? 0;
    },

    getEvents(sessionId: string): readonly RelaySessionEvent[] {
      return eventsBySession.get(sessionId.trim()) ?? [];
    },

    async resumeIfRelayReconnected(explicitSessionId?: string): Promise<RelaySessionEvent[] | null> {
      const gatewayUrl = deps.getGatewayUrl();
      if (!isRelaySyntheticUrl(gatewayUrl)) {
        return null;
      }
      const sid = (explicitSessionId ?? deps.getActiveSessionId() ?? '').trim();
      const client = deps.getClient();
      if (!sid || !client || typeof client.fetchSessionEventsSince !== 'function') {
        return null;
      }
      const existingEvents = eventsBySession.get(sid) ?? [];
      const lastCursor = cursorBySession.get(sid) ?? 0;
      const adaptedClient: SessionEventsSinceClientLike = {
        async fetchSessionEventsSince(query) {
          const res = await client.fetchSessionEventsSince(query);
          const normalized: RelaySessionEvent[] = [];
          for (const item of res.events ?? []) {
            const ev = normalizeRawSessionEvent(item);
            if (ev) normalized.push(ev);
          }
          return { events: normalized };
        },
      };
      const merged = await resumeSessionAfterMigration({
        client: adaptedClient,
        sessionId: sid,
        profile: deps.getActiveProfile?.(),
        lastCursor,
        existingEvents,
      });
      eventsBySession.set(sid, merged.slice(-500));
      const maxSeq = merged.reduce((acc, ev) => (ev.seq > acc ? ev.seq : acc), lastCursor);
      cursorBySession.set(sid, maxSeq);
      deps.onMergedEvents?.(sid, merged);
      return merged;
    },
  };
}

export function createForegroundRelayResumeHook(opts: {
  readonly getState: () => { readonly gatewayUrl?: string; readonly activeSessionId?: string; readonly profileName?: string };
  readonly getClient: () => RawSessionEventsClient | null | undefined;
}): (sessionId: string) => Promise<RelaySessionEvent[] | null> {
  const coordinator = createRelaySessionResumeCoordinator({
    getGatewayUrl: () => opts.getState().gatewayUrl,
    getActiveSessionId: () => opts.getState().activeSessionId,
    getActiveProfile: () => opts.getState().profileName,
    getClient: opts.getClient,
  });
  return (sessionId: string) => coordinator.resumeIfRelayReconnected(sessionId);
}
