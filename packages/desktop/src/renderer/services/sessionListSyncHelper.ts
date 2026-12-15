/**
 * 会话槽位对账同步辅助器 (从 sessionOperationService 抽离以控单文件规模)。
 */

import {
  type AgentProfile,
  type HermesGatewayClient,
  type NormalizedSession,
  SessionListGeneration,
  normalizeOrgProfileName,
  preserveRunningActivity,
  reconcileSessionList,
} from '@hermes-flux/core';
import { resolveScopedEntityRuntimeKey, type AppState } from '../state/appState.js';

export function sessionCompositeKey(session: { id: string; botName?: string }): string {
  return `${normalizeOrgProfileName(session.botName)}::${session.id}`;
}

export interface FetchSlotSessionsDeps {
  readonly sessionListGeneration: unknown;
  readonly activeRunningSessionIds: Set<string>;
  readonly sessionPreviewCache?: Map<string, { lastActive: number; text: string; botName?: string }>;
  readonly setSlotProfiles?: (gatewayId: string, profiles: AgentProfile[]) => void;
  readonly formatSessionTime?: (timestamp: number) => string;
  readonly resolveAgentAvatar?: (name: string, gatewayId?: string) => string;
  readonly logSessionWarn?: (msg: string, meta?: Record<string, unknown>) => void;
  readonly logSessionDebug?: (msg: string, meta?: Record<string, unknown>) => void;
}

export async function fetchSlotSessionsReconciled(
  deps: FetchSlotSessionsDeps,
  client: HermesGatewayClient,
  state: AppState,
  gw: string | undefined,
  previousSessions: readonly NormalizedSession[],
  currentGen: number,
): Promise<{
  sessions: NormalizedSession[];
  pendingIds: string[];
  authoritative: boolean;
  aborted: boolean;
}> {
  let slotProfiles = state.profiles.filter((p) => !gw || !p.gatewayId || p.gatewayId === gw);
  if (slotProfiles.length === 0) {
    try {
      const listed = await client.listProfiles();
      slotProfiles = listed;
      if (gw && deps.setSlotProfiles) {
        deps.setSlotProfiles(gw, listed);
      } else if (state.profiles.length === 0) {
        state.profiles = listed;
        state.profilesPhase = 'ready';
      }
    // gate-degrade: 会话列表内联 Profile 拉取失败降级到后续主刷新
    } catch {}
  }

  const targetProfiles = new Set<string>(['default']);
  if (state.profileName && (!gw || (state.gatewayCount ?? 1) < 2 || gw === state.activeGatewayId)) {
    targetProfiles.add(state.profileName);
  }
  for (const p of slotProfiles) {
    if (p.name) targetProfiles.add(p.name);
  }

  const profileMap = new Map<string, AgentProfile>();
  for (const p of slotProfiles) {
    profileMap.set(p.name, p);
  }

  const results = await Promise.allSettled(
    Array.from(targetProfiles).map(async (profName) => {
      const outcome = await client.listSessions(profName, 100);
      if (!outcome.ok || !outcome.sessions) {
        return { ok: false, profile: profName, error: outcome.error ?? 'unknown error', sessions: [] as NormalizedSession[] };
      }
      const prof = profileMap.get(profName);
      const sessions = outcome.sessions.map((s) => {
        const botName = s.botName || profName;
        const matchingProfile = profileMap.get(botName) || prof;
        const timeWithDate = (deps.formatSessionTime ? deps.formatSessionTime(s.timestamp) : '') || s.time;
        const resolvedAvatar =
          matchingProfile?.avatar ||
          (deps.resolveAgentAvatar ? deps.resolveAgentAvatar(botName, gw) || deps.resolveAgentAvatar(profName, gw) : '') ||
          '';
        return {
          ...s,
          ...(gw ? { gatewayId: gw } : {}),
          time: timeWithDate,
          botName,
          botDisplayName: matchingProfile?.displayName || botName,
          botAvatar: resolvedAvatar,
        };
      });
      return { ok: true, profile: profName, error: '', sessions };
    }),
  );

  if (deps.sessionListGeneration instanceof SessionListGeneration && !deps.sessionListGeneration.mayCommit(currentGen)) {
    return { sessions: [], pendingIds: state.pendingSessionIds, authoritative: false, aborted: true };
  }

  const settled = results.map((r) =>
    r.status === 'fulfilled'
      ? r.value
      : { ok: false, profile: 'unknown', error: String(r.reason), sessions: [] as NormalizedSession[] },
  );
  const authoritative = settled.every((r) => r.ok);

  if (!authoritative) {
    deps.logSessionWarn?.('session list partially failed', {
      gatewayId: gw ?? '',
      profiles: settled.filter((r) => !r.ok).map((r) => ({ profile: r.profile, error: r.error })),
    });
  }

  const reconciled = reconcileSessionList({
    previous: [...previousSessions],
    fetched: settled.flatMap((r) => r.sessions),
    authoritative,
    pendingIds: state.pendingSessionIds,
    profileName: state.profileName,
  });

  let nextSessions = reconciled.sessions;
  if (deps.activeRunningSessionIds.size > 0) {
    nextSessions = preserveRunningActivity(nextSessions, [...previousSessions], deps.activeRunningSessionIds);
  }

  if (reconciled.dropped.length > 0) {
    deps.logSessionDebug?.('session dedupe report', {
      dropped: reconciled.dropped.length,
      samples: reconciled.dropped.slice(0, 5),
    });
  }
  if (reconciled.pruned.length > 0) {
    deps.logSessionDebug?.('session superseded by authority', {
      pruned: reconciled.pruned.length,
      samples: reconciled.pruned.slice(0, 5),
    });
  }

  if (deps.sessionPreviewCache) {
    for (const s of nextSessions) {
      const scopedPrevKey = resolveScopedEntityRuntimeKey(s.id, s.gatewayId ?? gw);
      const cachedPrev =
        deps.sessionPreviewCache.get(scopedPrevKey) ?? deps.sessionPreviewCache.get(s.id);
      if (cachedPrev && cachedPrev.text) {
        const tsDiff = Math.abs((s.timestamp || 0) - (cachedPrev.lastActive || 0));
        if (tsDiff < 1000 || (cachedPrev.lastActive || 0) >= (s.timestamp || 0)) {
          s.preview = cachedPrev.text;
        }
      }
    }
  }

  return { sessions: nextSessions, pendingIds: reconciled.pendingIds, authoritative, aborted: false };
}
