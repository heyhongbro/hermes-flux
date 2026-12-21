export type RouteKind = 'lan' | 'tailscale' | 'custom-direct' | 'public' | 'p2p-direct' | 'relay';

export const ROUTE_PRIORITY_ORDER: readonly RouteKind[] = [
  'custom-direct',
  'lan',
  'tailscale',
  'public',
  'p2p-direct',
  'relay',
];

export const ROUTE_PROBE_DEFAULTS = {
  cachedRouteTimeoutMs: 1200,
  singleProbeTimeoutMs: 1200,
  routeTotalTimeoutMs: 3000,
  prepareTimeoutMs: 3_500,
  fastWinnerGraceMs: 800,
  fastWinnerMaxScoreMs: 80,
  sampleCount: 3,
  degradedRttThresholdMs: 600,
  degradedConsecutiveRttCount: 3,
  healthWindowSize: 5,
  degradedLossCountInWindow: 2,
  switchMinDeltaMs: 50,
  switchMinImprovementRatio: 0.3,
  switchCooldownMs: 120_000,
  lossOnePenaltyMs: 400,
  lossManyPenaltyMs: 2000,
  allBadBackoffScheduleMs: [120_000, 300_000, 600_000] as readonly number[],
} as const;

export type RouteQualityTier = 'healthy' | 'degraded' | 'last-resort';

export interface RouteQualityMetrics {
  readonly sampleCount: number;
  readonly successCount: number;
  readonly lossCount: number;
  readonly lossRate: number;
  readonly medianRttMs: number;
  readonly jitterMs: number;
  readonly score: number;
  readonly tier: RouteQualityTier;
  readonly rttsMs: readonly number[];
}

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
  readonly terminal?: boolean;
}

export interface RouteQualityProbeResult<TMeta = unknown> {
  readonly ok: boolean;
  readonly candidate: RouteCandidate;
  readonly metrics?: RouteQualityMetrics;
  readonly metadata?: TMeta;
  readonly error?: string;
  readonly terminal?: boolean;
}

export interface RouteArbitrationResult<TMeta = unknown> {
  readonly winner: RouteCandidate;
  readonly latencyMs: number;
  readonly fallbackUsed: boolean;
  readonly usedCache?: boolean;
  readonly metrics?: RouteQualityMetrics;
  readonly allResults?: readonly RouteQualityProbeResult<TMeta>[];
  readonly metadata?: TMeta;
}

export type RouteMergeDecision = 'merge' | 'collision_block' | 'separate';

function routeRank(candidate: RouteCandidate): number {
  const idx = ROUTE_PRIORITY_ORDER.indexOf(candidate.kind);
  return idx >= 0 ? idx : ROUTE_PRIORITY_ORDER.length;
}

/**
 * 按默认优先级排列候选路由（仅用于同分并列打破或向后兼容调用）。
 */
export function sortRouteCandidates(candidates: readonly RouteCandidate[]): RouteCandidate[] {
  return [...candidates].sort((a, b) => {
    const rankDiff = routeRank(a) - routeRank(b);
    if (rankDiff !== 0) return rankDiff;
    return (a.priority ?? 0) - (b.priority ?? 0);
  });
}

/**
 * 基于真实应用层采样 RTT 计算中位数、抖动、丢包分级与综合质量分。
 * - `0` 成功样本返回 `null`（淘汰）
 * - `0` 丢包 -> `healthy` (+0ms)
 * - `1` 丢包 -> `degraded` (+400ms)
 * - `>=2` 丢包 -> `last-resort` (+2000ms，仅在无更好候选时兜底)
 */
