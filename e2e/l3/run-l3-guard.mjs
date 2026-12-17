/**
 * Playwright L3 JSON summary verification helper.
 * Prevents silent test skips or empty globs from producing false-green CI runs.
 */

export function parseOptionalInt(rawValue, label) {
  if (rawValue === undefined || rawValue === null || String(rawValue).trim() === '') {
    return null;
  }
  const num = Number(String(rawValue).trim());
  if (!Number.isInteger(num) || num < 0) {
    throw new Error(`Invalid ${label}: expected non-negative integer, got "${rawValue}"`);
  }
  return num;
}

export function verifyL3Summary(summary, options = {}) {
  const minPassed = options.minPassed ?? null;
  const maxSkipped = options.maxSkipped ?? null;
  const stats = summary && typeof summary === 'object' ? summary.stats : null;
  if (!stats || typeof stats !== 'object') {
    return {
      ok: false,
      passed: 0,
      skipped: 0,
      unexpected: 0,
      reason: 'Playwright JSON report is missing stats object',
    };
  }

  const expected = Number(stats.expected ?? 0);
  const flaky = Number(stats.flaky ?? 0);
  const skipped = Number(stats.skipped ?? 0);
  const unexpected = Number(stats.unexpected ?? 0);
  if (
    !Number.isFinite(expected) ||
    !Number.isFinite(flaky) ||
    !Number.isFinite(skipped) ||
    !Number.isFinite(unexpected)
  ) {
    return {
      ok: false,
      passed: 0,
      skipped: 0,
      unexpected: 0,
      reason: `Playwright JSON report stats contain non-numeric counts: ${JSON.stringify(stats)}`,
    };
  }

  const passed = expected + flaky;
  if (unexpected > 0) {
    return {
      ok: false,
      passed,
      skipped,
      unexpected,
      reason: `L3 guard failed: unexpected=${unexpected} (> 0)`,
    };
  }
  if (minPassed !== null && passed < minPassed) {
    return {
      ok: false,
      passed,
      skipped,
      unexpected,
      reason: `L3 guard failed: passed=${passed} < FLUX_L3_MIN_PASSED=${minPassed}`,
    };
  }
  if (maxSkipped !== null && skipped > maxSkipped) {
    return {
      ok: false,
      passed,
      skipped,
      unexpected,
      reason: `L3 guard failed: skipped=${skipped} > FLUX_L3_MAX_SKIPPED=${maxSkipped}`,
    };
  }

  return {
    ok: true,
    passed,
    skipped,
    unexpected,
    reason: `passed=${passed}, skipped=${skipped}, unexpected=${unexpected}`,
  };
}
