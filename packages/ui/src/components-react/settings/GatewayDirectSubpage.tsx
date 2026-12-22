import * as React from 'react';
import { ChevronLeft, Eye, EyeOff, Plus, Trash2, Wifi } from 'lucide-react';
import { convertWsToHttpUrl, detectWebsocketScheme } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { SegmentedControl } from '../patterns/SegmentedControl.js';
import { settingsStack, SettingField, SettingTwoColumn } from './SettingRow.js';
import type { GatewayInstanceDraft, RelayEndpointView } from './settingsModel.js';

interface DraftEndpointRow {
  localKey: string;
  kind: RelayEndpointView['kind'];
  label: string;
  url: string;
}

export interface GatewayDirectSubpageProps {
  hideBackHeader?: boolean;
  onBack: () => void;
  onTestConnection?: (
    draft: GatewayInstanceDraft,
  ) => Promise<{ ok: boolean; authError?: boolean; message?: string; latency?: number }>;
  onSubmit: (draft: GatewayInstanceDraft) => Promise<{ ok: boolean; message?: string }>;
}

const HAS_SCHEME_REGEX = /^[a-z][a-z0-9+.-]*:\/\//i;
const VALID_GATEWAY_SCHEME_REGEX = /^(https?|wss?):\/\//i;
const LOOPBACK_HOST_REGEX = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(\/|$)/i;

/**
 * Level-2 Subpage: Add a Local / Direct Gateway with support for multiple custom addresses.
 */