export function scoreRouteSamples(
  rttsMs: readonly number[],
  sampleCount: number = ROUTE_PROBE_DEFAULTS.sampleCount,
): RouteQualityMetrics | null {
  const valid = rttsMs
    .filter((ms) => typeof ms === 'number' && Number.isFinite(ms))
    .map((ms) => Math.max(0, ms));
  if (sampleCount <= 0 || valid.length === 0) {
    return null;
  }

  const sorted = [...valid].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const medianRttMs =
    sorted.length % 2 === 1
      ? sorted[mid]!
      : (sorted[mid - 1]! + sorted[mid]!) / 2;
  const jitterMs = sorted.length > 1 ? sorted[sorted.length - 1]! - sorted[0]! : 0;
  const clampedSuccess = Math.min(valid.length, sampleCount);
  const lossCount = Math.max(0, sampleCount - clampedSuccess);
  const lossRate = lossCount / sampleCount;

  const tier: RouteQualityTier =
    lossCount === 0 ? 'healthy' : lossCount === 1 ? 'degraded' : 'last-resort';
  const lossPenalty =
    lossCount === 0
      ? 0
      : lossCount === 1
        ? ROUTE_PROBE_DEFAULTS.lossOnePenaltyMs
        : ROUTE_PROBE_DEFAULTS.lossManyPenaltyMs;

  const score = medianRttMs + jitterMs * 0.5 + lossPenalty;

  return {
    sampleCount,
    successCount: clampedSuccess,
    lossCount,
    lossRate,
    medianRttMs,
    jitterMs,
    score,
    tier,
    rttsMs: sorted,
  };
}

async function runSingleBoundedProbe<TMeta = unknown>(opts: {
  readonly candidate: RouteCandidate;
  readonly probe: (candidate: RouteCandidate, signal: AbortSignal, timeoutMs?: number) => Promise<RouteProbeResult<TMeta>>;
  readonly timeoutMs: number;
  readonly parentSignal: AbortSignal;
}): Promise<RouteProbeResult<TMeta>> {
  if (opts.parentSignal.aborted || opts.timeoutMs <= 0) {
    return { ok: false, latencyMs: 0, error: 'Probe timeout or aborted' };
  }

  const attemptAc = new AbortController();
  const onParentAbort = (): void => {
    attemptAc.abort();
  };
  opts.parentSignal.addEventListener('abort', onParentAbort, { once: true });

  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await new Promise<RouteProbeResult<TMeta>>((resolve) => {
      let settled = false;
      const settle = (res: RouteProbeResult<TMeta>): void => {
        if (settled) return;
        settled = true;
        resolve(res);
      };

      const onAbort = (): void => {
        settle({ ok: false, latencyMs: 0, error: 'Probe aborted' });
      };
      if (attemptAc.signal.aborted) {
        onAbort();
        return;
      }
      attemptAc.signal.addEventListener('abort', onAbort, { once: true });

      timer = setTimeout(() => {
        timer = null;
        attemptAc.abort();
        settle({ ok: false, latencyMs: 0, error: `Probe timed out after ${opts.timeoutMs}ms` });
      }, opts.timeoutMs);

      Promise.resolve()
        .then(() => opts.probe(opts.candidate, attemptAc.signal, opts.timeoutMs))
        .then((res) => {
          settle(res);
        })
        .catch((err: unknown) => {
          settle({
            ok: false,
            latencyMs: 0,
            error: err instanceof Error ? err.message : String(err),
          });
        });
    });
  } finally {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    opts.parentSignal.removeEventListener('abort', onParentAbort);
    attemptAc.abort();
  }
}

/**
 * 对单条候选路径执行「1 次预热建连 + N 次真实应用层往返采样」，
 * 严格受限于 `singleProbeTimeoutMs`（默认 1200ms）和 `routeTotalTimeoutMs`（默认 3000ms）。
 */
export interface RoutePrepareResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly terminal?: boolean;
}

