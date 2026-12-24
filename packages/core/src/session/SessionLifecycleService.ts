import type { IPlatformBridge } from '../pal/IPlatformBridge.js';
import type { RestFallbackHandler } from '../rpc/client.js';
import { RpcErrorCode } from '../rpc/RpcErrorCode.js';
import { createLogger } from '../log/logger.js';

const log = createLogger('session-lifecycle');

export interface SessionLifecycleRpc {
  call<T = unknown>(method: string, params?: unknown): Promise<T>;
}

export type DeleteOutcome =
  | { status: 'deleted'; pruneIds: string[]; hiddenProfiles: string[]; failedProfiles: [] }
  | { status: 'partial'; pruneIds: string[]; hiddenProfiles: string[]; failedProfiles: string[] }
  | { status: 'failed'; pruneIds: []; hiddenProfiles: []; failedProfiles: string[]; errorDetail?: string };

export interface DeleteSessionOptions {
  liveSessionId?: string;
}

export interface SessionLifecycleOptions {
  rpc: SessionLifecycleRpc;
  onLiveClosed?: (liveId: string) => void;
  platformBridge?: Pick<IPlatformBridge, 'httpProxy'>;
  restFallback?: RestFallbackHandler;
  baseUrl?: () => string;
  ticket?: () => string | undefined;
}

function rpcCode(error: unknown): number | null {
  if (error instanceof Error && 'code' in error && typeof error.code === 'number') return error.code;
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'number') return error.code;
  return null;
}

function describeDeleteError(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    const code = rpcCode(error);
    return code !== null ? `[${code}] ${error.message.trim()}` : error.message.trim();
  }
  if (error && typeof error === 'object') {
    const rec = error as { message?: unknown; code?: unknown };
    const msg = typeof rec.message === 'string' ? rec.message.trim() : '';
    const code = typeof rec.code === 'number' ? rec.code : null;
    if (msg) return code !== null ? `[${code}] ${msg}` : msg;
    if (code !== null) return `RPC code ${code}`;
  }
  return typeof error === 'string' ? error.trim() : '';
}

function extractActiveLiveIds(payload: unknown, storedId: string): string[] {
  if (!payload || typeof payload !== 'object') return [];
  const sessions = (payload as { sessions?: unknown }).sessions;
  if (!Array.isArray(sessions)) return [];
  const liveIds: string[] = [];
  for (const item of sessions) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as { id?: unknown; session_key?: unknown; stored_session_id?: unknown };
    const itemId = typeof rec.id === 'string' ? rec.id.trim() : '';
    const sessionKey = typeof rec.session_key === 'string' ? rec.session_key.trim() : '';
    const storedRef = typeof rec.stored_session_id === 'string' ? rec.stored_session_id.trim() : '';
    if (!itemId) continue;
    if (sessionKey === storedId || storedRef === storedId || itemId === storedId) {
      if (!liveIds.includes(itemId)) liveIds.push(itemId);
    }
  }
  return liveIds;
}

function isFencedMutationError(error: unknown): boolean {
  return /\b409\b|client_upgrade_required|mutation_identity_required|expected_revision|stale_revision|revision_mismatch|session_busy/i.test(
    describeDeleteError(error),
  );
}

