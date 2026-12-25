import * as React from 'react';
import { DEFAULT_RELAY_CONTROL_PLANE_URL, isRelayDeviceIdentityError } from '@hermes-flux/core';
import {
  Check,
  ChevronLeft,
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
import { CloudBindGatewaySection } from '../settings/CloudBindGatewaySection.js';
import { MobileCloudBindPage } from '../settings/GatewayMobileSubpages.js';
import type {
  RelayBindingCodeView,
  SettingsActions,
  SettingsGatewayItem,
  SettingsSnapshot,
} from '../settings/settingsModel.js';

const OTP_LENGTH = 6;
const DEFAULT_BIND_TTL_SEC = 900;
const POLL_INTERVAL_MS = 4000;

export interface OnboardingCloudAuthStepProps {
  snapshot: SettingsSnapshot;
  actions: SettingsActions;
  isMobile: boolean;
  backLabel?: string;
  hideBackButton?: boolean;
  /** 是否嵌入在设置中心子页中：收起重复品牌徽标并与外层导航协同返回。 */
  embeddedInSettings?: boolean;
  /** OTP 验证步骤激活/退出时通知宿主（用于移动端顶部返回胶囊按层回退至邮箱输入）。 */
  onStepBackChange?: (stepBack: { title: string; onBack: () => void } | null) => void;
  onBack: () => void;
  onAuthenticated: () => void;
}

const SIMPLE_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Screen 2: Hermes Flux Cloud Email OTP / Password Authentication. */
export function OnboardingCloudAuthStep({
  snapshot,
  actions,
  isMobile,
  backLabel,
  hideBackButton = false,
  embeddedInSettings = false,
  onStepBackChange,
  onBack,
  onAuthenticated,
}: OnboardingCloudAuthStepProps): React.ReactElement {
  const density = isMobile ? 'mobile' : 'desktop';
  const actionSize = isMobile ? 'action' : 'lg';
  const relay = snapshot.relayAccount;
  const [authMode, setAuthMode] = React.useState<'otp' | 'password'>('otp');
  const [otpStep, setOtpStep] = React.useState<'email' | 'verify'>('email');
  const [email, setEmail] = React.useState(typeof relay?.email === 'string' ? relay.email : '');
  const [emailTouched, setEmailTouched] = React.useState(false);
  const [password, setPassword] = React.useState('');
  const [showPassword, setShowPassword] = React.useState(false);
  const controlPlaneUrl = relay?.controlPlaneUrl || DEFAULT_RELAY_CONTROL_PLANE_URL;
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

  React.useEffect(() => {
    if (!onStepBackChange) return;
    if (authMode === 'otp' && otpStep === 'verify') {
      onStepBackChange({
        title: t('settings.onboardOtpTitle'),
        onBack: () => {
          setOtpStep('email');
          setAuthError(null);
        },
      });
    } else {
      onStepBackChange(null);
    }
    return () => onStepBackChange(null);
  }, [authMode, otpStep, onStepBackChange]);

  const trimmedEmail = typeof email === 'string' ? email.trim() : '';
  const showEmailFormatHint =
    emailTouched && trimmedEmail.length > 0 && !SIMPLE_EMAIL_REGEX.test(trimmedEmail);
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
        setResendLeftSec(
          typeof res.retryAfterSec === 'number' && res.retryAfterSec > 0
            ? res.retryAfterSec
            : Math.min(60, res.expiresInSec ?? 60),
        );
        setTimeout(() => otpRefs.current[0]?.focus(), 20);
      } else {
        if (typeof res.retryAfterSec === 'number' && res.retryAfterSec > 0) {
          setResendLeftSec(res.retryAfterSec);
        }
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
        setOtpDigits(Array.from({ length: OTP_LENGTH }, () => ''));
        setTimeout(() => otpRefs.current[0]?.focus(), 20);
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
      <div className="hf-nav-push flex flex-col gap-4" data-testid="onboard-cloud-otp-verify">
        <div className={hideBackButton ? 'flex items-center justify-center' : 'flex items-center justify-between gap-2'}>
          {hideBackButton ? null : (
            <Button
              density={density}
              type="button"
              variant="ghost"
              size={isMobile ? 'default' : 'sm'}
              className="-ml-2"
              data-testid="onboard-otp-back-email"
              onClick={() => {
                setOtpStep('email');
                setAuthError(null);
              }}
            >
              <ChevronLeft size={14} aria-hidden="true" />
              <span>{t('settings.cloudChangeEmailBtn')}</span>
            </Button>
          )}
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
            <Input
              density={density}
              key={idx}
              ref={(el) => {
                otpRefs.current[idx] = el;
              }}
              variant="field"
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
          density={density}
          type="button"
          variant="default"
          size={actionSize}
          fullWidth
          disabled={busy || joined.length < OTP_LENGTH}
          data-testid="onboard-verify-otp-btn"
          onClick={() => void submitOtpCode(joined)}
        >
          {busy ? t('settings.cloudVerifyingOtpBtn') : t('settings.cloudVerifyOtpBtn')}
        </Button>

        <div className="flex items-center justify-between text-caption">
          <Button
            density={density}
            type="button"
            variant="ghost"
            size={isMobile ? 'sm' : 'xs'}
            className="tabular-nums"
            disabled={busy || resendLeftSec > 0}
            data-testid="onboard-resend-otp-btn"
            onClick={() => void handleRequestOtp()}
          >
            {resendLeftSec > 0
              ? t('settings.cloudResendCountdown', { seconds: String(resendLeftSec) })
              : t('settings.cloudResendOtpBtn')}
          </Button>
          <Button
            density={density}
            type="button"
            variant="ghost"
            size={isMobile ? 'sm' : 'xs'}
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
      <div className={hideBackButton ? 'flex items-center justify-center' : 'flex items-center justify-between gap-2'}>
        {hideBackButton ? null : (
          <Button
            density={density}
            type="button"
            variant="ghost"
            size={isMobile ? 'default' : 'sm'}
            className="-ml-2"
            data-testid="onboard-back-direct-btn"
            onClick={onBack}
          >
            <ChevronLeft size={14} aria-hidden="true" />
            <span>{backLabel || t(isMobile ? 'settings.onboardMobileBackWelcome' : 'settings.onboardBackToDirect')}</span>
          </Button>
        )}
        <Badge variant="outline">
          <ShieldCheck size={12} aria-hidden="true" />
          <span>{t('settings.onboardE2eeBadge')}</span>
        </Badge>
      </div>

      <div className="flex flex-col items-center gap-2 text-center">
        {isMobile || embeddedInSettings ? null : <BrandSwiftMark variant="badge" motion="static" size={48} />}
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
              density={density}
              id="hf-onboard-cloud-email"
              type="email"
              className={isMobile ? 'h-11 w-full' : 'h-10 w-full'}
              value={email}
              placeholder={t('settings.cloudEmailPlaceholder')}
              data-testid="onboard-cloud-email-input"
              onChange={(e) => {
                setEmail(e.target.value);
                if (authError) setAuthError(null);
              }}
              onBlur={() => setEmailTouched(true)}
            />
            {showEmailFormatHint ? (
              <p className="text-micro text-warning">{t('settings.cloudInvalidEmailHint')}</p>
            ) : null}
          </div>
          {displayError ? <p className="text-caption text-destructive">{displayError}</p> : null}
          <div className="flex flex-col gap-3 pt-2">
            <Button
              density={density}
              type="submit"
              variant="default"
              size={actionSize}
              fullWidth
              disabled={busy || !email.trim()}
              data-testid="onboard-send-otp-btn"
            >
              {busy ? t('settings.cloudSendingOtpBtn') : t('settings.cloudSendOtpBtn')}
            </Button>
            <Button
              density={density}
              type="button"
              variant="outline"
              size={actionSize}
              fullWidth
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
              density={density}
              id="hf-onboard-cloud-email"
              type="email"
              className={isMobile ? 'h-11 w-full' : 'h-10 w-full'}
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
                density={density}
                id="hf-onboard-cloud-password"
                type={showPassword ? 'text' : 'password'}
                className={isMobile ? 'h-11 w-full pr-12' : 'h-10 w-full pr-10'}
                value={password}
                placeholder={t('settings.onboardAuthPassInputPlaceholder')}
                data-testid="onboard-cloud-password-input"
                onChange={(e) => setPassword(e.target.value)}
              />
              <button
                type="button"
                data-density={density}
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
              density={density}
              type="submit"
              variant="default"
              size={actionSize}
              fullWidth
              disabled={busy || !email.trim() || !password}
              data-testid="onboard-cloud-login-btn"
            >
              {t('settings.onboardAuthLoginBtn')}
            </Button>
            <Button
              density={density}
              type="button"
              variant="outline"
              size={actionSize}
              fullWidth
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
  inlineGateway?: { readonly hasRelay?: boolean; readonly relayOnline?: boolean };
  snapshot: SettingsSnapshot;
  actions: SettingsActions;
  hideSkipButton?: boolean;
  isMobile?: boolean;
  onSkip: () => void;
  onSelectGatewayForLogin: (gatewayId: string) => void;
  onHeaderActionChange?: (action: React.ReactNode) => void;
}

/** Screen 3: Reuses Settings' CloudBindGatewaySection + online Gateway auto-discovery. */
export function OnboardingPluginWizardStep({
  inlineGateway,
  snapshot,
  actions,
  hideSkipButton = false,
  isMobile = false,
  onSkip,
  onSelectGatewayForLogin,
  onHeaderActionChange,
}: OnboardingPluginWizardStepProps): React.ReactElement {
  const relay = snapshot.relayAccount;
  const [bindTab, setBindTab] = React.useState<'agent' | 'manual'>('agent');
  const [localBindingCode, setLocalBindingCode] = React.useState<RelayBindingCodeView | null>(
    relay?.bindingCode ?? null,
  );
  const [codeBusy, setCodeBusy] = React.useState(false);
  const [codeError, setCodeError] = React.useState<string | null>(null);
  const [copiedId, setCopiedId] = React.useState<string | null>(null);
  const [nowMs, setNowMs] = React.useState(() => Date.now());
  const baselineLatchedRef = React.useRef<boolean>(relay?.status === 'signed_in');
  const baselineIdsRef = React.useRef<Set<string>>(
    new Set((relay?.instances ?? []).map((i) => i.instanceId)),
  );
  const autoRequestedRef = React.useRef(false);
  const [swapTargetId, setSwapTargetId] = React.useState<string>('');
  const [swapBusy, setSwapBusy] = React.useState(false);
  const [swapError, setSwapError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!baselineLatchedRef.current && relay?.status === 'signed_in' && !relay?.busy) {
      baselineLatchedRef.current = true;
      baselineIdsRef.current = new Set((relay.instances ?? []).map((i) => i.instanceId));
    }
  }, [relay?.status, relay?.busy, relay?.instances]);

  React.useEffect(() => {
    if (relay?.bindingCode) {
      setLocalBindingCode(relay.bindingCode);
    }
  }, [relay?.bindingCode]);

  const activeBindingCode = relay?.bindingCode ?? localBindingCode;
  const bindingRemainingSec = activeBindingCode
    ? Math.max(0, Math.floor((activeBindingCode.expiresAtMs - nowMs) / 1000))
    : 0;
  const isCodeActive = Boolean(activeBindingCode && bindingRemainingSec > 0);

  const handleGenerateCode = React.useCallback(async (): Promise<void> => {
    if (!actions.onRelayCreateBindingCode || codeBusy) return;
    setCodeBusy(true);
    setCodeError(null);
    try {
      const res = await actions.onRelayCreateBindingCode(DEFAULT_BIND_TTL_SEC);
      if (res.ok && res.preAuthKey) {
        const ttlSec = res.ttlSec ?? DEFAULT_BIND_TTL_SEC;
        setNowMs(Date.now());
        setLocalBindingCode({
          preAuthKey: res.preAuthKey,
          expiresAtMs: res.expiresAtMs ?? Date.now() + ttlSec * 1000,
          ttlSec,
        });
      } else if (!res.ok) {
        setCodeError(res.message || t('settings.cloudCreateCodeFailed'));
      } else {
        setNowMs(Date.now());
      }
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

  const discovered = (relay?.instances ?? []).find((inst) => {
    if (baselineIdsRef.current.has(inst.instanceId)) return false;
    const isOnline = Boolean(inst.online ?? inst.activePopHealthy);
    const hasRelay = typeof inst.hasRelay === 'boolean' ? inst.hasRelay : Boolean(inst.gwPubKeyHex);
    return isOnline || (hasRelay && inst.relayEnabled === false);
  });
  const isDiscoveredPaused = Boolean(
    discovered &&
      (typeof discovered.hasRelay === 'boolean' ? discovered.hasRelay : Boolean(discovered.gwPubKeyHex)) &&
      discovered.relayEnabled === false,
  );
  const admittedInstances = (relay?.instances ?? []).filter(
    (i) => (typeof i.hasRelay === 'boolean' ? i.hasRelay : Boolean(i.gwPubKeyHex)) && i.relayEnabled !== false,
  );
  const maxRelayGateways = relay?.maxRelayGateways ?? 2;
  const effectiveSwapId =
    admittedInstances.some((i) => i.instanceId === swapTargetId)
      ? swapTargetId
      : admittedInstances[0]?.instanceId ?? '';

  const handleSwapAndLogin = async (): Promise<void> => {
    if (!discovered || !effectiveSwapId || !actions.onRelayUpdateGatewayAccess || swapBusy) return;
    setSwapBusy(true);
    setSwapError(null);
    try {
      const nextAdmitted = [
        ...admittedInstances.filter((i) => i.instanceId !== effectiveSwapId).map((i) => i.instanceId),
        discovered.instanceId,
      ];
      const res = await actions.onRelayUpdateGatewayAccess(nextAdmitted);
      if (!res.ok) {
        setSwapError(res.message || t('settings.cloudActionFailed'));
        return;
      }
      onSelectGatewayForLogin(`relay_${discovered.instanceId}`);
    } catch (err) {
      setSwapError(err instanceof Error ? err.message : t('settings.cloudActionFailed'));
    } finally {
      setSwapBusy(false);
    }
  };

  const pausedDiscoveredCard = isDiscoveredPaused && discovered ? (
    <Surface
      level="card"
      padding="normal"
      className="flex flex-col gap-3"
      data-testid="onboard-discovered-paused-card"
    >
      <div className="flex flex-col gap-1">
        <span className="text-body font-semibold text-foreground">
          {t('settings.onboardWizardBoundPausedTitle', {
            admitted: String(admittedInstances.length),
            limit: String(maxRelayGateways),
          })}
        </span>
        <p className="text-caption text-muted-foreground">
          {t('settings.onboardWizardBoundPausedDesc', { limit: String(maxRelayGateways) })}
        </p>
      </div>
      {admittedInstances.length > 0 && actions.onRelayUpdateGatewayAccess ? (
        <div className="flex flex-col gap-2">
          <span className="text-caption font-medium text-secondary-foreground">
            {t('settings.onboardWizardSwapSelectLabel')}
          </span>
          <div className="divide-y divide-border-subtle overflow-hidden rounded-card border border-border-subtle bg-secondary/40">
            {admittedInstances.map((inst) => {
              const selected = inst.instanceId === effectiveSwapId;
              return (
                <button
                  key={inst.instanceId}
                  type="button"
                  aria-pressed={selected}
                  data-testid={`onboard-swap-option-${inst.instanceId}`}
                  disabled={swapBusy}
                  onClick={() => setSwapTargetId(inst.instanceId)}
                  className={`flex min-h-11 w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors ${
                    selected ? 'bg-info/10' : 'hover:bg-card-hover'
                  }`}
                >
                  <span className="truncate text-aux font-medium text-foreground">
                    {inst.displayName || inst.hostname || inst.instanceId}
                  </span>
                  {selected ? <Check size={14} className="shrink-0 text-info" aria-hidden="true" /> : null}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
      {swapError ? <p className="text-caption text-destructive">{swapError}</p> : null}
      <div className="flex flex-col gap-2">
        {admittedInstances.length > 0 && actions.onRelayUpdateGatewayAccess ? (
          <Button
            density={isMobile ? 'mobile' : 'desktop'}
            type="button"
            variant="default"
            size="action"
            fullWidth
            disabled={swapBusy || !effectiveSwapId}
            data-testid="onboard-discovered-swap-login-btn"
            onClick={() => void handleSwapAndLogin()}
          >
            {t('settings.onboardWizardSwapAndLoginBtn')}
          </Button>
        ) : null}
        <Button
          density={isMobile ? 'mobile' : 'desktop'}
          type="button"
          variant="outline"
          size="action"
          fullWidth
          disabled={swapBusy}
          data-testid="onboard-discovered-save-offline-btn"
          onClick={() => onSelectGatewayForLogin(`relay_${discovered.instanceId}`)}
        >
          {t('settings.onboardWizardSaveCredsOfflineBtn')}
        </Button>
      </div>
    </Surface>
  ) : null;

  const handleCopy = async (id: string, text: string): Promise<void> => {
    if (!text) return;
    const ok = await actions.onCopy(text);
    if (ok) {
      setCopiedId(id);
      actions.onNotify(t('settings.cloudBindingCodeCopied'));
      setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1600);
    }
  };

  const canGenCode = Boolean(actions.onRelayCreateBindingCode);
  const handleGenRef = React.useRef(handleGenerateCode);
  handleGenRef.current = handleGenerateCode;

  React.useEffect(() => {
    if (!onHeaderActionChange) return;
    if (isMobile && hideSkipButton) {
      onHeaderActionChange(
        <Button
          density="mobile"
          type="button"
          variant="ghost"
          size="icon-sm"
          className="hf-press"
          disabled={codeBusy || !canGenCode}
          aria-label={t('settings.cloudRegenerateCodeBtn')}
          data-testid="gateway-mobile-regenerate-code-btn"
          onClick={() => void handleGenRef.current()}
        >
          <RefreshCw size={17} className={codeBusy ? 'animate-spin' : undefined} aria-hidden="true" />
        </Button>,
      );
    } else {
      onHeaderActionChange(null);
    }
    return () => onHeaderActionChange(null);
  }, [onHeaderActionChange, isMobile, hideSkipButton, codeBusy, canGenCode]);

  if (inlineGateway) {
    return (
      <CloudBindGatewaySection
        inline
        hideHeading
        density={isMobile ? 'mobile' : 'desktop'}
        activeBindingCode={activeBindingCode}
        bindingRemainingSec={bindingRemainingSec}
        codeBusy={codeBusy}
        codeError={codeError}
        canGenerateCode={canGenCode}
        onGenerateBindingCode={handleGenerateCode}
        bindTab={bindTab}
        onBindTabChange={setBindTab}
        copiedId={copiedId}
        onCopy={(id, text) => void handleCopy(id, text)}
        showOnlineHint={Boolean(inlineGateway.hasRelay && inlineGateway.relayOnline)}
        pollingHint={t('settings.directInstallManualWaiting')}
        onlineHint={t('settings.directInstallRelayOnlineBadge')}
      />
    );
  }

  if (isMobile && hideSkipButton) {
    return (
      <div data-testid="onboard-plugin-wizard">
        <MobileCloudBindPage
          activeBindingCode={activeBindingCode}
          bindingRemainingSec={bindingRemainingSec}
          codeBusy={codeBusy}
          codeError={codeError}
          canGenerateCode={canGenCode}
          onGenerateBindingCode={() => void handleGenerateCode()}
          bindTab={bindTab}
          onBindTabChange={setBindTab}
          copiedId={copiedId}
          onCopy={(id, text) => void handleCopy(id, text)}
          discovered={isDiscoveredPaused ? null : discovered ?? null}
          pausedDiscoveredNode={pausedDiscoveredCard}
          onSelectGatewayForLogin={onSelectGatewayForLogin}
          hasHeaderHost={Boolean(onHeaderActionChange)}
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4" data-testid="onboard-plugin-wizard">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          {isMobile && hideSkipButton ? <p className="text-body">{t('settings.gatewayMobileBindHint')}</p> : <>
          <h3 className="text-title font-semibold text-foreground">{t('settings.cloudBindHeading')}</h3>
          <p className="text-caption text-muted-foreground">
            {t('settings.onboardWizardSubtitle', { email: relay?.email || '' })}
          </p>
          </>}
        </div>
        {hideSkipButton ? null : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="shrink-0 whitespace-nowrap"
            density={isMobile ? "mobile" : "desktop"}
            data-testid="onboard-wizard-skip-btn"
            onClick={onSkip}
          >
            {t('settings.onboardSkipWizard')}
          </Button>
        )}
      </div>

      <CloudBindGatewaySection
        showBothMethods={Boolean(isMobile && hideSkipButton)}
        density={isMobile ? "mobile" : "desktop"}
        activeBindingCode={activeBindingCode}
        bindingRemainingSec={bindingRemainingSec}
        codeBusy={codeBusy}
        codeError={codeError}
        canGenerateCode={Boolean(actions.onRelayCreateBindingCode)}
        onGenerateBindingCode={() => void handleGenerateCode()}
        bindTab={bindTab}
        onBindTabChange={setBindTab}
        copiedId={copiedId}
        onCopy={(id, text) => void handleCopy(id, text)}
        showOnlineHint={Boolean(discovered)}
        hideHeading
        hideGuidance={Boolean(discovered)}
        pollingHint={t('settings.onboardWizardPollingHint')}
      />

      {pausedDiscoveredCard ? (
        pausedDiscoveredCard
      ) : discovered ? (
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
            className="shrink-0 whitespace-nowrap"
            density={isMobile ? 'mobile' : 'desktop'}
            data-testid="onboard-discovered-login-btn"
            onClick={() => onSelectGatewayForLogin(`relay_${discovered.instanceId}`)}
          >
            {t('settings.onboardWizardGoLoginBtn')}
          </Button>
        </Surface>
      ) : null}
    </div>
  );
}

export interface OnboardingGatewayLoginStepProps {
  snapshot: SettingsSnapshot;
  actions: SettingsActions;
  isMobile?: boolean;
  initialTargetGatewayId?: string;
  onBindNew: () => void;
}

/** Screen 4: Select a bound Cloud Gateway and enter local Gateway credentials. */
export function OnboardingGatewayLoginStep({
  snapshot,
  actions,
  isMobile = false,
  initialTargetGatewayId,
  onBindNew,
}: OnboardingGatewayLoginStepProps): React.ReactElement {
  const density = isMobile ? 'mobile' : 'desktop';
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
      hasRelay: typeof inst.hasRelay === 'boolean' ? inst.hasRelay : Boolean(inst.gwPubKeyHex),
      ...(typeof inst.relayEnabled === 'boolean' ? { relayEnabled: inst.relayEnabled } : {}),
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
  const [busy, setBusy] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [savedOffline, setSavedOffline] = React.useState(false);
  const isTargetPausedRelay = Boolean(target?.hasRelay && target.relayEnabled === false);

  if (!target) {
    return (
      <div className="flex flex-col items-center gap-4 py-4 text-center" data-testid="onboard-gateway-login-empty">
        <span className="text-body font-semibold text-foreground">{t('settings.cloudGatewaysEmpty')}</span>
        <Button density={density} type="button" variant="default" onClick={onBindNew}>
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
        const res = await actions.onReauthGateway(
          target.id,
          { username: user, password: pass },
          isTargetPausedRelay ? { saveOfflineOnly: true } : undefined,
        );
        if (!res.ok) {
          setErrorMsg(res.message || t('settings.cloudActionFailed'));
        } else if (isTargetPausedRelay) {
          setSavedOffline(true);
        }
        return;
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

  const isDeviceIdentityErr =
    (target.status === 'auth_error' && isRelayDeviceIdentityError(target.error)) ||
    isRelayDeviceIdentityError(errorMsg ?? undefined) ||
    isRelayDeviceIdentityError(relay?.error);

  const reauthorizeDevice = async (): Promise<void> => {
    if (busy || !actions.onRelayReauthorizeDevice) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await actions.onRelayReauthorizeDevice();
      if (res && !res.ok) {
        setErrorMsg(res.message || t('settings.cloudActionFailed'));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4" data-testid="onboard-gateway-login">
      <div className="flex items-center justify-between gap-2">
        <Button density={density} type="button" variant="ghost" size={isMobile ? 'default' : 'sm'} data-testid="onboard-gw-bind-new-btn" onClick={onBindNew}>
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
                  className={`flex min-h-11 w-full items-center justify-between gap-2 px-3 py-3 text-left transition-colors ${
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

      {isDeviceIdentityErr && actions.onRelayReauthorizeDevice ? (
        <Surface level="card" padding="normal" className="flex flex-col gap-3" data-testid="onboard-device-reauth-card">
          <div className="flex flex-col gap-1">
            <h3 className="text-section font-semibold text-foreground">
              {t('settings.onboardGwLoginHeading', { name: target.name })}
            </h3>
            <p className="text-caption text-muted-foreground">
              {t('settings.cloudDeviceIdentityConflictDesc')}
            </p>
            {target.error || relay?.error ? (
              <p className="text-caption text-destructive">{target.error || relay?.error}</p>
            ) : null}
          </div>
          {errorMsg && errorMsg !== (target.error || relay?.error) ? (
            <p className="text-caption text-destructive">{errorMsg}</p>
          ) : null}
          <Button
            type="button"
            variant="default"
            density={isMobile ? 'mobile' : 'desktop'}
            fullWidth={isMobile}
            disabled={busy || Boolean(relay?.busy)}
            data-testid="relay-reauthorize-device-btn"
            onClick={() => void reauthorizeDevice()}
          >
            {busy || relay?.busy ? t('settings.cloudDeviceReauthorizingBtn') : t('settings.cloudDeviceReauthorizeBtn')}
          </Button>
        </Surface>
      ) : (
        <Surface level="card" padding="loose" className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <h3 className="text-section font-semibold text-foreground">
              {t('settings.onboardGwLoginHeading', { name: target.name })}
            </h3>
            <p className="text-caption text-muted-foreground">{t('settings.onboardGwLoginDesc')}</p>
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-caption font-medium text-secondary-foreground" htmlFor="hf-onboard-gw-user">
              {t('settings.onboardGwLoginUserLabel')}
            </label>
            <Input
              density={density}
              id="hf-onboard-gw-user"
              value={username}
              placeholder="admin"
              data-testid="onboard-gw-user-input"
              onChange={(e) => setUsername(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-caption font-medium text-secondary-foreground" htmlFor="hf-onboard-gw-pass">
              {t('settings.onboardGwLoginPassLabel')}
            </label>
            <Input
              density={density}
              id="hf-onboard-gw-pass"
              type="password"
              value={password}
              placeholder={t('settings.onboardGwLoginPassPlaceholder')}
              data-testid="onboard-gw-pass-input"
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          {isTargetPausedRelay ? (
            <p
              className="rounded-card border border-border-subtle bg-secondary/60 px-3 py-2 text-caption text-secondary-foreground"
              data-testid="onboard-gw-login-paused-banner"
            >
              {t('settings.onboardGwLoginPausedBanner')}
            </p>
          ) : null}
          {errorMsg ? <p className="text-caption text-destructive">{errorMsg}</p> : null}
          {savedOffline ? (
            <p className="text-caption text-success" data-testid="onboard-gw-login-saved-offline">
              {t('settings.onboardGwLoginSavedOfflineHint')}
            </p>
          ) : null}
          <Button
            density={density}
            fullWidth={isMobile}
            type="button"
            variant="default"
            disabled={busy}
            data-testid="onboard-gw-submit-btn"
            onClick={() => void submitCredentials(username.trim(), password)}
          >
            {isTargetPausedRelay
              ? t('settings.onboardGwLoginSaveOfflineBtn')
              : t('settings.onboardGwLoginSubmitBtn')}
          </Button>
          <Button
            density={density}
            fullWidth={isMobile}
            type="button"
            variant="ghost"
            size={isMobile ? 'default' : 'sm'}
            disabled={busy}
            data-testid="onboard-gw-skip-auth-btn"
            onClick={() => void submitCredentials('', '')}
          >
            {t('settings.onboardGwLoginSkipNoAuth')}
          </Button>
        </Surface>
      )}
    </div>
  );
}
