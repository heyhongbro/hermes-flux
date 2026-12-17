import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOptionalInt, verifyL3Summary } from '../../e2e/l3/run-l3-guard.mjs';

test('parseOptionalInt accepts unset/valid ints and rejects negative or non-integer values', () => {
  assert.equal(parseOptionalInt(undefined, 'FLUX_L3_MIN_PASSED'), null);
  assert.equal(parseOptionalInt('', 'FLUX_L3_MIN_PASSED'), null);
  assert.equal(parseOptionalInt('0', 'FLUX_L3_MAX_SKIPPED'), 0);
  assert.equal(parseOptionalInt('25', 'FLUX_L3_MIN_PASSED'), 25);
  assert.throws(() => parseOptionalInt('-1', 'FLUX_L3_MAX_SKIPPED'), /non-negative integer/);
  assert.throws(() => parseOptionalInt('2.5', 'FLUX_L3_MIN_PASSED'), /non-negative integer/);
});

test('verifyL3Summary enforces minPassed, maxSkipped, unexpected, and valid stats', () => {
  const exactPass = verifyL3Summary(
    { stats: { expected: 24, flaky: 1, skipped: 5, unexpected: 0 } },
    { minPassed: 25, maxSkipped: 5 },
  );
  assert.equal(exactPass.ok, true);
  assert.equal(exactPass.passed, 25);

  const tooFewPassed = verifyL3Summary(
    { stats: { expected: 24, flaky: 0, skipped: 5, unexpected: 0 } },
    { minPassed: 25, maxSkipped: 5 },
  );
  assert.equal(tooFewPassed.ok, false);
  assert.match(tooFewPassed.reason, /passed=24 < FLUX_L3_MIN_PASSED=25/);

  const tooManySkipped = verifyL3Summary(
    { stats: { expected: 25, flaky: 0, skipped: 6, unexpected: 0 } },
    { minPassed: 25, maxSkipped: 5 },
  );
  assert.equal(tooManySkipped.ok, false);
  assert.match(tooManySkipped.reason, /skipped=6 > FLUX_L3_MAX_SKIPPED=5/);

  const hasUnexpected = verifyL3Summary(
    { stats: { expected: 25, flaky: 0, skipped: 0, unexpected: 1 } },
    { minPassed: 25, maxSkipped: 5 },
  );
  assert.equal(hasUnexpected.ok, false);
  assert.match(hasUnexpected.reason, /unexpected=1/);

  const missingStats = verifyL3Summary({}, { minPassed: 1, maxSkipped: 0 });
  assert.equal(missingStats.ok, false);
  assert.match(missingStats.reason, /missing stats/);

  const nonNumericStats = verifyL3Summary({ stats: { expected: 'bad' } }, { minPassed: 1, maxSkipped: 0 });
  assert.equal(nonNumericStats.ok, false);
  assert.match(nonNumericStats.reason, /non-numeric/);
});
