import * as React from 'react';
import { ChevronDown, Cloud, Copy, Terminal } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { SegmentedControl } from '../patterns/SegmentedControl.js';
import { SettingSection } from './SettingRow.js';
import { SettingsSectionHeading } from './SettingsSectionHeading.js';
import type { RelayBindingCodeView } from './settingsModel.js';

export function formatBindCountdownMmSs(remainingSec: number): string {
  const clamped = Math.max(0, Math.floor(remainingSec));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  const mm = mins < 10 ? `0${mins}` : `${mins}`;
  const ss = secs < 10 ? `0${secs}` : `${secs}`;
  return `${mm}:${ss}`;
}

export function maskPreAuthKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length <= 12) return trimmed;
  return `${trimmed.slice(0, 6)}••••${trimmed.slice(-4)}`;
}

export interface CloudBindGatewaySectionProps {
  density?: "mobile" | "desktop";
  showBothMethods?: boolean;
  inline?: boolean;
  activeBindingCode: RelayBindingCodeView | null;
  bindingRemainingSec: number;
  codeBusy: boolean;
  codeError?: string | null;
  canGenerateCode: boolean;
  onGenerateBindingCode: () => void;
  bindTab: 'agent' | 'manual';
  onBindTabChange: (tab: 'agent' | 'manual') => void;
  copiedId: string | null;
  onCopy: (id: string, text: string) => void;
  showOnlineHint: boolean;
  hideHeading?: boolean;
  hideGuidance?: boolean;
  pollingHint?: string;
  onlineHint?: string;
}

/**
 * Shared Relay Gateway plugin binding section reused identically by
 * Settings -> Gateway (`GatewaySettingsPanel`) and Onboarding Screen 3 (`OnboardingPluginWizardStep`).
 */
