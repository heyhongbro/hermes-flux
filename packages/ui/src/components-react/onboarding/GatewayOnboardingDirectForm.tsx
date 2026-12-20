import { gatewayFeedback } from '../../i18n/gatewayFeedback.js';
import * as React from 'react';
import { Info } from 'lucide-react';
import { convertWsToHttpUrl, detectWebsocketScheme } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import type { SettingsActions, SettingsSnapshot } from '../settings/settingsModel.js';

export type DirectUrlErrorKey = 'gateway.urlRequired' | 'settings.onboardDirectUrlSchemeError';

function isValidHttpUrl(candidate: string): boolean {
  if (!/^https?:\/\/[^/\s?#]/i.test(candidate) || /\s/.test(candidate)) {
    return false;
  }
  try {
    const parsed = new URL(candidate);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
  // gate-degrade: invalid URL syntax falls back to scheme validation error
  } catch {
    return false;
  }
}

export function parseDirectGatewayUrl(rawUrl: string):
  | { ok: true; url: string; convertedFromWs: boolean }
  | { ok: false; errorKey: DirectUrlErrorKey } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, errorKey: 'gateway.urlRequired' };
  }
  if (detectWebsocketScheme(trimmed)) {
    const converted = convertWsToHttpUrl(trimmed);
    if (!isValidHttpUrl(converted)) {
      return { ok: false, errorKey: 'settings.onboardDirectUrlSchemeError' };
    }
    return { ok: true, url: converted, convertedFromWs: true };
  }
  if (!isValidHttpUrl(trimmed)) {
    return { ok: false, errorKey: 'settings.onboardDirectUrlSchemeError' };
  }
  return { ok: true, url: trimmed, convertedFromWs: false };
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
  const [url, setUrl] = React.useState(() => snapshot.gateway.url.trim());
  const [username, setUsername] = React.useState(snapshot.gateway.username || '');
  const [password, setPassword] = React.useState('');
  const [customName, setCustomName] = React.useState('');
  const [connecting, setConnecting] = React.useState(false);
  const [validationErrorKey, setValidationErrorKey] = React.useState<DirectUrlErrorKey | null>(null);
  const [serverError, setServerError] = React.useState<string | null>(
    snapshot.gateway.test?.ok === false && snapshot.gateway.test?.message
      ? snapshot.gateway.test.message
      : null,
  );

  const wsScheme = detectWebsocketScheme(url);
  const targetScheme = wsScheme === 'wss' ? 'https://' : 'http://';
  const profileName = snapshot.gateway.profileName || 'default';
  const isBusy = connecting || snapshot.gateway.status === 'connecting';
  const density = compact ? 'mobile' : 'desktop';
  const feedbackMsg = validationErrorKey ? t(validationErrorKey) : gatewayFeedback(serverError);

  const handleConvertWs = (): void => {
    const converted = convertWsToHttpUrl(url.trim());
    setUrl(converted);
    setValidationErrorKey(null);
    setServerError(null);
  };

  const handleConnect = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (isBusy) return;

    const parsed = parseDirectGatewayUrl(url);
    if (!parsed.ok) {
      setValidationErrorKey(parsed.errorKey);
      setServerError(null);
      return;
    }

    if (parsed.convertedFromWs) {
      setUrl(parsed.url);
    }

    setConnecting(true);
    setValidationErrorKey(null);
    setServerError(null);
    try {
      if (actions.onAddGateway) {
        const added = await actions.onAddGateway({
          name: customName.trim(),
          url: parsed.url,
          username: username.trim(),
          password,
          profileName,
          enabled: true,
        });
        if (!added.ok) {
          setServerError(added.message || t('settings.cloudActionFailed'));
          return;
        }
      } else {
        actions.onConnectGateway({ url: parsed.url, username: username.trim(), password, profileName });
      }
    // gate-degrade: surface rejected connection attempt in inline feedback banner
    } catch (err) {
      const msg = err instanceof Error && err.message.trim() ? err.message : t('settings.cloudActionFailed');
      setServerError(msg);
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
          <Input
            id="hf-onboard-direct-host"
            type="text"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            density={density}
            className="font-code"
            data-testid="onboard-direct-host"
            aria-invalid={validationErrorKey ? 'true' : undefined}
            value={url}
            placeholder={t('settings.onboardDirectHostPlaceholder')}
            onChange={(e) => {
              setUrl(e.target.value);
              if (validationErrorKey) setValidationErrorKey(null);
              if (serverError) setServerError(null);
            }}
          />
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
                density={density}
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
              density={density}
              value={username}
              placeholder={t('settings.onboardDirectUserPlaceholder')}
              data-testid="onboard-direct-user"
              onChange={(e) => {
                setUsername(e.target.value);
                if (serverError) setServerError(null);
              }}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-aux font-medium text-secondary-foreground" htmlFor="hf-onboard-direct-pass">
              {t('settings.onboardDirectPassLabel')}
            </label>
            <Input
              id="hf-onboard-direct-pass"
              density={density}
              type="password"
              value={password}
              placeholder={t('settings.onboardDirectPassPlaceholder')}
              data-testid="onboard-direct-pass"
              onChange={(e) => {
                setPassword(e.target.value);
                if (serverError) setServerError(null);
              }}
            />
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-aux font-medium text-secondary-foreground" htmlFor="hf-onboard-direct-name">
            {t('settings.onboardDirectCustomNameToggle')}
          </label>
          <Input
            id="hf-onboard-direct-name"
            density={density}
            value={customName}
            placeholder={t('settings.onboardDirectCustomNamePlaceholder')}
            data-testid="onboard-direct-name"
            onChange={(e) => {
              setCustomName(e.target.value);
              if (serverError) setServerError(null);
            }}
          />
        </div>

        {feedbackMsg ? (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-card border border-border-subtle bg-card px-3 py-2 text-aux text-warning"
            data-testid="onboard-direct-feedback"
          >
            <Info size={14} className="shrink-0" aria-hidden="true" />
            <span>{feedbackMsg}</span>
          </div>
        ) : null}
      </div>

      <div className={compact ? 'flex items-center pt-1' : 'flex items-center pt-2'}>
        <Button
          type="submit"
          variant={submitVariant}
          size="lg"
          density={density}
          className={`w-full${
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