export async function probeRouteQuality<TMeta = unknown>(opts: {
  readonly candidate: RouteCandidate;
  readonly probe: (candidate: RouteCandidate, signal: AbortSignal, timeoutMs?: number) => Promise<RouteProbeResult<TMeta>>;
  readonly prepareCandidate?: (candidate: RouteCandidate, signal: AbortSignal, timeoutMs: number) => Promise<RoutePrepareResult>;
  readonly prepareTimeoutMs?: number;
  readonly sampleCount?: number;
  readonly singleProbeTimeoutMs?: number;
  readonly routeTotalTimeoutMs?: number;
  readonly warmup?: boolean;
  readonly outerSignal?: AbortSignal;
}): Promise<RouteQualityProbeResult<TMeta>> {
  const sampleCount = Math.max(1, opts.sampleCount ?? ROUTE_PROBE_DEFAULTS.sampleCount);
  const singleTimeoutMs = Math.max(1, opts.singleProbeTimeoutMs ?? ROUTE_PROBE_DEFAULTS.singleProbeTimeoutMs);
  const routeTotalMs = Math.max(singleTimeoutMs, opts.routeTotalTimeoutMs ?? ROUTE_PROBE_DEFAULTS.routeTotalTimeoutMs);
  const doWarmup = opts.warmup ?? true;

  if (opts.outerSignal?.aborted) {
    return { ok: false, candidate: opts.candidate, error: 'Route probe aborted' };
  }

  // Separate cold-connect / preparation budget (e.g. WAN/mobile Relay tunnel setup) from the 1200ms HTTP probe budget
  if (opts.prepareCandidate) {
    const prepTimeoutMs = Math.max(1, opts.prepareTimeoutMs ?? ROUTE_PROBE_DEFAULTS.prepareTimeoutMs);
    const prepAc = new AbortController();
    const onOuterPrepAbort = (): void => {
      prepAc.abort();
    };
    opts.outerSignal?.addEventListener('abort', onOuterPrepAbort, { once: true });
    let prepTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      const prepRes = await new Promise<RoutePrepareResult>((resolve) => {
        let settled = false;
        const settle = (res: RoutePrepareResult): void => {
          if (settled) return;
          settled = true;
          resolve(res);
        };
        const onAbort = (): void => settle({ ok: false, error: 'Route prepare aborted' });
        if (prepAc.signal.aborted) {
          onAbort();
          return;
        }
        prepAc.signal.addEventListener('abort', onAbort, { once: true });
        prepTimer = setTimeout(() => {
          prepTimer = null;
          settle({ ok: false, error: `Route prepare timed out after ${prepTimeoutMs}ms` });
          prepAc.abort();
        }, prepTimeoutMs);
        Promise.resolve()
          .then(() => opts.prepareCandidate!(opts.candidate, prepAc.signal, prepTimeoutMs))
          .then(settle)
          .catch((err: unknown) => {
            settle({ ok: false, error: err instanceof Error ? err.message : String(err) });
          });
      });
      if (!prepRes.ok) {
        return {
          ok: false,
          candidate: opts.candidate,
          error: prepRes.error || 'Route prepare failed',
          ...(prepRes.terminal ? { terminal: true } : {}),
        };
      }
    } finally {
      if (prepTimer) clearTimeout(prepTimer);
      opts.outerSignal?.removeEventListener('abort', onOuterPrepAbort);
      prepAc.abort();
    }
  }

  const routeAc = new AbortController();
  const onOuterAbort = (): void => {
    routeAc.abort();
  };
  if (opts.outerSignal) {
    if (opts.outerSignal.aborted) {
      return { ok: false, candidate: opts.candidate, error: 'Route probe aborted' };
    }
    opts.outerSignal.addEventListener('abort', onOuterAbort, { once: true });
  }

  const routeDeadline = Date.now() + routeTotalMs;
  const routeTimer = setTimeout(() => {
    routeAc.abort();
  }, routeTotalMs);

  let metadata: TMeta | undefined;
  let lastError = 'All route probe samples failed';

  try {
    if (doWarmup) {
      const rem = routeDeadline - Date.now();
      const warmupRes = await runSingleBoundedProbe({
        candidate: opts.candidate,
        probe: opts.probe,
        timeoutMs: Math.min(singleTimeoutMs, rem),
        parentSignal: routeAc.signal,
      });
      if (!warmupRes.ok) {
        return {
          ok: false,
          candidate: opts.candidate,
          error: warmupRes.error || 'Warmup probe failed',
          ...(warmupRes.terminal ? { terminal: true } : {}),
        };
      }
      if (warmupRes.metadata !== undefined) {
        metadata = warmupRes.metadata;
      }
    }

    const rttsMs: number[] = [];
    for (let i = 0; i < sampleCount; i += 1) {
      if (routeAc.signal.aborted) break;
      const rem = routeDeadline - Date.now();
      if (rem <= 0) break;
      const sampleRes = await runSingleBoundedProbe({
        candidate: opts.candidate,
        probe: opts.probe,
        timeoutMs: Math.min(singleTimeoutMs, rem),
        parentSignal: routeAc.signal,
      });
      if (sampleRes.ok) {
        rttsMs.push(Math.max(0, sampleRes.latencyMs));
        if (sampleRes.metadata !== undefined) {
          metadata = sampleRes.metadata;
        }
      } else {
        if (sampleRes.terminal) {
          return {
            ok: false,
            candidate: opts.candidate,
            error: sampleRes.error || 'Probe failed',
            terminal: true,
          };
        }
        if (sampleRes.error) {
          lastError = sampleRes.error;
        }
      }
    }

    const metrics = scoreRouteSamples(rttsMs, sampleCount);
    if (!metrics) {
      return {
        ok: false,
        candidate: opts.candidate,
        error: lastError,
      };
    }

    return {
      ok: true,
      candidate: opts.candidate,
      metrics,
      ...(metadata !== undefined ? { metadata } : {}),
    };
  } finally {
    clearTimeout(routeTimer);
    opts.outerSignal?.removeEventListener('abort', onOuterAbort);
  }
}

