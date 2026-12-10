import * as React from 'react';
import {
  Bot,
  Check,
  ChevronLeft,
  Copy,
  Eye,
  EyeOff,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { t } from '../../i18n/index.js';
import { BrandSwiftMark } from '../../icons/BrandMark.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { Surface } from '../primitives/Surface.js';
import { Switch } from '../primitives/Switch.js';
import { SegmentedControl } from '../settings/SegmentedControl.js';
import type { SettingsActions, SettingsGatewayItem, SettingsSnapshot } from '../settings/settingsModel.js';

const OTP_LENGTH = 6;
const POLL_INTERVAL_MS = 4000;
const INSTALL_UNIX_CMD = 'curl -fsSL https://www.hermesflux.com/install-relay.sh | sh';
const INSTALL_WIN_CMD = 'irm https://www.hermesflux.com/install-relay.ps1 | iex';

function formatCountdownMmSs(remainingSec: number): string {
  const clamped = Math.max(0, Math.floor(remainingSec));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins < 10 ? `0${mins}` : mins}:${secs < 10 ? `0${secs}` : secs}`;
}

export interface OnboardingCloudAuthStepProps {
  snapshot: SettingsSnapshot;
  actions: SettingsActions;
  isMobile: boolean;
  onBack: () => void;
  onAuthenticated: () => void;
}

/** Screen 2: Hermes Flux Cloud Email OTP / Password Authentication. */
export function OnboardingCloudAuthStep({
  snapshot,
  actions,
  isMobile,
  onBack,
  onAuthenticated,
}: OnboardingCloudAuthStepProps): React.ReactElement {
  const relay = snapshot.relayAccount;
  const [authMode, setAuthMode] = React.useState<'otp' | 'password'>('otp');
  const [otpStep, setOtpStep] = React.useState<'email' | 'verify'>('email');
  const [email, setEmail] = React.useState(relay?.email || '');
  const [password, setPassword] = React.useState('');
  const [showPassword, setShowPassword] = React.useState(false);
  const controlPlaneUrl = relay?.controlPlaneUrl || 'https://cloud.hermesflux.com';
  const [otpDigits, setOtpDigits] = React.useState<string[]>(() => Array.from({ length: OTP_LENGTH }, () => ''));
  const [resendLeftSec, setResendLeftSec] = React.useState(0);
  const [authBusy, setAuthBusy] = React.useState(false);
  const [authError, setAuthError] = React.useState<string | null>(null);
  const otpRefs = React.useRef<Array<HTMLInputElement | null>>([]);

  React.useEffect(() => {
    if (resendLeftSec <= 0) return undefined;
    const timer = setInterval(() => setResendLeftSec((s) => (s > 1 ? s - 1 : 0)), 1000);
    return () => clearInterval(timer);
  }, [resendLeftSec]);

  React.useEffect(() => {
    if (relay?.status === 'signed_in') {
      onAuthenticated();
    }
  }, [relay?.status, onAuthenticated]);

  const busy = Boolean(relay?.busy) || authBusy;
  const displayError = authError || relay?.error || null;

  const handleRequestOtp = async (event?: React.FormEvent): Promise<void> => {
    event?.preventDefault();
    if (!actions.onRelayRequestOtp || busy) return;
    setAuthBusy(true);
    setAuthError(null);
    try {
      const res = await actions.onRelayRequestOtp({ controlPlaneUrl, email });
      if (res.ok) {
        setOtpStep('verify');
        setOtpDigits(Array.from({ length: OTP_LENGTH }, () => ''));
        setResendLeftSec(Math.min(60, res.expiresInSec ?? 60));
        setTimeout(() => otpRefs.current[0]?.focus(), 20);
      } else {
        setAuthError(res.message || t('settings.cloudOtpSendFailed'));
      }
    } finally {
      setAuthBusy(false);
    }
  };

  const submitOtpCode = async (code: string): Promise<void> => {
    if (!actions.onRelayVerifyOtp || busy) return;
    setAuthBusy(true);
    setAuthError(null);
    try {
      const res = await actions.onRelayVerifyOtp({ controlPlaneUrl, email, code });
      if (!res.ok) {
        setAuthError(res.message || t('settings.cloudOtpVerifyFailed'));
      }
    } finally {
      setAuthBusy(false);
    }
  };

  const applyOtpDigits = (startIdx: number, raw: string): void => {
    const clean = raw.replace(/\D/g, '');
    if (!clean) return;
    const next = [...otpDigits];
    if (clean.length >= OTP_LENGTH) {
      for (let i = 0; i < OTP_LENGTH; i += 1) next[i] = clean[i] ?? '';
      setOtpDigits(next);
      otpRefs.current[OTP_LENGTH - 1]?.focus();
      void submitOtpCode(next.join(''));
      return;
    }
    let cursor = startIdx;
    for (const ch of clean) {
      if (cursor >= OTP_LENGTH) break;
      next[cursor] = ch;
      cursor += 1;
    }
    setOtpDigits(next);
    if (cursor < OTP_LENGTH) otpRefs.current[cursor]?.focus();
    else if (next.every((d) => d.length === 1)) void submitOtpCode(next.join(''));
  };

  const handlePasswordSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (!actions.onRelayLogin || busy) return;
    setAuthBusy(true);
    setAuthError(null);
    try {
      const res = await actions.onRelayLogin({ controlPlaneUrl, email, password });
      if (!res.ok) {
        setAuthError(res.message || t('settings.cloudActionFailed'));
      }
    } finally {
      setAuthBusy(false);
    }
  };

  if (authMode === 'otp' && otpStep === 'verify') {
    const joined = otpDigits.join('');
    return (
      <div className="flex flex-col gap-4" data-testid="onboard-cloud-otp-verify">
        <div className="flex items-center justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="onboard-otp-back-email"
            onClick={() => {
              setOtpStep('email');
              setAuthError(null);
            }}
          >
            <ChevronLeft size={14} aria-hidden="true" />
            <span>{t('settings.cloudChangeEmailBtn')}</span>
          </Button>
          <Badge variant="outline">
            <ShieldCheck size={12} aria-hidden="true" />
            <span>{t('settings.onboardE2eeBadge')}</span>
          </Badge>
        </div>

        <div className="flex flex-col items-center gap-1 text-center">
          <h3 className="text-section font-semibold text-foreground">{t('settings.onboardOtpTitle')}</h3>
          <p className="text-caption text-muted-foreground">{t('settings.cloudOtpSentHint', { email })}</p>
        </div>

        <div className="hf-onboard-otp-row">
          {otpDigits.map((digit, idx) => (
            <input
              key={idx}
              ref={(el) => {
                otpRefs.current[idx] = el;
              }}
              type="text"
              inputMode="numeric"
              maxLength={OTP_LENGTH}
              className="hf-onboard-otp-cell"
              aria-label={t('settings.cloudOtpDigitLabel', { index: String(idx + 1) })}
              data-testid={`onboard-otp-digit-${idx}`}
              value={digit}
              onChange={(e) => {
                const raw = e.target.value.replace(/\D/g, '');
                if (!raw) {
                  const next = [...otpDigits];
                  next[idx] = '';
                  setOtpDigits(next);
                  return;
                }
                applyOtpDigits(idx, raw);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Backspace' && !otpDigits[idx] && idx > 0) {
                  e.preventDefault();
                  const next = [...otpDigits];
                  next[idx - 1] = '';
                  setOtpDigits(next);
                  otpRefs.current[idx - 1]?.focus();
                } else if (e.key === 'ArrowLeft' && idx > 0) {
                  otpRefs.current[idx - 1]?.focus();
                } else if (e.key === 'ArrowRight' && idx < OTP_LENGTH - 1) {
                  otpRefs.current[idx + 1]?.focus();
                }
              }}
              onPaste={(e) => {
                const text = e.clipboardData.getData('text');
                if (text) {
                  e.preventDefault();
                  applyOtpDigits(idx, text);
                }
              }}
            />
          ))}
        </div>

        {displayError ? <p className="text-center text-caption text-destructive">{displayError}</p> : null}

        <Button
          type="button"
          variant="default"
          disabled={busy || joined.length < OTP_LENGTH}
          data-testid="onboard-verify-otp-btn"
          onClick={() => void submitOtpCode(joined)}
        >
          {busy ? t('settings.cloudVerifyingOtpBtn') : t('settings.cloudVerifyOtpBtn')}
        </Button>

        <div className="flex items-center justify-between text-caption">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={busy || resendLeftSec > 0}
            data-testid="onboard-resend-otp-btn"
            onClick={() => void handleRequestOtp()}
          >
            {resendLeftSec > 0
              ? t('settings.cloudResendCountdown', { seconds: String(resendLeftSec) })
              : t('settings.cloudResendOtpBtn')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-testid="onboard-switch-pass-btn"
            onClick={() => {
              setAuthMode('password');
              setAuthError(null);
            }}
          >
            {t('settings.cloudTogglePasswordMode')}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5" data-testid="onboard-cloud-auth">
      <div className="flex items-center justify-between gap-2">
        <Button type="button" variant="ghost" size="sm" className="-ml-2" data-testid="onboard-back-direct-btn" onClick={onBack}>
          <ChevronLeft size={14} aria-hidden="true" />
          <span>{t('settings.onboardBackToDirect')}</span>
        </Button>
        <Badge variant="outline">
          <ShieldCheck size={12} aria-hidden="true" />
          <span>{t('settings.onboardE2eeBadge')}</span>
        </Badge>
      </div>

      {isMobile && authMode === 'otp' ? (
        <Surface level="card" padding="normal" className="flex flex-col gap-2">
          <span className="text-aux font-semibold text-foreground">{t('settings.cloudIntroTitle')}</span>
          <span className="text-caption text-muted-foreground">{t('settings.cloudValueNatDesc')}</span>
          <span className="text-caption text-muted-foreground">{t('settings.cloudValueE2eeDesc')}</span>
        </Surface>
      ) : null}

      <div className="flex flex-col items-center gap-2 text-center">
        <BrandSwiftMark variant="badge" motion="static" size={48} />
        <h3 className="text-title font-semibold text-foreground">
          {authMode === 'password' ? t('settings.onboardAuthPassTitle') : t('settings.onboardAuthTitle')}
        </h3>
        <p className="text-aux text-muted-foreground">
          {authMode === 'password' ? t('settings.onboardAuthPassHint') : t('settings.cloudAuthHint')}
        </p>
      </div>

      {authMode === 'otp' ? (
        <form className="flex flex-col gap-4" onSubmit={(e) => void handleRequestOtp(e)}>
          <div className="flex flex-col gap-1">
            <label className="text-aux font-medium text-secondary-foreground" htmlFor="hf-onboard-cloud-email">
              {t('settings.onboardAuthEmailLabel')}
            </label>
            <Input
              id="hf-onboard-cloud-email"
              type="email"
              className="h-10 w-full"
              value={email}
              placeholder={t('settings.cloudEmailPlaceholder')}
              data-testid="onboard-cloud-email-input"
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          {displayError ? <p className="text-caption text-destructive">{displayError}</p> : null}
          <div className="flex flex-col gap-3 pt-2">
            <Button
              type="submit"
              variant="default"
              size="lg"
              className="w-full"
              disabled={busy || !email.trim()}
              data-testid="onboard-send-otp-btn"
            >
              {busy ? t('settings.cloudSendingOtpBtn') : t('settings.cloudSendOtpBtn')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="w-full"
              data-testid="onboard-toggle-auth-mode"
              onClick={() => {
                setAuthMode('password');
                setAuthError(null);
              }}
            >
              {t('settings.cloudTogglePasswordMode')}
            </Button>
          </div>
        </form>
      ) : (
        <form className="flex flex-col gap-4" onSubmit={(e) => void handlePasswordSubmit(e)}>
          <div className="flex flex-col gap-1">
            <label className="text-aux font-medium text-secondary-foreground" htmlFor="hf-onboard-cloud-email">
              {t('settings.onboardAuthEmailLabel')}
            </label>
            <Input
              id="hf-onboard-cloud-email"
              type="email"
              className="h-10 w-full"
              value={email}
              placeholder={t('settings.cloudEmailPlaceholder')}
              data-testid="onboard-cloud-email-input"
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-aux font-medium text-secondary-foreground" htmlFor="hf-onboard-cloud-password">
              {t('settings.onboardAuthPassFieldLabel')}
            </label>
            <div className="hf-onboard-pass-wrap">
              <Input
                id="hf-onboard-cloud-password"
                type={showPassword ? 'text' : 'password'}
                className="h-10 w-full pr-10"
                value={password}
                placeholder={t('settings.onboardAuthPassInputPlaceholder')}
                data-testid="onboard-cloud-password-input"
                onChange={(e) => setPassword(e.target.value)}
              />
              <button
                type="button"
                className="hf-onboard-pass-eye"
                aria-label={showPassword ? t('settings.cloudHidePassword') : t('settings.cloudShowPassword')}
                onClick={() => setShowPassword((prev) => !prev)}
              >
                {showPassword ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
              </button>
            </div>
          </div>
          {displayError ? <p className="text-caption text-destructive">{displayError}</p> : null}
          <div className="flex flex-col gap-3 pt-2">
            <Button
              type="submit"
              variant="default"
              size="lg"
              className="w-full"
              disabled={busy || !email.trim() || !password}
              data-testid="onboard-cloud-login-btn"
            >
              {t('settings.onboardAuthLoginBtn')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="w-full"
              data-testid="onboard-toggle-auth-mode"
              onClick={() => {
                setAuthMode('otp');
                setAuthError(null);
              }}
            >
              {t('settings.cloudToggleOtpMode')}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

export interface OnboardingPluginWizardStepProps {
  snapshot: SettingsSnapshot;
  actions: SettingsActions;
  onSkip: () => void;
  onSelectGatewayForLogin: (gatewayId: string) => void;
}

/** Screen 3: Headless Binding Code + Agent/Manual Install Wizard + Online Discovery. */
export function OnboardingPluginWizardStep({
  snapshot,
  actions,
  onSkip,
  onSelectGatewayForLogin,
}: OnboardingPluginWizardStepProps): React.ReactElement {
  const relay = snapshot.relayAccount;
  const bindingCode = relay?.bindingCode ?? null;
  const [installMode, setInstallMode] = React.useState<'agent' | 'manual'>('agent');
  const [manualOs, setManualOs] = React.useState<'unix' | 'windows'>('unix');
  const [manualBindMethod, setManualBindMethod] = React.useState<'code' | 'browser'>('code');
  const [includeCode, setIncludeCode] = React.useState(true);
  const [codeBusy, setCodeBusy] = React.useState(false);
  const [copiedId, setCopiedId] = React.useState<string | null>(null);
  const [nowMs, setNowMs] = React.useState(() => Date.now());
  const baselineIdsRef = React.useRef<Set<string>>(
    new Set((relay?.instances ?? []).map((i) => i.instanceId)),
  );
  const autoRequestedRef = React.useRef(false);

  const isCodeActive = Boolean(bindingCode && bindingCode.expiresAtMs > nowMs);

  const handleGenerateCode = React.useCallback(async (): Promise<void> => {
    if (!actions.onRelayCreateBindingCode || codeBusy) return;
    setCodeBusy(true);
    try {
      await actions.onRelayCreateBindingCode(900);
      setNowMs(Date.now());
    } finally {
      setCodeBusy(false);
    }
  }, [actions, codeBusy]);

  React.useEffect(() => {
    if (autoRequestedRef.current || isCodeActive) return;
    autoRequestedRef.current = true;
    void handleGenerateCode();
  }, [isCodeActive, handleGenerateCode]);

  React.useEffect(() => {
    const tick = setInterval(() => setNowMs(Date.now()), 1000);
    const poll = setInterval(() => {
      void actions.onRelayRefreshInstances?.();
    }, POLL_INTERVAL_MS);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [actions]);

  const discovered = (relay?.instances ?? []).find(
    (inst) => !baselineIdsRef.current.has(inst.instanceId) && (inst.online ?? inst.activePopHealthy),
  );

  const copyWithFeedback = async (id: string, text: string): Promise<void> => {
    const ok = await actions.onCopy(text);
    if (ok) {
      setCopiedId(id);
      actions.onNotify(t('settings.cloudBindingCodeCopied'));
      setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1800);
    }
  };

  const preAuthKey = bindingCode?.preAuthKey ?? '';
  const agentPrompt = includeCode
    ? preAuthKey
      ? t('settings.cloudBindAgentPrompt', { key: preAuthKey })
      : t('settings.cloudBindAgentPromptPlaceholder')
    : t('settings.onboardWizardAgentLoginPrompt');
  const installCmd = manualOs === 'windows' ? INSTALL_WIN_CMD : INSTALL_UNIX_CMD;
  const stdinBindCmd =
    manualOs === 'windows'
      ? `'${preAuthKey || '<BINDING_CODE>'}' | hermes-flux-relay up --auth-key-stdin`
      : `printf '%s\\n' '${preAuthKey || '<BINDING_CODE>'}' | hermes-flux-relay up --auth-key-stdin`;

  return (
    <div className="flex flex-col gap-4" data-testid="onboard-plugin-wizard">
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h3 className="text-section font-semibold text-foreground">{t('settings.onboardWizardTitle')}</h3>
          <p className="text-caption text-muted-foreground">
            {t('settings.onboardWizardSubtitle', { email: relay?.email || '' })}
          </p>
        </div>
        <Button type="button" variant="ghost" size="xs" data-testid="onboard-wizard-skip-btn" onClick={onSkip}>
          {t('settings.onboardSkipWizard')}
        </Button>
      </div>

      <SegmentedControl
        variant="tabs"
        ariaLabel={t('settings.onboardWizardTitle')}
        value={installMode}
        options={[
          { value: 'agent', label: t('settings.cloudBindTabAgent') },
          { value: 'manual', label: t('settings.cloudBindTabManual') },
        ]}
        onChange={(v) => setInstallMode(v)}
      />

      {installMode === 'agent' ? (
        <div className="flex flex-col gap-3">
          <Surface level="card" padding="normal" className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-caption font-semibold text-foreground">{t('settings.cloudBindingCodeLabel')}</span>
              <span className="font-code text-caption text-muted-foreground">
                {bindingCode
                  ? isCodeActive
                    ? t('settings.cloudBindingCodeValidity', {
                        time: formatCountdownMmSs((bindingCode.expiresAtMs - nowMs) / 1000),
                      })
                    : t('settings.cloudBindingCodeExpired')
                  : t('settings.loading')}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <code className="flex-1 truncate rounded-inner bg-background px-3 py-2 font-code text-caption text-foreground">
                {preAuthKey || '…'}
              </code>
              <Button
                type="button"
                variant="secondary"
                size="xs"
                disabled={!preAuthKey}
                onClick={() => void copyWithFeedback('code', preAuthKey)}
              >
                {copiedId === 'code' ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                <span>{t('settings.cloudCopyBtn')}</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={codeBusy}
                onClick={() => void handleGenerateCode()}
              >
                <RefreshCw size={12} aria-hidden="true" />
              </Button>
            </div>
          </Surface>

          <Surface level="card" padding="normal" className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-aux font-semibold text-foreground">
                <Bot size={15} aria-hidden="true" />
                <span>{t('settings.cloudBindAgentDesc')}</span>
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-caption text-muted-foreground">{t('settings.onboardWizardAgentToggle')}</span>
              <Switch checked={includeCode} onCheckedChange={setIncludeCode} />
            </div>
            <div className="rounded-inner bg-background p-3 text-caption text-foreground">{agentPrompt}</div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={includeCode && !preAuthKey}
              data-testid="onboard-copy-agent-prompt-btn"
              onClick={() => void copyWithFeedback('agent', agentPrompt)}
            >
              <Copy size={13} aria-hidden="true" />
              <span>{t('settings.cloudBindAgentCopyBtn')}</span>
            </Button>
          </Surface>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <Surface level="card" padding="normal" className="flex flex-col gap-2">
            <span className="text-aux font-semibold text-foreground">{t('settings.onboardWizardStep1Title')}</span>
            <SegmentedControl
              variant="compact"
              ariaLabel={t('settings.onboardWizardStep1Title')}
              value={manualOs}
              options={[
                { value: 'unix', label: 'Linux / macOS' },
                { value: 'windows', label: 'Windows PowerShell' },
              ]}
              onChange={(v) => setManualOs(v)}
            />
            <code className="break-all rounded-inner bg-background p-2 font-code text-caption text-foreground">
              {installCmd}
            </code>
            <div className="flex items-center justify-between gap-2">
              <span className="text-caption text-muted-foreground">{t('settings.onboardWizardStep1Hint')}</span>
              <Button
                type="button"
                variant="secondary"
                size="xs"
                onClick={() => void copyWithFeedback('install', installCmd)}
              >
                <Copy size={12} aria-hidden="true" />
                <span>{t('settings.onboardWizardCopyCmdBtn')}</span>
              </Button>
            </div>
          </Surface>

          <Surface level="card" padding="normal" className="flex flex-col gap-2">
            <span className="text-aux font-semibold text-foreground">{t('settings.onboardWizardStep2Title')}</span>
            <SegmentedControl
              variant="compact"
              ariaLabel={t('settings.onboardWizardStep2Title')}
              value={manualBindMethod}
              options={[
                { value: 'code', label: t('settings.onboardWizardBindCodeTab') },
                { value: 'browser', label: t('settings.onboardWizardBindBrowserTab') },
              ]}
              onChange={(v) => setManualBindMethod(v)}
            />
            {manualBindMethod === 'code' ? (
              <>
                <p className="text-caption text-muted-foreground">{t('settings.onboardWizardStdinDesc')}</p>
                <code className="break-all rounded-inner bg-background p-2 font-code text-caption text-foreground">
                  {stdinBindCmd}
                </code>
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  onClick={() => void copyWithFeedback('stdin', stdinBindCmd)}
                >
                  <Copy size={12} aria-hidden="true" />
                  <span>{t('settings.onboardWizardCopyCmdBtn')}</span>
                </Button>
              </>
            ) : (
              <>
                <p className="text-caption text-muted-foreground">{t('settings.onboardWizardBrowserDesc')}</p>
                <div className="flex items-center gap-2">
                  <code className="flex-1 rounded-inner bg-background p-2 font-code text-caption text-foreground">
                    hermes-flux-relay login
                  </code>
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs"
                    onClick={() => void copyWithFeedback('login', 'hermes-flux-relay login')}
                  >
                    <Copy size={12} aria-hidden="true" />
                    <span>{t('settings.cloudCopyBtn')}</span>
                  </Button>
                </div>
              </>
            )}
          </Surface>
        </div>
      )}

      {discovered ? (
        <Surface
          level="card"
          padding="normal"
          className="flex flex-wrap items-center justify-between gap-2"
          data-testid="onboard-discovered-banner"
        >
          <div className="flex items-center gap-2">
            <Check size={16} className="text-success" aria-hidden="true" />
            <div className="flex flex-col">
              <span className="text-aux font-semibold text-foreground">
                {t('settings.onboardWizardDetectedTitle', {
                  name: discovered.displayName || discovered.hostname,
                })}
              </span>
              <span className="font-code text-caption text-muted-foreground">
                {t('settings.onboardWizardDetectedMeta', {
                  region: discovered.activePopRegion || discovered.activePopId || 'Relay',
                })}
              </span>
            </div>
          </div>
          <Button
            type="button"
            variant="default"
            size="sm"
            data-testid="onboard-discovered-login-btn"
            onClick={() => onSelectGatewayForLogin(`relay_${discovered.instanceId}`)}
          >
            {t('settings.onboardWizardGoLoginBtn')}
          </Button>
        </Surface>
      ) : (
        <div className="flex items-center gap-2 rounded-card border border-border-subtle bg-card px-3 py-2 text-caption text-muted-foreground">
          <span className="size-2 shrink-0 rounded-full bg-warning" aria-hidden="true" />
          <span>{t('settings.onboardWizardWaiting')}</span>
        </div>
      )}
    </div>
  );
}

export interface OnboardingGatewayLoginStepProps {
  snapshot: SettingsSnapshot;
  actions: SettingsActions;
  initialTargetGatewayId?: string;
  onBindNew: () => void;
}

/** Screen 4: Select a bound Cloud Gateway and enter local Gateway credentials. */
export function OnboardingGatewayLoginStep({
  snapshot,
  actions,
  initialTargetGatewayId,
  onBindNew,
}: OnboardingGatewayLoginStepProps): React.ReactElement {
  const relay = snapshot.relayAccount;
  const cloudGateways: SettingsGatewayItem[] = React.useMemo(() => {
    const items = (snapshot.gateways ?? []).filter((g) => g.routeKind === 'relay' || g.id.startsWith('relay_'));
    if (items.length > 0) return items;
    return (relay?.instances ?? []).map((inst) => ({
      id: `relay_${inst.instanceId}`,
      name: inst.displayName || inst.hostname || inst.instanceId,
      url: `https://${inst.instanceId}.relay.hermes.internal`,
      enabled: true,
      routeKind: 'relay',
      status: inst.online ? 'connected' : 'offline',
      latencyMs: 0,
      isDefault: false,
      activeCount: 0,
      hasStoredPassword: false,
    }));
  }, [snapshot.gateways, relay?.instances]);

  const [selectedId, setSelectedId] = React.useState(() => {
    if (initialTargetGatewayId && cloudGateways.some((g) => g.id === initialTargetGatewayId)) {
      return initialTargetGatewayId;
    }
    const needAuth = cloudGateways.find((g) => g.status === 'auth_error');
    return needAuth?.id || cloudGateways[0]?.id || '';
  });
  const target = cloudGateways.find((g) => g.id === selectedId) ?? cloudGateways[0];

  const [username, setUsername] = React.useState(target?.username || 'admin');
  const [password, setPassword] = React.useState('');
  const [remember, setRemember] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  if (!target) {
    return (
      <div className="flex flex-col items-center gap-4 py-4 text-center" data-testid="onboard-gateway-login-empty">
        <span className="text-body font-semibold text-foreground">{t('settings.cloudGatewaysEmpty')}</span>
        <Button type="button" variant="default" onClick={onBindNew}>
          {t('settings.onboardGwLoginBindNew')}
        </Button>
      </div>
    );
  }

  const submitCredentials = async (user: string, pass: string): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const instanceId = target.id.startsWith('relay_') ? target.id.slice('relay_'.length) : target.id;
      if (actions.onReauthGateway) {
        const res = await actions.onReauthGateway(target.id, { username: user, password: pass });
        if (!res.ok) {
          setErrorMsg(res.message || t('settings.cloudActionFailed'));
          return;
        }
      }
      if (actions.onRelayConnectInstance) {
        const res = await actions.onRelayConnectInstance(instanceId);
        if (!res.ok) {
          setErrorMsg(res.message || t('settings.cloudActionFailed'));
        }
      } else {
        await actions.onConnectGatewayInstance?.(target.id);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4" data-testid="onboard-gateway-login">
      <div className="flex items-center justify-between gap-2">
        <Button type="button" variant="ghost" size="sm" data-testid="onboard-gw-bind-new-btn" onClick={onBindNew}>
          <Plus size={14} aria-hidden="true" />
          <span>{t('settings.onboardGwLoginBindNew')}</span>
        </Button>
        <Badge variant="outline">
          <Lock size={11} aria-hidden="true" />
          <span>{t('settings.onboardGwLoginTunnelReady')}</span>
        </Badge>
      </div>

      {cloudGateways.length > 1 ? (
        <div className="flex flex-col gap-2">
          <span className="text-caption font-medium text-secondary-foreground">
            {t('settings.onboardGwLoginSelectLabel', { count: String(cloudGateways.length) })}
          </span>
          <Surface level="card" padding="none" className="flex flex-col divide-y divide-border-subtle">
            {cloudGateways.map((gw) => {
              const selected = gw.id === target.id;
              const isAuthed = gw.status === 'connected';
              return (
                <button
                  key={gw.id}
                  type="button"
                  data-testid={`onboard-gw-select-${gw.id}`}
                  className={`flex w-full items-center justify-between gap-2 px-3 py-3 text-left transition-colors ${
                    selected ? 'bg-card-active' : 'hover:bg-card-hover'
                  }`}
                  onClick={() => {
                    setSelectedId(gw.id);
                    setUsername(gw.username || 'admin');
                    setErrorMsg(null);
                  }}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className={`size-2 shrink-0 rounded-full ${isAuthed ? 'bg-success' : 'bg-destructive'}`} />
                    <span className="truncate text-aux font-medium text-foreground">{gw.name}</span>
                  </div>
                  <Badge variant="outline">
                    {isAuthed ? t('settings.onboardGwLoginAuthedBadge') : t('settings.onboardGwLoginNeedAuthBadge')}
                  </Badge>
                </button>
              );
            })}
          </Surface>
        </div>
      ) : null}

      <Surface level="card" padding="loose" className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h3 className="text-section font-semibold text-foreground">
            {t('settings.onboardGwLoginHeading', { name: target.name })}
          </h3>
          <p className="text-caption text-muted-foreground">{t('settings.onboardGwLoginDesc')}</p>
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-caption font-medium text-secondary-foreground">
            {t('settings.onboardGwLoginUserLabel')}
          </label>
          <Input
            value={username}
            placeholder="admin"
            data-testid="onboard-gw-user-input"
            onChange={(e) => setUsername(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-caption font-medium text-secondary-foreground">
            {t('settings.onboardGwLoginPassLabel')}
          </label>
          <Input
            type="password"
            value={password}
            placeholder={t('settings.onboardGwLoginPassPlaceholder')}
            data-testid="onboard-gw-pass-input"
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-caption text-secondary-foreground">{t('settings.onboardGwLoginRemember')}</span>
          <Switch checked={remember} onCheckedChange={setRemember} />
        </div>
        {errorMsg ? <p className="text-caption text-destructive">{errorMsg}</p> : null}
        <Button
          type="button"
          variant="default"
          disabled={busy}
          data-testid="onboard-gw-submit-btn"
          onClick={() => void submitCredentials(username.trim(), password)}
        >
          {t('settings.onboardGwLoginSubmitBtn')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={busy}
          data-testid="onboard-gw-skip-auth-btn"
          onClick={() => void submitCredentials('', '')}
        >
          {t('settings.onboardGwLoginSkipNoAuth')}
        </Button>
      </Surface>
    </div>
  );
}
