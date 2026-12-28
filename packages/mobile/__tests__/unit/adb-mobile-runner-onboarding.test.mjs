import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { openCloudPasswordLoginStep } from '../adb-mobile-runner.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');
const DIRECT_RUNNER_PATH = path.join(REPO_ROOT, 'packages/mobile/__tests__/adb-mobile-runner.mjs');
const JUNCTION_RUNNER_PATH = path.join(
  REPO_ROOT,
  'node_modules/@hermes-flux/mobile/__tests__/adb-mobile-runner.mjs',
);
const MISSING_APK_FIXTURE = path.join(HERE, '__missing-debug-fixture__.apk');

async function flushMicrotasks(turns = 6) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

/**
 * Minimal DOM + state harness mirroring GatewayOnboardingFlow & OnboardingCloudAuthStep:
 *   - screen === 'connect' (Arrival): renders `onboard-cloud-entry-btn`
 *   - screen === 'cloud-auth', authMode === 'otp', otpStep === 'email': renders `onboard-toggle-auth-mode`
 *   - screen === 'cloud-auth', authMode === 'otp', otpStep === 'verify': renders `onboard-switch-pass-btn`
 *   - screen === 'cloud-auth', authMode === 'password': renders `onboard-cloud-password-input` & `onboard-cloud-login-btn`
 */
function createOnboardingDomHarness({
  initialScreen = 'connect',
  initialAuthMode = 'otp',
  initialOtpStep = 'email',
  cloudEntryTargetOtpStep = 'email',
  hidePasswordSwitch = false,
  availableAtMs = -Infinity,
} = {}) {
  const state = {
    screen: initialScreen,
    authMode: initialAuthMode,
    otpStep: initialOtpStep,
    clickedTestIds: [],
    probeTimes: [],
  };

  const getVisibleTestIds = () => {
    if (Date.now() < availableAtMs) return [];
    if (state.screen === 'connect') {
      return ['onboard-cloud-entry-btn', 'onboard-mobile-tab-direct'];
    }
    if (state.screen === 'cloud-auth' && state.authMode === 'otp' && state.otpStep === 'verify') {
      return [
        'onboard-cloud-otp-verify',
        'onboard-verify-otp-btn',
        'onboard-resend-otp-btn',
        ...(hidePasswordSwitch ? [] : ['onboard-switch-pass-btn']),
      ];
    }
    if (state.screen === 'cloud-auth' && state.authMode === 'otp' && state.otpStep === 'email') {
      return [
        'onboard-cloud-auth',
        'onboard-cloud-email-input',
        'onboard-send-otp-btn',
        ...(hidePasswordSwitch ? [] : ['onboard-toggle-auth-mode']),
      ];
    }
    if (state.screen === 'cloud-auth' && state.authMode === 'password') {
      return [
        'onboard-cloud-auth',
        'onboard-cloud-email-input',
        'onboard-cloud-password-input',
        'onboard-cloud-login-btn',
        'onboard-toggle-auth-mode',
      ];
    }
    return [];
  };

  const makeElement = (testId) => ({
    disabled: false,
    offsetParent: {},
    scrollIntoView() {},
    click() {
      state.clickedTestIds.push(testId);
      if (testId === 'onboard-cloud-entry-btn') {
        state.screen = 'cloud-auth';
        state.authMode = 'otp';
        state.otpStep = cloudEntryTargetOtpStep;
      } else if (testId === 'onboard-toggle-auth-mode') {
        state.authMode = state.authMode === 'otp' ? 'password' : 'otp';
      } else if (testId === 'onboard-switch-pass-btn') {
        state.authMode = 'password';
      }
    },
  });

  const document = {
    querySelector(selector) {
      const visible = getVisibleTestIds();
      const parts = String(selector)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      for (const part of parts) {
        const match = /^\[data-testid="([^"]+)"\]$/.exec(part);
        if (!match) continue;
        if (visible.includes(match[1])) {
          return makeElement(match[1]);
        }
      }
      return null;
    },
  };

  const cdpClient = {
    evalExpr: async (expression) => {
      if (String(expression).startsWith('Boolean(')) {
        state.probeTimes.push(Date.now());
      }
      return vm.runInNewContext(expression, { document });
    },
  };

  return { state, document, cdpClient };
}

test('useRealBackend=true transitions from Arrival screen through cloud-entry and toggle-auth-mode to password login form', async () => {
  const { state, document, cdpClient } = createOnboardingDomHarness({
    initialScreen: 'connect',
    initialAuthMode: 'otp',
    initialOtpStep: 'email',
  });

  await openCloudPasswordLoginStep(cdpClient, { useRealBackend: true, timeoutMs: 0 });

  assert.equal(state.screen, 'cloud-auth');
  assert.equal(state.authMode, 'password');
  assert.deepEqual(state.clickedTestIds, ['onboard-cloud-entry-btn', 'onboard-toggle-auth-mode']);
  assert.ok(document.querySelector('[data-testid="onboard-cloud-email-input"]'));
  assert.ok(document.querySelector('[data-testid="onboard-cloud-password-input"]'));
  assert.ok(document.querySelector('[data-testid="onboard-cloud-login-btn"]'));
});