/**
 * 质量驱动路由仲裁：
 * 1. 若存在命中候选项的 `cachedTarget`，先做单次 1200ms 缓存快速建连；成功立即返回；
 * 2. 无缓存或缓存失败/超时时，对全部候选（直连 + Relay 同池公平竞争）并行执行 `1 预热 + 3 次应用层往返`，
 *    按综合质量分 `medianRttMs + jitterMs * 0.5 + lossPenalty` 选出最优线路（`last-resort` 仅兜底）。
 */
export async function arbitrateRoute<TMeta = unknown>(opts: {
  readonly candidates: readonly RouteCandidate[];
  readonly probe: (candidate: RouteCandidate, signal: AbortSignal, timeoutMs?: number) => Promise<RouteProbeResult<TMeta>>;
  readonly prepareCandidate?: (candidate: RouteCandidate, signal: AbortSignal, timeoutMs: number) => Promise<RoutePrepareResult>;
  readonly prepareTimeoutMs?: number;
  readonly fastWinnerGraceMs?: number;
  readonly fastWinnerMaxScoreMs?: number;
  readonly cachedTarget?: string;
  readonly cachedRouteTimeoutMs?: number;
  readonly sampleCount?: number;
  readonly singleProbeTimeoutMs?: number;
  readonly routeTotalTimeoutMs?: number;
  readonly warmup?: boolean;
  /** @deprecated 保留字段仅作兼容；直连与中转现按同池实测质量公平竞速。 */
  readonly directBudgetMs?: number;
  /** @deprecated 保留字段仅作兼容；不再固定类型等待优先窗。 */
  readonly directPriorityGraceMs?: number;
}): Promise<RouteArbitrationResult<TMeta>> {
  if (opts.candidates.length === 0) {
    throw new Error('No route candidates available');
  }

  let failedCachedCand: RouteCandidate | undefined;
  const cachedTarget = opts.cachedTarget?.trim();
  if (cachedTarget) {
    const cachedCand = opts.candidates.find((c) => c.target === cachedTarget);
    if (cachedCand) {
      let cachedPrepOk = true;
      if (opts.prepareCandidate) {
        const prepTimeoutMs = Math.max(1, opts.prepareTimeoutMs ?? ROUTE_PROBE_DEFAULTS.prepareTimeoutMs);
        const prepAc = new AbortController();
        let prepTimer: ReturnType<typeof setTimeout> | null = null;
        try {
          const prepRes = await new Promise<RoutePrepareResult>((resolve) => {
            let settled = false;
            const settle = (res: RoutePrepareResult): void => {
              if (settled) return;
              settled = true;
              resolve(res);
            };
            prepTimer = setTimeout(() => {
              prepTimer = null;
              prepAc.abort();
              settle({ ok: false, error: `Route prepare timed out after ${prepTimeoutMs}ms` });
            }, prepTimeoutMs);
            Promise.resolve()
              .then(() => opts.prepareCandidate!(cachedCand, prepAc.signal, prepTimeoutMs))
              .then(settle)
              .catch((err: unknown) => settle({ ok: false, error: err instanceof Error ? err.message : String(err) }));
          });
          cachedPrepOk = prepRes.ok;
          if (!prepRes.ok && prepRes.terminal) {
            throw new Error(prepRes.error || 'Terminal route prepare failure');
          }
        } finally {
          if (prepTimer) clearTimeout(prepTimer);
          prepAc.abort();
        }
      }
      if (cachedPrepOk) {
        const fastAc = new AbortController();
        const fastTimeoutMs = Math.max(1, opts.cachedRouteTimeoutMs ?? ROUTE_PROBE_DEFAULTS.cachedRouteTimeoutMs);
        const fastRes = await runSingleBoundedProbe({
          candidate: cachedCand,
          probe: opts.probe,
          timeoutMs: fastTimeoutMs,
          parentSignal: fastAc.signal,
        });
        if (fastRes.ok) {
          return {
            winner: cachedCand,
            latencyMs: Math.max(0, fastRes.latencyMs),
            fallbackUsed: cachedCand.kind === 'relay',
            usedCache: true,
            ...(fastRes.metadata !== undefined ? { metadata: fastRes.metadata } : {}),
          };
        }
        if (fastRes.terminal) {
          throw new Error(fastRes.error || 'Terminal route probe failure');
        }
      }
      failedCachedCand = cachedCand;
    }
  }

  const probeCandidate = (candidate: RouteCandidate, outerSignal?: AbortSignal) =>
    probeRouteQuality({
      candidate,
      probe: opts.probe,
      prepareCandidate: opts.prepareCandidate,
      prepareTimeoutMs: opts.prepareTimeoutMs,
      sampleCount: opts.sampleCount,
      singleProbeTimeoutMs: opts.singleProbeTimeoutMs,
      routeTotalTimeoutMs: opts.routeTotalTimeoutMs,
      warmup: opts.warmup,
      outerSignal,
    });

  // 若缓存路由刚失败，先并发测其余候选（避免失效黑洞 IP 拖累整批）；全挂时再兜底重测该候选
  const primaryBatch =
    failedCachedCand && opts.candidates.length > 1
      ? opts.candidates.filter((c) => c !== failedCachedCand)
      : opts.candidates;

  const fastWinnerGraceMs = opts.fastWinnerGraceMs ?? ROUTE_PROBE_DEFAULTS.fastWinnerGraceMs;
  const fastWinnerMaxScoreMs = opts.fastWinnerMaxScoreMs ?? ROUTE_PROBE_DEFAULTS.fastWinnerMaxScoreMs;
  const batchAc = primaryBatch.length > 1 ? new AbortController() : null;
  let graceTimer: ReturnType<typeof setTimeout> | null = null;
  let terminalError: string | null = null;
  let allResults: RouteQualityProbeResult<TMeta>[];
  try {
    allResults = await Promise.all(
      primaryBatch.map((cand) =>
        probeCandidate(cand, batchAc?.signal).then((res) => {
          if (res.terminal) {
            terminalError = terminalError || res.error || 'Terminal route probe failure';
            if (graceTimer) {
              clearTimeout(graceTimer);
              graceTimer = null;
            }
            batchAc?.abort();
            return res;
          }
          if (
            batchAc &&
            fastWinnerGraceMs > 0 &&
            !graceTimer &&
            !batchAc.signal.aborted &&
            res.ok &&
            res.metrics &&
            res.metrics.lossCount === 0 &&
            res.metrics.score <= fastWinnerMaxScoreMs
          ) {
            graceTimer = setTimeout(() => {
              graceTimer = null;
              batchAc.abort();
            }, fastWinnerGraceMs);
          }
          return res;
        }),
      ),
    );
  } finally {
    if (graceTimer) clearTimeout(graceTimer);
  }
  if (terminalError) {
    throw new Error(terminalError);
  }
  let succeeded = allResults.filter(
    (r): r is RouteQualityProbeResult<TMeta> & { readonly ok: true; readonly metrics: RouteQualityMetrics } =>
      r.ok && r.metrics !== undefined,
  );

  if (succeeded.length === 0 && failedCachedCand && primaryBatch.length < opts.candidates.length) {
    const retryFailedCached = await probeCandidate(failedCachedCand);
    allResults = [...allResults, retryFailedCached];
    if (retryFailedCached.ok && retryFailedCached.metrics !== undefined) {
      succeeded = [
        retryFailedCached as RouteQualityProbeResult<TMeta> & {
          readonly ok: true;
          readonly metrics: RouteQualityMetrics;
        },
      ];
    }
  }

  if (succeeded.length === 0) {
    const firstError = allResults.find((r) => r.error)?.error || 'All route candidates failed';
    throw new Error(`All routes failed (${firstError})`);
  }

  succeeded.sort((a, b) => {
    const aLastResort = a.metrics.tier === 'last-resort' ? 1 : 0;
    const bLastResort = b.metrics.tier === 'last-resort' ? 1 : 0;
    if (aLastResort !== bLastResort) return aLastResort - bLastResort;
    const scoreDiff = a.metrics.score - b.metrics.score;
    if (scoreDiff !== 0) return scoreDiff;
    const rankDiff = routeRank(a.candidate) - routeRank(b.candidate);
    if (rankDiff !== 0) return rankDiff;
    return (a.candidate.priority ?? 0) - (b.candidate.priority ?? 0);
  });

  const best = succeeded[0]!;
  return {
    winner: best.candidate,
    latencyMs: best.metrics.medianRttMs,
    fallbackUsed: best.candidate.kind === 'relay',
    usedCache: false,
    metrics: best.metrics,
    allResults,
    ...(best.metadata !== undefined ? { metadata: best.metadata } : {}),
  };
}

