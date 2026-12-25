import * as React from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronLeft,
  Copy,
  Loader2,
  Shield,
  ShieldAlert,
} from 'lucide-react';
import {
  formatPluginVersionOrRef,
  isDirectRelayInstallEligible,
  type GatewayRelayInstallPhase,
  type GatewayRelayInstallState,
  type GatewayRelayInstallStepStatus,
} from '@hermes-flux/core';
import { cn } from '../../lib/utils.js';
import { t, type I18nKey } from '../../i18n/index.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { ModalShell } from '../patterns/ModalShell.js';
import type { SettingsActions, SettingsGatewayItem } from './settingsModel.js';

export interface GatewayDirectInstallModalProps {
  open: boolean;
  presentation: 'modal' | 'inline-sheet';
  density: 'desktop' | 'mobile';
  gateway: SettingsGatewayItem;
  actions: SettingsActions;
  onClose: () => void;
  manualContent?: React.ReactNode;
  onBack?: () => void;
  onSwitchToManualInstall: () => void;
  onSwitchPolicy: (policy: 'auto' | 'relay-only') => void;
  admittedRelayCount?: number;
  maxRelayGateways?: number;
  onManageRelayAccess?: () => void;
}

export interface DirectInstallHeaderInfo {
  readonly title: string;
  readonly description: string;
  readonly leading?: React.ReactNode;
}

export function resolveDirectInstallHeader(
  phase: GatewayRelayInstallPhase,
  isBindOnly: boolean,
  installState?: GatewayRelayInstallState,
  gateway?: SettingsGatewayItem,
  density: 'desktop' | 'mobile' = 'desktop',
  admittedRelayCount?: number,
  maxRelayGateways?: number,
): DirectInstallHeaderInfo {
  const version = formatPluginVersionOrRef(gateway?.pluginUpdate?.currentVersion ?? gateway?.pluginUpdate?.currentSha, '');
  if (phase === 'done' && gateway?.hasRelay && gateway.relayEnabled === false) {
    return {
      title: t('settings.directInstallDonePausedTitle'),
      description: t('settings.directInstallDonePausedDesc', {
        admitted: String(admittedRelayCount ?? maxRelayGateways ?? 2),
        limit: String(maxRelayGateways ?? 2),
      }),
      leading: (
        <span
          data-testid="gateway-direct-install-done-paused-icon"
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-full badge-tint-cloud"
          aria-hidden="true"
        >
          <Check size={15} strokeWidth={2.4} />
        </span>
      ),
    };
  }
  if (phase === 'done' && !(gateway?.hasRelay && gateway.relayOnline)) {
    return { title: t('settings.directInstallWaiting'), description: t('settings.directInstallSidecarStartingHint') };
  }
  const isRunning = phase === 'installing' || phase === 'restarting' || phase === 'enrolling';
  const title =
    phase === 'done'
      ? t('settings.directInstallDoneTitle')
      : isRunning
        ? t('settings.directInstallRunningTitle')
        : phase === 'conflict_409'
          ? t('settings.directInstallConflictTitle')
          : phase === 'consent_required'
            ? t('settings.directInstallConsentTitle')
            : phase === 'scan_caution'
              ? t('settings.directInstallScanCautionTitle')
              : phase === 'scan_blocked'
                ? t('settings.directInstallScanBlockedTitle')
                : phase === 'failed'
                  ? t('settings.directInstallFailedTitle')
                  : isBindOnly
                    ? t('settings.directInstallBindTitle')
                    : t('settings.directInstallTitle');

  const description =
    phase === 'done'
      ? version ? t('settings.directInstallDoneVersion', { version }) : t('settings.directInstallDoneDesc')
      : isRunning
        ? t(density === 'mobile' ? 'settings.directInstallRunningDescMobile' : 'settings.directInstallRunningDesc')
        : phase === 'conflict_409'
          ? t('settings.directInstallConflictDesc')
          : phase === 'consent_required'
            ? t('settings.directInstallConsentDesc')
            : phase === 'scan_caution'
              ? t('settings.directInstallScanCautionDesc')
              : phase === 'scan_blocked'
                ? t('settings.directInstallScanBlockedDesc')
                : phase === 'failed'
                  ? installState?.errorMessage || t('settings.directInstallErrorGeneric')
                  : isBindOnly
                    ? version && gateway ? t('settings.directInstallVersion', { name: gateway.name, version }) : t('settings.directInstallBindDesc')
                    : t('settings.directInstallDesc');

  const leading =
    phase === 'done' ? (
      <span
        data-testid="gateway-direct-install-done-icon"
        className="inline-flex size-7 shrink-0 items-center justify-center rounded-full surface-success-pill"
        aria-hidden="true"
      >
        <Check size={15} strokeWidth={2.4} />
      </span>
    ) : undefined;

  return { title, description, leading };
}