export function CloudBindGatewaySection({
  activeBindingCode,
  bindingRemainingSec,
  codeBusy,
  codeError,
  canGenerateCode,
  onGenerateBindingCode,
  bindTab,
  onBindTabChange,
  copiedId,
  onCopy,
  showOnlineHint,
  density = "desktop",
  showBothMethods = false,
  inline = false,
  hideHeading = false,
  hideGuidance = false,
  pollingHint,
  onlineHint,
}: CloudBindGatewaySectionProps): React.ReactElement {
  const [manualOs, setManualOs] = React.useState<'unix' | 'win'>(() =>
    typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent || '') ? 'win' : 'unix',
  );
  const [promptOpen, setPromptOpen] = React.useState(inline);
  const inlineMobile = inline && density === 'mobile';
  const buttonSize = inlineMobile ? 'action' : showBothMethods ? 'default' : 'xs';

  const codeUnavailable = !activeBindingCode || bindingRemainingSec <= 0 || codeBusy;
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
    ...(manualOs === 'unix'
      ? [
          {
            id: 'manual-unix',
            testId: 'cloud-copy-unix-btn',
            label: t('settings.cloudBindManualUnixLabel'),
            command: manualUnixInstall,
            wrap: false,
          },
          {
            id: 'manual-up',
            testId: 'cloud-copy-up-btn',
            label: t('settings.cloudBindManualUpLabel'),
            command: manualUpCommand,
            wrap: true,
          },
        ]
      : [
          {
            id: 'manual-win',
            testId: 'cloud-copy-win-btn',
            label: t('settings.cloudBindManualWinLabel'),
            command: manualWinInstall,
            wrap: false,
          },
          {
            id: 'manual-win-up',
            testId: 'cloud-copy-win-up-btn',
            label: t('settings.cloudBindManualUpWinLabel'),
            command: manualWinUpCommand,
            wrap: true,
          },
        ]),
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
  const agentPromptDisplayText = activeBindingCode
    ? t('settings.cloudBindAgentPrompt', { key: maskPreAuthKey(activeBindingCode.preAuthKey) })
    : t('settings.cloudBindAgentPromptPlaceholder');

  return (
    <SettingSection>
      {hideHeading ? null : (
        <SettingsSectionHeading
          title={t('settings.cloudBindHeading')}
          hint={t('settings.cloudBindHint')}
        />
      )}

      <div className="flex flex-col gap-4" data-testid="cloud-bind-section">
        <div className="flex flex-col gap-3 rounded-panel border border-border-subtle bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="text-body font-semibold">{t('settings.cloudBindingCodeLabel')}</strong>
            {activeBindingCode ? <span className="text-caption text-muted-foreground">{bindingRemainingSec > 0
              ? t(inline ? 'settings.directInstallRemaining' : 'settings.cloudBindingCodeValidity', { time: formatBindCountdownMmSs(bindingRemainingSec) })
              : t('settings.cloudBindingCodeExpired')}</span> : null}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            {activeBindingCode ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-code text-body text-foreground" data-testid="cloud-binding-code-value">
                  {maskPreAuthKey(activeBindingCode.preAuthKey)}
                </span>
                <Button density={density}
                  type="button"
                  variant="outline"
                  size={buttonSize}
                  className="shrink-0 whitespace-nowrap"
                  disabled={codeUnavailable}
                  data-testid="cloud-copy-code-btn"
                  onClick={() => void onCopy('binding-code', activeBindingCode.preAuthKey)}
                >
                  <Copy size={12} aria-hidden="true" />
                  {copiedId === 'binding-code' ? t('settings.cloudBindingCodeCopied') : t('settings.cloudCopyBtn')}
                </Button>
              </div>
            ) : null}
            <Button density={density}
              type="button"
              variant={activeBindingCode ? 'ghost' : 'outline'}
              size={inlineMobile ? "action" : "xs"}
              className="shrink-0 whitespace-nowrap"
              disabled={codeBusy || !canGenerateCode}
              data-testid="cloud-generate-code-btn"
              onClick={onGenerateBindingCode}
            >
              {codeBusy
                ? t('settings.cloudGeneratingCodeBtn')
                : activeBindingCode
                  ? t('settings.cloudRegenerateCodeBtn')
                  : t('settings.cloudGenerateCodeBtn')}
            </Button>
          </div>
        </div>

        {codeError ? <p className="text-caption text-destructive">{codeError}</p> : null}

        {showBothMethods ? (
          <h3 className="text-section font-semibold">{t('settings.gatewayMobileAgent')}</h3>
        ) : <SegmentedControl density={density}
          variant="tabs"
          ariaLabel={t('settings.cloudBindHeading')}
          value={bindTab}
          onChange={onBindTabChange}
          options={[
            { value: 'agent', label: t(inlineMobile ? 'settings.directInstallAgent' : 'settings.cloudBindTabAgent'), icon: <Cloud size={13} /> },
            { value: 'manual', label: t(inlineMobile ? 'settings.directInstallTerminal' : 'settings.cloudBindTabManual'), icon: <Terminal size={13} /> },
          ]}
        />}

        {showBothMethods || bindTab === 'agent' ? (
          <div className="flex flex-col gap-3" data-testid="cloud-bind-tab-agent">
            <div
              className="overflow-hidden rounded-panel border border-border-subtle bg-code/70"
              data-pairing-guide={showBothMethods || undefined}
              data-testid="cloud-bind-agent-code-card"
            >
              <div className="flex items-center justify-between gap-3 border-b border-border-subtle bg-card/50 px-3 py-2">
                <button
                  type="button"
                  className="inline-flex min-w-0 flex-1 items-center gap-2 text-left text-caption text-muted-foreground hover:text-foreground"
                  aria-expanded={promptOpen}
                  onClick={() => setPromptOpen((prev) => !prev)}
                >
                  <ChevronDown
                    size={13}
                    className={`shrink-0 transition-transform ${promptOpen ? 'rotate-180' : ''}`}
                    aria-hidden="true"
                  />
                  <span className={inline ? "break-words" : "truncate"}>{t(inline ? 'settings.gatewayMobileAgentCardTitle' : 'settings.cloudBindAgentDesc')}</span>
                </button>
                <Button density={density}
                  type="button"
                  variant={showBothMethods || inline ? "default" : "outline"}
                  size={buttonSize}
                  className="hf-press shrink-0 whitespace-nowrap"
                  disabled={codeUnavailable}
                  data-testid="cloud-copy-agent-prompt-btn"
                  onClick={() => void onCopy('agent-prompt', agentPromptText)}
                >
                  <Copy size={12} aria-hidden="true" />
                  {copiedId === 'agent-prompt'
                    ? t('settings.cloudBindingCodeCopied')
                    : t(inline ? 'settings.cloudCopyBtn' : showBothMethods ? 'settings.gatewayMobileCopy' : 'settings.cloudBindAgentCopyBtn')}
                </Button>
              </div>
              <div className="hf-collapse-grid" data-open={promptOpen ? 'true' : 'false'}>
                <div className="hf-collapse-grid__inner">
                  <pre className={`m-0 ${inline ? 'max-h-40' : 'max-h-56'} overflow-y-auto whitespace-pre-wrap break-words p-3 font-code text-caption leading-relaxed text-foreground`}>
                    {agentPromptDisplayText}
                  </pre>
                </div>
              </div>
            </div>
          </div>
        ) : null}
        {showBothMethods || bindTab === 'manual' ? (
          <div className="flex flex-col gap-3" data-testid="cloud-bind-tab-manual">
            {showBothMethods && <h3 className="text-section font-semibold">{t('settings.gatewayMobileManual')}</h3>}
            <div className={showBothMethods ? "min-w-0" : "self-start"}>
              <SegmentedControl density={density} fullWidth={showBothMethods}
                variant="compact"
                ariaLabel={t('settings.cloudBindTabManual')}
                value={manualOs}
                onChange={(val) => setManualOs(val as 'unix' | 'win')}
                options={[
                  { value: 'unix', label: showBothMethods || inlineMobile ? 'macOS/Linux' : t('settings.cloudBindOsMacLinux') },
                  { value: 'win', label: showBothMethods || inlineMobile ? 'Windows' : t('settings.cloudBindOsWindows') },
                ]}
              />
            </div>
            {manualCommandRows.map((row, idx) => (
              <div
                key={row.id}
                data-pair-command={showBothMethods || undefined}
                className={`${showBothMethods ? "grid" : "flex justify-between"} items-center gap-2 py-2${idx < manualCommandRows.length - 1 ? ' border-b border-border-subtle' : ''}`}
              >
                <div className={showBothMethods ? "contents" : "flex min-w-0 flex-1 flex-col gap-1"}>
                  <span className="text-caption text-muted-foreground">{row.label}</span>
                  <code
                    className={`${inline || showBothMethods || row.wrap ? 'break-all' : 'truncate'} font-code text-caption text-foreground`}
                  >
                    {(inline || showBothMethods) && activeBindingCode ? row.command.replace(activeBindingCode.preAuthKey, maskPreAuthKey(activeBindingCode.preAuthKey)) : row.command}
                  </code>
                </div>
                <Button density={density}
                  type="button"
                  variant="ghost"
                  size={buttonSize}
                  className="shrink-0 whitespace-nowrap"
                  disabled={codeUnavailable && (row.command === manualUpCommand || row.command === manualWinUpCommand)}
                  data-testid={row.testId}
                  onClick={() => void onCopy(row.id, row.command)}
                >
                  <Copy size={12} aria-hidden="true" />
                  {copiedId === row.id ? t('settings.cloudBindingCodeCopied') : t('settings.cloudCopyBtn')}
                </Button>
              </div>
            ))}
          </div>
        ) : null}

        {hideGuidance ? null : (
          <p className="text-caption text-muted-foreground" data-testid="cloud-bind-guidance">
            {showOnlineHint
              ? (onlineHint ?? t('settings.cloudBindOnlineHint'))
              : (pollingHint ?? t('settings.cloudBindPollingHint'))}
          </p>
        )}
      </div>
    </SettingSection>
  );
}