/**
 * 防抖滞回切线判定：
 * - 活跃吐字流式回合中（`isStreaming === true`）禁止切线；
 * - 距上次切线未满冷却期（默认 120s）禁止切线；
 * - 非 `last-resort` 禁止切往 `last-resort`；
 * - 当前有丢包且候选 0 丢包且不更差，或候选分数比当前低 `>=50ms` 且降幅 `>=30%` 时允许切线。
 */
export function shouldSwitchRoute(opts: {
  readonly currentMetrics: RouteQualityMetrics | null;
  readonly candidateMetrics: RouteQualityMetrics;
  readonly isStreaming?: boolean;
  readonly lastSwitchAtMs?: number;
  readonly switchCooldownMs?: number;
  readonly nowMs?: number;
}): boolean {
  if (opts.isStreaming) return false;

  const nowMs = opts.nowMs ?? Date.now();
  const cooldownMs = opts.switchCooldownMs ?? ROUTE_PROBE_DEFAULTS.switchCooldownMs;
  if (opts.lastSwitchAtMs && opts.lastSwitchAtMs > 0 && nowMs - opts.lastSwitchAtMs < cooldownMs) {
    return false;
  }

  const { currentMetrics, candidateMetrics } = opts;
  if (!currentMetrics) {
    return true;
  }

  if (currentMetrics.tier !== 'last-resort' && candidateMetrics.tier === 'last-resort') {
    return false;
  }

  if (
    currentMetrics.lossCount > 0 &&
    candidateMetrics.lossCount === 0 &&
    candidateMetrics.score <= currentMetrics.score
  ) {
    return true;
  }

  const delta = currentMetrics.score - candidateMetrics.score;
  const improvementRatio = delta / Math.max(1, currentMetrics.score);
  return (
    delta >= ROUTE_PROBE_DEFAULTS.switchMinDeltaMs &&
    improvementRatio >= ROUTE_PROBE_DEFAULTS.switchMinImprovementRatio
  );
}

