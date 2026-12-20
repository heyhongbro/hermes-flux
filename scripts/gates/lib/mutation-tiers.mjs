/**
 * Gate 5 增量变异测试分层策略（Mutation Tier Policy）
 *
 * 【设计意图 (Why)】
 *   将高逻辑密度核心代码与外围胶水/UI 组件分级：
 *   - Tier 1（核心层）：按架构目录自动识别 + 注册表显式域，默认 ≥80% 硬阻断，仅屏蔽 StringLiteral / Regex；
 *   - Tier 2（外围/胶水/UI 层）：默认 ≥60%（`.tsx` 视图组件 ≥55%），屏蔽 StringLiteral / Regex / OptionalChaining，
 *     在守住防空断言底线的同时大幅降低等价/低价值变异维护成本。
 */

export const MUTATION_TIERS = Object.freeze({
  TIER0: 'tier0',
  TIER1: 'tier1',
  TIER2: 'tier2',
});

export const TIER_0_DEFAULT_MIN_SCORE = 80;
export const TIER_1_DEFAULT_MIN_SCORE = 80;
export const TIER_2_DEFAULT_MIN_SCORE = 60;
export const TIER_2_VIEW_MIN_SCORE = 55;

export const TIER_0_EXCLUDED_MUTATIONS = Object.freeze(['StringLiteral', 'Regex']);
export const TIER_1_EXCLUDED_MUTATIONS = Object.freeze(['StringLiteral', 'Regex']);
export const TIER_2_EXCLUDED_MUTATIONS = Object.freeze(['StringLiteral', 'Regex', 'OptionalChaining']);

export const TIER_0_PATH_PATTERNS = Object.freeze([
  /^packages\/core\/src\/relay\/(?:noise|proto|tunnelManager|routeArbitrator|accountClient)\.ts$/,
  /^packages\/desktop\/src\/main\/(?:secretStore|ipc|workspaceFs|previewProtocol|mediaStreamProtocol|controlPlaneFetch|relayHostBridge|relayAccountService)\.ts$/,
  /^scripts\/signing\//,
  /^packages\/(?:desktop|mobile)\/scripts\/[^/]+-signing-config\.mjs$/,
  /^packages\/mobile\/src\/(?:capacitor-bridge|mobileRelayBridge|mobileRelayAccountService)\.ts$/,
]);

export const TIER_1_PATH_PATTERNS = Object.freeze([
  /^packages\/core\/src\//,
  /^scripts\/signing\//,
  /^packages\/(?:desktop|mobile)\/scripts\/[^/]+-signing-config\.mjs$/,
  /^packages\/desktop\/src\/main\//,
  /^packages\/desktop\/src\/renderer\/(?:gateway|stream|viewport)\//,
]);

const toPosix = (p) => String(p ?? '').replace(/\\/g, '/');

/** 判断源码路径是否属于 Tier 0 高危安全/协议/签名/桥接核心层 */
export function isTier0CorePath(rawFile) {
  const file = toPosix(rawFile);
  return TIER_0_PATH_PATTERNS.some((re) => re.test(file));
}

/** 判断源码路径是否属于架构自动归类的 Tier 1 核心层 */
export function isTier1CorePath(rawFile) {
  const file = toPosix(rawFile);
  return TIER_1_PATH_PATTERNS.some((re) => re.test(file));
}

/** 判断源码路径是否为 `.tsx` 视图组件 */
export function isViewComponentFile(rawFile) {
  return toPosix(rawFile).endsWith('.tsx');
}

/**
 * 解析文件或域集合的变异测试分层策略。
 *
 * @param {string} rawFile
 * @param {Array<{ domainName?: string, cfg?: Record<string, unknown> }>} matchedDomains
 * @param {{ mode?: 'diff' | 'domain' | 'test-only' }} opts
 */
export function resolveMutationPolicy(rawFile, matchedDomains = [], opts = {}) {
  const file = toPosix(rawFile);
  const mode = opts.mode ?? 'diff';
  const cfgs = (Array.isArray(matchedDomains) ? matchedDomains : [])
    .map((item) => (item && typeof item === 'object' && 'cfg' in item ? item.cfg : item))
    .filter((cfg) => cfg && typeof cfg === 'object');

  let tier;
  if (cfgs.some((cfg) => cfg.tier === MUTATION_TIERS.TIER0)) {
    tier = MUTATION_TIERS.TIER0;
  } else if (isTier0CorePath(file)) {
    tier = MUTATION_TIERS.TIER0;
  } else if (cfgs.some((cfg) => cfg.tier === MUTATION_TIERS.TIER1)) {
    tier = MUTATION_TIERS.TIER1;
  } else if (cfgs.length > 0 && cfgs.every((cfg) => cfg.tier === MUTATION_TIERS.TIER2)) {
    tier = MUTATION_TIERS.TIER2;
  } else if (isTier1CorePath(file)) {
    tier = MUTATION_TIERS.TIER1;
  } else if (cfgs.length > 0) {
    tier = MUTATION_TIERS.TIER1;
  } else {
    tier = MUTATION_TIERS.TIER2;
  }

  const registeredMinScores = cfgs
    .map((cfg) => cfg.minScore)
    .filter((v) => typeof v === 'number' && Number.isFinite(v));

  let minScore;
  if (tier === MUTATION_TIERS.TIER0 || tier === MUTATION_TIERS.TIER1) {
    const defaultMin = tier === MUTATION_TIERS.TIER0 ? TIER_0_DEFAULT_MIN_SCORE : TIER_1_DEFAULT_MIN_SCORE;
    if (mode === 'diff') {
      minScore =
        registeredMinScores.length > 0
          ? Math.max(defaultMin, Math.min(...registeredMinScores))
          : defaultMin;
    } else {
      minScore = registeredMinScores.length > 0 ? Math.min(...registeredMinScores) : defaultMin;
    }
  } else {
    const tier2Default = isViewComponentFile(file) ? TIER_2_VIEW_MIN_SCORE : TIER_2_DEFAULT_MIN_SCORE;
    minScore = registeredMinScores.length > 0 ? Math.min(...registeredMinScores) : tier2Default;
  }

  const explicitExcluded = [];
  for (const cfg of cfgs) {
    if (Array.isArray(cfg.excludedMutations) && cfg.excludedMutations.length > 0) {
      for (const name of cfg.excludedMutations) {
        if (typeof name === 'string' && name.trim()) {
          explicitExcluded.push(name.trim());
        }
      }
    }
  }

  const excludedMutations =
    explicitExcluded.length > 0
      ? [...new Set(explicitExcluded)]
      : tier === MUTATION_TIERS.TIER0
        ? [...TIER_0_EXCLUDED_MUTATIONS]
        : tier === MUTATION_TIERS.TIER1
          ? [...TIER_1_EXCLUDED_MUTATIONS]
          : [...TIER_2_EXCLUDED_MUTATIONS];

  return {
    tier,
    tierLabel: tier === MUTATION_TIERS.TIER0 ? 'Tier 0' : tier === MUTATION_TIERS.TIER1 ? 'Tier 1' : 'Tier 2',
    minScore,
    excludedMutations,
  };
}

/** 解析单个已登记 `MUTATION_DOMAINS` 条目的分层策略（用于单域运行与 test-only 守卫） */
export function resolveDomainTierPolicy(domainCfg) {
  const firstFile = Array.isArray(domainCfg?.mutate) && domainCfg.mutate.length > 0 ? domainCfg.mutate[0] : '';
  return resolveMutationPolicy(firstFile, domainCfg ? [{ cfg: domainCfg }] : [], { mode: 'domain' });
}
