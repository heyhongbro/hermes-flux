import * as React from 'react';
import {
  Check,
  Cloud,
  Copy,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  LogOut,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { t } from '../../i18n/index.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { SegmentedControl } from './SegmentedControl.js';
import { SettingField, SettingInset, SettingRow, SettingSection, SettingTwoColumn } from './SettingRow.js';
import { SettingsSectionHeading } from './SettingsSectionHeading.js';
import { CloudInstanceRoutesEditor } from './CloudInstanceRoutesEditor.js';
import type {
  RelayAccountInstanceView,
  RelayAccountSnapshot,
  RelayBindingCodeView,
  SettingsActions,
  SettingsGatewayItem,
  SettingsSnapshot,
} from './settingsModel.js';

const OTP_LENGTH = 6;
const DEFAULT_BIND_TTL_SEC = 900;
const POLL_INTERVAL_MS = 4000;

function formatBytesArithmetic(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'] as const;
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  const rounded = unitIdx === 0 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${units[unitIdx]}`;
}

function formatCountdownMmSs(remainingSec: number): string {
  const clamped = Math.max(0, Math.floor(remainingSec));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  const mm = mins < 10 ? `0${mins}` : `${mins}`;
  const ss = secs < 10 ? `0${secs}` : `${secs}`;
  return `${mm}:${ss}`;
}

function formatRelativeSeen(timestampMs: number | null | undefined, nowMs: number): string {
  if (!timestampMs || !Number.isFinite(timestampMs)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 60) return t('settings.cloudTimeJustNow');
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return t('settings.cloudTimeMinutesAgo', { count: diffMin });
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return t('settings.cloudTimeHoursAgo', { count: diffHour });
  const diffDay = Math.floor(diffHour / 24);
  return t('settings.cloudTimeDaysAgo', { count: diffDay });
}

function maskPreAuthKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length <= 12) return trimmed;
  return `${trimmed.slice(0, 6)}••••${trimmed.slice(-4)}`;
}

export function CloudSettingsPanel({
  snapshot,
  actions,
}: {
  snapshot: SettingsSnapshot;
  actions: SettingsActions;
}): React.ReactElement {
  const relay: RelayAccountSnapshot = snapshot.relayAccount ?? {
    status: 'signed_out',
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    instances: [],
    busy: false,
  };

  // Auth state (signed-out)
  const [authMode, setAuthMode] = React.useState<'otp' | 'password'>('otp');
  const [otpStep, setOtpStep] = React.useState<'email' | 'verify'>('email');
  const [email, setEmail] = React.useState('');
  const [otpDigits, setOtpDigits] = React.useState<string[]>(() => Array.from({ length: OTP_LENGTH }, () => ''));
  const [password, setPassword] = React.useState('');
  const [showPassword, setShowPassword] = React.useState(false);
  const [controlPlaneUrl, setControlPlaneUrl] = React.useState(relay.controlPlaneUrl);
  const [showServerUrl, setShowServerUrl] = React.useState(false);
  const [authBusy, setAuthBusy] = React.useState(false);
  const [authError, setAuthError] = React.useState<string | null>(null);
  const [resendCountdown, setResendCountdown] = React.useState(0);
  const otpInputRefs = React.useRef<Array<HTMLInputElement | null>>([]);

  // Signed-in state
  const [bindExpanded, setBindExpanded] = React.useState(() => relay.instances.length === 0);
  const [bindTab, setBindTab] = React.useState<'agent' | 'manual'>('agent');
  const [localBindingCode, setLocalBindingCode] = React.useState<RelayBindingCodeView | null>(
    relay.bindingCode ?? null,
  );
  const [codeBusy, setCodeBusy] = React.useState(false);
  const [codeError, setCodeError] = React.useState<string | null>(null);
  const [copiedId, setCopiedId] = React.useState<string | null>(null);
  const [nowMs, setNowMs] = React.useState(() => Date.now());
  const [newlyBoundDetected, setNewlyBoundDetected] = React.useState(false);
  const baselineInstanceCountRef = React.useRef<number>(relay.instances.length);

  // Instance management state
  const [renamingId, setRenamingId] = React.useState<string | null>(null);
  const [renameDraft, setRenameDraft] = React.useState('');
  const [confirmUnbindId, setConfirmUnbindId] = React.useState<string | null>(null);
  const [reauthInstanceId, setReauthInstanceId] = React.useState<string | null>(null);
  const [reauthUsername, setReauthUsername] = React.useState('');
  const [reauthPassword, setReauthPassword] = React.useState('');
  const [routesInstanceId, setRoutesInstanceId] = React.useState<string | null>(null);
  const [confirmRevokeDeviceId, setConfirmRevokeDeviceId] = React.useState<string | null>(null);
  const [rowBusyId, setRowBusyId] = React.useState<string | null>(null);
  const [panelError, setPanelError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setControlPlaneUrl(relay.controlPlaneUrl);
  }, [relay.controlPlaneUrl]);

  React.useEffect(() => {
    if (relay.bindingCode) {
      setLocalBindingCode(relay.bindingCode);
    }
  }, [relay.bindingCode]);

  React.useEffect(() => {
    if (relay.status === 'signed_in') {
      setAuthError(null);
      setPassword('');
      setOtpStep('email');
      setOtpDigits(Array.from({ length: OTP_LENGTH }, () => ''));
    } else {
      setLocalBindingCode(null);
      setNewlyBoundDetected(false);
      setCodeError(null);
      setReauthInstanceId(null);
      setReauthUsername('');
      setReauthPassword('');
      setRoutesInstanceId(null);
      setConfirmUnbindId(null);
      setConfirmRevokeDeviceId(null);
      setRenamingId(null);
      setRenameDraft('');
      setPanelError(null);
    }
  }, [relay.status]);

  React.useEffect(() => {
    if (relay.instances.length === 0) {
      setBindExpanded(true);
    }
    if (localBindingCode && relay.instances.length > baselineInstanceCountRef.current) {
      setNewlyBoundDetected(true);
    }
  }, [relay.instances.length, localBindingCode]);

  // Resend countdown timer for OTP
  React.useEffect(() => {
    if (resendCountdown <= 0) return;
    const timer = globalThis.setInterval(() => {
      setResendCountdown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => globalThis.clearInterval(timer);
  }, [resendCountdown]);

  const activeBindingCode = relay.bindingCode ?? localBindingCode;
  const bindingRemainingSec = activeBindingCode
    ? Math.max(0, Math.floor((activeBindingCode.expiresAtMs - nowMs) / 1000))
    : 0;
  const isBindingCodeActive = Boolean(activeBindingCode && bindingRemainingSec > 0);

  // Countdown tick + polling while binding code is active
  React.useEffect(() => {
    if (relay.status !== 'signed_in' || !isBindingCodeActive) return;
    const tickTimer = globalThis.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    const pollTimer = globalThis.setInterval(() => {
      void actions.onRelayRefreshInstances?.();
    }, POLL_INTERVAL_MS);
    return () => {
      globalThis.clearInterval(tickTimer);
      globalThis.clearInterval(pollTimer);
    };
  }, [relay.status, isBindingCodeActive, actions.onRelayRefreshInstances]);

  const handleCopy = async (id: string, text: string): Promise<void> => {
    if (!text) return;
    const ok = await actions.onCopy(text);
    if (ok) {
      setCopiedId(id);
      actions.onNotify(t('settings.cloudBindingCodeCopied'));
      globalThis.setTimeout(() => {
        setCopiedId((prev) => (prev === id ? null : prev));
      }, 1600);
    }
  };

  const handleRequestOtp = async (event?: React.FormEvent): Promise<void> => {
    event?.preventDefault();
    const trimmedEmail = email.trim();
    if (!trimmedEmail || authBusy || relay.busy) return;
    if (!actions.onRelayRequestOtp) {
      setAuthError(t('settings.cloudOtpSendFailed'));
      return;
    }
    setAuthBusy(true);
    setAuthError(null);
    try {
      const res = await actions.onRelayRequestOtp({
        controlPlaneUrl: controlPlaneUrl.trim(),
        email: trimmedEmail,
      });
      if (res.ok) {
        setOtpStep('verify');
        setOtpDigits(Array.from({ length: OTP_LENGTH }, () => ''));
        setResendCountdown(typeof res.expiresInSec === 'number' && res.expiresInSec > 0 ? Math.min(60, res.expiresInSec) : 60);
      } else {
        setAuthError(res.message || t('settings.cloudOtpSendFailed'));
      }
    } finally {
      setAuthBusy(false);
    }
  };

  const handleVerifyOtp = async (event?: React.FormEvent): Promise<void> => {
    event?.preventDefault();
    const code = otpDigits.join('');
    if (code.length !== OTP_LENGTH || authBusy || relay.busy) return;
    if (!actions.onRelayVerifyOtp) {
      setAuthError(t('settings.cloudOtpVerifyFailed'));
      return;
    }
    setAuthBusy(true);
    setAuthError(null);
    try {
      const res = await actions.onRelayVerifyOtp({
        controlPlaneUrl: controlPlaneUrl.trim(),
        email: email.trim(),
        code,
      });
      if (!res.ok) {
        setAuthError(res.message || t('settings.cloudOtpVerifyFailed'));
      }
    } finally {
      setAuthBusy(false);
    }
  };

  const handlePasswordLogin = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (!actions.onRelayLogin || authBusy || relay.busy) return;
    setAuthBusy(true);
    setAuthError(null);
    try {
      const res = await actions.onRelayLogin({
        controlPlaneUrl: controlPlaneUrl.trim(),
        email: email.trim(),
        password,
      });
      if (!res.ok) {
        setAuthError(res.message || t('settings.relayLoginFailed'));
      } else {
        setPassword('');
      }
    } finally {
      setAuthBusy(false);
    }
  };

  const applyOtpDigitsFrom = (startIndex: number, rawDigits: string): void => {
    const clean = rawDigits.replace(/\D/g, '');
    if (!clean) {
      setOtpDigits((prev) => {
        const next = [...prev];
        next[startIndex] = '';
        return next;
      });
      return;
    }
    setOtpDigits((prev) => {
      const next = [...prev];
      const offset = clean.length >= OTP_LENGTH ? 0 : startIndex;
      for (let i = 0; i < clean.length && offset + i < OTP_LENGTH; i += 1) {
        next[offset + i] = clean[i];
      }
      return next;
    });
    const nextFocus = Math.min(OTP_LENGTH - 1, (clean.length >= OTP_LENGTH ? 0 : startIndex) + clean.length);
    otpInputRefs.current[nextFocus]?.focus();
  };

  const handleOtpKeyDown = (index: number, event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Backspace') {
      if (!otpDigits[index] && index > 0) {
        event.preventDefault();
        setOtpDigits((prev) => {
          const next = [...prev];
          next[index - 1] = '';
          return next;
        });
        otpInputRefs.current[index - 1]?.focus();
      }
      return;
    }
    if (event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault();
      otpInputRefs.current[index - 1]?.focus();
    } else if (event.key === 'ArrowRight' && index < OTP_LENGTH - 1) {
      event.preventDefault();
      otpInputRefs.current[index + 1]?.focus();
    }
  };

  const handleGenerateBindingCode = async (): Promise<void> => {
    if (!actions.onRelayCreateBindingCode || codeBusy) return;
    setCodeBusy(true);
    setCodeError(null);
    setNewlyBoundDetected(false);
    baselineInstanceCountRef.current = relay.instances.length;
    try {
      const res = await actions.onRelayCreateBindingCode(DEFAULT_BIND_TTL_SEC);
      if (res.ok && res.preAuthKey) {
        const ttlSec = res.ttlSec ?? DEFAULT_BIND_TTL_SEC;
        const expiresAtMs = res.expiresAtMs ?? Date.now() + ttlSec * 1000;
        setNowMs(Date.now());
        setLocalBindingCode({
          preAuthKey: res.preAuthKey,
          expiresAtMs,
          ttlSec,
        });
      } else {
        setCodeError(res.message || t('settings.cloudCreateCodeFailed'));
      }
    } finally {
      setCodeBusy(false);
    }
  };

  const handleRenameSubmit = async (instanceId: string): Promise<void> => {
    if (!actions.onRelayRenameInstance || rowBusyId) return;
    setRowBusyId(instanceId);
    setPanelError(null);
    try {
      const trimmed = renameDraft.trim();
      const res = await actions.onRelayRenameInstance(instanceId, trimmed || null);
      if (res.ok) {
        setRenamingId(null);
        setRenameDraft('');
      } else {
        setPanelError(res.message || t('settings.cloudActionFailed'));
      }
    } finally {
      setRowBusyId(null);
    }
  };

  const handleUnbindConfirm = async (instanceId: string): Promise<void> => {
    if (!actions.onRelayUnbindInstance || rowBusyId) return;
    setRowBusyId(instanceId);
    setPanelError(null);
    try {
      const res = await actions.onRelayUnbindInstance(instanceId);
      if (res.ok) {
        setConfirmUnbindId(null);
      } else {
        setPanelError(res.message || t('settings.cloudActionFailed'));
      }
    } finally {
      setRowBusyId(null);
    }
  };

  const handleReauthSubmit = async (inst: RelayAccountInstanceView, matchedGw: SettingsGatewayItem): Promise<void> => {
    if (rowBusyId) return;
    setRowBusyId(inst.instanceId);
    setPanelError(null);
    try {
      if (actions.onReauthGateway) {
        const res = await actions.onReauthGateway(matchedGw.id, {
          username: reauthUsername.trim(),
          password: reauthPassword,
        });
        if (res.ok) {
          setReauthInstanceId(null);
          setReauthPassword('');
        } else {
          setPanelError(res.message || t('settings.cloudActionFailed'));
        }
      } else if (actions.onUpdateGateway) {
        const res = await actions.onUpdateGateway(matchedGw.id, {
          id: matchedGw.id,
          name: matchedGw.name,
          url: matchedGw.url,
          username: reauthUsername.trim(),
          password: reauthPassword,
          profileName: matchedGw.profileName || 'default',
          enabled: matchedGw.enabled,
        });
        if (res.ok) {
          await actions.onConnectGatewayInstance?.(matchedGw.id);
          setReauthInstanceId(null);
          setReauthPassword('');
        } else {
          setPanelError(res.message || t('settings.cloudActionFailed'));
        }
      }
    } finally {
      setRowBusyId(null);
    }
  };

  const handleRevokeDevice = async (deviceId: string): Promise<void> => {
    if (!actions.onRelayRevokeDevice || rowBusyId) return;
    setRowBusyId(deviceId);
    setPanelError(null);
    try {
      const res = await actions.onRelayRevokeDevice(deviceId);
      if (res.ok) {
        setConfirmRevokeDeviceId(null);
      } else {
        setPanelError(res.message || t('settings.cloudActionFailed'));
      }
    } finally {
      setRowBusyId(null);
    }
  };

  const effectiveAuthError = authError || relay.error;
  const isBusy = authBusy || relay.busy;

  if (relay.status !== 'signed_in') {
    const otpCombined = otpDigits.join('');
    return (
      <div className="flex flex-col gap-6" data-testid="cloud-settings-panel">
        <SettingSection anchorId="cloud-account">
          <div className="flex items-start justify-between gap-3 border-b border-border-subtle pb-4">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <Cloud size={15} className="text-primary" aria-hidden="true" />
                <h3 className="text-section font-semibold text-foreground">{t('settings.relayAccountTitle')}</h3>
                <Badge variant="secondary">{t('settings.relayAccountBadge')}</Badge>
              </div>
              <p className="text-caption text-muted-foreground">{t('settings.relayAccountDesc')}</p>
            </div>
          </div>

          <SettingInset>
            <div className="flex items-start gap-3 border-b border-border-subtle py-3">
              <Globe size={15} className="mt-1 shrink-0 text-primary" aria-hidden="true" />
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-body font-medium text-foreground">{t('settings.cloudValueNatTitle')}</span>
                <span className="text-caption text-muted-foreground">{t('settings.cloudValueNatDesc')}</span>
              </div>
            </div>
            <div className="flex items-start gap-3 border-b border-border-subtle py-3">
              <Smartphone size={15} className="mt-1 shrink-0 text-primary" aria-hidden="true" />
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-body font-medium text-foreground">{t('settings.cloudValueSyncTitle')}</span>
                <span className="text-caption text-muted-foreground">{t('settings.cloudValueSyncDesc')}</span>
              </div>
            </div>
            <div className="flex items-start gap-3 border-b border-border-subtle py-3">
              <ShieldCheck size={15} className="mt-1 shrink-0 text-primary" aria-hidden="true" />
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-body font-medium text-foreground">{t('settings.cloudValueE2eeTitle')}</span>
                <span className="text-caption text-muted-foreground">{t('settings.cloudValueE2eeDesc')}</span>
              </div>
            </div>
          </SettingInset>
        </SettingSection>

        <SettingSection>
          <SettingsSectionHeading
            title={authMode === 'otp' ? t('settings.cloudAuthHeading') : t('settings.relayTabLogin')}
            hint={authMode === 'otp' ? t('settings.cloudAuthHint') : t('settings.relayAuthDialogDesc')}
          />

          {effectiveAuthError ? (
            <p className="text-caption text-destructive" data-testid="cloud-auth-error">
              {effectiveAuthError}
            </p>
          ) : null}

          {authMode === 'otp' ? (
            otpStep === 'email' ? (
              <form className="flex flex-col gap-4" onSubmit={(e) => void handleRequestOtp(e)}>
                <SettingField label={t('settings.relayEmail')} htmlFor="cloud-otp-email">
                  <Input
                    id="cloud-otp-email"
                    type="email"
                    data-testid="cloud-email-input"
                    value={email}
                    disabled={isBusy}
                    placeholder={t('settings.cloudEmailPlaceholder')}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                </SettingField>

                {showServerUrl ? (
                  <SettingField label={t('settings.relayControlPlaneUrl')} htmlFor="cloud-cp-url">
                    <Input
                      id="cloud-cp-url"
                      data-testid="cloud-cp-url-input"
                      value={controlPlaneUrl}
                      disabled={isBusy}
                      onChange={(e) => setControlPlaneUrl(e.target.value)}
                      className="font-code"
                    />
                  </SettingField>
                ) : null}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      data-testid="cloud-toggle-password-mode"
                      onClick={() => {
                        setAuthMode('password');
                        setAuthError(null);
                      }}
                    >
                      {t('settings.cloudTogglePasswordMode')}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      data-testid="cloud-toggle-server-btn"
                      onClick={() => setShowServerUrl((v) => !v)}
                    >
                      {t('settings.relayAdvancedServer')}
                    </Button>
                  </div>
                  <Button
                    type="submit"
                    size="sm"
                    disabled={isBusy || !email.trim()}
                    data-testid="cloud-send-otp-btn"
                  >
                    {isBusy ? t('settings.cloudSendingOtpBtn') : t('settings.cloudSendOtpBtn')}
                  </Button>
                </div>
              </form>
            ) : (
              <form className="flex flex-col gap-4" onSubmit={(e) => void handleVerifyOtp(e)}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-caption text-muted-foreground">
                    {t('settings.cloudOtpSentHint', { email: email.trim() })}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={isBusy}
                    data-testid="cloud-change-email-btn"
                    onClick={() => {
                      setOtpStep('email');
                      setAuthError(null);
                    }}
                  >
                    {t('settings.cloudChangeEmailBtn')}
                  </Button>
                </div>

                <div
                  data-testid="cloud-otp-grid"
                  style={{ display: 'grid', gridTemplateColumns: 'repeat(6, minmax(0, 44px))', gap: '8px' }}
                >
                  {otpDigits.map((digit, idx) => (
                    <Input
                      key={idx}
                      ref={(el) => {
                        otpInputRefs.current[idx] = el;
                      }}
                      type="text"
                      inputMode="numeric"
                      autoComplete={idx === 0 ? 'one-time-code' : 'off'}
                      maxLength={OTP_LENGTH}
                      value={digit}
                      disabled={isBusy}
                      aria-label={t('settings.cloudOtpDigitLabel', { index: idx + 1 })}
                      data-testid={`cloud-otp-digit-${idx}`}
                      className="font-code text-section font-semibold"
                      style={{
                        width: '100%',
                        minWidth: 0,
                        height: '44px',
                        minHeight: '44px',
                        textAlign: 'center',
                        paddingLeft: 0,
                        paddingRight: 0,
                      }}
                      onChange={(e) => applyOtpDigitsFrom(idx, e.target.value)}
                      onPaste={(e) => {
                        e.preventDefault();
                        applyOtpDigitsFrom(idx, e.clipboardData.getData('text'));
                      }}
                      onKeyDown={(e) => handleOtpKeyDown(idx, e)}
                    />
                  ))}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={isBusy || resendCountdown > 0}
                      data-testid="cloud-resend-otp-btn"
                      onClick={() => void handleRequestOtp()}
                    >
                      {resendCountdown > 0
                        ? t('settings.cloudResendCountdown', { seconds: resendCountdown })
                        : t('settings.cloudResendOtpBtn')}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      data-testid="cloud-toggle-password-mode"
                      onClick={() => {
                        setAuthMode('password');
                        setAuthError(null);
                      }}
                    >
                      {t('settings.cloudTogglePasswordMode')}
                    </Button>
                  </div>
                  <Button
                    type="submit"
                    size="sm"
                    disabled={isBusy || otpCombined.length !== OTP_LENGTH}
                    data-testid="cloud-verify-otp-btn"
                  >
                    {isBusy ? t('settings.cloudVerifyingOtpBtn') : t('settings.cloudVerifyOtpBtn')}
                  </Button>
                </div>
              </form>
            )
          ) : (
            <form className="flex flex-col gap-4" onSubmit={(e) => void handlePasswordLogin(e)}>
              <SettingTwoColumn>
                <SettingField label={t('settings.relayEmail')} htmlFor="cloud-password-email">
                  <Input
                    id="cloud-password-email"
                    type="email"
                    data-testid="cloud-email-input"
                    value={email}
                    disabled={isBusy}
                    placeholder={t('settings.cloudEmailPlaceholder')}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                </SettingField>
                <SettingField label={t('settings.relayPassword')} htmlFor="cloud-password-secret">
                  <div className="flex items-center gap-2">
                    <Input
                      id="cloud-password-secret"
                      type={showPassword ? 'text' : 'password'}
                      data-testid="cloud-password-input"
                      value={password}
                      disabled={isBusy}
                      onChange={(e) => setPassword(e.target.value)}
                      required
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={showPassword ? t('settings.cloudHidePassword') : t('settings.cloudShowPassword')}
                      onClick={() => setShowPassword((v) => !v)}
                    >
                      {showPassword ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
                    </Button>
                  </div>
                </SettingField>
              </SettingTwoColumn>

              {showServerUrl ? (
                <SettingField label={t('settings.relayControlPlaneUrl')} htmlFor="cloud-cp-url">
                  <Input
                    id="cloud-cp-url"
                    data-testid="cloud-cp-url-input"
                    value={controlPlaneUrl}
                    disabled={isBusy}
                    onChange={(e) => setControlPlaneUrl(e.target.value)}
                    className="font-code"
                  />
                </SettingField>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    data-testid="cloud-toggle-password-mode"
                    onClick={() => {
                      setAuthMode('otp');
                      setAuthError(null);
                    }}
                  >
                    {t('settings.cloudToggleOtpMode')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    data-testid="cloud-toggle-server-btn"
                    onClick={() => setShowServerUrl((v) => !v)}
                  >
                    {t('settings.relayAdvancedServer')}
                  </Button>
                </div>
                <Button
                  type="submit"
                  size="sm"
                  disabled={isBusy || !email.trim() || !password}
                  data-testid="cloud-login-btn"
                >
                  {t('settings.relayLoginBtn')}
                </Button>
              </div>
            </form>
          )}
        </SettingSection>
      </div>
    );
  }

  // Signed-in state
  const usage = relay.usage;
  const usageRatio =
    usage && usage.limitBytes > 0
      ? Math.min(100, Math.max(0, Math.round((usage.monthlyBytes / usage.limitBytes) * 100)))
      : 0;

  const manualUnixInstall = 'curl -fsSL https://www.hermesflux.com/install-relay.sh | sh';
  const manualWinInstall = 'irm https://www.hermesflux.com/install-relay.ps1 | iex';
  const manualUpCommand = activeBindingCode
    ? `printf "%s\\n" "${activeBindingCode.preAuthKey}" | hermes-flux-relay up --auth-key-stdin`
    : 'hermes-flux-relay up --auth-key-stdin';
  const manualWinUpCommand = activeBindingCode
    ? `'${activeBindingCode.preAuthKey}' | hermes-flux-relay up --auth-key-stdin`
    : "'<BINDING_CODE>' | hermes-flux-relay up --auth-key-stdin";
  const manualServeCommand = 'hermes-flux-relay serve';
  const manualBrowserCommand = 'hermes-flux-relay login';
  const manualCommandRows = [
    {
      id: 'manual-unix',
      testId: 'cloud-copy-unix-btn',
      label: t('settings.cloudBindManualUnixLabel'),
      command: manualUnixInstall,
      wrap: false,
    },
    {
      id: 'manual-win',
      testId: 'cloud-copy-win-btn',
      label: t('settings.cloudBindManualWinLabel'),
      command: manualWinInstall,
      wrap: false,
    },
    {
      id: 'manual-up',
      testId: 'cloud-copy-up-btn',
      label: t('settings.cloudBindManualUpLabel'),
      command: manualUpCommand,
      wrap: true,
    },
    {
      id: 'manual-win-up',
      testId: 'cloud-copy-win-up-btn',
      label: t('settings.cloudBindManualUpWinLabel'),
      command: manualWinUpCommand,
      wrap: true,
    },
    {
      id: 'manual-serve',
      testId: 'cloud-copy-serve-btn',
      label: t('settings.cloudBindManualServeLabel'),
      command: manualServeCommand,
      wrap: false,
    },
    {
      id: 'manual-browser',
      testId: 'cloud-copy-browser-btn',
      label: t('settings.cloudBindManualBrowserLabel'),
      command: manualBrowserCommand,
      wrap: false,
    },
  ];
  const agentPromptText = activeBindingCode
    ? t('settings.cloudBindAgentPrompt', { key: activeBindingCode.preAuthKey })
    : t('settings.cloudBindAgentPromptPlaceholder');

  const devices = relay.devices ?? [];
  const hasAnyOnlineInstance = relay.instances.some((inst) => inst.online ?? inst.activePopHealthy);

  return (
    <div className="flex flex-col gap-6" data-testid="cloud-settings-panel">
      {/* Account Summary */}
      <SettingSection anchorId="cloud-account">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle pb-4">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <Cloud size={15} className="text-primary" aria-hidden="true" />
              <span className="text-section font-semibold text-foreground">
                {relay.email || t('settings.cloudAccountHeading')}
              </span>
              <Badge variant="secondary">
                {t('settings.cloudPlanBadge', { plan: relay.policyId || 'free' })}
              </Badge>
            </div>
            <span className="font-code text-caption text-muted-foreground">{relay.controlPlaneUrl}</span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {actions.onRelayRefreshInstances ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={relay.busy}
                data-testid="cloud-refresh-btn"
                onClick={() => {
                  void actions.onRelayRefreshInstances?.();
                }}
              >
                <RefreshCw
                  size={12}
                  className={relay.busy ? 'animate-spin' : undefined}
                  aria-hidden="true"
                />
                {t('settings.relayRefreshBtn')}
              </Button>
            ) : null}
            {actions.onRelayLogout ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={relay.busy}
                data-testid="cloud-logout-btn"
                onClick={() => {
                  void actions.onRelayLogout?.();
                }}
              >
                <LogOut size={12} aria-hidden="true" />
                {t('settings.relayLogoutBtn')}
              </Button>
            ) : null}
          </div>
        </div>

        {usage ? (
          <div className="flex flex-col gap-2 border-b border-border-subtle pb-4" data-testid="cloud-quota-row">
            <div className="flex items-center justify-between gap-2 text-caption">
              <span className="text-muted-foreground">{t('settings.cloudQuotaLabel')}</span>
              <span className="font-code text-foreground">
                {usage.limitBytes > 0
                  ? t('settings.cloudQuotaValue', {
                      used: formatBytesArithmetic(usage.monthlyBytes),
                      limit: formatBytesArithmetic(usage.limitBytes),
                    })
                  : t('settings.cloudQuotaUnlimited', {
                      used: formatBytesArithmetic(usage.monthlyBytes),
                    })}
              </span>
            </div>
            {usage.limitBytes > 0 ? (
              <div className="h-1 w-full overflow-hidden rounded-full bg-border-subtle">
                <div className="h-full rounded-full bg-primary" style={{ width: `${usageRatio}%` }} />
              </div>
            ) : null}
          </div>
        ) : null}

        {panelError || relay.error ? (
          <p className="text-caption text-destructive" data-testid="cloud-panel-error">
            {panelError || relay.error}
          </p>
        ) : null}
      </SettingSection>

      {/* Bound Gateways List */}
      <SettingSection>
        <SettingsSectionHeading
          title={t('settings.cloudGatewaysHeading')}
          action={
            relay.instances.length > 0 ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                data-testid="cloud-toggle-bind-btn"
                onClick={() => setBindExpanded((v) => !v)}
              >
                <Plus size={12} aria-hidden="true" />
                {bindExpanded ? t('settings.cloudHideBindBtn') : t('settings.cloudAddGatewayBtn')}
              </Button>
            ) : null
          }
        />

        {relay.instances.length === 0 ? (
          <p className="border-b border-border-subtle pb-3 text-caption text-muted-foreground" data-testid="cloud-empty-instances">
            {t('settings.cloudGatewaysEmpty')}
          </p>
        ) : (
          <div className="flex flex-col" data-testid="cloud-instance-list">
            {relay.instances.map((inst) => {
              const matchedGw = snapshot.gateways?.find((g) => g.id === `relay_${inst.instanceId}`);
              const isOnline = inst.online ?? inst.activePopHealthy;
              const isAuthError = matchedGw?.status === 'auth_error';
              const isConnected = matchedGw?.status === 'connected';
              const isConnecting = relay.connectingInstanceId === inst.instanceId || matchedGw?.status === 'connecting';
              const displayName = inst.displayName || inst.hostname || inst.instanceId;
              const isRenaming = renamingId === inst.instanceId;
              const isConfirmingUnbind = confirmUnbindId === inst.instanceId;
              const isReauthing = reauthInstanceId === inst.instanceId;
              const lastSeenText = formatRelativeSeen(inst.lastSeenMs, nowMs);

              return (
                <div
                  key={inst.instanceId}
                  data-testid={`cloud-instance-${inst.instanceId}`}
                  className="flex flex-col gap-3 border-b border-border-subtle py-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`size-2 shrink-0 rounded-full ${isOnline ? 'bg-success' : 'bg-muted-foreground'}`}
                          aria-hidden="true"
                        />
                        {isRenaming ? (
                          <div className="flex items-center gap-2">
                            <Input
                              size="xs"
                              value={renameDraft}
                              disabled={rowBusyId === inst.instanceId}
                              placeholder={t('settings.cloudInstanceRenamePlaceholder')}
                              data-testid={`cloud-rename-input-${inst.instanceId}`}
                              onChange={(e) => setRenameDraft(e.target.value)}
                            />
                            <Button
                              type="button"
                              size="xs"
                              disabled={rowBusyId === inst.instanceId}
                              data-testid={`cloud-rename-save-${inst.instanceId}`}
                              onClick={() => void handleRenameSubmit(inst.instanceId)}
                            >
                              <Check size={12} aria-hidden="true" />
                              {t('settings.cloudInstanceRenameSave')}
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              onClick={() => setRenamingId(null)}
                            >
                              <X size={12} aria-hidden="true" />
                            </Button>
                          </div>
                        ) : (
                          <span className="truncate text-body font-medium text-foreground">{displayName}</span>
                        )}
                        <span className="text-caption text-muted-foreground">
                          {isOnline ? t('settings.relayOnlinePop') : t('settings.relayOfflinePop')}
                        </span>
                        {inst.activePopRegion ? (
                          <Badge variant="outline">{inst.activePopRegion}</Badge>
                        ) : null}
                        {isAuthError ? (
                          <Badge variant="destructive">{t('settings.gatewayStatusAuthError')}</Badge>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-3 font-code text-micro text-muted-foreground">
                        <span>{inst.instanceId}</span>
                        {lastSeenText ? <span>{t('settings.cloudDeviceLastSeen', { time: lastSeenText })}</span> : null}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {isAuthError && matchedGw ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          data-testid={`cloud-reauth-btn-${inst.instanceId}`}
                          onClick={() => {
                            setReauthInstanceId(isReauthing ? null : inst.instanceId);
                            setReauthUsername(matchedGw.username ?? '');
                            setReauthPassword('');
                          }}
                        >
                          <KeyRound size={12} aria-hidden="true" />
                          {t('settings.gatewayEnterCredentials')}
                        </Button>
                      ) : null}

                      {!isConnected && actions.onRelayConnectInstance ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={isConnecting || relay.busy}
                          data-testid={`cloud-connect-btn-${inst.instanceId}`}
                          onClick={() => {
                            void actions.onRelayConnectInstance?.(inst.instanceId);
                          }}
                        >
                          {isConnecting ? t('settings.relayConnectingBtn') : t('settings.relayConnectBtn')}
                        </Button>
                      ) : null}

                      {actions.onRelayUpdateInstanceRoutes ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          data-testid={`cloud-routes-btn-${inst.instanceId}`}
                          onClick={() =>
                            setRoutesInstanceId(routesInstanceId === inst.instanceId ? null : inst.instanceId)
                          }
                        >
                          <Globe size={12} aria-hidden="true" />
                          {t('settings.cloudRoutesBtn')}
                        </Button>
                      ) : null}

                      {actions.onRelayRenameInstance && !isRenaming ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label={t('settings.cloudInstanceRenameBtn')}
                          data-testid={`cloud-rename-btn-${inst.instanceId}`}
                          onClick={() => {
                            setRenamingId(inst.instanceId);
                            setRenameDraft(inst.displayName || inst.hostname || '');
                          }}
                        >
                          <Pencil size={12} aria-hidden="true" />
                        </Button>
                      ) : null}

                      {actions.onRelayUnbindInstance ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label={t('settings.cloudInstanceUnbindBtn')}
                          data-testid={`cloud-unbind-btn-${inst.instanceId}`}
                          onClick={() => setConfirmUnbindId(isConfirmingUnbind ? null : inst.instanceId)}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </Button>
                      ) : null}
                    </div>
                  </div>

                  {isReauthing && matchedGw ? (
                    <form
                      className="flex flex-col gap-3 border-t border-border-subtle pt-3"
                      data-testid={`cloud-reauth-form-${inst.instanceId}`}
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleReauthSubmit(inst, matchedGw);
                      }}
                    >
                      <SettingTwoColumn>
                        <SettingField label={t('settings.gatewayUsername')} htmlFor={`cloud-reauth-user-${inst.instanceId}`}>
                          <Input
                            id={`cloud-reauth-user-${inst.instanceId}`}
                            size="sm"
                            value={reauthUsername}
                            disabled={rowBusyId === inst.instanceId}
                            data-testid={`cloud-reauth-username-${inst.instanceId}`}
                            onChange={(e) => setReauthUsername(e.target.value)}
                            className="font-code"
                          />
                        </SettingField>
                        <SettingField label={t('settings.gatewayPassword')} htmlFor={`cloud-reauth-pass-${inst.instanceId}`}>
                          <Input
                            id={`cloud-reauth-pass-${inst.instanceId}`}
                            size="sm"
                            type="password"
                            value={reauthPassword}
                            disabled={rowBusyId === inst.instanceId}
                            data-testid={`cloud-reauth-password-${inst.instanceId}`}
                            onChange={(e) => setReauthPassword(e.target.value)}
                            className="font-code"
                          />
                        </SettingField>
                      </SettingTwoColumn>
                      <div className="flex items-center justify-end gap-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => setReauthInstanceId(null)}
                        >
                          {t('settings.gatewayCancelBtn')}
                        </Button>
                        <Button
                          type="submit"
                          size="xs"
                          disabled={rowBusyId === inst.instanceId}
                          data-testid={`cloud-reauth-submit-${inst.instanceId}`}
                        >
                          {t('settings.gatewayReauthSubmit')}
                        </Button>
                      </div>
                    </form>
                  ) : null}

                  {routesInstanceId === inst.instanceId && actions.onRelayUpdateInstanceRoutes ? (
                    <CloudInstanceRoutesEditor
                      instance={inst}
                      busy={Boolean(rowBusyId)}
                      onSetRowBusy={setRowBusyId}
                      onSetPanelError={setPanelError}
                      onUpdateInstanceRoutes={actions.onRelayUpdateInstanceRoutes}
                    />
                  ) : null}

                  {isConfirmingUnbind ? (
                    <div
                      className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-3"
                      data-testid={`cloud-unbind-confirm-${inst.instanceId}`}
                    >
                      <span className="text-caption text-destructive">
                        {t('settings.cloudInstanceUnbindConfirm', { name: displayName })}
                      </span>
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={rowBusyId === inst.instanceId}
                          onClick={() => setConfirmUnbindId(null)}
                        >
                          {t('settings.gatewayCancelBtn')}
                        </Button>
                        <Button
                          type="button"
                          variant="destructive"
                          size="xs"
                          disabled={rowBusyId === inst.instanceId}
                          data-testid={`cloud-unbind-confirm-btn-${inst.instanceId}`}
                          onClick={() => void handleUnbindConfirm(inst.instanceId)}
                        >
                          {t('settings.cloudInstanceUnbindConfirmBtn')}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </SettingSection>

      {/* Bind / Enroll Gateway Section */}
      {bindExpanded ? (
        <SettingSection>
          <SettingsSectionHeading
            title={t('settings.cloudBindHeading')}
            hint={t('settings.cloudBindHint')}
          />

          <div className="flex flex-col gap-4 border-b border-border-subtle pb-4" data-testid="cloud-bind-section">
            <SettingRow
              label={t('settings.cloudBindingCodeLabel')}
              hint={
                activeBindingCode
                  ? bindingRemainingSec > 0
                    ? t('settings.cloudBindingCodeValidity', { time: formatCountdownMmSs(bindingRemainingSec) })
                    : t('settings.cloudBindingCodeExpired')
                  : undefined
              }
            >
              {activeBindingCode ? (
                <div className="flex items-center gap-2">
                  <span className="font-code text-aux text-foreground" data-testid="cloud-binding-code-value">
                    {maskPreAuthKey(activeBindingCode.preAuthKey)}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    data-testid="cloud-copy-code-btn"
                    onClick={() => void handleCopy('binding-code', activeBindingCode.preAuthKey)}
                  >
                    <Copy size={12} aria-hidden="true" />
                    {copiedId === 'binding-code' ? t('settings.cloudBindingCodeCopied') : t('settings.cloudCopyBtn')}
                  </Button>
                </div>
              ) : null}
              <Button
                type="button"
                variant={activeBindingCode ? 'ghost' : 'outline'}
                size="xs"
                disabled={codeBusy || !actions.onRelayCreateBindingCode}
                data-testid="cloud-generate-code-btn"
                onClick={() => void handleGenerateBindingCode()}
              >
                {codeBusy
                  ? t('settings.cloudGeneratingCodeBtn')
                  : activeBindingCode
                    ? t('settings.cloudRegenerateCodeBtn')
                    : t('settings.cloudGenerateCodeBtn')}
              </Button>
            </SettingRow>

            {codeError ? <p className="text-caption text-destructive">{codeError}</p> : null}

            <SegmentedControl
              variant="tabs"
              ariaLabel={t('settings.cloudBindHeading')}
              value={bindTab}
              onChange={setBindTab}
              options={[
                { value: 'agent', label: t('settings.cloudBindTabAgent'), icon: <Cloud size={13} /> },
                { value: 'manual', label: t('settings.cloudBindTabManual'), icon: <Terminal size={13} /> },
              ]}
            />

            {bindTab === 'agent' ? (
              <div className="flex flex-col gap-3" data-testid="cloud-bind-tab-agent">
                <p className="text-caption text-muted-foreground">{t('settings.cloudBindAgentDesc')}</p>
                <div className="border-b border-border-subtle py-2 font-code text-caption text-foreground">
                  {agentPromptText}
                </div>
                <div className="flex justify-end">
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={!activeBindingCode}
                    data-testid="cloud-copy-agent-prompt-btn"
                    onClick={() => void handleCopy('agent-prompt', agentPromptText)}
                  >
                    <Copy size={12} aria-hidden="true" />
                    {copiedId === 'agent-prompt'
                      ? t('settings.cloudBindingCodeCopied')
                      : t('settings.cloudBindAgentCopyBtn')}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-3" data-testid="cloud-bind-tab-manual">
                {manualCommandRows.map((row, idx) => (
                  <div
                    key={row.id}
                    className={`flex items-center justify-between gap-2 py-2${idx < manualCommandRows.length - 1 ? ' border-b border-border-subtle' : ''}`}
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="text-caption text-muted-foreground">{row.label}</span>
                      <code
                        className={`${row.wrap ? 'break-all' : 'truncate'} font-code text-caption text-foreground`}
                      >
                        {row.command}
                      </code>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      data-testid={row.testId}
                      onClick={() => void handleCopy(row.id, row.command)}
                    >
                      <Copy size={12} aria-hidden="true" />
                      {copiedId === row.id ? t('settings.cloudBindingCodeCopied') : t('settings.cloudCopyBtn')}
                    </Button>
                  </div>
                ))}
              </div>
            )}

            <p className="text-caption text-muted-foreground" data-testid="cloud-bind-guidance">
              {newlyBoundDetected || (isBindingCodeActive && hasAnyOnlineInstance)
                ? t('settings.cloudBindOnlineHint')
                : t('settings.cloudBindPollingHint')}
            </p>
          </div>
        </SettingSection>
      ) : null}

      {/* Bound Devices Section */}
      <SettingSection>
        <SettingsSectionHeading title={t('settings.cloudDevicesHeading')} />
        {devices.length === 0 ? (
          <p className="text-caption text-muted-foreground" data-testid="cloud-devices-empty">
            {t('settings.cloudDevicesEmpty')}
          </p>
        ) : (
          <div className="flex flex-col" data-testid="cloud-device-list">
            {devices.map((device) => {
              const isCurrent = Boolean(relay.deviceId && device.deviceId === relay.deviceId);
              const isRevoked = Boolean(device.revokedAtMs);
              const isConfirmingRevoke = confirmRevokeDeviceId === device.deviceId;
              const seenText = formatRelativeSeen(device.lastSeenMs ?? device.createdAtMs, nowMs);
              return (
                <div
                  key={`${device.instanceId ?? ''}:${device.deviceId}`}
                  data-testid={`cloud-device-${device.deviceId}`}
                  className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle py-3"
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-body font-medium text-foreground">{device.label}</span>
                      {isCurrent ? (
                        <Badge variant="secondary">{t('settings.cloudDeviceCurrentBadge')}</Badge>
                      ) : null}
                      {isRevoked ? (
                        <Badge variant="outline">{t('settings.cloudDeviceRevokedBadge')}</Badge>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-3 font-code text-micro text-muted-foreground">
                      <span>{device.deviceId}</span>
                      {seenText ? <span>{t('settings.cloudDeviceLastSeen', { time: seenText })}</span> : null}
                    </div>
                  </div>

                  {!isRevoked && !isCurrent && actions.onRelayRevokeDevice ? (
                    isConfirmingRevoke ? (
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={rowBusyId === device.deviceId}
                          onClick={() => setConfirmRevokeDeviceId(null)}
                        >
                          {t('settings.gatewayCancelBtn')}
                        </Button>
                        <Button
                          type="button"
                          variant="destructive"
                          size="xs"
                          disabled={rowBusyId === device.deviceId}
                          data-testid={`cloud-revoke-confirm-${device.deviceId}`}
                          onClick={() => void handleRevokeDevice(device.deviceId)}
                        >
                          {t('settings.cloudDeviceRevokeConfirmBtn')}
                        </Button>
                      </div>
                    ) : (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        data-testid={`cloud-revoke-device-${device.deviceId}`}
                        onClick={() => setConfirmRevokeDeviceId(device.deviceId)}
                      >
                        {t('settings.cloudDeviceRevokeBtn')}
                      </Button>
                    )
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </SettingSection>
    </div>
  );
}