export interface RouteHealthSample {
  readonly ok: boolean;
  readonly rttMs?: number;
  readonly nowMs?: number;
}

export interface RouteHealthDecision {
  readonly degraded: boolean;
  readonly reason: 'healthy' | 'high-rtt' | 'packet-loss' | 'backoff';
  readonly consecutiveHighRtt: number;
  readonly lossCountInWindow: number;
  readonly suppressedByBackoff?: boolean;
}

/**
 * 轻量被动健康监督器：
 * 利用心跳与实发请求结果统计滑动窗口（5 次）丢包与连续高延迟（>600ms），
 * 仅在连续 3 次 >600ms 或窗口内 >=2 次丢包时触发重测；
 * 若重测后发现所有线路都差且未能切线，进入 `2m -> 5m -> 10m` 退避冷却避免死循环。
 */
export class RouteHealthMonitor {
  private readonly highRttMs: number;
  private readonly consecutiveHighRttCount: number;
  private readonly windowSize: number;
  private readonly lossTriggerCount: number;
  private readonly backoffScheduleMs: readonly number[];

  private window: Array<{ ok: boolean; rttMs?: number }> = [];
  private consecutiveHighRtt = 0;
  private allBadFailureCount = 0;
  private backoffUntilMs = 0;
  private lastSwitchAtMs = 0;

