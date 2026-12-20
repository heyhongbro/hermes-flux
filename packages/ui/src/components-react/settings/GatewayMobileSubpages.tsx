import * as React from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Plus,
  RefreshCw,
} from 'lucide-react';
import { cn } from '../../lib/utils.js';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { Switch } from '../primitives/Switch.js';
import { SegmentedControl } from '../patterns/SegmentedControl.js';
import { formatBindCountdownMmSs, maskPreAuthKey } from './CloudBindGatewaySection.js';
import {
  endpointKindLabelKey,
  type RelayAccountInstanceView,
  type RelayBindingCodeView,
  type RelayEndpointView,
  type RelayRoutePolicyView,
} from './settingsModel.js';

export interface MobileCloudBindPageProps {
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
  discovered?: RelayAccountInstanceView | null;
  onSelectGatewayForLogin: (gatewayId: string) => void;
  hasHeaderHost?: boolean;
}

export function MobileCloudBindPage({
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
  discovered = null,
  onSelectGatewayForLogin,
  hasHeaderHost = false,
}: MobileCloudBindPageProps): React.ReactElement {
  const [manualOs, setManualOs] = React.useState<'unix' | 'win'>(() =>
    typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent || '') ? 'win' : 'unix',
  );
  const [promptExpanded, setPromptExpanded] = React.useState(false);
  const [standaloneOpen, setStandaloneOpen] = React.useState(false);

  const codeUnavailable = !activeBindingCode || bindingRemainingSec <= 0 || codeBusy;
  const maskedCode = activeBindingCode ? maskPreAuthKey(activeBindingCode.preAuthKey) : '—';
  const manualUnixInstall = 'curl -fsSL https://www.hermesflux.com/install-relay.sh | sh';
  const manualWinInstall = 'irm https://www.hermesflux.com/install-relay.ps1 | iex';
  const manualUpCommand = activeBindingCode
    ? `printf "%s\\n" "${activeBindingCode.preAuthKey}" | hermes-flux-relay up --auth-key-stdin`
    : 'hermes-flux-relay up --auth-key-stdin';
  const manualUpDisplay = activeBindingCode
    ? `printf "%s\\n" "${maskedCode}" | hermes-flux-relay up --auth-key-stdin`
    : 'hermes-flux-relay up --auth-key-stdin';
  const manualWinUpCommand = activeBindingCode
    ? `'${activeBindingCode.preAuthKey}' | hermes-flux-relay up --auth-key-stdin`
    : "'<BINDING_CODE>' | hermes-flux-relay up --auth-key-stdin";
  const manualWinUpDisplay = activeBindingCode
    ? `'${maskedCode}' | hermes-flux-relay up --auth-key-stdin`
    : "'<BINDING_CODE>' | hermes-flux-relay up --auth-key-stdin";

  const agentPromptText = activeBindingCode
    ? t('settings.cloudBindAgentPrompt', { key: activeBindingCode.preAuthKey })
    : t('settings.cloudBindAgentPromptPlaceholder');
  const agentPromptDisplay = activeBindingCode
    ? t('settings.cloudBindAgentPrompt', { key: maskedCode })
    : t('settings.cloudBindAgentPromptPlaceholder');

  const stepRows =
    manualOs === 'unix'
      ? [
          {
            id: 'manual-unix',
            testId: 'cloud-copy-unix-btn',
            num: '1',
            label: t('settings.gatewayMobileManualStep1'),
            command: manualUnixInstall,
            display: manualUnixInstall,
            disabled: false,
          },
          {
            id: 'manual-up',
            testId: 'cloud-copy-up-btn',
            num: '2',
            label: t('settings.gatewayMobileManualStep2'),
            command: manualUpCommand,
            display: manualUpDisplay,
            disabled: codeUnavailable,
          },
        ]
      : [
          {
            id: 'manual-win',
            testId: 'cloud-copy-win-btn',
            num: '1',
            label: t('settings.gatewayMobileManualStep1'),
            command: manualWinInstall,
            display: manualWinInstall,
            disabled: false,
          },
          {
            id: 'manual-win-up',
            testId: 'cloud-copy-win-up-btn',
            num: '2',
            label: t('settings.gatewayMobileManualStep2'),
            command: manualWinUpCommand,
            display: manualWinUpDisplay,
            disabled: codeUnavailable,
          },
        ];

  const standaloneRows = [
    {
      id: 'manual-serve',
      testId: 'cloud-copy-serve-btn',
      label: t('settings.cloudBindManualServeLabel'),
      command: 'hermes-flux-relay serve',
    },
    {
      id: 'manual-browser',
      testId: 'cloud-copy-browser-btn',
      label: t('settings.cloudBindManualBrowserLabel'),
      command: 'hermes-flux-relay login',
    },
  ];

  return (
    <div className="flex flex-col gap-5 pb-6" data-testid="cloud-bind-section">
      {/* Compact Pairing Status & Code Card */}
      <section className="hf-gw-mobile-hero divide-y divide-border-subtle overflow-hidden rounded-panel border border-border-subtle bg-card">
        {discovered ? (
          <div
            className="flex min-h-14 items-center gap-3 px-4 py-3"
            data-testid="onboard-discovered-banner"
          >
            <span className="size-2 shrink-0 rounded-full bg-success" aria-hidden="true" />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="truncate text-aux font-semibold text-foreground">
                {t('settings.gatewayMobileFoundTitle', {
                  name: discovered.displayName || discovered.hostname,
                })}
              </span>
              <span className="truncate font-code text-caption text-muted-foreground">
                {discovered.activePopRegion || discovered.activePopId || 'Relay'} · E2EE
              </span>
            </div>
            <Button
              density="mobile"
              type="button"
              variant="default"
              size="xs"
              className="hf-press shrink-0"
              data-testid="onboard-discovered-login-btn"
              onClick={() => onSelectGatewayForLogin(`relay_${discovered.instanceId}`)}
            >
              {t('settings.gatewayMobileFoundConnectBtn')}
            </Button>
          </div>
        ) : (
          <div className="flex min-h-14 items-center gap-3 px-4 py-3">
            <span className="size-2 shrink-0 rounded-full bg-info" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-aux font-medium text-foreground">
              {bindingRemainingSec > 0 || !activeBindingCode
                ? t('settings.gatewayMobileBindWaiting')
                : t('settings.cloudBindingCodeExpired')}
            </span>
            {activeBindingCode && bindingRemainingSec > 0 ? (
              <span className="shrink-0 font-code text-aux tabular-nums text-muted-foreground">
                {formatBindCountdownMmSs(bindingRemainingSec)}
              </span>
            ) : !hasHeaderHost || bindingRemainingSec <= 0 ? (
              <Button
                density="mobile"
                type="button"
                variant="link"
                size="xs"
                className="shrink-0"
                disabled={codeBusy || !canGenerateCode}
                data-testid="cloud-generate-code-btn"
                onClick={onGenerateBindingCode}
              >
                {codeBusy ? t('settings.cloudGeneratingCodeBtn') : t('settings.cloudRegenerateCodeBtn')}
              </Button>
            ) : null}
          </div>
        )}

        <div className="flex min-h-12 items-center gap-2 px-4 py-2">
          <span className="shrink-0 text-aux text-muted-foreground">
            {t('settings.cloudBindingCodeLabel')}
          </span>
          <span
            className="min-w-0 flex-1 truncate text-right font-code text-aux font-medium tabular-nums text-foreground"
            data-testid="cloud-binding-code-value"
          >
            {maskedCode}
          </span>
          <Button
            density="mobile"
            type="button"
            variant="ghost"
            size="icon-sm"
            className="hf-press shrink-0"
            disabled={codeUnavailable}
            aria-label={t('settings.cloudCopyBtn')}
            data-testid="cloud-copy-code-btn"
            onClick={() => activeBindingCode && onCopy('binding-code', activeBindingCode.preAuthKey)}
          >
            {copiedId === 'binding-code' ? (
              <Check size={15} className="text-success" aria-hidden="true" />
            ) : (
              <Copy size={15} aria-hidden="true" />
            )}
          </Button>
        </div>
      </section>

      {codeError ? <p className="px-1 text-caption text-destructive">{codeError}</p> : null}

      {/* Single-Method Switcher */}
      <SegmentedControl
        density="mobile"
        fullWidth
        variant="compact"
        ariaLabel={t('settings.cloudBindHeading')}
        value={bindTab}
        onChange={onBindTabChange}
        options={[
          { value: 'agent', label: t('settings.gatewayMobileBindTabAgent') },
          { value: 'manual', label: t('settings.gatewayMobileBindTabManual') },
        ]}
      />

      {bindTab === 'agent' ? (
        <div
          className="flex flex-col gap-4 rounded-panel border border-border-subtle bg-card p-5"
          data-testid="cloud-bind-tab-agent"
        >
          <div className="flex flex-col gap-2">
            <h4 className="text-section font-semibold text-foreground">
              {t('settings.gatewayMobileAgentCardTitle')}
            </h4>
            <p className="text-aux leading-relaxed text-muted-foreground">
              {t('settings.gatewayMobileAgentCardDesc')}
            </p>
          </div>

          <div className="flex flex-col gap-2">
            <div
              className={cn(
                'overflow-hidden rounded-card border border-border-subtle bg-code p-3 font-code text-caption leading-relaxed text-foreground break-words whitespace-pre-wrap',
                promptExpanded ? 'max-h-56 overflow-y-auto' : 'line-clamp-3',
              )}
            >
              {agentPromptDisplay}
            </div>
            <div className="flex items-center">
              <Button
                density="mobile"
                type="button"
                variant="link"
                size="xs"
                data-testid="cloud-toggle-prompt-preview-btn"
                aria-expanded={promptExpanded}
                onClick={() => setPromptExpanded((prev) => !prev)}
              >
                <span>
                  {promptExpanded
                    ? t('settings.gatewayMobilePromptCollapse')
                    : t('settings.gatewayMobilePromptExpand')}
                </span>
                <ChevronDown
                  size={14}
                  className={cn('transition-transform', promptExpanded && 'rotate-180')}
                  aria-hidden="true"
                />
              </Button>
            </div>
          </div>

          <Button
            density="mobile"
            type="button"
            variant="default"
            size="lg"
            className="hf-press w-full"
            disabled={codeUnavailable}
            data-testid="cloud-copy-agent-prompt-btn"
            onClick={() => onCopy('agent-prompt', agentPromptText)}
          >
            {copiedId === 'agent-prompt' ? (
              <Check size={16} aria-hidden="true" />
            ) : (
              <Copy size={16} aria-hidden="true" />
            )}
            <span>
              {copiedId === 'agent-prompt'
                ? t('settings.cloudBindingCodeCopied')
                : t('settings.gatewayMobileCopyAgentBtn')}
            </span>
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-3" data-testid="cloud-bind-tab-manual">
          <div className="flex items-center justify-between gap-3 px-1">
            <span className="shrink-0 text-aux font-medium text-muted-foreground">
              {t('settings.gatewayMobileTargetOs')}
            </span>
            <SegmentedControl
              density="mobile"
              variant="compact"
              ariaLabel={t('settings.gatewayMobileTargetOs')}
              value={manualOs}
              onChange={(val) => setManualOs(val as 'unix' | 'win')}
              options={[
                { value: 'unix', label: 'macOS / Linux' },
                { value: 'win', label: 'Windows' },
              ]}
            />
          </div>

          <div className="divide-y divide-border-subtle overflow-hidden rounded-panel border border-border-subtle bg-card">
            {stepRows.map((row) => (
              <div key={row.id} className="flex flex-col gap-3 p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full badge-tint-cloud text-caption font-semibold tabular-nums">
                      {row.num}
                    </span>
                    <span className="truncate text-body font-semibold text-foreground">{row.label}</span>
                  </div>
                  <Button
                    density="mobile"
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="hf-press shrink-0"
                    disabled={row.disabled}
                    data-testid={row.testId}
                    onClick={() => onCopy(row.id, row.command)}
                  >
                    {copiedId === row.id ? (
                      <Check size={14} aria-hidden="true" />
                    ) : (
                      <Copy size={14} aria-hidden="true" />
                    )}
                    <span>
                      {copiedId === row.id ? t('settings.cloudBindingCodeCopied') : t('settings.cloudCopyBtn')}
                    </span>
                  </Button>
                </div>
                <code className="block break-all rounded-card border border-border-subtle bg-code p-3 font-code text-caption leading-relaxed text-foreground">
                  {row.display}
                </code>
              </div>
            ))}
          </div>

          <button
            type="button"
            data-card-option="true"
            data-testid="cloud-toggle-standalone-btn"
            aria-expanded={standaloneOpen}
            onClick={() => setStandaloneOpen((prev) => !prev)}
            className="flex min-h-11 w-full items-center justify-between gap-2 rounded-card px-2 text-left text-aux text-muted-foreground transition-colors hover:text-foreground"
          >
            <span>{t('settings.gatewayMobileStandaloneToggle')}</span>
            <ChevronDown
              size={16}
              className={cn('shrink-0 transition-transform', standaloneOpen && 'rotate-180')}
              aria-hidden="true"
            />
          </button>

          {standaloneOpen ? (
            <div className="divide-y divide-border-subtle overflow-hidden rounded-panel border border-border-subtle bg-card">
              {standaloneRows.map((row) => (
                <div key={row.id} className="flex flex-col gap-2 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-caption text-muted-foreground">{row.label}</span>
                    <Button
                      density="mobile"
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="hf-press shrink-0"
                      data-testid={row.testId}
                      onClick={() => onCopy(row.id, row.command)}
                    >
                      {copiedId === row.id ? (
                        <Check size={14} aria-hidden="true" />
                      ) : (
                        <Copy size={14} aria-hidden="true" />
                      )}
                      <span>
                        {copiedId === row.id ? t('settings.cloudBindingCodeCopied') : t('settings.cloudCopyBtn')}
                      </span>
                    </Button>
                  </div>
                  <code className="block break-all rounded-card border border-border-subtle bg-code p-3 font-code text-caption text-foreground">
                    {row.command}
                  </code>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      )}

      <p className="px-1 text-caption text-muted-foreground">
        {t('settings.gatewayMobileBindFooter')}
      </p>
    </div>
  );
}

export interface MobileDirectAddressesPageProps {
  hasRelay: boolean;
  isConnected: boolean;
  isEnabled: boolean;
  activeEndpointUrl?: string;
  activeRouteKind?: string;
  directEndpoints: readonly RelayEndpointView[];
  routePolicy: RelayRoutePolicyView;
  normalizedPolicy: 'auto' | 'direct-only' | 'relay-only';
  policyDescKey: Parameters<typeof t>[0];
  busy: boolean;
  hasHeaderHost: boolean;
  undoDelete: { endpoint: RelayEndpointView } | null;
  normalizeUrl: (u?: string) => string;
  onChangePolicy: (policy: RelayRoutePolicyView) => void;
  onUndoDelete: () => void;
  onAddAddress: () => void;
  onEditAddress: (ep: RelayEndpointView) => void;
}

export function MobileDirectAddressesPage({
  hasRelay,
  isConnected,
  isEnabled,
  activeEndpointUrl,
  activeRouteKind,
  directEndpoints,
  routePolicy,
  normalizedPolicy,
  policyDescKey,
  busy,
  hasHeaderHost,
  undoDelete,
  normalizeUrl,
  onChangePolicy,
  onUndoDelete,
  onAddAddress,
  onEditAddress,
}: MobileDirectAddressesPageProps): React.ReactElement {
  return (
    <div className="flex flex-col gap-5 pb-6">
      {hasRelay && directEndpoints.length > 0 ? (
        <section className="flex flex-col gap-2">
          <span className="px-1 text-aux font-medium text-muted-foreground">
            {t('settings.gatewayMobilePolicyLabel')}
          </span>
          <SegmentedControl
            density="mobile"
            fullWidth
            variant="compact"
            ariaLabel={t('settings.gatewayMobilePolicyLabel')}
            value={normalizedPolicy}
            onChange={(policy) => onChangePolicy(policy as RelayRoutePolicyView)}
            options={[
              { value: 'auto', label: t('settings.cloudRoutePolicyAuto') },
              { value: 'direct-only', label: t('settings.cloudRoutePolicyDirectOnly') },
              { value: 'relay-only', label: t('settings.cloudRoutePolicyRelayOnly') },
            ]}
          />
          <p className="px-1 text-caption text-muted-foreground">{t(policyDescKey)}</p>
        </section>
      ) : null}

      {undoDelete ? (
        <div
          data-testid="gateway-manage-undo-banner"
          className="flex items-center justify-between gap-3 rounded-panel border border-border bg-secondary px-4 py-3 text-caption"
        >
          <span className="min-w-0 truncate text-foreground">
            {t('settings.gatewayAddressDeletedUndo', { addr: undoDelete.endpoint.url })}
          </span>
          <Button
            density="mobile"
            type="button"
            variant="outline"
            size="xs"
            className="hf-press shrink-0"
            disabled={busy}
            data-testid="gateway-manage-undo-btn"
            onClick={onUndoDelete}
          >
            {t('settings.gatewayUndoBtn')}
          </Button>
        </div>
      ) : null}

      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2 px-1">
          <span className="flex items-center gap-2 text-aux font-medium text-muted-foreground">
            <span>{t('settings.gatewayMobileConfiguredAddrLabel')}</span>
            <span className="text-caption tabular-nums">{directEndpoints.length}</span>
          </span>
          {!hasHeaderHost ? (
            <Button
              density="mobile"
              type="button"
              variant="link"
              size="xs"
              disabled={busy}
              data-testid="gateway-manage-add-address-btn"
              onClick={onAddAddress}
            >
              <Plus size={14} aria-hidden="true" />
              <span>{t('settings.gatewayAddressAddBtn')}</span>
            </Button>
          ) : null}
        </div>

        {directEndpoints.length > 0 ? (
          <div className="divide-y divide-border-subtle overflow-hidden rounded-panel border border-border-subtle bg-card">
            {directEndpoints.map((ep) => {
              const isEndpointActive =
                isConnected &&
                isEnabled &&
                activeRouteKind !== 'relay' &&
                normalizeUrl(activeEndpointUrl) === normalizeUrl(ep.url);
              const isPinned = routePolicy === `pinned:${ep.id}`;
              return (
                <button
                  key={ep.id}
                  type="button"
                  data-card-option="true"
                  data-testid={`gateway-manage-edit-addr-${ep.id}`}
                  onClick={() => onEditAddress(ep)}
                  className="hf-press flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-card-hover active:bg-card-active"
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      {isEndpointActive ? (
                        <span
                          className="size-2 shrink-0 rounded-full bg-success"
                          data-testid={`gateway-manage-active-addr-${ep.id}`}
                          aria-label={t('settings.gatewayConnected')}
                        />
                      ) : null}
                      <span className="text-body font-semibold text-foreground">
                        {t(endpointKindLabelKey(ep.kind))}
                      </span>
                      {ep.label ? (
                        <span className="truncate text-aux text-muted-foreground">{ep.label}</span>
                      ) : null}
                      {isPinned ? (
                        <span className="shrink-0 rounded-full badge-tint-cloud px-2 text-caption font-medium">
                          {t('settings.gatewayRoutePinnedBadge')}
                        </span>
                      ) : null}
                    </div>
                    <span className="min-w-0 break-all font-code text-aux text-muted-foreground">
                      {ep.url}
                    </span>
                  </div>
                  <ChevronRight size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                </button>
              );
            })}
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3 rounded-panel border border-border-subtle bg-card p-6 text-center">
            <p className="text-aux text-muted-foreground">{t('settings.gatewayAddressesHint')}</p>
            <Button
              density="mobile"
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              data-testid={hasHeaderHost ? undefined : 'gateway-manage-add-address-btn'}
              onClick={onAddAddress}
            >
              <Plus size={14} aria-hidden="true" />
              <span>{t('settings.gatewayAddressAddBtn')}</span>
            </Button>
          </div>
        )}

        <p className="px-1 text-caption text-muted-foreground">
          {t('settings.gatewayMobileAddrListFooter')}
        </p>
      </section>
    </div>
  );
}

export interface MobileDirectAddressFormPageProps {
  editingEp: RelayEndpointView | null;
  addrKind: RelayEndpointView['kind'];
  addrUrl: string;
  addrLabel: string;
  addrUser: string;
  addrPass: string;
  showAddrPass: boolean;
  authNeeded: boolean;
  allowOfflineAddr: boolean;
  isAddrCleartext: boolean;
  dialogError: string | null;
  busy: boolean;
  canPinRoute: boolean;
  addrPinnedDraft: boolean;
  disableDelete: boolean;
  onAddrKindChange: (kind: RelayEndpointView['kind']) => void;
  onAddrUrlChange: (val: string) => void;
  onAddrLabelChange: (val: string) => void;
  onAddrUserChange: (val: string) => void;
  onAddrPassChange: (val: string) => void;
  onToggleShowPass: () => void;
  onPinnedDraftChange: (pinned: boolean) => void;
  onSubmit: (e: React.FormEvent) => void;
  onSaveOffline: () => void;
  onDeleteEditing: () => void;
}

function applySchemePrefix(rawUrl: string, scheme: 'http://' | 'https://'): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return scheme;
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed.replace(/^https?:\/\//i, scheme);
  }
  if (/^wss?:\/\//i.test(trimmed)) {
    return trimmed.replace(/^wss?:\/\//i, scheme);
  }
  return `${scheme}${trimmed}`;
}

export function MobileDirectAddressFormPage({
  editingEp,
  addrKind,
  addrUrl,
  addrLabel,
  addrUser,
  addrPass,
  showAddrPass,
  authNeeded,
  allowOfflineAddr,
  isAddrCleartext,
  dialogError,
  busy,
  canPinRoute,
  addrPinnedDraft,
  disableDelete,
  onAddrKindChange,
  onAddrUrlChange,
  onAddrLabelChange,
  onAddrUserChange,
  onAddrPassChange,
  onToggleShowPass,
  onPinnedDraftChange,
  onSubmit,
  onSaveOffline,
  onDeleteEditing,
}: MobileDirectAddressFormPageProps): React.ReactElement {
  return (
    <form
      className="flex flex-col gap-5 pb-6"
      data-testid="gateway-address-subpage"
      onSubmit={onSubmit}
    >
      <section className="flex flex-col gap-2">
        <span className="px-1 text-aux font-medium text-muted-foreground">
          {t('settings.gatewayMobileRouteKindLabel')}
        </span>
        <SegmentedControl
          density="mobile"
          fullWidth
          variant="compact"
          ariaLabel={t('settings.gatewayMobileRouteKindLabel')}
          value={addrKind}
          onChange={(val) => onAddrKindChange(val as RelayEndpointView['kind'])}
          options={[
            { value: 'lan', label: t('settings.gatewayAddressKindLan') },
            { value: 'tailscale', label: t('settings.gatewayAddressKindTailscale') },
            { value: 'public', label: t('settings.gatewayAddressKindPublic') },
            { value: 'custom-direct', label: t('settings.gatewayAddressKindCustom') },
          ]}
        />
      </section>

      <section className="flex flex-col gap-2">
        <span className="px-1 text-aux font-medium text-muted-foreground">
          {t('settings.gatewayMobileConnInfoLabel')}
        </span>
        <div className="divide-y divide-border-subtle overflow-hidden rounded-panel border border-border-subtle bg-card">
          <div className="flex flex-col gap-2 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="gateway-mobile-addr-url" className="text-aux font-medium text-secondary-foreground">
                {t('settings.gatewayUrl')}
              </label>
              <div className="flex items-center gap-2">
                <Button
                  density="mobile"
                  type="button"
                  variant="secondary"
                  size="xs"
                  disabled={busy}
                  data-testid="gateway-addr-scheme-http"
                  onClick={() => onAddrUrlChange(applySchemePrefix(addrUrl, 'http://'))}
                >
                  http://
                </Button>
                <Button
                  density="mobile"
                  type="button"
                  variant="secondary"
                  size="xs"
                  disabled={busy}
                  data-testid="gateway-addr-scheme-https"
                  onClick={() => onAddrUrlChange(applySchemePrefix(addrUrl, 'https://'))}
                >
                  https://
                </Button>
              </div>
            </div>
            <Input
              density="mobile"
              id="gateway-mobile-addr-url"
              value={addrUrl}
              disabled={busy}
              placeholder={t('settings.cloudRouteAddPlaceholder')}
              data-testid="gateway-add-addr-url-input"
              onChange={(e) => onAddrUrlChange(e.target.value)}
              className="font-code"
            />
            {isAddrCleartext ? (
              <p className="text-caption text-warning">{t('settings.gatewayCleartextWarning')}</p>
            ) : null}
          </div>

          <div className="flex flex-col gap-2 p-4">
            <label htmlFor="gateway-mobile-addr-label" className="text-aux font-medium text-secondary-foreground">
              {t('settings.gatewayMobileAddrLabelField')}
            </label>
            <Input
              density="mobile"
              id="gateway-mobile-addr-label"
              value={addrLabel}
              disabled={busy}
              placeholder={t('settings.gatewayMobileAddrLabelPlaceholder')}
              data-testid="gateway-add-addr-label-input"
              onChange={(e) => onAddrLabelChange(e.target.value)}
            />
          </div>
        </div>
      </section>

      {editingEp && canPinRoute ? (
        <div className="flex min-h-16 items-center justify-between gap-3 rounded-panel border border-border-subtle bg-card px-4 py-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-body font-medium text-foreground">
              {t('settings.gatewayMobilePinPrimary')}
            </span>
            <span className="text-caption text-muted-foreground">
              {t('settings.gatewayMobilePinPrimaryDesc')}
            </span>
          </div>
          <Switch
            density="mobile"
            checked={addrPinnedDraft}
            disabled={busy}
            aria-label={t('settings.gatewayMobilePinPrimary')}
            data-testid={`gateway-manage-pin-addr-${editingEp.id}`}
            onCheckedChange={onPinnedDraftChange}
          />
        </div>
      ) : null}

      {dialogError ? (
        <p
          role="alert"
          data-testid="gateway-add-addr-error"
          className="rounded-panel border badge-tint-destructive px-4 py-3 text-aux"
        >
          {dialogError}
        </p>
      ) : null}

      {authNeeded ? (
        <section className="flex flex-col gap-2">
          <span className="px-1 text-aux font-medium text-muted-foreground">
            {t('settings.gatewayMobileCredentialsRow')}
          </span>
          <div className="divide-y divide-border-subtle overflow-hidden rounded-panel border border-border-subtle bg-card">
            <div className="flex flex-col gap-2 p-4">
              <label htmlFor="gateway-add-addr-username" className="text-aux font-medium text-secondary-foreground">
                {t('settings.gatewayUsername')}
              </label>
              <Input
                density="mobile"
                id="gateway-add-addr-username"
                value={addrUser}
                disabled={busy}
                placeholder={t('gateway.onboardingOptionalPlaceholder')}
                autoComplete="off"
                data-testid="gateway-add-addr-username-input"
                onChange={(e) => onAddrUserChange(e.target.value)}
                className="font-code"
              />
            </div>
            <div className="flex flex-col gap-2 p-4">
              <label htmlFor="gateway-add-addr-password" className="text-aux font-medium text-secondary-foreground">
                {t('settings.gatewayPassword')}
              </label>
              <div className="hf-onboard-pass-wrap">
                <Input
                  density="mobile"
                  id="gateway-add-addr-password"
                  type={showAddrPass ? 'text' : 'password'}
                  value={addrPass}
                  disabled={busy}
                  placeholder={t('gateway.onboardingOptionalPlaceholder')}
                  autoComplete="new-password"
                  data-testid="gateway-add-addr-password-input"
                  onChange={(e) => onAddrPassChange(e.target.value)}
                  className="pr-12 font-code"
                />
                <button
                  type="button"
                  data-density="mobile"
                  className="hf-onboard-pass-eye"
                  aria-label={showAddrPass ? t('settings.gatewayHidePassword') : t('settings.gatewayShowPassword')}
                  onClick={onToggleShowPass}
                >
                  {showAddrPass ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
                </button>
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {editingEp ? (
        <div className="flex justify-center pt-1">
          <Button
            density="mobile"
            type="button"
            variant="ghost-destructive"
            size="sm"
            className="hf-press px-6"
            disabled={disableDelete}
            data-testid={`gateway-manage-del-addr-${editingEp.id}`}
            onClick={onDeleteEditing}
          >
            {t('settings.gatewayMobileRemoveAddrBtn')}
          </Button>
        </div>
      ) : null}

      <div className="flux-gw-submit flex flex-col gap-2">
        {allowOfflineAddr ? (
          <Button
            density="mobile"
            type="button"
            variant="outline"
            size="lg"
            className="hf-press w-full"
            disabled={busy || !addrUrl.trim()}
            data-testid="gateway-add-addr-save-offline-btn"
            onClick={onSaveOffline}
          >
            {t('settings.gatewayMobileSaveOfflineBtn')}
          </Button>
        ) : null}
        <Button
          density="mobile"
          type="submit"
          variant="default"
          size="lg"
          className="hf-press w-full"
          disabled={busy || !addrUrl.trim()}
          data-testid="gateway-add-addr-submit-btn"
        >
          {busy
            ? t('gateway.onboardingConnecting')
            : editingEp
              ? t('settings.gatewayMobileSaveChangesBtn')
              : t('settings.gatewayMobileSaveVerifyAddrBtn')}
        </Button>
      </div>
    </form>
  );
}