function StepIcon({ status }: { status: GatewayRelayInstallStepStatus }): React.ReactElement {
  if (status === 'active') {
    return (
      <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-info/15 text-info" aria-hidden="true">
        <Loader2 size={12} className="animate-spin" />
      </span>
    );
  }
  if (status === 'done') {
    return (
      <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full surface-success-pill" aria-hidden="true">
        <Check size={12} strokeWidth={2.4} />
      </span>
    );
  }
  if (status === 'skipped') {
    return <span className="text-aux text-muted-foreground">{t('settings.directInstallStepSkipped')}</span>;
  }
  if (status === 'error') {
    return (
      <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full badge-tint-destructive text-micro font-semibold" aria-hidden="true">
        !
      </span>
    );
  }
  return (
    <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-secondary text-aux font-semibold text-muted-foreground" aria-hidden="true">
      ·
    </span>
  );
}

export function GatewayDirectInstallModal({
  open,
  presentation,
  density,
  gateway,
  actions,
  onClose,
  manualContent,
  onBack,
  onSwitchToManualInstall,
  onSwitchPolicy,
  admittedRelayCount,
  maxRelayGateways,
  onManageRelayAccess,
}: GatewayDirectInstallModalProps): React.ReactElement | null {
  const [techOpen, setTechOpen] = React.useState(false);
  const [copiedCmd, setCopiedCmd] = React.useState<boolean | null>(null);

  React.useEffect(() => {
    setTechOpen(false);
    setCopiedCmd(null);
  }, [open, gateway.id]);

  if (!open && presentation === 'modal') return null;

  const eligibility = isDirectRelayInstallEligible({
    status: gateway.status,
    activeRouteKind: gateway.activeRouteKind,
    routeKind: gateway.routeKind,
    hasRelay: gateway.hasRelay,
    url: gateway.url,
    activeEndpointUrl: gateway.activeEndpointUrl,
    pluginUpdate: gateway.pluginUpdate,
  });
  const installState: GatewayRelayInstallState | undefined = gateway.relayInstall;
  const phase = installState?.phase ?? (eligibility.mode === 'bind_only' ? 'bind_only' : 'ready');
  const mode = installState?.mode ?? eligibility.mode;
  const isBindOnly = mode === 'bind_only';
  const isRunning = phase === 'installing' || phase === 'restarting' || phase === 'enrolling';
  const isTerminal =
    phase === 'done' || phase === 'failed' || phase === 'conflict_409' || phase === 'scan_blocked';
  const isDonePaused = phase === 'done' && Boolean(gateway.hasRelay && gateway.relayEnabled === false);
  const canSwitchRelay = Boolean(gateway.hasRelay && gateway.relayEnabled !== false && gateway.relayOnline === true);
  const isConsent = phase === 'consent_required' || phase === 'scan_caution';
  const reset = (): void => actions.onResetDirectRelayInstall?.(gateway.id);

  const handleClose = (): void => {
    if (isRunning) return;
    if (isTerminal || isConsent) reset();
    onClose();
  };

  const steps = installState?.steps ?? {
    install: isBindOnly ? 'skipped' : 'pending',
    restart: isBindOnly ? 'skipped' : 'pending',
    enroll: 'pending',
  };
  const techLogs = installState?.technicalLog ?? [];
  const unbindCmd = t('settings.directInstallConflictCmd');

  const handleCopyUnbind = async (): Promise<void> => {
    try {
      if (actions.onCopy) {
        setCopiedCmd(await actions.onCopy(unbindCmd));
      } else {
        await navigator.clipboard.writeText(unbindCmd);
        setCopiedCmd(true);
      }
    } catch {
      setCopiedCmd(false);
    }
  };

  const headerInfo = resolveDirectInstallHeader(phase, isBindOnly, installState, gateway, density, admittedRelayCount, maxRelayGateways);
  const formattedVersion = gateway.version
    ? gateway.version.startsWith('v')
      ? gateway.version
      : `v${gateway.version}`
    : '';
  const pluginVersionLabel = formatPluginVersionOrRef(
    gateway.pluginUpdate?.currentVersion ?? gateway.pluginUpdate?.currentSha,
    '',
  );

  const showFullStepper = !isBindOnly || steps.install !== 'skipped' || steps.restart !== 'skipped';
  const stepItems: Array<{
    key: string;
    num: number;
    titleKey: I18nKey;
    subKey: I18nKey;
    status: GatewayRelayInstallStepStatus;
  }> = !showFullStepper
    ? [
        {
          key: 'enroll',
          num: 1,
          titleKey: 'settings.directInstallStepEnroll',
          subKey: 'settings.directInstallStepEnrollSub',
          status: steps.enroll,
        },
      ]
    : [
        {
          key: 'install',
          num: 1,
          titleKey: 'settings.directInstallStepInstall',
          subKey: 'settings.directInstallStepInstallSub',
          status: steps.install,
        },
        {
          key: 'restart',
          num: 2,
          titleKey: 'settings.directInstallStepRestart',
          subKey: 'settings.directInstallStepRestartSub',
          status: steps.restart,
        },
        {
          key: 'enroll',
          num: 3,
          titleKey: 'settings.directInstallStepEnroll',
          subKey: 'settings.directInstallStepEnrollSub',
          status: steps.enroll,
        },
      ];

  const isInlineMobile = presentation === 'inline-sheet';

  const manualButton = (
    <Button
      density={density}
      type="button"
      variant={isInlineMobile && phase === 'failed' ? 'outline' : 'ghost'}
      size="action"
      fullWidth={isInlineMobile}
      className={isInlineMobile ? undefined : 'px-2'}
      disabled={isRunning}
      data-testid="gateway-direct-install-manual-btn"
      onClick={onSwitchToManualInstall}
    >
      <span className={!isInlineMobile ? 'text-muted-foreground underline underline-offset-4' : undefined}>
        {t('settings.directInstallManualBtn')}
      </span>
    </Button>
  );

  const cancelButton = (
    <Button
      density={density}
      type="button"
      variant="outline"
      size="action"
      fullWidth={isInlineMobile}
      disabled={isRunning}
      data-testid="gateway-direct-install-cancel-btn"
      onClick={isConsent ? reset : handleClose}
    >
      {phase === 'failed' ? t('settings.directInstallCloseBtn') : t('settings.cancel')}
    </Button>
  );

  const backButton = isInlineMobile && onBack ? (
    <Button
      density={density}
      type="button"
      variant="ghost"
      size="action"
      fullWidth
      disabled={isRunning}
      data-testid="gateway-direct-install-back-btn"
      onClick={onBack}
    >
      <ChevronLeft size={14} aria-hidden="true" />
      <span>{t('settings.directInstallBack')}</span>
    </Button>
  ) : null;

  const primaryAction =
    phase === 'ready' || phase === 'bind_only' ? (
      <Button
        density={density}
        type="button"
        variant="default"
        size="action"
        fullWidth={isInlineMobile}
        data-testid="gateway-direct-install-start-btn"
        onClick={() => void actions.onStartDirectRelayInstall?.(gateway.id)}
      >
        {isBindOnly ? t('settings.directInstallBindStartBtn') : t('settings.directInstallStartBtn')}
      </Button>
    ) : phase === 'consent_required' ? (
      <Button
        density={density}
        type="button"
        variant="default"
        size="action"
        fullWidth={isInlineMobile}
        data-testid="gateway-direct-install-consent-confirm-btn"
        onClick={() =>
          void actions.onConfirmDirectRelayInstall?.(gateway.id, { acceptCapabilities: true })
        }
      >
        {t('settings.directInstallConsentConfirmBtn')}
      </Button>
    ) : phase === 'scan_caution' ? (
      <Button
        density={density}
        type="button"
        variant="destructive"
        size="action"
        fullWidth={isInlineMobile}
        data-testid="gateway-direct-install-scan-force-btn"
        onClick={() =>
          void actions.onConfirmDirectRelayInstall?.(gateway.id, {
            acceptCapabilities: true,
            force: true,
          })
        }
      >
        {t('settings.directInstallScanForceBtn')}
      </Button>
    ) : phase === 'failed' ? (
      <Button
        density={density}
        type="button"
        variant="default"
        size="action"
        fullWidth={isInlineMobile}
        data-testid="gateway-direct-install-retry-btn"
        onClick={() => void actions.onRetryDirectRelayInstall?.(gateway.id)}
      >
        {t('settings.directInstallRetryBtn')}
      </Button>
    ) : phase === 'conflict_409' ? (
      <Button
        density={density}
        type="button"
        variant="default"
        size="action"
        fullWidth={isInlineMobile}
        data-testid="gateway-direct-install-conflict-ack-btn"
        onClick={handleClose}
      >
        {t('settings.directInstallConflictAckBtn')}
      </Button>
    ) : phase === 'scan_blocked' ? (
      <Button
        density={density}
        type="button"
        variant="outline"
        size="action"
        fullWidth={isInlineMobile}
        onClick={handleClose}
      >
        {t('settings.directInstallCloseBtn')}
      </Button>
    ) : phase === 'done' && isDonePaused ? (
      <Button
        density={density}
        type="button"
        variant="default"
        size="action"
        fullWidth={isInlineMobile}
        data-testid="gateway-direct-install-keep-direct-btn"
        onClick={handleClose}
      >
        {t('settings.directInstallKeepDirectBtn')}
      </Button>
    ) : phase === 'done' ? (
      <Button
        density={density}
        type="button"
        variant="default"
        size="action"
        fullWidth={isInlineMobile}
        data-testid="gateway-direct-install-keep-auto-btn"
        onClick={() => {
          onSwitchPolicy('auto');
          handleClose();
        }}
      >
        {t('settings.directInstallKeepAutoBtn')}
      </Button>
    ) : (
      <Button
        density={density}
        type="button"
        variant="ghost"
        size="action"
        fullWidth={isInlineMobile}
        disabled
        data-testid="gateway-direct-install-running-btn"
      >
        <Loader2 size={14} className="animate-spin" aria-hidden="true" />
        <span>{t('settings.directInstallStepActive')}</span>
      </Button>
    );

  const conflictBackButton = (
    <Button
      density={density}
      type="button"
      variant="outline"
      size="action"
      fullWidth={isInlineMobile}
      data-testid="gateway-direct-install-conflict-back-btn"
      onClick={() => actions.onResetDirectRelayInstall?.(gateway.id)}
    >
      {t('settings.directInstallConflictBackBtn')}
    </Button>
  );

  const showDesktopFooterLeft = !isInlineMobile && (phase === 'ready' || phase === 'bind_only' || phase === 'failed' || phase === 'scan_caution' || phase === 'scan_blocked');

  const footerContent = isInlineMobile ? (
    phase === 'done' && isDonePaused ? (
      <>
        {primaryAction}
        {onManageRelayAccess ? (
          <Button
            density={density}
            type="button"
            variant="outline"
            size="action"
            fullWidth={isInlineMobile}
            data-testid="gateway-direct-install-manage-relay-btn"
            onClick={() => {
              handleClose();
              onManageRelayAccess();
            }}
          >
            {t('settings.directInstallManageRelayAccessBtn')}
          </Button>
        ) : null}
      </>
    ) : phase === 'done' ? (
      <>
        {primaryAction}
        <Button
          density={density}
          type="button"
          variant="outline"
          size="action"
          fullWidth={isInlineMobile}
          disabled={!canSwitchRelay}
          data-testid="gateway-direct-install-switch-relay-btn"
          onClick={() => {
            onSwitchPolicy('relay-only');
            handleClose();
          }}
        >
          {t('settings.directInstallSwitchRelayBtn')}
        </Button>
      </>
    ) : phase === 'conflict_409' ? (
      <>
        {conflictBackButton}
        {primaryAction}
      </>
    ) : isConsent ? (
      <>
        {primaryAction}
        {cancelButton}
        {phase === 'scan_caution' && manualButton}
      </>
    ) : isRunning ? (
      primaryAction
    ) : (
      <>
        {primaryAction}
        {manualButton}
        {phase === 'ready' ? backButton : null}
      </>
    )
  ) : phase === 'done' && isDonePaused ? (
    <>
      {onManageRelayAccess ? (
        <Button
          density={density}
          type="button"
          variant="outline"
          size="action"
          data-testid="gateway-direct-install-manage-relay-btn"
          onClick={() => {
            handleClose();
            onManageRelayAccess();
          }}
        >
          {t('settings.directInstallManageRelayAccessBtn')}
        </Button>
      ) : null}
      {primaryAction}
    </>
  ) : phase === 'done' ? (
    <>
      <Button
        density={density}
        type="button"
        variant="outline"
        size="action"
        disabled={!canSwitchRelay}
        data-testid="gateway-direct-install-switch-relay-btn"
        onClick={() => {
          onSwitchPolicy('relay-only');
          handleClose();
        }}
      >
        {t('settings.directInstallSwitchRelayBtn')}
      </Button>
      {primaryAction}
    </>
  ) : phase === 'conflict_409' ? (
    <>
      {conflictBackButton}
      {primaryAction}
    </>
  ) : isRunning ? (
    primaryAction
  ) : (
    <>
      {phase === 'scan_blocked' ? null : cancelButton}
      {primaryAction}
    </>
  );

  const renderTargetStrip = (): React.ReactNode => {
    if (phase === 'failed' || phase === 'conflict_409') return null;

    if (phase === 'consent_required' && installState?.consent) {
      const shortSha = installState.consent.sha ? installState.consent.sha.slice(0, 12) : '—';
      return (
        <div
          data-testid="gateway-direct-install-target-strip"
          className="flex items-center justify-between gap-3 rounded-card border border-border-subtle bg-card px-3 py-2"
        >
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="break-words text-body font-semibold text-foreground">
                {t('settings.pluginUpdatePluginName')}
              </span>
              <span className="inline-flex shrink-0 items-center rounded-full badge-tint-cloud px-2 py-0 text-micro font-medium">
                {t('settings.directInstallConsentOfficialBadge')}
              </span>
            </div>
            <span className="break-all font-code text-aux text-muted-foreground">
              SHA: {shortSha}
            </span>
          </div>
          <span className="inline-flex shrink-0 items-center rounded-full bg-warning/15 px-2 py-0 text-micro font-medium text-warning">
            {t('settings.directInstallConsentNeedConfirm')}
          </span>
        </div>
      );
    }

    if (phase === 'done') {
      if (isDonePaused) {
        return (
          <div
            data-testid="gateway-direct-install-target-strip"
            className="flex items-center justify-between gap-3 rounded-card border border-border-subtle bg-card px-3 py-2"
          >
            <span className="break-words text-body font-semibold text-foreground">{gateway.name}</span>
            <Badge size="status" variant="secondary" data-testid="gateway-install-relay-paused-badge">
              {t('settings.gatewayStatusRelayPaused')}
            </Badge>
          </div>
        );
      }
      if (!canSwitchRelay) {
        return <p role="status" className="break-words text-body font-medium" data-testid="gateway-direct-install-starting-hint">{gateway.name}</p>;
      }
      const region = gateway.activePopRegion || 'Cloud';
      const rightLabel =
        (gateway.activeRouteKind ?? gateway.routeKind) === 'relay' && typeof gateway.latencyMs === 'number' && gateway.latencyMs > 0
          ? `${gateway.latencyMs} ms`
          : t('settings.directInstallRelayOnlineBadge');
      return (
        <div
          data-testid="gateway-direct-install-target-strip"
          className="flex items-center justify-between gap-3 rounded-card border border-border-subtle bg-card px-3 py-2"
        >
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="break-words text-body font-semibold text-foreground">
              {t('settings.directInstallDoneRelayTitle', { name: gateway.name })}
            </span>
            <span className="break-all font-code text-aux text-muted-foreground">
              {t('settings.directInstallDoneRelaySub', { region })}
            </span>
          </div>
          <span className="inline-flex shrink-0 items-center rounded-full surface-success-pill px-2 py-0 text-micro font-medium tabular-nums">
            {rightLabel}
          </span>
        </div>
      );
    }

    return (
      <div
        data-testid="gateway-direct-install-target-strip"
        className="flex items-center justify-between gap-3 rounded-card border border-border-subtle bg-card px-3 py-2"
      >
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="break-words text-body font-semibold text-foreground">{gateway.name}</span>
            {phase === 'bind_only' && pluginVersionLabel ? (
              <Badge size="status" variant="info" data-testid="gateway-install-plugin-ready">
                {t('settings.directInstallPluginReadyBadge', { version: pluginVersionLabel })}
              </Badge>
            ) : formattedVersion ? (
              <span className="text-aux font-normal text-muted-foreground">
                Gateway {formattedVersion}
              </span>
            ) : null}
          </div>
          <span className="break-all font-code text-aux text-muted-foreground">
            {gateway.activeEndpointUrl || gateway.url}
          </span>
        </div>
        {gateway.status === 'connected' ? (
          <Badge size="status" variant="success" className="shrink-0" data-testid="gateway-install-direct-online">
            <span className="size-1 rounded-full bg-success" aria-hidden="true" />
            {t('settings.directInstallDirectOnlineBadge')}
          </Badge>
        ) : null}
      </div>
    );
  };

  const bodyContent = (
    <div
      className="flex flex-col gap-3"
      data-testid="gateway-direct-install-panel"
      data-install-phase={phase}
    >
      {renderTargetStrip()}

      {phase === 'ready' || phase === 'bind_only' ? (
        <div
          className="flex items-start gap-2 rounded-card border border-border-subtle bg-secondary/60 px-3 py-2 text-aux font-normal leading-5 text-secondary-foreground"
          data-testid="gateway-direct-install-security-notice"
        >
          <span className="inline-flex h-5 shrink-0 items-center text-info" aria-hidden="true">
            <Shield size={14} />
          </span>
          <span className="min-w-0 break-words">
            {!isBindOnly && /^http:\/\//i.test(gateway.activeEndpointUrl || gateway.url || '') && t('settings.directInstallHttp')}
            {t('settings.directInstallSecurityNotice')}
          </span>
        </div>
      ) : null}

      {phase === 'consent_required' && installState?.consent ? (
        <ul
          className="m-0 flex list-disc flex-col gap-1 rounded-card border border-warning/25 bg-warning/10 py-3 pl-6 pr-3 text-aux text-foreground"
          data-testid="gateway-direct-install-consent-list"
        >
          {installState.consent.deltaLines.map((line) => (
            <li key={line} className="leading-relaxed">
              {line}
            </li>
          ))}
        </ul>
      ) : null}

      {(phase === 'scan_caution' || phase === 'scan_blocked') && (installState?.scanFindings?.length ?? 0) > 0 ? (
        <ul
          className="m-0 flex flex-col gap-2 text-aux text-foreground"
          data-testid="gateway-direct-install-scan-list"
        >
          {(installState?.scanFindings ?? []).map((finding, idx) => (
            <li
              key={`${finding.code ?? 'finding'}-${idx}`}
              className="rounded-card border border-border-subtle bg-card px-3 py-2"
            >
              <div className="flex items-center gap-1 font-semibold">
                {phase === 'scan_blocked' ? (
                  <ShieldAlert size={14} className="shrink-0 text-destructive" aria-hidden="true" />
                ) : (
                  <AlertTriangle size={14} className="shrink-0 text-warning" aria-hidden="true" />
                )}
                <span>
                  {finding.severity ? `${finding.severity} · ` : ''}
                  {finding.category ?? finding.code ?? 'Notice'}
                </span>
              </div>
              <p className="mt-1 text-muted-foreground">{finding.message}</p>
            </li>
          ))}
        </ul>
      ) : null}

      {phase === 'conflict_409' ? (
        <>
          <div className="flex items-start gap-2 rounded-card border border-border-subtle bg-secondary/60 px-3 py-2 text-aux font-normal leading-5 text-secondary-foreground">
            <span className="inline-flex h-5 shrink-0 items-center text-destructive" aria-hidden="true">
              <Shield size={14} />
            </span>
            <span className="min-w-0 break-words">{t('settings.directInstallConflictNotice')}</span>
          </div>
          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-border-subtle bg-secondary/60 px-3 py-2"
            data-testid="gateway-direct-install-conflict-box"
          >
            <code className="font-code text-aux text-foreground">{unbindCmd}</code>
            <Button
              density={density}
              type="button"
              variant="outline"
              size={isInlineMobile ? 'action' : 'xs'}
              data-testid="gateway-direct-install-copy-unbind-btn"
              onClick={handleCopyUnbind}
            >
              {copiedCmd ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
              <span>{copiedCmd ? t('settings.directInstallCopiedBtn') : t('settings.directInstallCopyBtn')}</span>
            </Button>
          </div>
          {copiedCmd === false && <p role="alert" className="text-aux text-destructive">{t('statusPod.copyFailed')}</p>}
        </>
      ) : null}

      {phase === 'failed' ? (
        <div
          className="flex items-start gap-2 rounded-card border border-border-subtle bg-secondary/60 px-3 py-2 text-aux font-normal leading-5 text-secondary-foreground"
          data-testid="gateway-direct-install-error"
        >
          <span className="inline-flex h-5 shrink-0 items-center text-destructive" aria-hidden="true">
            <AlertTriangle size={14} />
          </span>
          <span className="min-w-0 break-words">{t('settings.directInstallFailedHint')}</span>
        </div>
      ) : null}

      {isRunning ? (
        <div
          role="status"
          data-testid="gateway-direct-install-keepalive-notice"
          className="flex items-start gap-2 rounded-card border border-warning/25 bg-warning/10 px-3 py-2 text-aux font-normal leading-5 text-foreground"
        >
          <span className="inline-flex h-5 shrink-0 items-center text-warning" aria-hidden="true">
            <AlertTriangle size={14} className="text-warning" />
          </span>
          <span className="min-w-0 break-words">
            {t(
              density === 'mobile'
                ? 'settings.directInstallKeepAliveNoticeMobile'
                : 'settings.directInstallKeepAliveNoticeDesktop',
            )}
          </span>
        </div>
      ) : null}

      {isRunning ? (
        <div
          className="divide-y divide-border-subtle overflow-hidden rounded-card border border-border-subtle bg-card"
          data-testid="gateway-direct-install-steps"
        >
          {stepItems.map((step) => (
            <div
              key={step.key}
              className="flex items-start gap-3 p-3"
              data-testid={`gateway-direct-install-step-${step.key}`}
              data-step-status={step.status}
            >
              <StepIcon status={step.status} />
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="text-body font-medium text-foreground">
                  {step.num}. {t(step.titleKey)}
                </span>
                <span className="text-aux leading-snug text-muted-foreground">
                  {t(step.subKey)}
                </span>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {isRunning && techLogs.length > 0 ? (
        <div className="flex flex-col gap-2 rounded-card border border-border-subtle bg-secondary/60 px-3 py-2">
          <Button
            density={density}
            type="button"
            variant="ghost"
            size={isInlineMobile ? 'action' : 'xs'}
            fullWidth
            className="justify-between px-0"
            aria-expanded={techOpen}
            data-testid="gateway-direct-install-tech-toggle"
            onClick={() => setTechOpen((prev) => !prev)}
          >
            <span className="text-muted-foreground">
              {techOpen ? t('settings.directInstallTechToggleHide') : t('settings.directInstallTechToggleShow')}
            </span>
            <ChevronDown
              size={14}
              className={cn('shrink-0 text-muted-foreground transition-transform', techOpen && 'rotate-180')}
              aria-hidden="true"
            />
          </Button>
          <div className="hf-collapse-grid" data-open={techOpen ? 'true' : 'false'}>
            <div className="hf-collapse-grid__inner">
              <pre
                className="m-0 max-h-36 overflow-auto pt-1 font-code text-micro leading-relaxed text-muted-foreground"
                data-testid="gateway-direct-install-tech-log"
              >
                {techLogs.join('\n')}
              </pre>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );

  const backToInstall = manualContent && onBack ? (
    <Button density={density} size="action" variant="ghost" fullWidth={isInlineMobile}
      data-testid="gateway-manual-return" onClick={onBack}>
      <ChevronLeft size={14} aria-hidden="true" />
      {t('settings.directInstallManualBack')}
    </Button>
  ) : null;
  const manualDone = (
    <Button density={density} size="action" variant="outline" fullWidth={isInlineMobile}
      data-testid="gateway-manual-done" onClick={onClose}>
      {t('settings.directInstallManualCheck')}
    </Button>
  );
  if (presentation === 'inline-sheet') {
    return (
      <div className="flex flex-col gap-4" data-testid="gateway-direct-install-inline-sheet">
        {manualContent || bodyContent}
        <div className="flex flex-col gap-2">{manualContent ? backToInstall || manualDone : footerContent}</div>
      </div>
    );
  }

  return (
    <ModalShell
      open={open}
      onOpenChange={(next) => {
        if (!next) (manualContent ? onClose : handleClose)();
      }}
      portal={false}
      size="flow"
      showClose={Boolean(manualContent) || !isRunning}
      leading={manualContent ? undefined : headerInfo.leading}
      data-testid="gateway-direct-install-dialog"
      title={manualContent ? t('settings.directInstallManualTitle') : headerInfo.title}
      description={manualContent ? t('settings.directInstallManualDesc') : headerInfo.description}
      footerLeft={manualContent ? backToInstall : showDesktopFooterLeft ? manualButton : undefined}
      footer={manualContent ? manualDone : footerContent}
    >
      {manualContent || bodyContent}
    </ModalShell>
  );
}