  constructor(opts?: {
    readonly highRttMs?: number;
    readonly consecutiveHighRttCount?: number;
    readonly windowSize?: number;
    readonly lossTriggerCount?: number;
    readonly backoffScheduleMs?: readonly number[];
  }) {
    this.highRttMs = opts?.highRttMs ?? ROUTE_PROBE_DEFAULTS.degradedRttThresholdMs;
    this.consecutiveHighRttCount =
      opts?.consecutiveHighRttCount ?? ROUTE_PROBE_DEFAULTS.degradedConsecutiveRttCount;
    this.windowSize = Math.max(1, opts?.windowSize ?? ROUTE_PROBE_DEFAULTS.healthWindowSize);
    this.lossTriggerCount = Math.max(1, opts?.lossTriggerCount ?? ROUTE_PROBE_DEFAULTS.degradedLossCountInWindow);
    this.backoffScheduleMs = opts?.backoffScheduleMs ?? ROUTE_PROBE_DEFAULTS.allBadBackoffScheduleMs;
  }

  public recordSample(sample: RouteHealthSample): RouteHealthDecision {
    const nowMs = sample.nowMs ?? Date.now();
    this.window.push({
      ok: sample.ok,
      ...(sample.rttMs !== undefined ? { rttMs: Math.max(0, sample.rttMs) } : {}),
    });
    if (this.window.length > this.windowSize) {
      this.window.shift();
    }

    if (sample.ok && (sample.rttMs ?? 0) > this.highRttMs) {
      this.consecutiveHighRtt += 1;
    } else {
      this.consecutiveHighRtt = 0;
    }

    const lossCountInWindow = this.window.filter((item) => !item.ok).length;
    const lossTriggered = lossCountInWindow >= this.lossTriggerCount;
    const highRttTriggered = this.consecutiveHighRtt >= this.consecutiveHighRttCount;

    if (!lossTriggered && !highRttTriggered) {
      return {
        degraded: false,
        reason: 'healthy',
        consecutiveHighRtt: this.consecutiveHighRtt,
        lossCountInWindow,
      };
    }

    // 严重丢包不受高延迟退避冷却抑制，确保真断流/黑洞及时逃生；高延迟则受全员烂网退避保护
    if (!lossTriggered && nowMs < this.backoffUntilMs) {
      return {
        degraded: false,
        reason: 'backoff',
        consecutiveHighRtt: this.consecutiveHighRtt,
        lossCountInWindow,
        suppressedByBackoff: true,
      };
    }

    return {
      degraded: true,
      reason: lossTriggered ? 'packet-loss' : 'high-rtt',
      consecutiveHighRtt: this.consecutiveHighRtt,
      lossCountInWindow,
    };
  }

  public recordReprobeOutcome(opts: { readonly switched: boolean; readonly nowMs?: number }): void {
    const nowMs = opts.nowMs ?? Date.now();
    if (opts.switched) {
      this.window = [];
      this.consecutiveHighRtt = 0;
      this.allBadFailureCount = 0;
      this.backoffUntilMs = 0;
      this.lastSwitchAtMs = nowMs;
      return;
    }

    this.allBadFailureCount += 1;
    const idx = Math.min(this.allBadFailureCount - 1, this.backoffScheduleMs.length - 1);
    const delayMs = this.backoffScheduleMs[idx] ?? 600_000;
    this.backoffUntilMs = nowMs + delayMs;
    this.consecutiveHighRtt = 0;
    this.window = [];
  }

  public onNetworkChange(): void {
    this.window = [];
    this.consecutiveHighRtt = 0;
    this.allBadFailureCount = 0;
    this.backoffUntilMs = 0;
    this.lastSwitchAtMs = 0;
  }

  public getLastSwitchAtMs(): number {
    return this.lastSwitchAtMs;
  }

  public getBackoffUntilMs(): number {
    return this.backoffUntilMs;
  }

  public getAllBadFailureCount(): number {
    return this.allBadFailureCount;
  }

  public getRecentQualityMetrics(): RouteQualityMetrics | null {
    if (this.window.length === 0) return null;
    const okRtts = this.window.filter((item) => item.ok && item.rttMs !== undefined).map((item) => item.rttMs!);
    return scoreRouteSamples(okRtts, this.window.length);
  }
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
