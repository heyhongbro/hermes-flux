import * as React from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronLeft,
  Copy,
  Info,
  Loader2,
  Shield,
  ShieldAlert,
  Terminal,
  XCircle,
} from 'lucide-react';
import {
  isDirectRelayInstallEligible,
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

function stepStatusLabelKey(status: GatewayRelayInstallStepStatus): I18nKey {
  switch (status) {
    case 'active':
      return 'settings.directInstallStepActive';
    case 'done':
      return 'settings.directInstallStepDone';
    case 'skipped':
      return 'settings.directInstallStepSkipped';
    case 'error':
      return 'settings.directInstallStepError';
    case 'pending':
    default:
      return 'settings.directInstallStepPending';
  }
}

function StepIcon({ status }: { status: GatewayRelayInstallStepStatus }): React.ReactElement {
  if (status === 'active') {
    return <Loader2 size={14} className="shrink-0 animate-spin text-info" aria-hidden="true" />;
  }
  if (status === 'done' || status === 'skipped') {
    return <Check size={14} className="shrink-0 text-success" aria-hidden="true" />;
  }
  if (status === 'error') {
    return <XCircle size={14} className="shrink-0 text-destructive" aria-hidden="true" />;
  }
  return <span className="size-2 shrink-0 rounded-full bg-border" aria-hidden="true" />;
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
  const showStepper = phase !== 'ready' && phase !== 'bind_only';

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

  const titleText =
    phase === 'done'
      ? t('settings.directInstallDoneTitle')
      : phase === 'conflict_409'
        ? t('settings.directInstallConflictTitle')
        : phase === 'consent_required'
          ? t('settings.directInstallConsentTitle')
          : phase === 'scan_caution'
            ? t('settings.directInstallScanCautionTitle')
            : phase === 'scan_blocked'
              ? t('settings.directInstallScanBlockedTitle')
              : phase === 'failed'
                ? t('settings.pluginUpdateStatusFailed')
                : isBindOnly
                  ? t('settings.directInstallBindTitle')
                  : t('settings.directInstallTitle');

  const descText =
    phase === 'done'
      ? t('settings.directInstallDoneDesc')
      : phase === 'conflict_409'
        ? t('settings.directInstallConflictDesc')
        : phase === 'consent_required'
          ? t('settings.directInstallConsentDesc')
          : phase === 'scan_caution'
            ? t('settings.directInstallScanCautionDesc')
            : phase === 'scan_blocked'
              ? t('settings.directInstallScanBlockedDesc')
              : phase === 'failed'
                ? t('settings.directInstallErrorGeneric')
                : isBindOnly
                  ? t('settings.directInstallBindDesc')
                  : t('settings.directInstallDesc');

  const stepItems: Array<{ key: string; label: string; status: GatewayRelayInstallStepStatus }> = isBindOnly
    ? [{ key: 'enroll', label: t('settings.directInstallStepEnroll'), status: steps.enroll }]
    : [
        { key: 'install', label: t('settings.directInstallStepInstall'), status: steps.install },
        { key: 'restart', label: t('settings.directInstallStepRestart'), status: steps.restart },
        { key: 'enroll', label: t('settings.directInstallStepEnroll'), status: steps.enroll },
      ];

  const isInlineMobile = presentation === 'inline-sheet';
  const btnWidthClass = isInlineMobile ? 'w-full justify-center' : undefined;

  const manualButton = (
    <Button
      density={density}
      type="button"
      variant="ghost"
      size="sm"
      className={cn(btnWidthClass, !isInlineMobile && 'mr-auto')}
      disabled={isRunning}
      data-testid="gateway-direct-install-manual-btn"
      onClick={onSwitchToManualInstall}
    >
      <Terminal size={14} aria-hidden="true" />
      <span>{t('settings.directInstallManualBtn')}</span>
    </Button>
  );

  const cancelButton = (
    <Button
      density={density}
      type="button"
      variant="ghost"
      size="sm"
      className={btnWidthClass}
      disabled={isRunning}
      onClick={handleClose}
    >
      {t('settings.cancel')}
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
    ) : phase === 'failed' || phase === 'conflict_409' ? (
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
        {backButton}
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
  ) : isRunning ? (
    primaryAction
  ) : (
    <>
      {manualButton}
      {phase === 'scan_blocked' ? null : cancelButton}
      {primaryAction}
    </>
  );

  const bodyContent = (
    <div
      className="flex flex-col gap-3"
      data-testid="gateway-direct-install-panel"
      data-install-phase={phase}
    >
      <div className="flex items-center justify-between gap-2 rounded-card border border-border-subtle bg-secondary/40 px-3 py-2 text-caption">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-medium text-foreground">{gateway.name}</span>
          {phase === 'done' && canSwitchRelay ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full badge-tint-cloud px-2 py-0 text-micro font-medium">
              <span className="size-1 rounded-full bg-success" aria-hidden="true" />
              <span>{t('settings.directInstallRelayOnlineBadge')}</span>
            </span>
          ) : gateway.status === 'connected' ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-secondary px-2 py-0 text-micro font-medium text-secondary-foreground">
              <span className="size-1 rounded-full bg-success" aria-hidden="true" />
              <span>{t('settings.directInstallDirectOnlineBadge')}</span>
            </span>
          ) : null}
        </div>
        <span className="truncate font-code text-muted-foreground">
          {gateway.activeEndpointUrl || gateway.url}
        </span>
      </div>

      {phase === 'ready' || phase === 'bind_only' ? (
        <p
          className="flex items-start gap-2 rounded-card border border-border-subtle bg-secondary/60 px-3 py-2 text-caption font-normal leading-5 text-secondary-foreground"
          data-testid="gateway-direct-install-security-notice"
        >
          <span className="inline-flex h-5 shrink-0 items-center text-info" aria-hidden="true">
            <Shield size={14} />
          </span>
          <span className="min-w-0 break-words">{t('settings.directInstallSecurityNotice')}</span>
        </p>
      ) : null}

      {phase === 'consent_required' && installState?.consent ? (
        <ul
          className="flex flex-col gap-2 font-code text-caption text-foreground"
          data-testid="gateway-direct-install-consent-list"
        >
          {installState.consent.deltaLines.map((line) => (
            <li key={line} className="rounded-card border border-border-subtle bg-secondary/40 px-3 py-2">
              {line}
            </li>
          ))}
        </ul>
      ) : null}

      {(phase === 'scan_caution' || phase === 'scan_blocked') && (installState?.scanFindings?.length ?? 0) > 0 ? (
        <ul
          className="flex flex-col gap-2 text-caption text-foreground"
          data-testid="gateway-direct-install-scan-list"
        >
          {(installState?.scanFindings ?? []).map((finding, idx) => (
            <li
              key={`${finding.code ?? 'finding'}-${idx}`}
              className="rounded-card border border-border-subtle bg-secondary/40 px-3 py-2"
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
        <div
          className="flex flex-col gap-2 rounded-card border border-border-subtle bg-secondary/40 p-3"
          data-testid="gateway-direct-install-conflict-box"
        >
          <div className="flex items-center justify-between gap-2">
            <code className="font-code text-caption text-foreground">{unbindCmd}</code>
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
        </div>
      ) : null}

      {phase === 'failed' && installState?.errorMessage ? (
        <p
          className="flex items-start gap-2 rounded-card border border-border-subtle bg-secondary/60 px-3 py-2 text-caption font-normal leading-5 text-secondary-foreground"
          data-testid="gateway-direct-install-error"
        >
          <span className="inline-flex h-5 shrink-0 items-center text-destructive" aria-hidden="true">
            <Info size={14} />
          </span>
          <span className="min-w-0 break-words">{installState.errorMessage}</span>
        </p>
      ) : null}

      {phase === 'done' && !canSwitchRelay ? (
        <p className="text-caption text-muted-foreground" data-testid="gateway-direct-install-starting-hint">
          {t('settings.directInstallSidecarStartingHint')}
        </p>
      ) : null}

      {showStepper ? (
        <div
          className="divide-y divide-border-subtle overflow-hidden rounded-panel border border-border-subtle bg-secondary/40"
          data-testid="gateway-direct-install-steps"
        >
          {stepItems.map((step) => (
            <div
              key={step.key}
              className="flex items-center justify-between gap-3 px-3 py-2 text-caption"
              data-testid={`gateway-direct-install-step-${step.key}`}
              data-step-status={step.status}
            >
              <div className="flex min-w-0 items-center gap-2 text-foreground">
                <StepIcon status={step.status} />
                <span className="truncate">{step.label}</span>
              </div>
              <span
                className={cn(
                  'shrink-0 text-micro',
                  step.status === 'error'
                    ? 'text-destructive'
                    : step.status === 'done'
                      ? 'text-success'
                      : step.status === 'active'
                        ? 'text-info'
                        : 'text-muted-foreground',
                )}
              >
                {t(stepStatusLabelKey(step.status))}
              </span>
            </div>
          ))}
        </div>
      ) : null}

      {techLogs.length > 0 ? (
        <div className="flex flex-col gap-1">
          <Button
            density={density}
            type="button"
            variant="ghost"
            size="xs"
            className="self-start px-1"
            aria-expanded={techOpen}
            data-testid="gateway-direct-install-tech-toggle"
            onClick={() => setTechOpen((prev) => !prev)}
          >
            <ChevronDown
              size={14}
              className={cn('transition-transform', techOpen && 'rotate-180')}
              aria-hidden="true"
            />
            <span>
              {techOpen ? t('settings.directInstallTechToggleHide') : t('settings.directInstallTechToggleShow')}
            </span>
          </Button>
          <div className="hf-collapse-grid" data-open={techOpen ? 'true' : 'false'}>
            <div className="hf-collapse-grid__inner">
              <pre
                className="max-h-36 overflow-auto rounded-card border border-border-subtle bg-secondary/40 p-2 font-code text-micro text-muted-foreground"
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
      size="md"
      showClose={!isRunning}
      data-testid="gateway-direct-install-dialog"
      title={titleText}
      description={descText}
      footer={footerContent}
    >
      {bodyContent}
    </ModalShell>
  );
}
