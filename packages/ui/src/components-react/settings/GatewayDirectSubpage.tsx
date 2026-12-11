import * as React from 'react';
import { ChevronLeft, Plus, Trash2 } from 'lucide-react';
import { convertWsToHttpUrl, detectWebsocketScheme } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { SegmentedControl } from './SegmentedControl.js';
import { SettingField, SettingTwoColumn } from './SettingRow.js';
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
  onSubmit: (draft: GatewayInstanceDraft) => Promise<{ ok: boolean; message?: string }>;
}

/**
 * Level-2 Subpage: Add a Local / Direct Gateway with support for multiple custom addresses.
 */
export function GatewayDirectSubpage({
  hideBackHeader = false,
  onBack,
  onSubmit,
}: GatewayDirectSubpageProps): React.ReactElement {
  const [name, setName] = React.useState('');
  const [rows, setRows] = React.useState<DraftEndpointRow[]>([
    { localKey: 'ep-1', kind: 'lan', label: '', url: '' },
  ]);
  const [username, setUsername] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const nextIdxRef = React.useRef(2);

  const updateRow = (key: string, patch: Partial<DraftEndpointRow>): void => {
    setErrorMsg(null);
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

  const handleSave = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (saving) return;
    const validRows = rows.filter((r) => r.url.trim());
    if (validRows.length === 0) {
      setErrorMsg(t('gateway.urlRequired'));
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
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
      const res = await onSubmit({
        name: name.trim(),
        url: endpoints[0].url,
        username: username.trim(),
        password,
        profileName: 'default',
        enabled: true,
        endpoints,
        routePolicy: 'auto',
      });
      if (res.ok) {
        onBack();
      } else {
        setErrorMsg(res.message || t('settings.testFailed'));
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('settings.testFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-5 pb-6"
      data-testid="gateway-direct-subpage"
      onSubmit={(event) => void handleSave(event)}
    >
      {hideBackHeader ? null : (
        <>
          <div className="flex items-center justify-between gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="sm:-ml-2"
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

      <div className="rounded-panel border border-border-subtle bg-card p-4">
        <SettingField label={t('settings.gatewayNameLabel')} htmlFor="gateway-direct-subpage-name">
          <Input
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
            type="button"
            variant="outline"
            size="xs"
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
            const wsScheme = detectWebsocketScheme(row.url);
            return (
              <div
                key={row.localKey}
                className="flex flex-col gap-2 rounded-card border border-border-subtle bg-card p-3"
                data-testid={`gateway-direct-endpoint-row-${idx}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 max-w-full overflow-x-auto">
                    <SegmentedControl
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
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    value={row.url}
                    disabled={saving}
                    placeholder={t('settings.gatewayUrlPlaceholder')}
                    data-testid={idx === 0 ? 'gateway-form-url' : `gateway-form-url-${idx}`}
                    onChange={(e) => updateRow(row.localKey, { url: e.target.value })}
                    className="min-w-44 flex-1 font-code"
                  />
                  <Input
                    value={row.label}
                    disabled={saving}
                    placeholder={t('settings.cloudRouteAddLabelPlaceholder')}
                    onChange={(e) => updateRow(row.localKey, { label: e.target.value })}
                    className="w-full sm:w-48"
                  />
                </div>
                {wsScheme ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <span className="text-caption text-warning">{t('settings.gatewayWsWarning')}</span>
                    <Button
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
              </div>
            );
          })}
        </div>
      </div>

      <div className="rounded-panel border border-border-subtle bg-card p-4">
        <SettingTwoColumn>
          <SettingField label={t('settings.gatewayUsername')} htmlFor="gateway-direct-subpage-user">
            <Input
              id="gateway-direct-subpage-user"
              value={username}
              disabled={saving}
              placeholder={t('gateway.onboardingOptionalPlaceholder')}
              autoComplete="off"
              data-testid="gateway-form-username"
              onChange={(e) => setUsername(e.target.value)}
              className="font-code"
            />
          </SettingField>
          <SettingField label={t('settings.gatewayPassword')} htmlFor="gateway-direct-subpage-pass">
            <Input
              id="gateway-direct-subpage-pass"
              type="password"
              value={password}
              disabled={saving}
              placeholder={t('gateway.onboardingOptionalPlaceholder')}
              autoComplete="new-password"
              data-testid="gateway-form-password"
              onChange={(e) => setPassword(e.target.value)}
              className="font-code"
            />
          </SettingField>
        </SettingTwoColumn>
      </div>

      <p className="px-1 text-caption text-muted-foreground">{t('settings.onboardLocalCredNotice')}</p>
      {errorMsg ? (
        <p
          role="alert"
          data-testid="gateway-direct-error"
          className="rounded-card border badge-tint-destructive px-3 py-2 text-aux"
        >
          {errorMsg}
        </p>
      ) : null}

      <div className="flex items-center justify-end gap-2">
        {hideBackHeader ? null : (
          <Button type="button" variant="ghost" size="sm" disabled={saving} data-testid="gateway-form-cancel" onClick={onBack}>
            {t('settings.gatewayCancelBtn')}
          </Button>
        )}
        <Button
          type="submit"
          size="sm"
          disabled={saving}
          className={hideBackHeader ? 'w-full justify-center' : undefined}
          data-testid="gateway-form-save"
        >
          {saving ? t('gateway.onboardingConnecting') : t('settings.saveAndConnect')}
        </Button>
      </div>
    </form>
  );
}
