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
  onBack?: () => void;
  onSwitchToManualInstall: () => void;
  onSwitchPolicy: (policy: 'auto' | 'relay-only') => void;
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
): DirectInstallHeaderInfo {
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
      ? t('settings.directInstallDoneDesc')
      : isRunning
        ? t('settings.directInstallRunningDesc')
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
                    ? t('settings.directInstallBindDesc')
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
  if (status === 'error') {
    return (
      <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full badge-tint-destructive text-micro font-semibold" aria-hidden="true">
        !
      </span>
    );
  }
  return (
    <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-secondary text-caption font-semibold text-muted-foreground" aria-hidden="true">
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
  onBack,
  onSwitchToManualInstall,
  onSwitchPolicy,
}: GatewayDirectInstallModalProps): React.ReactElement | null {
  const [techOpen, setTechOpen] = React.useState(false);
  const [copiedCmd, setCopiedCmd] = React.useState(false);

  React.useEffect(() => {
    if (!open) {
      setTechOpen(false);
      setCopiedCmd(false);
    }
  }, [open]);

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
  const canSwitchRelay = Boolean(gateway.hasRelay && gateway.relayOnline === true);
  const showStepper = isRunning || phase === 'failed';

  const handleClose = (): void => {
    if (isRunning) return;
    if (isTerminal) {
      actions.onResetDirectRelayInstall?.(gateway.id);
    }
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
    if (actions.onCopy) {
      await actions.onCopy(unbindCmd);
    } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(unbindCmd);
    }
    setCopiedCmd(true);
  };

  const headerInfo = resolveDirectInstallHeader(phase, isBindOnly, installState);
  const formattedVersion = gateway.version
    ? gateway.version.startsWith('v')
      ? gateway.version
      : `v${gateway.version}`
    : '';
  const pluginVersionLabel = formatPluginVersionOrRef(
    gateway.pluginUpdate?.currentVersion ?? gateway.pluginUpdate?.currentSha,
    '',
  );

  const stepItems: Array<{
    key: string;
    num: number;
    titleKey: I18nKey;
    subKey: I18nKey;
    status: GatewayRelayInstallStepStatus;
  }> = isBindOnly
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
  const btnWidthClass = isInlineMobile ? 'w-full justify-center' : undefined;

  const manualButton = (
    <Button
      density={density}
      type="button"
      variant={isInlineMobile && phase === 'failed' ? 'outline' : 'ghost'}
      size="sm"
      className={cn(btnWidthClass, !isInlineMobile && 'px-2')}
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
      size="sm"
      className={btnWidthClass}
      disabled={isRunning}
      onClick={handleClose}
    >
      {phase === 'failed' ? t('settings.directInstallCloseBtn') : t('settings.cancel')}
    </Button>
  );

  const backButton = isInlineMobile && onBack ? (
    <Button
      density={density}
      type="button"
      variant="ghost"
      size="sm"
      className="w-full justify-center"
      disabled={isRunning}
      data-testid="gateway-direct-install-back-btn"
      onClick={onBack}
    >
      <ChevronLeft size={14} aria-hidden="true" />
      <span>{t('settings.gatewayMobilePolicyLabel')}</span>
    </Button>
  ) : null;

  const primaryAction =
    phase === 'ready' || phase === 'bind_only' ? (
      <Button
        density={density}
        type="button"
        variant="default"
        size="sm"
        className={btnWidthClass}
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
        size="sm"
        className={btnWidthClass}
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
        size="sm"
        className={btnWidthClass}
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
        size="sm"
        className={btnWidthClass}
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
        size="sm"
        className={btnWidthClass}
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
        size="sm"
        className={btnWidthClass}
        onClick={handleClose}
      >
        {t('settings.directInstallCloseBtn')}
      </Button>
    ) : phase === 'done' ? (
      <Button
        density={density}
        type="button"
        variant="default"
        size="sm"
        className={btnWidthClass}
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
        size="sm"
        className={btnWidthClass}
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
      size="sm"
      className={btnWidthClass}
      data-testid="gateway-direct-install-conflict-back-btn"
      onClick={() => actions.onResetDirectRelayInstall?.(gateway.id)}
    >
      {t('settings.directInstallConflictBackBtn')}
    </Button>
  );

  const showDesktopFooterLeft = !isInlineMobile && !isRunning && phase !== 'done';

  const footerContent = isInlineMobile ? (
    phase === 'done' ? (
      <>
        {primaryAction}
        <Button
          density={density}
          type="button"
          variant="outline"
          size="sm"
          className={btnWidthClass}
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
        {primaryAction}
        {conflictBackButton}
        {manualButton}
      </>
    ) : isRunning ? (
      primaryAction
    ) : (
      <>
        {primaryAction}
        {manualButton}
        {backButton}
      </>
    )
  ) : phase === 'done' ? (
    <>
      <Button
        density={density}
        type="button"
        variant="outline"
        size="sm"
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
              <span className="truncate text-body font-semibold text-foreground">
                {t('settings.pluginUpdatePluginName')}
              </span>
              <span className="inline-flex shrink-0 items-center rounded-full badge-tint-cloud px-2 py-0 text-micro font-medium">
                {t('settings.directInstallConsentOfficialBadge')}
              </span>
            </div>
            <span className="truncate font-code text-caption text-muted-foreground">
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
      const region = gateway.activePopRegion || 'Cloud';
      const rightLabel =
        typeof gateway.latencyMs === 'number' && gateway.latencyMs > 0
          ? `${gateway.latencyMs} ms`
          : t('settings.directInstallRelayOnlineBadge');
      return (
        <div
          data-testid="gateway-direct-install-target-strip"
          className="flex items-center justify-between gap-3 rounded-card border border-border-subtle bg-card px-3 py-2"
        >
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="truncate text-body font-semibold text-foreground">
              {t('settings.directInstallDoneRelayTitle', { name: gateway.name })}
            </span>
            <span className="truncate font-code text-caption text-muted-foreground">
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
            <span className="truncate text-body font-semibold text-foreground">{gateway.name}</span>
            {phase === 'bind_only' && pluginVersionLabel ? (
              <span className="inline-flex shrink-0 items-center rounded-full badge-tint-cloud px-2 py-0 text-micro font-medium">
                {t('settings.directInstallPluginReadyBadge', { version: pluginVersionLabel })}
              </span>
            ) : formattedVersion ? (
              <span className="text-caption font-normal text-muted-foreground">
                Gateway {formattedVersion}
              </span>
            ) : null}
          </div>
          <span className="truncate font-code text-caption text-muted-foreground">
            {gateway.activeEndpointUrl || gateway.url}
          </span>
        </div>
        {gateway.status === 'connected' ? (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full surface-success-pill px-2 py-0 text-micro font-medium">
            <span className="size-1 rounded-full bg-success" aria-hidden="true" />
            <span>{t('settings.directInstallDirectOnlineBadge')}</span>
          </span>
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
          className="flex items-start gap-2 rounded-card border border-border-subtle bg-secondary/60 px-3 py-2 text-caption font-normal leading-5 text-secondary-foreground"
          data-testid="gateway-direct-install-security-notice"
        >
          <span className="inline-flex h-5 shrink-0 items-center text-info" aria-hidden="true">
            <Shield size={14} />
          </span>
          <span className="min-w-0 break-words">{t('settings.directInstallSecurityNotice')}</span>
        </div>
      ) : null}

      {phase === 'consent_required' && installState?.consent ? (
        <ul
          className="m-0 flex list-disc flex-col gap-1 rounded-card border border-warning/25 bg-warning/10 py-3 pl-6 pr-3 text-caption text-foreground"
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
          className="m-0 flex flex-col gap-2 text-caption text-foreground"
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
          <div className="flex items-start gap-2 rounded-card border border-border-subtle bg-secondary/60 px-3 py-2 text-caption font-normal leading-5 text-secondary-foreground">
            <span className="inline-flex h-5 shrink-0 items-center text-destructive" aria-hidden="true">
              <Shield size={14} />
            </span>
            <span className="min-w-0 break-words">{t('settings.directInstallConflictNotice')}</span>
          </div>
          <div
            className="flex items-center justify-between gap-2 rounded-card border border-border-subtle bg-secondary/60 px-3 py-2"
            data-testid="gateway-direct-install-conflict-box"
          >
            <code className="font-code text-aux text-foreground">{unbindCmd}</code>
            <Button
              density={density}
              type="button"
              variant="outline"
              size="xs"
              data-testid="gateway-direct-install-copy-unbind-btn"
              onClick={() => void handleCopyUnbind()}
            >
              {copiedCmd ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
              <span>{copiedCmd ? t('settings.directInstallCopiedBtn') : t('settings.directInstallCopyBtn')}</span>
            </Button>
          </div>
        </>
      ) : null}

      {phase === 'failed' ? (
        <div
          className="flex items-start gap-2 rounded-card border border-border-subtle bg-secondary/60 px-3 py-2 text-caption font-normal leading-5 text-secondary-foreground"
          data-testid="gateway-direct-install-error"
        >
          <span className="inline-flex h-5 shrink-0 items-center text-destructive" aria-hidden="true">
            <AlertTriangle size={14} />
          </span>
          <span className="min-w-0 break-words">{t('settings.directInstallFailedHint')}</span>
        </div>
      ) : null}

      {phase === 'done' && !canSwitchRelay ? (
        <p className="text-caption text-muted-foreground" data-testid="gateway-direct-install-starting-hint">
          {t('settings.directInstallSidecarStartingHint')}
        </p>
      ) : null}

      {showStepper ? (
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
                <span className="text-caption leading-snug text-muted-foreground">
                  {t(step.subKey)}
                </span>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {techLogs.length > 0 ? (
        <div className="flex flex-col gap-2 rounded-card border border-border-subtle bg-secondary/60 px-3 py-2">
          <Button
            density={density}
            type="button"
            variant="ghost"
            size="xs"
            className="w-full justify-between px-0"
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

  if (presentation === 'inline-sheet') {
    return (
      <div className="flex flex-col gap-4" data-testid="gateway-direct-install-inline-sheet">
        {bodyContent}
        <div className="flex flex-col gap-2">{footerContent}</div>
      </div>
    );
  }

  return (
    <ModalShell
      open={open}
      onOpenChange={(next) => {
        if (!next) handleClose();
      }}
      portal={false}
      size="lg"
      showClose={!isRunning}
      leading={headerInfo.leading}
      data-testid="gateway-direct-install-dialog"
      title={headerInfo.title}
      description={headerInfo.description}
      footerLeft={showDesktopFooterLeft ? manualButton : undefined}
      footer={footerContent}
    >
      {bodyContent}
    </ModalShell>
  );
}