function generateMutationRequestId(): string {
  return globalThis.crypto?.randomUUID?.() || `flux-del-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function parseMutationSnapshot(payload: unknown): { exists: boolean; revision: number; generation: number | null } {
  if (!payload || typeof payload !== 'object') {
    return { exists: true, revision: 0, generation: null };
  }
  const rec = payload as {
    exists?: unknown;
    runtime_revision?: unknown;
    runtime_generation?: unknown;
  };
  const exists = rec.exists !== false;
  const revision = typeof rec.runtime_revision === 'number' && Number.isFinite(rec.runtime_revision) ? rec.runtime_revision : 0;
  const generation = typeof rec.runtime_generation === 'number' && Number.isFinite(rec.runtime_generation) ? rec.runtime_generation : null;
  return { exists, revision, generation };
}

/** 删除编排只负责远端操作与结构化结果，界面清理由调用方消费 outcome。 */
export class SessionLifecycleService {
  constructor(private readonly options: SessionLifecycleOptions) {}

  private hasRestTransport(): boolean {
    return Boolean(this.options.platformBridge?.httpProxy || this.options.restFallback);
  }

  private async callRest(path: string, method: 'GET' | 'DELETE'): Promise<unknown> {
    if (this.options.platformBridge?.httpProxy) {
      return await this.options.platformBridge.httpProxy({
        baseUrl: this.options.baseUrl?.() ?? '',
        path,
        method,
        ticket: this.options.ticket?.(),
      });
    }
    if (this.options.restFallback) {
      return await this.options.restFallback(path, { method });
    }
    return undefined;
  }

  private async closeActiveHandlesForProfile(sessionId: string, profile: string, unconfirmed: Set<string>): Promise<boolean> {
    let activeLiveIds: string[] = [];
    try {
      const activeRes = await this.options.rpc.call('session.active_list', { profile });
      activeLiveIds = extractActiveLiveIds(activeRes, sessionId);
    } catch (activeErr: unknown) {
      log.debug('Session active_list failed during deletion', { sessionId, profile, error: activeErr });
    }
    for (const liveId of activeLiveIds) {
      await this.closeTarget(liveId, profile, unconfirmed);
    }
    return activeLiveIds.length > 0;
  }

  private async deleteViaFencedRest(
    encodedId: string,
    encodedProfile: string,
    sessionId: string,
    profile: string,
    unconfirmed: Set<string>,
    initialErr?: unknown,
  ): Promise<boolean> {
    let lastErr: unknown = initialErr;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (lastErr && /session_busy/i.test(describeDeleteError(lastErr))) {
        await this.closeActiveHandlesForProfile(sessionId, profile, unconfirmed);
      }
      try {
        const snapRaw = await this.callRest(
          `/api/sessions/${encodedId}/mutation-snapshot?profile=${encodedProfile}`,
          'GET',
        );
        const snap = parseMutationSnapshot(snapRaw);
        if (!snap.exists) return unconfirmed.size === 0;
        const queryParts = [
          `profile=${encodedProfile}`,
          `request_id=${encodeURIComponent(generateMutationRequestId())}`,
          `expected_revision=${encodeURIComponent(String(snap.revision))}`,
        ];
        if (snap.generation !== null) {
          queryParts.push(`expected_generation=${encodeURIComponent(String(snap.generation))}`);
        }
        await this.callRest(`/api/sessions/${encodedId}?${queryParts.join('&')}`, 'DELETE');
        return true;
      } catch (err: unknown) {
        lastErr = err;
        if (attempt === 1 || !isFencedMutationError(err)) throw err;
      }
    }
    throw lastErr;
  }

  private async closeTarget(targetId: string, profile: string | undefined, unconfirmed: Set<string>): Promise<void> {
    const params = profile ? { session_id: targetId, profile } : { session_id: targetId };
    let closed = false;
    try {
      const result = await this.options.rpc.call<{ closed?: boolean }>('session.close', params);
      closed = result?.closed === true;
    } catch (error: unknown) {
      closed = rpcCode(error) === RpcErrorCode.SessionNotFound;
      log.debug('Session close failed during deletion', { sessionId: targetId, profile, error });
    }
    if (closed) {
      unconfirmed.delete(targetId);
      this.options.onLiveClosed?.(targetId);
      return;
    }
    unconfirmed.add(targetId);
    try {
      await this.options.rpc.call('session.interrupt', params);
    } catch (error: unknown) {
      log.debug('Session interrupt failed during deletion', { sessionId: targetId, profile, error });
    }
  }

  /** 已知归属只操作该 profile。历史记录缺少归属时保留原有多 profile 对账语义。 */
  public async deleteSession(
    sessionId: string,
    target: { profile: string } | string[],
    options?: DeleteSessionOptions,
  ): Promise<DeleteOutcome> {
    const owned = !Array.isArray(target);
    const uniqueProfiles = owned ? [target.profile] : [...new Set(target.filter(Boolean))];
    const failedProfiles: string[] = [];
    const hiddenProfiles: string[] = [];
    let firstErrorDetail = '';
    const liveId = options?.liveSessionId;
    const unconfirmed = new Set<string>();
    if (owned) {
      if (liveId) await this.closeTarget(liveId, target.profile, unconfirmed);
    } else {
      if (liveId && liveId !== sessionId) await this.closeTarget(liveId, undefined, unconfirmed);
      await this.closeTarget(sessionId, undefined, unconfirmed);
    }
    for (const profile of uniqueProfiles) {
      if (!owned) unconfirmed.clear();
      let profileDeleted = false;
      let profileErrorDetail = '';
      let wsDeleteUnsupported = false;
      try {
        await this.options.rpc.call('session.delete', { session_id: sessionId, profile });
        profileDeleted = true;
      } catch (deleteErr: unknown) {
        let deleteCode = rpcCode(deleteErr);
        profileErrorDetail = describeDeleteError(deleteErr);
        if (deleteCode === RpcErrorCode.ActiveSession) {
          if (await this.closeActiveHandlesForProfile(sessionId, profile, unconfirmed)) {
            try {
              await this.options.rpc.call('session.delete', { session_id: sessionId, profile });
              profileDeleted = true;
            } catch (retryErr: unknown) {
              deleteCode = rpcCode(retryErr);
              profileErrorDetail = describeDeleteError(retryErr) || profileErrorDetail;
            }
          }
          if (!profileDeleted && deleteCode === RpcErrorCode.ActiveSession) {
            try {
              await this.options.rpc.call('session.set_hidden', { session_id: sessionId, hidden: true, profile });
              hiddenProfiles.push(profile);
              profileDeleted = true;
            } catch (hideErr: unknown) {
              log.warn('Session hide fallback failed', { sessionId, profile, error: hideErr });
            }
          }
        }
        // 空会话关闭后不会落库。只有明确归属且没有未确认的 live 句柄时，4007 才等同已删除。
        if (owned && unconfirmed.size === 0 && deleteCode === RpcErrorCode.SessionMissing) continue;
        wsDeleteUnsupported = deleteCode === -32601;
      }
      // 有明确归属时只在网关缺少删除 RPC 时降级，禁止对已成功或被拒绝的操作再发 DELETE。
      if ((!owned || wsDeleteUnsupported) && this.hasRestTransport()) {
        const encodedId = encodeURIComponent(sessionId);
        const encodedProfile = encodeURIComponent(profile);
        let lastRestErr: unknown;
        try {
          if (wsDeleteUnsupported && !profileDeleted) {
            profileDeleted = await this.deleteViaFencedRest(encodedId, encodedProfile, sessionId, profile, unconfirmed);
          } else {
            await this.callRest(`/api/sessions/${encodedId}?profile=${encodedProfile}`, 'DELETE');
            profileDeleted = true;
          }
        } catch (restErr: unknown) {
          lastRestErr = restErr;
          if (!profileDeleted && wsDeleteUnsupported && /\b404\b|\b405\b|method_not_allowed/i.test(describeDeleteError(restErr))) {
            try {
              await this.callRest(`/api/sessions/${encodedId}?profile=${encodedProfile}`, 'DELETE');
              profileDeleted = true;
            } catch (fallbackErr: unknown) {
              lastRestErr = fallbackErr;
            }
          } else if (!profileDeleted && !wsDeleteUnsupported && isFencedMutationError(restErr)) {
            try {
              profileDeleted = await this.deleteViaFencedRest(encodedId, encodedProfile, sessionId, profile, unconfirmed, restErr);
            } catch (fencedErr: unknown) {
              lastRestErr = fencedErr;
            }
          }
          if (!profileDeleted) {
            log.warn('REST session deletion failed', { sessionId, profile, error: lastRestErr });
            const restDetail = describeDeleteError(lastRestErr);
            if (restDetail) {
              profileErrorDetail = profileErrorDetail ? `${profileErrorDetail}; REST: ${restDetail}` : restDetail;
            }
          }
        }
      }
      if (!profileDeleted) {
        failedProfiles.push(profile);
        if (!firstErrorDetail && profileErrorDetail) {
          firstErrorDetail = profileErrorDetail;
        }
      }
    }
    if (failedProfiles.length === uniqueProfiles.length) {
      return {
        status: 'failed',
        pruneIds: [],
        hiddenProfiles: [],
        failedProfiles,
        ...(firstErrorDetail ? { errorDetail: firstErrorDetail } : {}),
      };
    }
    const status = failedProfiles.length === 0 ? 'deleted' : 'partial';
    return status === 'deleted'
      ? { status, pruneIds: [sessionId], hiddenProfiles, failedProfiles: [] }
      : { status, pruneIds: [sessionId], hiddenProfiles, failedProfiles };
  }
}