test('useRealBackend=true also succeeds when cloud-entry opens otpStep=verify exposing onboard-switch-pass-btn', async () => {
  const { state, document, cdpClient } = createOnboardingDomHarness({
    initialScreen: 'connect',
    cloudEntryTargetOtpStep: 'verify',
  });

  await openCloudPasswordLoginStep(cdpClient, { useRealBackend: true, timeoutMs: 0 });

  assert.equal(state.screen, 'cloud-auth');
  assert.equal(state.authMode, 'password');
  assert.deepEqual(state.clickedTestIds, ['onboard-cloud-entry-btn', 'onboard-switch-pass-btn']);
  assert.ok(document.querySelector('[data-testid="onboard-cloud-password-input"]'));
});

test('useRealBackend=false preserves otpStep=verify direct switch to password login via onboard-switch-pass-btn', async () => {
  const { state, document, cdpClient } = createOnboardingDomHarness({
    initialScreen: 'cloud-auth',
    initialAuthMode: 'otp',
    initialOtpStep: 'verify',
  });

  await openCloudPasswordLoginStep(cdpClient, { useRealBackend: false, timeoutMs: 0 });

  assert.equal(state.screen, 'cloud-auth');
  assert.equal(state.authMode, 'password');
  assert.deepEqual(state.clickedTestIds, ['onboard-switch-pass-btn']);
  assert.ok(document.querySelector('[data-testid="onboard-cloud-password-input"]'));
  assert.ok(document.querySelector('[data-testid="onboard-cloud-login-btn"]'));
});

test('useRealBackend=false rejects without mutating UI when not on otpStep=verify (preserves local-stack precondition)', async () => {
  const { state, cdpClient } = createOnboardingDomHarness({
    initialScreen: 'connect',
    initialAuthMode: 'otp',
    initialOtpStep: 'email',
  });

  await assert.rejects(
    () => openCloudPasswordLoginStep(cdpClient, { useRealBackend: false, timeoutMs: 0 }),
    /Timed out after 0ms waiting for: clickable \[data-testid="onboard-switch-pass-btn"\]/,
  );

  assert.equal(state.screen, 'connect');
  assert.deepEqual(state.clickedTestIds, []);
});

test('useRealBackend=true rejects cleanly without clicking unrelated controls when Arrival button is absent', async () => {
  const { state, cdpClient } = createOnboardingDomHarness({
    initialScreen: 'cloud-auth',
    initialAuthMode: 'otp',
    initialOtpStep: 'verify',
  });

  await assert.rejects(
    () => openCloudPasswordLoginStep(cdpClient, { useRealBackend: true, timeoutMs: 0 }),
    /Timed out after 0ms waiting for: clickable \[data-testid="onboard-cloud-entry-btn"\]/,
  );

  assert.equal(state.authMode, 'otp');
  assert.equal(state.otpStep, 'verify');
  assert.deepEqual(state.clickedTestIds, []);
});

test('useRealBackend=true clicks only cloud-entry and propagates timeout when password switch button is missing', async () => {
  const { state, cdpClient } = createOnboardingDomHarness({
    initialScreen: 'connect',
    hidePasswordSwitch: true,
  });

  await assert.rejects(
    () => openCloudPasswordLoginStep(cdpClient, { useRealBackend: true, timeoutMs: 0 }),
    /Timed out after 0ms waiting for: clickable \[data-testid="onboard-toggle-auth-mode"\], \[data-testid="onboard-switch-pass-btn"\]/,
  );

  assert.equal(state.screen, 'cloud-auth');
  assert.equal(state.authMode, 'otp');
  assert.deepEqual(state.clickedTestIds, ['onboard-cloud-entry-btn']);
});

test('openCloudPasswordLoginStep propagates CDP evaluation rejections without swallowing errors', async () => {
  const { state, cdpClient } = createOnboardingDomHarness({
    initialScreen: 'connect',
  });
  let evalCalls = 0;
  const failingCdpClient = {
    evalExpr: async (expression) => {
      evalCalls += 1;
      // Let first clickSelector (probe + click on onboard-cloud-entry-btn) complete, then reject on second step.
      if (evalCalls >= 3) {
        throw new Error('CDP WebSocket closed before response (code=1006)');
      }
      return cdpClient.evalExpr(expression);
    },
  };

  await assert.rejects(
    () => openCloudPasswordLoginStep(failingCdpClient, { useRealBackend: true, timeoutMs: 0 }),
    /CDP WebSocket closed before response \(code=1006\)/,
  );

  assert.deepEqual(state.clickedTestIds, ['onboard-cloud-entry-btn']);
  assert.equal(state.authMode, 'otp');
});

