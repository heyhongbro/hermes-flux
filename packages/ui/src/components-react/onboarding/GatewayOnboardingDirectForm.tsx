import * as React from 'react';
import { Check, Info } from 'lucide-react';
import { convertWsToHttpUrl, detectWebsocketScheme } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import type { SettingsActions, SettingsSnapshot } from '../settings/settingsModel.js';

type GatewayProtocol = 'http://' | 'https://';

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
  const [testing, setTesting] = React.useState(false);
  const [connecting, setConnecting] = React.useState(false);
  const [testFeedback, setTestFeedback] = React.useState<{ ok: boolean; message: string } | null>(
    snapshot.gateway.test?.message
      ? { ok: Boolean(snapshot.gateway.test.ok), message: snapshot.gateway.test.message }
      : null,
  );

  const wsScheme = detectWebsocketScheme(host);
  const targetScheme: GatewayProtocol = wsScheme === 'wss' ? 'https://' : 'http://';
  const profileName = snapshot.gateway.profileName || 'default';
  const isBusy = testing || connecting || snapshot.gateway.status === 'connecting';

  const handleConvertWs = (): void => {
    const converted = convertWsToHttpUrl(host.trim());
    const parsed = splitGatewayUrl(converted);
    setProtocol(parsed.protocol);
    setHost(parsed.host);
  };

  const handleTest = async (): Promise<void> => {
    const fullUrl = buildCombinedGatewayUrl(protocol, host);
    if (!fullUrl) {
      setTestFeedback({ ok: false, message: t('gateway.urlRequired') });
      return;
    }
    if (wsScheme) {
      handleConvertWs();
    }
    setTesting(true);
    setTestFeedback(null);
    try {
      if (actions.onTestGatewayInstance) {
        const res = await actions.onTestGatewayInstance({
          name: customName.trim(),
          url: fullUrl,
          username: username.trim(),
          password,
          profileName,
          enabled: true,
        });
        setTestFeedback({
          ok: Boolean(res.ok),
          message:
            res.message ||
            (res.ok
              ? `${t('settings.testOk')} (${res.latency ?? 0}ms)`
              : t('settings.testFailed')),
        });
      } else {
        actions.onTestGateway({ url: fullUrl, username: username.trim(), password, profileName });
      }
    } finally {
      setTesting(false);
    }
  };

  const handleConnect = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    const fullUrl = buildCombinedGatewayUrl(protocol, host);
    if (!fullUrl) {
      setTestFeedback({ ok: false, message: t('gateway.urlRequired') });
      return;
    }
    if (wsScheme) {
      handleConvertWs();
    }
    setConnecting(true);
    setTestFeedback(null);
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
          setTestFeedback({ ok: false, message: added.message || t('settings.cloudActionFailed') });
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
    <form className={compact ? 'flex flex-col gap-3' : 'flex flex-1 flex-col gap-4'} onSubmit={(e) => void handleConnect(e)}>
      <div className={compact ? 'flex flex-col gap-3' : 'flex flex-col gap-4'}>
        <div className="flex flex-col gap-1">
          <label className="text-aux font-medium text-secondary-foreground" htmlFor="hf-onboard-direct-host">
            {t('settings.onboardDirectUrlLabel')}
          </label>
          <div className="hf-onboard-url-combo">
            <select
              className="hf-onboard-url-proto"
              aria-label={t('settings.onboardDirectUrlLabel')}
              data-testid="onboard-direct-proto"
              value={protocol}
              onChange={(e) => setProtocol(e.target.value === 'https://' ? 'https://' : 'http://')}
            >
              <option value="http://">http://</option>
              <option value="https://">https://</option>
            </select>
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

        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1">
            <label className="text-aux font-medium text-secondary-foreground" htmlFor="hf-onboard-direct-user">
              {t('settings.onboardDirectUserLabel')}
            </label>
            <Input
              id="hf-onboard-direct-user"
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
            value={customName}
            placeholder={t('settings.onboardDirectCustomNamePlaceholder')}
            data-testid="onboard-direct-name"
            onChange={(e) => setCustomName(e.target.value)}
          />
        </div>

        {testFeedback ? (
          <div
            className={`flex items-center gap-2 rounded-card border border-border-subtle bg-card px-3 py-2 text-aux ${
              testFeedback.ok ? 'text-success' : 'text-warning'
            }`}
            data-testid="onboard-direct-feedback"
          >
            {testFeedback.ok ? <Check size={14} aria-hidden="true" /> : <Info size={14} aria-hidden="true" />}
            <span>{testFeedback.message}</span>
          </div>
        ) : null}
      </div>

      <div className={compact ? 'flex items-center gap-3 pt-2' : 'mt-auto flex items-center gap-3 pt-4'}>
        <Button
          type="button"
          variant="outline"
          size={compact ? 'default' : 'lg'}
          disabled={isBusy}
          data-testid="onboard-test-btn"
          onClick={() => void handleTest()}
        >
          {testing ? t('settings.loading') : t('settings.testConnection')}
        </Button>
        <Button
          type="submit"
          variant={submitVariant}
          size={compact ? 'default' : 'lg'}
          className={submitVariant === 'secondary' ? 'flex-1 border-border-strong' : 'flex-1'}
          disabled={isBusy}
          data-testid="onboard-connect-btn"
        >
          {isBusy && connecting ? t('gateway.onboardingConnecting') : t('settings.onboardDirectConnectBtn')}
        </Button>
      </div>
    </form>
  );
}
