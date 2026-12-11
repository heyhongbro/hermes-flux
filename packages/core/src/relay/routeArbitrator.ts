export type RouteKind = 'custom-direct' | 'lan' | 'tailscale' | 'p2p-direct' | 'relay';

export const ROUTE_PRIORITY_ORDER: readonly RouteKind[] = [
  'custom-direct',
  'lan',
  'tailscale',
  'p2p-direct',
  'relay',
];

export interface RouteCandidate {
  readonly kind: RouteKind;
  readonly target: string;
  readonly priority?: number;
}

export interface RouteProbeResult<TMeta = unknown> {
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly error?: string;
  readonly metadata?: TMeta;
}

export interface RouteArbitrationResult<TMeta = unknown> {
  readonly winner: RouteCandidate;
  readonly latencyMs: number;
  readonly fallbackUsed: boolean;
  readonly metadata?: TMeta;
}

export type RouteMergeDecision = 'merge' | 'collision_block' | 'separate';

function routeRank(candidate: RouteCandidate): number {
  const idx = ROUTE_PRIORITY_ORDER.indexOf(candidate.kind);
  return idx >= 0 ? idx : ROUTE_PRIORITY_ORDER.length;
}

/**
 * 按直连优先、Relay 兜底的确定性顺序排列候选路由。
 */
export function sortRouteCandidates(candidates: readonly RouteCandidate[]): RouteCandidate[] {
  return [...candidates].sort((a, b) => {
    const rankDiff = routeRank(a) - routeRank(b);
    if (rankDiff !== 0) return rankDiff;
    return (a.priority ?? 0) - (b.priority ?? 0);
  });
}

/**
 * Happy Eyeballs 路由仲裁：
 * 先在 `directBudgetMs`（默认 1500ms）内探测最优直连路由；
 * 若预算内直连成功则立即胜出（零中继消耗），若超时或失败则并发拉起 Relay 并取先成功者。
 */
export async function arbitrateRoute<TMeta = unknown>(opts: {
  readonly candidates: readonly RouteCandidate[];
  readonly probe: (candidate: RouteCandidate, signal: AbortSignal) => Promise<RouteProbeResult<TMeta>>;
  readonly directBudgetMs?: number;
}): Promise<RouteArbitrationResult<TMeta>> {
  const sorted = sortRouteCandidates(opts.candidates);
  const directCandidates = sorted.filter((c) => c.kind !== 'relay');
  const relayCandidates = sorted.filter((c) => c.kind === 'relay');

  if (sorted.length === 0) {
    throw new Error('No route candidates available');
  }
  if (directCandidates.length === 0) {
    const relay = relayCandidates[0];
    const ac = new AbortController();
    const res = await opts.probe(relay, ac.signal);
    if (!res.ok) {
      throw new Error(res.error || `Relay route failed: ${relay.target}`);
    }
    return {
      winner: relay,
      latencyMs: res.latencyMs,
      fallbackUsed: false,
      ...(res.metadata !== undefined ? { metadata: res.metadata } : {}),
    };
  }

  const budgetMs = opts.directBudgetMs ?? 1500;
  const directController = new AbortController();
  const relayController = new AbortController();

  const tryDirect = async (): Promise<RouteArbitrationResult<TMeta>> => {
    let lastError = 'All direct routes failed';
    for (const cand of directCandidates) {
      if (directController.signal.aborted) break;
      const res = await opts.probe(cand, directController.signal).catch((err: unknown): RouteProbeResult<TMeta> => ({
        ok: false,
        latencyMs: 0,
        error: err instanceof Error ? err.message : String(err),
      }));
      if (res.ok) {
        return {
          winner: cand,
          latencyMs: res.latencyMs,
          fallbackUsed: false,
          ...(res.metadata !== undefined ? { metadata: res.metadata } : {}),
        };
      }
      if (res.error) lastError = res.error;
    }
    throw new Error(lastError);
  };

  if (relayCandidates.length === 0) {
    return tryDirect();
  }

  const relayPrimary = relayCandidates[0];
  let budgetTimer: ReturnType<typeof setTimeout> | null = null;

  return new Promise<RouteArbitrationResult<TMeta>>((resolve, reject) => {
    let settled = false;
    let relayStarted = false;
    let directError: Error | null = null;
    let relayError: Error | null = null;

    const cleanup = (): void => {
      if (budgetTimer) {
        clearTimeout(budgetTimer);
        budgetTimer = null;
      }
    };

    const failIfBothFailed = (): void => {
      if (settled) return;
      if (directError && relayStarted && relayError) {
        settled = true;
        cleanup();
        reject(new Error(`All routes failed (direct: ${directError.message}; relay: ${relayError.message})`));
      }
    };

    const startRelay = (): void => {
      if (settled || relayStarted) return;
      relayStarted = true;
      void opts
        .probe(relayPrimary, relayController.signal)
        .then((res) => {
          if (settled) return;
          if (!res.ok) {
            relayError = new Error(res.error || 'Relay probe failed');
            failIfBothFailed();
            return;
          }
          settled = true;
          cleanup();
          directController.abort();
          resolve({
            winner: relayPrimary,
            latencyMs: res.latencyMs,
            fallbackUsed: true,
            ...(res.metadata !== undefined ? { metadata: res.metadata } : {}),
          });
        })
        .catch((err: unknown) => {
          if (settled) return;
          relayError = err instanceof Error ? err : new Error(String(err));
          failIfBothFailed();
        });
    };

    budgetTimer = setTimeout(() => {
      budgetTimer = null;
      startRelay();
    }, budgetMs);

    void tryDirect()
      .then((result) => {
        if (settled) return;
        settled = true;
        cleanup();
        relayController.abort();
        resolve(result);
      })
      .catch((err: unknown) => {
        if (settled) return;
        directError = err instanceof Error ? err : new Error(String(err));
        startRelay();
      });
  });
}

/**
 * 仅在当前处于 Relay 降级态、直连已恢复且无活跃流式回合 (`!isStreaming`) 时允许静默回切直连。
 */
export function shouldSwitchBackToDirect(opts: {
  readonly activeKind: RouteKind;
  readonly directRecovered: boolean;
  readonly isStreaming: boolean;
}): boolean {
  return opts.activeKind === 'relay' && opts.directRecovered && !opts.isStreaming;
}

/**
 * 多路由实例合并判别：
 * - `installId` 与身份指纹双匹配 -> 合并进同一实例；
 * - `installId` 相同但指纹冲突（克隆目录碰撞）-> 阻断合并并告警；
 * - 其余情况 -> 保持独立实例。
 */
export function evaluateRouteMerge(opts: {
  readonly existingInstallId?: string | null;
  readonly incomingInstallId?: string | null;
  readonly existingFingerprint?: string | null;
  readonly incomingFingerprint?: string | null;
}): RouteMergeDecision {
  const exId = (opts.existingInstallId || '').trim();
  const inId = (opts.incomingInstallId || '').trim();
  const exFp = (opts.existingFingerprint || '').trim().toLowerCase();
  const inFp = (opts.incomingFingerprint || '').trim().toLowerCase();

  if (!exId || !inId || exId !== inId) {
    return 'separate';
  }
  if (exFp && inFp && exFp !== inFp) {
    return 'collision_block';
  }
  if (exFp && inFp && exFp === inFp) {
    return 'merge';
  }
  return 'separate';
}
