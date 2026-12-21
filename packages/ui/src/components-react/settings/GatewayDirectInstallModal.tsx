import * as React from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Copy,
  Loader2,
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
  const canSwitchRelay = Boolean(gateway.hasRelay && gateway.relayOnline !== false);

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

  const manualButton = (
    <Button
      density={density}
      type="button"
      variant="ghost"
      size="sm"
      disabled={isRunning}
      data-testid="gateway-direct-install-manual-btn"
      onClick={onSwitchToManualInstall}
    >
      <Terminal size={14} aria-hidden="true" />
      <span>{t('settings.directInstallManualBtn')}</span>
    </Button>
  );

  const footerContent =
    phase === 'ready' || phase === 'bind_only' ? (
      <>
        {manualButton}
        <Button
          density={density}
          type="button"
          variant="default"
          size="sm"
          data-testid="gateway-direct-install-start-btn"
          onClick={() => void actions.onStartDirectRelayInstall?.(gateway.id)}
        >
          {isBindOnly ? t('settings.directInstallBindStartBtn') : t('settings.directInstallStartBtn')}
        </Button>
      </>
    ) : phase === 'consent_required' ? (
      <>
        {manualButton}
        <Button
          density={density}
          type="button"
          variant="default"
          size="sm"
          data-testid="gateway-direct-install-consent-confirm-btn"
          onClick={() =>
            void actions.onConfirmDirectRelayInstall?.(gateway.id, { acceptCapabilities: true })
          }
        >
          {t('settings.directInstallConsentConfirmBtn')}
        </Button>
      </>
    ) : phase === 'scan_caution' ? (
      <>
        {manualButton}
        <Button
          density={density}
          type="button"
          variant="destructive"
          size="sm"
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
      </>
    ) : phase === 'scan_blocked' || phase === 'failed' || phase === 'conflict_409' ? (
      <>
        {manualButton}
        {phase !== 'scan_blocked' ? (
          <Button
            density={density}
            type="button"
            variant="default"
            size="sm"
            data-testid="gateway-direct-install-retry-btn"
            onClick={() => void actions.onRetryDirectRelayInstall?.(gateway.id)}
          >
            {t('settings.directInstallRetryBtn')}
          </Button>
        ) : (
          <Button
            density={density}
            type="button"
            variant="outline"
            size="sm"
            onClick={onClose}
          >
            {t('settings.directInstallCloseBtn')}
          </Button>
        )}
      </>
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
            onClose();
          }}
        >
          {t('settings.directInstallSwitchRelayBtn')}
        </Button>
        <Button
          density={density}
          type="button"
          variant="default"
          size="sm"
          data-testid="gateway-direct-install-keep-auto-btn"
          onClick={() => {
            onSwitchPolicy('auto');
            onClose();
          }}
        >
          {t('settings.directInstallKeepAutoBtn')}
        </Button>
      </>
    ) : (
      <Button
        density={density}
        type="button"
        variant="ghost"
        size="sm"
        disabled
        data-testid="gateway-direct-install-running-btn"
      >
        <Loader2 size={14} className="animate-spin" aria-hidden="true" />
        <span>{t('settings.directInstallStepActive')}</span>
      </Button>
    );

  const bodyContent = (
    <div
      className="flex flex-col gap-3"
      data-testid="gateway-direct-install-panel"
      data-install-phase={phase}
    >
      <div className="flex items-center justify-between gap-2 rounded-card border border-border-subtle bg-secondary/40 px-3 py-2 text-caption">
        <span className="truncate font-medium text-foreground">{gateway.name}</span>
        <span className="truncate font-code text-muted-foreground">
          {gateway.activeEndpointUrl || gateway.url}
        </span>
      </div>

      {phase === 'consent_required' && installState?.consent ? (
        <ul
          className="flex flex-col gap-2 font-code text-caption text-foreground"
          data-testid="gateway-direct-install-consent-list"
        >
          {installState.consent.deltaLines.map((line) => (
            <li key={line} className="rounded-card border border-border-subtle bg-card px-3 py-2">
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
          className="rounded-card border border-destructive/30 bg-destructive/10 px-3 py-2 text-caption text-destructive"
          data-testid="gateway-direct-install-error"
        >
          {installState.errorMessage}
        </p>
      ) : null}

      {phase === 'done' && !canSwitchRelay ? (
        <p className="text-caption text-muted-foreground" data-testid="gateway-direct-install-starting-hint">
          {t('settings.directInstallSidecarStartingHint')}
        </p>
      ) : null}

      <div
        className="divide-y divide-border-subtle overflow-hidden rounded-panel border border-border-subtle bg-card"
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
            <div className="overflow-hidden">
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
        <div className="flex flex-wrap items-center justify-end gap-2">{footerContent}</div>
      </div>
    );
  }

  return (
    <ModalShell
      open={open}
      onOpenChange={(next) => {
        if (!next && !isRunning) onClose();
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