export function GatewayDirectSubpage({
  hideBackHeader = false,
  onBack,
  onTestConnection,
  onSubmit,
}: GatewayDirectSubpageProps): React.ReactElement {
  const density = hideBackHeader ? 'mobile' : 'desktop';
  const [name, setName] = React.useState('');
  const [rows, setRows] = React.useState<DraftEndpointRow[]>([
    { localKey: 'ep-1', kind: 'lan', label: '', url: '' },
  ]);
  const [username, setUsername] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [showPassword, setShowPassword] = React.useState(false);
  const [testing, setTesting] = React.useState(false);
  const [testFeedback, setTestFeedback] = React.useState<{
    ok: boolean;
    authError?: boolean;
    message: string;
  } | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [allowOfflineReady, setAllowOfflineReady] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const nextIdxRef = React.useRef(2);

  const updateRow = (key: string, patch: Partial<DraftEndpointRow>): void => {
    setErrorMsg(null);
    setTestFeedback(null);
    setAllowOfflineReady(false);
    setRows((prev) => prev.map((r) => (r.localKey === key ? { ...r, ...patch } : r)));
  };

  const addRow = (): void => {
    const idx = nextIdxRef.current;
    nextIdxRef.current += 1;
    setRows((prev) => [...prev, { localKey: `ep-${idx}`, kind: 'public', label: '', url: '' }]);
  };

  const removeRow = (key: string): void => {
    setRows((prev) => (prev.length > 1 ? prev.filter((r) => r.localKey !== key) : prev));
  };

  const buildDraftPayload = (allowOffline = false): { draft?: GatewayInstanceDraft; error?: string } => {
    const validRows = rows.filter((r) => r.url.trim());
    if (validRows.length === 0) {
      return { error: t('settings.gatewayValidationUrlRequired') };
    }
    for (const r of validRows) {
      const trimmed = r.url.trim();
      if (!VALID_GATEWAY_SCHEME_REGEX.test(trimmed)) {
        return { error: t('settings.gatewayValidationUrlScheme') };
      }
    }
    const endpoints = validRows.map((r, i) => {
      const cleanUrl = detectWebsocketScheme(r.url.trim()) ? convertWsToHttpUrl(r.url.trim()) : r.url.trim();
      return {
        id: `ep_${i + 1}`,
        kind: r.kind,
        url: cleanUrl,
        ...(r.label.trim() ? { label: r.label.trim() } : {}),
        priority: i,
        enabled: true,
      };
    });
    return {
      draft: {
        name: name.trim(),
        url: endpoints[0].url,
        username: username.trim(),
        password,
        profileName: 'default',
        enabled: true,
        endpoints,
        routePolicy: 'auto',
        ...(allowOffline ? { allowOffline: true } : {}),
      },
    };
  };

  const handleTest = async (): Promise<void> => {
    if (!onTestConnection || testing || saving) return;
    const built = buildDraftPayload(false);
    if (built.error || !built.draft) {
      setErrorMsg(built.error ?? t('gateway.urlRequired'));
      return;
    }
    setTesting(true);
    setErrorMsg(null);
    setTestFeedback(null);
    try {
      const res = await onTestConnection(built.draft);
      if (res.ok) {
        setAllowOfflineReady(false);
        setTestFeedback({
          ok: true,
          message:
            typeof res.latency === 'number'
              ? t('settings.gatewayTestPassed', { ms: String(res.latency) })
              : res.message || t('settings.testOk'),
        });
      } else {
        if (!res.authError) {
          setAllowOfflineReady(true);
        }
        setTestFeedback({
          ok: false,
          authError: res.authError,
          message: res.authError
            ? t('settings.gatewayTestAuthError')
            : res.message || t('settings.testFailed'),
        });
      }
    } catch (err) {
      setAllowOfflineReady(true);
      setTestFeedback({
        ok: false,
        message: err instanceof Error ? err.message : t('settings.testFailed'),
      });
    } finally {
      setTesting(false);
    }
  };

  const submitDraft = async (allowOffline = false): Promise<void> => {
    if (saving || testing) return;
    const built = buildDraftPayload(allowOffline);
    if (built.error || !built.draft) {
      setErrorMsg(built.error ?? t('gateway.urlRequired'));
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      const res = await onSubmit(built.draft);
      if (res.ok) {
        onBack();
      } else {
        setAllowOfflineReady(true);
        setErrorMsg(res.message || t('settings.testFailed'));
      }
    } catch (err) {
      setAllowOfflineReady(true);
      setErrorMsg(err instanceof Error ? err.message : t('settings.testFailed'));
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    await submitDraft(false);
  };

  return (
    <form
      className={settingsStack(density) + ' pb-6'}
      data-testid="gateway-direct-subpage"
      onSubmit={(event) => void handleSave(event)}
    >
      {hideBackHeader ? (
        <p className="text-aux text-muted-foreground">{t('settings.gatewayAddressesHint')}</p>
      ) : (
        <>
          <div className="flex items-center justify-between gap-2">
            <Button
              density={density}
              type="button"
              variant="ghost"
              size="sm"
              className="hf-press sm:-ml-2"
              data-testid="gateway-subpage-back-btn"
              onClick={onBack}
            >
              <ChevronLeft size={14} aria-hidden="true" />
              <span>{t('settings.gatewayBackToList')}</span>
            </Button>
          </div>

          <div className="flex flex-col gap-1">
            <h3 className="text-title font-semibold text-foreground">{t('settings.gatewaySubpageAddDirect')}</h3>
            <p className="text-caption text-muted-foreground">{t('settings.gatewayAddressesHint')}</p>
          </div>
        </>
      )}

      <div className={density === 'mobile' ? 'rounded-panel border border-border-subtle bg-card p-4' : undefined}>
        <SettingField label={hideBackHeader ? t('settings.onboardDirectCustomNameToggle') : t('settings.gatewayNameLabel')} htmlFor="gateway-direct-subpage-name">
          <Input
            density={density}
            id="gateway-direct-subpage-name"
            value={name}
            disabled={saving}
            placeholder={t('settings.gatewayNamePlaceholder')}
            data-testid="gateway-form-name"
            onChange={(e) => setName(e.target.value)}
          />
        </SettingField>
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-aux font-medium text-secondary-foreground">
            {t('settings.gatewayAddressesHeading')}
          </span>
          <Button
            density={density}
            type="button"
            variant="outline"
            size="xs"
            className="hf-press"
            disabled={saving}
            data-testid="gateway-direct-add-endpoint-btn"
            onClick={addRow}
          >
            <Plus size={12} aria-hidden="true" />
            <span>{t('settings.gatewayAddressAddMore')}</span>
          </Button>
        </div>

        <div className="flex flex-col gap-3">
          {rows.map((row, idx) => {
            const trimmedUrl = row.url.trim();
            const wsScheme = detectWebsocketScheme(trimmedUrl);
            const missingScheme = Boolean(trimmedUrl && !HAS_SCHEME_REGEX.test(trimmedUrl));
            const isCleartextHttp =
              /^http:\/\//i.test(trimmedUrl) &&
              row.kind === 'public' &&
              !LOOPBACK_HOST_REGEX.test(trimmedUrl);
            const urlInputId = `gateway-direct-url-${idx}`;
            const labelInputId = `gateway-direct-label-${idx}`;
            return (
              <div
                key={row.localKey}
                className="flex flex-col gap-3"
                data-testid={`gateway-direct-endpoint-row-${idx}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 max-w-full overflow-x-auto">
                    <SegmentedControl
                      density={density}
                      variant="compact"
                      ariaLabel={t('settings.gatewayAddressesHeading')}
                      value={row.kind}
                      options={[
                        { value: 'lan', label: t('settings.gatewayAddressKindLan') },
                        { value: 'tailscale', label: t('settings.gatewayAddressKindTailscale') },
                        { value: 'public', label: t('settings.gatewayAddressKindPublic') },
                        { value: 'custom-direct', label: t('settings.gatewayAddressKindCustom') },
                      ]}
                      onChange={(kind) => updateRow(row.localKey, { kind: kind as RelayEndpointView['kind'] })}
                    />
                  </div>
                  {rows.length > 1 ? (
                    <Button
                      density={density}
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={saving}
                      aria-label={t('settings.gatewayRemoveBtn')}
                      onClick={() => removeRow(row.localKey)}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </Button>
                  ) : null}
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="flex flex-col gap-1">
                    <label htmlFor={urlInputId} className="sr-only">
                      {t('settings.gatewayUrl')}
                    </label>
                    <Input
                      density={density}
                      id={urlInputId}
                      value={row.url}
                      disabled={saving}
                      placeholder={t('settings.gatewayUrlPlaceholder')}
                      data-testid={idx === 0 ? 'gateway-form-url' : `gateway-form-url-${idx}`}
                      onChange={(e) => updateRow(row.localKey, { url: e.target.value })}
                      className="w-full font-code"
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label htmlFor={labelInputId} className="sr-only">
                      {t('settings.cloudRouteAddLabelPlaceholder')}
                    </label>
                    <Input
                      density={density}
                      id={labelInputId}
                      value={row.label}
                      disabled={saving}
                      placeholder={t('settings.cloudRouteAddLabelPlaceholder')}
                      onChange={(e) => updateRow(row.localKey, { label: e.target.value })}
                      className="w-full"
                    />
                  </div>
                </div>
                {missingScheme ? (
                  <div className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
                    <span>{t('settings.gatewayQuickSchemeHint')}</span>
                    <Button
                      density={density}
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => updateRow(row.localKey, { url: `http://${trimmedUrl}` })}
                    >
                      http://
                    </Button>
                    <Button
                      density={density}
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => updateRow(row.localKey, { url: `https://${trimmedUrl}` })}
                    >
                      https://
                    </Button>
                  </div>
                ) : null}
                {wsScheme ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <span className="text-caption text-warning">{t('settings.gatewayWsWarning')}</span>
                    <Button
                      density={density}
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => updateRow(row.localKey, { url: convertWsToHttpUrl(row.url) })}
                    >
                      {t('settings.gatewayConvertWsBtn', {
                        scheme: wsScheme === 'wss' ? 'https://' : 'http://',
                      })}
                    </Button>
                  </div>
                ) : null}
                {isCleartextHttp ? (
                  <p className="text-micro text-warning">{t('settings.gatewayCleartextWarning')}</p>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>

      <div className={density === 'mobile' ? 'rounded-panel border border-border-subtle bg-card p-4' : undefined}>
        <SettingTwoColumn>
          <SettingField label={t('settings.gatewayUsername')} htmlFor="gateway-direct-subpage-user">
            <Input
              density={density}
              id="gateway-direct-subpage-user"
              value={username}
              disabled={saving}
              placeholder={t('gateway.onboardingOptionalPlaceholder')}
              autoComplete="off"
              data-testid="gateway-form-username"
              onChange={(e) => {
                setUsername(e.target.value);
                setTestFeedback(null);
              }}
              className="font-code"
            />
          </SettingField>
          <SettingField label={t('settings.gatewayPassword')} htmlFor="gateway-direct-subpage-pass">
            <div className="hf-onboard-pass-wrap">
              <Input
                density={density}
                id="gateway-direct-subpage-pass"
                type={showPassword ? 'text' : 'password'}
                value={password}
                disabled={saving}
                placeholder={t('gateway.onboardingOptionalPlaceholder')}
                autoComplete="new-password"
                data-testid="gateway-form-password"
                onChange={(e) => {
                  setPassword(e.target.value);
                  setTestFeedback(null);
                }}
                className={density === 'mobile' ? 'pr-12 font-code' : 'pr-9 font-code'}
              />
              <button
                type="button"
                data-density={density}
                className="hf-onboard-pass-eye"
                aria-label={showPassword ? t('settings.gatewayHidePassword') : t('settings.gatewayShowPassword')}
                onClick={() => setShowPassword((prev) => !prev)}
              >
                {showPassword ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
              </button>
            </div>
          </SettingField>
        </SettingTwoColumn>
      </div>

      <p className="text-aux text-muted-foreground">{t('settings.onboardLocalCredNotice')}</p>

      {testFeedback ? (
        <div
          role="status"
          data-testid="gateway-direct-test-result"
          className={`flex items-center gap-2 rounded-card border px-3 py-2 text-aux ${
            testFeedback.ok ? 'badge-tint-success' : 'badge-tint-destructive'
          }`}
        >
          <Wifi size={14} className="shrink-0" aria-hidden="true" />
          <span className="tabular-nums">{testFeedback.message}</span>
        </div>
      ) : null}

      {errorMsg ? (
        <div
          role="alert"
          data-testid="gateway-direct-error"
          className="flex flex-col gap-1 rounded-card border badge-tint-destructive px-3 py-2 text-aux"
        >
          <span>{errorMsg}</span>
          {allowOfflineReady ? (
            <span className="text-caption opacity-90">{t('settings.gatewayOfflineSaveHint')}</span>
          ) : null}
        </div>
      ) : null}

      <div className={hideBackHeader ? "flux-gw-submit flex flex-wrap gap-2" : "flex flex-wrap items-center justify-end gap-2"}>
        {hideBackHeader ? null : (
          <Button
            density={density}
            type="button"
            variant="ghost"
            size="sm"
            disabled={saving || testing}
            data-testid="gateway-form-cancel"
            onClick={onBack}
          >
            {t('settings.gatewayCancelBtn')}
          </Button>
        )}
        {onTestConnection ? (
          <Button
            density={density}
            type="button"
            variant="outline"
            size="sm"
            className="hf-press"
            disabled={saving || testing}
            data-testid="gateway-direct-test-btn"
            onClick={() => void handleTest()}
          >
            {testing ? t('settings.gatewayTestingBtn') : t('settings.gatewayTestBtn')}
          </Button>
        ) : null}
        {allowOfflineReady ? (
          <Button
            density={density}
            type="button"
            variant="outline"
            size="sm"
            className="hf-press"
            disabled={saving || testing}
            data-testid="gateway-form-save-offline"
            onClick={() => void submitDraft(true)}
          >
            {t('settings.gatewaySaveOfflineBtn')}
          </Button>
        ) : null}
        <Button
          density={density}
          type="submit"
          size="sm"
          disabled={saving || testing}
          className="hf-press"
          data-testid="gateway-form-save"
        >
          {saving ? t('gateway.onboardingConnecting') : t('settings.gatewaySaveAndConnectBtn')}
        </Button>
      </div>
    </form>
  );
}
