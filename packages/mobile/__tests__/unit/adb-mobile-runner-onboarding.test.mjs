import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { openCloudPasswordLoginStep } from '../adb-mobile-runner.mjs';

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
} = {}) {
  const state = {
    screen: initialScreen,
    authMode: initialAuthMode,
    otpStep: initialOtpStep,
    clickedTestIds: [],
  };

  const getVisibleTestIds = () => {
    if (state.screen === 'connect') {
      return ['onboard-cloud-entry-btn', 'onboard-mobile-tab-direct'];
    }
    if (state.screen === 'cloud-auth' && state.authMode === 'otp' && state.otpStep === 'verify') {
      return [
        'onboard-cloud-otp-verify',
        'onboard-verify-otp-btn',
        'onboard-resend-otp-btn',
        'onboard-switch-pass-btn',
      ];
    }
    if (state.screen === 'cloud-auth' && state.authMode === 'otp' && state.otpStep === 'email') {
      return [
        'onboard-cloud-auth',
        'onboard-cloud-email-input',
        'onboard-send-otp-btn',
        'onboard-toggle-auth-mode',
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
    evalExpr: async (expression) => vm.runInNewContext(expression, { document }),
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
