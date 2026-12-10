import * as React from 'react';
import { Info } from 'lucide-react';
import { convertWsToHttpUrl, detectWebsocketScheme } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { Select, type SelectGroup } from '../primitives/Select.js';
import type { SettingsActions, SettingsSnapshot } from '../settings/settingsModel.js';

type GatewayProtocol = 'http://' | 'https://';

const PROTOCOL_GROUPS: readonly SelectGroup[] = [
  {
    label: '',
    options: [
      { value: 'http://', label: 'http://' },
      { value: 'https://', label: 'https://' },
    ],
  },
];

function splitGatewayUrl(rawUrl: string): { protocol: GatewayProtocol; host: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { protocol: 'http://', host: '127.0.0.1:9119' };
  }
  if (/^https:\/\//i.test(trimmed)) {
    return { protocol: 'https://', host: trimmed.replace(/^https:\/\//i, '') };
  }
  if (/^http:\/\//i.test(trimmed)) {
    return { protocol: 'http://', host: trimmed.replace(/^http:\/\//i, '') };
  }
  return { protocol: 'http://', host: trimmed };
}

function buildCombinedGatewayUrl(protocol: GatewayProtocol, rawHost: string): string {
  const trimmed = rawHost.trim();
  if (!trimmed) return '';
  if (/^(https?|wss?):\/\//i.test(trimmed)) {
    const ws = detectWebsocketScheme(trimmed);
    return ws ? convertWsToHttpUrl(trimmed) : trimmed;
  }
  return `${protocol}${trimmed}`;
}

export interface GatewayOnboardingDirectFormProps {
  snapshot: SettingsSnapshot;
  actions: SettingsActions;
  compact?: boolean;
  submitVariant?: 'default' | 'secondary';
}

/**
 * Direct Gateway connection form rendered in onboarding Screen 1 (connect).
 */
export function GatewayOnboardingDirectForm({
  snapshot,
  actions,
  compact = false,
  submitVariant = 'secondary',
}: GatewayOnboardingDirectFormProps): React.ReactElement {
  const initial = splitGatewayUrl(snapshot.gateway.url);
  const [protocol, setProtocol] = React.useState<GatewayProtocol>(initial.protocol);
  const [host, setHost] = React.useState(initial.host);
  const [username, setUsername] = React.useState(snapshot.gateway.username || '');
  const [password, setPassword] = React.useState('');
  const [customName, setCustomName] = React.useState('');
  const [connecting, setConnecting] = React.useState(false);
  const [feedbackMsg, setFeedbackMsg] = React.useState<string | null>(
    snapshot.gateway.test?.ok === false && snapshot.gateway.test?.message
      ? snapshot.gateway.test.message
      : null,
  );

  const wsScheme = detectWebsocketScheme(host);
  const targetScheme: GatewayProtocol = wsScheme === 'wss' ? 'https://' : 'http://';
  const profileName = snapshot.gateway.profileName || 'default';
  const isBusy = connecting || snapshot.gateway.status === 'connecting';

  const handleConvertWs = (): void => {
    const converted = convertWsToHttpUrl(host.trim());
    const parsed = splitGatewayUrl(converted);
    setProtocol(parsed.protocol);
    setHost(parsed.host);
  };

  const handleConnect = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    const fullUrl = buildCombinedGatewayUrl(protocol, host);
    if (!fullUrl) {
      setFeedbackMsg(t('gateway.urlRequired'));
      return;
    }
    if (wsScheme) {
      handleConvertWs();
    }
    setConnecting(true);
    setFeedbackMsg(null);
    try {
      if (actions.onAddGateway) {
        const added = await actions.onAddGateway({
          name: customName.trim(),
          url: fullUrl,
          username: username.trim(),
          password,
          profileName,
          enabled: true,
        });
        if (!added.ok) {
          setFeedbackMsg(added.message || t('settings.cloudActionFailed'));
          return;
        }
        if (added.gatewayId && actions.onConnectGatewayInstance) {
          await actions.onConnectGatewayInstance(added.gatewayId);
        } else {
          actions.onConnectGateway({ url: fullUrl, username: username.trim(), password, profileName });
        }
      } else {
        actions.onConnectGateway({ url: fullUrl, username: username.trim(), password, profileName });
      }
    } finally {
      setConnecting(false);
    }
  };

  return (
    <form
      data-compact={compact ? 'true' : 'false'}
      className={compact ? 'flex flex-col gap-3' : 'flex flex-col gap-4'}
      onSubmit={(e) => void handleConnect(e)}
    >
      <div className={compact ? 'flex flex-col gap-3' : 'flex flex-col gap-4'}>
        <div className="flex flex-col gap-1">
          <label className="text-aux font-medium text-secondary-foreground" htmlFor="hf-onboard-direct-host">
            {t('settings.onboardDirectUrlLabel')}
          </label>
          <div className="hf-onboard-url-combo" data-compact={compact ? 'true' : 'false'}>
            <Select
              size="sm"
              value={protocol}
              groups={PROTOCOL_GROUPS}
              ariaLabel={t('settings.onboardDirectUrlLabel')}
              data-testid="onboard-direct-proto"
              className="hf-onboard-url-proto h-full w-auto shrink-0 rounded-none bg-transparent px-3 font-code text-body focus-visible:ring-0"
              contentClassName="w-32"
              onChange={(next) => setProtocol(next === 'https://' ? 'https://' : 'http://')}
            />
            <input
              id="hf-onboard-direct-host"
              type="text"
              className="hf-onboard-url-host"
              data-testid="onboard-direct-host"
              value={host}
              placeholder={t('settings.onboardDirectHostPlaceholder')}
              onChange={(e) => setHost(e.target.value)}
            />
          </div>
          <p className="text-caption text-muted-foreground">{t('settings.onboardDirectUrlHint')}</p>
          {wsScheme ? (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-border-subtle bg-card px-3 py-2"
              data-testid="onboard-ws-warning"
            >
              <span className="text-caption text-warning">{t('settings.gatewayWsWarning')}</span>
              <Button
                type="button"
                variant="secondary"
                size="xs"
                data-testid="onboard-convert-ws-btn"
                onClick={handleConvertWs}
              >
                {t('settings.gatewayConvertWsBtn', { scheme: targetScheme })}
              </Button>
            </div>
          ) : null}
        </div>

        <div className={compact ? 'grid grid-cols-1 gap-3' : 'grid grid-cols-2 gap-3'}>
          <div className="flex flex-col gap-1">
            <label className="text-aux font-medium text-secondary-foreground" htmlFor="hf-onboard-direct-user">
              {t('settings.onboardDirectUserLabel')}
            </label>
            <Input
              id="hf-onboard-direct-user"
              className={compact ? 'h-11' : undefined}
              value={username}
              placeholder={t('settings.onboardDirectUserPlaceholder')}
              data-testid="onboard-direct-user"
              onChange={(e) => setUsername(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-aux font-medium text-secondary-foreground" htmlFor="hf-onboard-direct-pass">
              {t('settings.onboardDirectPassLabel')}
            </label>
            <Input
              id="hf-onboard-direct-pass"
              className={compact ? 'h-11' : undefined}
              type="password"
              value={password}
              placeholder={t('settings.onboardDirectPassPlaceholder')}
              data-testid="onboard-direct-pass"
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-aux font-medium text-secondary-foreground" htmlFor="hf-onboard-direct-name">
            {t('settings.onboardDirectCustomNameToggle')}
          </label>
          <Input
            id="hf-onboard-direct-name"
            className={compact ? 'h-11' : undefined}
            value={customName}
            placeholder={t('settings.onboardDirectCustomNamePlaceholder')}
            data-testid="onboard-direct-name"
            onChange={(e) => setCustomName(e.target.value)}
          />
        </div>

        {feedbackMsg ? (
          <div
            className="flex items-center gap-2 rounded-card border border-border-subtle bg-card px-3 py-2 text-aux text-warning"
            data-testid="onboard-direct-feedback"
          >
            <Info size={14} aria-hidden="true" />
            <span>{feedbackMsg}</span>
          </div>
        ) : null}
      </div>

      <div className={compact ? 'flex items-center pt-1' : 'flex items-center pt-2'}>
        <Button
          type="submit"
          variant={submitVariant}
          size="lg"
          className={`w-full${compact ? ' h-11' : ''}${
            submitVariant === 'default' ? ' hf-onboard-direct-submit' : ' hf-onboard-direct-secondary'
          }`}
          disabled={isBusy}
          data-testid="onboard-connect-btn"
        >
          {isBusy && connecting ? t('gateway.onboardingConnecting') : t('settings.onboardDirectConnectBtn')}
        </Button>
      </div>
    </form>
  );
}