test('waitForCondition retries within positive timeout and clicks once target appears', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const start = Date.now();
    const { state, cdpClient } = createOnboardingDomHarness({
      initialScreen: 'cloud-auth',
      initialAuthMode: 'otp',
      initialOtpStep: 'verify',
      availableAtMs: start + 250,
    });

    const pending = openCloudPasswordLoginStep(cdpClient, { useRealBackend: false, timeoutMs: 500 });
    await flushMicrotasks();
    assert.deepEqual(state.probeTimes, [start]);
    assert.deepEqual(state.clickedTestIds, []);

    t.mock.timers.tick(250);
    await pending;

    assert.deepEqual(state.probeTimes, [start, start + 250]);
    assert.deepEqual(state.clickedTestIds, ['onboard-switch-pass-btn']);
    assert.equal(state.authMode, 'password');
  } finally {
    t.mock.timers.reset();
  }
});

test('waitForCondition expires at exact timeoutMs boundary without starting a late probe or click', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const start = Date.now();
    const { state, cdpClient } = createOnboardingDomHarness({
      initialScreen: 'cloud-auth',
      initialAuthMode: 'otp',
      initialOtpStep: 'verify',
      availableAtMs: start + 500,
    });

    const pending = openCloudPasswordLoginStep(cdpClient, { useRealBackend: false, timeoutMs: 500 });
    const caught = pending.then(
      () => null,
      (err) => err,
    );

    await flushMicrotasks();
    assert.deepEqual(state.probeTimes, [start]);

    t.mock.timers.tick(250);
    await flushMicrotasks();
    assert.deepEqual(state.probeTimes, [start, start + 250]);

    t.mock.timers.tick(250);
    const err = await caught;

    assert.ok(err instanceof Error, 'Expected timeout error at boundary');
    assert.match(err.message, /Timed out after 500ms waiting for: clickable \[data-testid="onboard-switch-pass-btn"\]/);
    assert.deepEqual(state.probeTimes, [start, start + 250]);
    assert.deepEqual(state.clickedTestIds, []);
    assert.equal(state.authMode, 'otp');
  } finally {
    t.mock.timers.reset();
  }
});

test('waitForCondition does not probe or click when timer wakes up past deadline', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const start = Date.now();
    const { state, cdpClient } = createOnboardingDomHarness({
      initialScreen: 'cloud-auth',
      initialAuthMode: 'otp',
      initialOtpStep: 'verify',
      availableAtMs: start + 500,
    });

    const pending = openCloudPasswordLoginStep(cdpClient, { useRealBackend: false, timeoutMs: 500 });
    const caught = pending.then(
      () => null,
      (err) => err,
    );

    await flushMicrotasks();
    assert.deepEqual(state.probeTimes, [start]);

    // Simulate stalled event loop: wall clock jumps past the 500ms deadline before the 250ms retry wakes.
    t.mock.timers.setTime(start + 350);
    t.mock.timers.tick(250);
    const err = await caught;

    assert.ok(err instanceof Error, 'Expected timeout error after delayed wakeup');
    assert.match(err.message, /Timed out after 500ms waiting for: clickable \[data-testid="onboard-switch-pass-btn"\]/);
    assert.deepEqual(state.probeTimes, [start]);
    assert.deepEqual(state.clickedTestIds, []);
    assert.equal(state.authMode, 'otp');
  } finally {
    t.mock.timers.reset();
  }
});

test('CLI entrypoint executes main on direct and workspace-junction paths, but stays silent on ESM import', () => {
  const childEnv = { ...process.env, E2E_APK_PATH: MISSING_APK_FIXTURE };

  const direct = spawnSync(process.execPath, [DIRECT_RUNNER_PATH], {
    cwd: REPO_ROOT,
    env: childEnv,
    encoding: 'utf8',
    timeout: 15_000,
  });
  assert.equal(direct.status, 1, `Direct CLI must fail on missing APK, got stdout=${direct.stdout} stderr=${direct.stderr}`);
  assert.match(direct.stdout, /Hermes Flux Emulator ADB Automated Verifier/);
  assert.match(direct.stderr, /Debug APK not found:/);

  assert.equal(
    fs.existsSync(JUNCTION_RUNNER_PATH),
    true,
    `Expected workspace junction path to exist: ${JUNCTION_RUNNER_PATH}`,
  );
  const junction = spawnSync(process.execPath, [JUNCTION_RUNNER_PATH], {
    cwd: REPO_ROOT,
    env: childEnv,
    encoding: 'utf8',
    timeout: 15_000,
  });
  assert.equal(junction.status, 1, `Junction CLI must fail on missing APK, got stdout=${junction.stdout} stderr=${junction.stderr}`);
  assert.match(junction.stdout, /Hermes Flux Emulator ADB Automated Verifier/);
  assert.match(junction.stderr, /Debug APK not found:/);

  const imported = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(DIRECT_RUNNER_PATH).href)});`],
    {
      cwd: REPO_ROOT,
      env: childEnv,
      encoding: 'utf8',
      timeout: 15_000,
    },
  );
  assert.equal(imported.status, 0, `ESM import must exit 0 silently, got stderr=${imported.stderr}`);
  assert.equal(imported.stdout.trim(), '');
  assert.equal(imported.stderr.trim(), '');
});
