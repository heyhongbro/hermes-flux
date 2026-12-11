import * as React from 'react';
import { ChevronLeft, Cloud, KeyRound, Plus, Trash2, X } from 'lucide-react';
import { convertWsToHttpUrl, detectWebsocketScheme } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../primitives/Dialog.js';
import { Input } from '../primitives/Input.js';
import { Switch } from '../primitives/Switch.js';
import { SegmentedControl } from './SegmentedControl.js';
import { SettingField } from './SettingRow.js';
import type {
  RelayEndpointView,
  RelayRoutePolicyView,
  SettingsActions,
  SettingsGatewayItem,
} from './settingsModel.js';

export interface GatewayManageSubpageProps {
  gateway: SettingsGatewayItem;
  cloudSignedIn: boolean;
  canRemove: boolean;
  onBack: () => void;
  onBindRelay: () => void;
  onOpenCredentials: () => void;
  onOpenRemoveConfirm: () => void;
  actions: SettingsActions;
}

/**
 * Level-2 Subpage: Unified management for one Gateway (Display Name, Multi-Address Direct URLs,
 * Route Policy arbitration, Cloud Relay link, Local Credentials modal, and Delete/Unbind).
 */
export function GatewayManageSubpage({
  gateway,
  cloudSignedIn,
  canRemove,
  onBack,
  onBindRelay,
  onOpenCredentials,
  onOpenRemoveConfirm,
  actions,
}: GatewayManageSubpageProps): React.ReactElement {
  const [nameDraft, setNameDraft] = React.useState(gateway.name);
  const [savingName, setSavingName] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [savedNotice, setSavedNotice] = React.useState(false);

  const [addAddrOpen, setAddAddrOpen] = React.useState(false);
  const [addrKind, setAddrKind] = React.useState<RelayEndpointView['kind']>('lan');
  const [addrLabel, setAddrLabel] = React.useState('');
  const [addrUrl, setAddrUrl] = React.useState('');
  const [dialogError, setDialogError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setNameDraft(gateway.name);
  }, [gateway.id, gateway.name]);

  const directEndpoints: readonly RelayEndpointView[] = React.useMemo(() => {
    if (gateway.endpoints && gateway.endpoints.length > 0) return gateway.endpoints;
    if (gateway.url && !gateway.url.includes('.relay.hermes.internal') && !gateway.url.includes('.relay.internal')) {
      return [
        {
          id: 'ep_primary',
          kind: gateway.routeKind === 'lan' ? 'lan' : 'custom-direct',
          url: gateway.url,
          enabled: true,
        },
      ];
    }
    return [];
  }, [gateway.endpoints, gateway.routeKind, gateway.url]);

  const hasRelay = Boolean(gateway.hasRelay || gateway.routeKind === 'relay' || gateway.relayInstanceId);
  const cloudInstanceId = gateway.relayInstanceId || (gateway.id.startsWith('relay_') ? gateway.id.slice('relay_'.length) : undefined);

  const persistEndpointsAndPolicy = async (
    nextEndpoints: readonly RelayEndpointView[],
    nextPolicy: RelayRoutePolicyView,
  ): Promise<{ ok: boolean; message?: string }> => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const nextPrimaryUrl = nextEndpoints[0]?.url || gateway.url;
      if (actions.onUpdateGateway) {
        const res = await actions.onUpdateGateway(gateway.id, {
          id: gateway.id,
          name: nameDraft.trim() || gateway.name,
          url: nextPrimaryUrl,
          username: gateway.username ?? '',
          password: '',
          profileName: gateway.profileName || 'default',
          enabled: gateway.enabled,
          installId: gateway.installId,
          endpoints: nextEndpoints,
          routePolicy: nextPolicy,
        });
        if (!res.ok) {
          const msg = res.message || t('settings.saveFailed');
          setErrorMsg(msg);
          return { ok: false, message: msg };
        }
      } else if (cloudInstanceId && actions.onRelayUpdateInstanceRoutes) {
        const res = await actions.onRelayUpdateInstanceRoutes(cloudInstanceId, nextEndpoints, nextPolicy);
        if (!res.ok) {
          const msg = res.message || t('settings.cloudActionFailed');
          setErrorMsg(msg);
          return { ok: false, message: msg };
        }
      }
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('settings.saveFailed');
      setErrorMsg(msg);
      return { ok: false, message: msg };
    } finally {
      setBusy(false);
    }
  };

  const handleSaveName = async (): Promise<void> => {
    const trimmed = nameDraft.trim();
    if (!trimmed || savingName) return;
    setSavingName(true);
    setErrorMsg(null);
    setSavedNotice(false);
    try {
      if (actions.onUpdateGateway) {
        const res = await actions.onUpdateGateway(gateway.id, {
          id: gateway.id,
          name: trimmed,
          url: gateway.url,
          username: gateway.username ?? '',
          password: '',
          profileName: gateway.profileName || 'default',
          enabled: gateway.enabled,
          installId: gateway.installId,
          endpoints: directEndpoints,
          routePolicy: gateway.routePolicy ?? 'auto',
        });
        if (!res.ok) {
          setErrorMsg(res.message || t('settings.saveFailed'));
          return;
        }
      } else if (cloudInstanceId && actions.onRelayRenameInstance) {
        const res = await actions.onRelayRenameInstance(cloudInstanceId, trimmed);
        if (!res.ok) {
          setErrorMsg(res.message || t('settings.cloudActionFailed'));
          return;
        }
      }
      setSavedNotice(true);
    } finally {
      setSavingName(false);
    }
  };

  const handleAddAddressSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (busy) return;
    const raw = addrUrl.trim();
    if (!raw) return;
    const cleanUrl = (detectWebsocketScheme(raw) ? convertWsToHttpUrl(raw) : raw).replace(/\/+$/, '');
    setBusy(true);
    setDialogError(null);
    try {
      if (actions.onTestGatewayInstance) {
        const probe = await actions.onTestGatewayInstance({
          id: gateway.id,
          name: gateway.name,
          url: cleanUrl,
          username: gateway.username ?? '',
          password: '',
          profileName: gateway.profileName || 'default',
        });
        if (!probe.ok) {
          setDialogError(probe.message || t('settings.testFailed'));
          return;
        }
      }
      const nextEndpoints: RelayEndpointView[] = [
        ...directEndpoints,
        {
          id: `ep_${Date.now().toString(36)}`,
          kind: addrKind,
          url: cleanUrl,
          ...(addrLabel.trim() ? { label: addrLabel.trim() } : {}),
          enabled: true,
        },
      ];
      const res = await persistEndpointsAndPolicy(nextEndpoints, gateway.routePolicy ?? 'auto');
      if (res.ok) {
        setAddrUrl('');
        setAddrLabel('');
        setDialogError(null);
        setAddAddrOpen(false);
      } else {
        setDialogError(res.message || t('settings.saveFailed'));
      }
    } catch (err) {
      setDialogError(err instanceof Error ? err.message : t('settings.testFailed'));
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveAddress = async (epId: string): Promise<void> => {
    if (directEndpoints.length <= 1 && !hasRelay) return;
    const nextEndpoints = directEndpoints.filter((e) => e.id !== epId);
    const nextPolicy =
      gateway.routePolicy === `pinned:${epId}` ? 'auto' : (gateway.routePolicy ?? 'auto');
    await persistEndpointsAndPolicy(nextEndpoints, nextPolicy);
  };

  return (
    <div className="flex flex-col gap-5 pb-6" data-testid={`gateway-manage-subpage-${gateway.id}`}>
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
        {actions.onToggleGatewayEnabled ? (
          <Switch
            checked={gateway.enabled}
            aria-label={`${t('settings.gatewayEnabledLabel')} ${gateway.name}`}
            onCheckedChange={(checked) => void actions.onToggleGatewayEnabled?.(gateway.id, checked)}
          />
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-title font-semibold text-foreground">{gateway.name}</h3>
        {hasRelay ? <Badge variant="secondary">{t('settings.gatewayCloudBadge')}</Badge> : null}
        {directEndpoints.length > 0 ? (
          <Badge variant="outline">
            {directEndpoints.length > 1
              ? t('settings.gatewayDirectCountBadge', { count: String(directEndpoints.length) })
              : t('settings.gatewayDirectBadge')}
          </Badge>
        ) : null}
      </div>

      {/* Display Name */}
      <div className="flex flex-col gap-2 rounded-panel border border-border-subtle bg-card p-4">
        <SettingField label={t('settings.gatewayRenameLabel')} htmlFor="gateway-manage-name">
          <div className="flex items-center gap-2">
            <Input
              id="gateway-manage-name"
              value={nameDraft}
              disabled={savingName}
              data-testid="gateway-manage-name-input"
              onChange={(e) => {
                setNameDraft(e.target.value);
                setSavedNotice(false);
              }}
              className="flex-1"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={savingName || !nameDraft.trim() || nameDraft.trim() === gateway.name}
              data-testid="gateway-manage-name-save-btn"
              onClick={() => void handleSaveName()}
            >
              {t('settings.gatewaySaveBtn')}
            </Button>
          </div>
          {savedNotice ? <span className="text-caption text-success">{t('settings.gatewayRenameSaved')}</span> : null}
        </SettingField>
      </div>

      {/* Multi-Address Direct Routes + Route Policy */}
      <div className="flex flex-col gap-3 rounded-panel border border-border-subtle bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-col gap-1">
            <span className="text-body font-medium text-foreground">{t('settings.gatewayAddressesHeading')}</span>
            <span className="text-caption text-muted-foreground">{t('settings.gatewayAddressesHint')}</span>
          </div>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busy}
            data-testid="gateway-manage-add-address-btn"
            onClick={() => {
              setDialogError(null);
              setAddAddrOpen(true);
            }}
          >
            <Plus size={12} aria-hidden="true" />
            <span>{t('settings.gatewayAddressAddBtn')}</span>
          </Button>
        </div>

        {hasRelay && directEndpoints.length > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-caption text-secondary-foreground">{t('settings.cloudRoutesBtn')}</span>
            <SegmentedControl
              variant="compact"
              ariaLabel={t('settings.cloudRoutesBtn')}
              value={
                gateway.routePolicy === 'direct-only' || gateway.routePolicy === 'relay-only'
                  ? gateway.routePolicy
                  : 'auto'
              }
              options={[
                { value: 'auto', label: t('settings.cloudRoutePolicyAuto') },
                { value: 'direct-only', label: t('settings.cloudRoutePolicyDirectOnly') },
                { value: 'relay-only', label: t('settings.cloudRoutePolicyRelayOnly') },
              ]}
              onChange={(policy) => void persistEndpointsAndPolicy(directEndpoints, policy as RelayRoutePolicyView)}
            />
          </div>
        ) : null}

        {directEndpoints.length > 0 ? (
          <div className="flex flex-col divide-y divide-border-subtle pt-1">
            {directEndpoints.map((ep) => {
              const disableDel = busy || (directEndpoints.length <= 1 && !hasRelay);
              return (
                <div key={ep.id} className="flex items-center justify-between gap-2 py-2 text-caption">
                  <div className="flex min-w-0 items-center gap-2">
                    <Badge variant="outline">{ep.label || ep.kind}</Badge>
                    <span className="truncate font-code text-foreground">{ep.url}</span>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    disabled={disableDel}
                    data-testid={`gateway-manage-del-addr-${ep.id}`}
                    onClick={() => void handleRemoveAddress(ep.id)}
                  >
                    <X size={12} aria-hidden="true" />
                  </Button>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>

      {/* Cloud Relay Status or Bind Prompt */}
      {!hasRelay && cloudSignedIn ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-panel border border-border-subtle bg-card p-4">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-body font-medium text-foreground">{t('settings.gatewayBindRelayCtaTitle')}</span>
            <span className="text-caption text-muted-foreground">{t('settings.gatewayBindRelayCtaDesc')}</span>
          </div>
          <Button type="button" variant="outline" size="sm" data-testid="gateway-manage-bind-relay-btn" onClick={onBindRelay}>
            <Cloud size={13} aria-hidden="true" />
            <span>{t('settings.gatewayBindRelayCtaBtn')}</span>
          </Button>
        </div>
      ) : null}

      {/* Credentials & Remove */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-panel border border-border-subtle bg-card p-4">
        <div className="flex flex-col gap-1">
          <span className="text-body font-medium text-foreground">{t('settings.gatewayCredentialsSection')}</span>
          <span className="text-caption text-muted-foreground">{t('settings.onboardLocalCredNotice')}</span>
        </div>
        <Button type="button" variant="outline" size="sm" data-testid="gateway-manage-credentials-btn" onClick={onOpenCredentials}>
          <KeyRound size={13} aria-hidden="true" />
          <span>{t('settings.gatewayCredentialsBtn')}</span>
        </Button>
      </div>

      {canRemove ? (
        <div className="flex justify-end pt-1">
          <Button
            type="button"
            variant="destructive"
            size="sm"
            data-testid="gateway-manage-remove-btn"
            onClick={onOpenRemoveConfirm}
          >
            <Trash2 size={13} aria-hidden="true" />
            <span>{hasRelay ? t('settings.cloudInstanceUnbindBtn') : t('settings.gatewayRemoveBtn')}</span>
          </Button>
        </div>
      ) : null}

      {errorMsg ? <p className="text-caption text-destructive">{errorMsg}</p> : null}

      {addAddrOpen ? (
        <Dialog
          open
          onOpenChange={(next) => {
            if (!busy) {
              if (!next) setDialogError(null);
              setAddAddrOpen(next);
            }
          }}
        >
          <DialogContent portal={false} className="max-w-md" data-testid="gateway-add-address-dialog">
            <DialogTitle className="text-section font-semibold text-foreground">
              {t('settings.gatewayAddressDialogTitle')}
            </DialogTitle>
            <DialogDescription className="text-caption text-muted-foreground">
              {t('settings.gatewayAddressesHint')}
            </DialogDescription>
            <form className="flex flex-col gap-3" onSubmit={(e) => void handleAddAddressSubmit(e)}>
              <div className="min-w-0 max-w-full overflow-x-auto">
                <SegmentedControl
                  variant="compact"
                  ariaLabel={t('settings.gatewayAddressDialogTitle')}
                  value={addrKind}
                  options={[
                    { value: 'lan', label: t('settings.gatewayAddressKindLan') },
                    { value: 'tailscale', label: t('settings.gatewayAddressKindTailscale') },
                    { value: 'public', label: t('settings.gatewayAddressKindPublic') },
                    { value: 'custom-direct', label: t('settings.gatewayAddressKindCustom') },
                  ]}
                  onChange={(val) => setAddrKind(val as RelayEndpointView['kind'])}
                />
              </div>
              <Input
                value={addrUrl}
                disabled={busy}
                placeholder={t('settings.cloudRouteAddPlaceholder')}
                data-testid="gateway-add-addr-url-input"
                onChange={(e) => {
                  setAddrUrl(e.target.value);
                  setDialogError(null);
                }}
                className="font-code"
              />
              <Input
                value={addrLabel}
                disabled={busy}
                placeholder={t('settings.cloudRouteAddLabelPlaceholder')}
                onChange={(e) => setAddrLabel(e.target.value)}
              />
              {dialogError ? (
                <p
                  role="alert"
                  data-testid="gateway-add-addr-error"
                  className="rounded-card border badge-tint-destructive px-3 py-2 text-aux"
                >
                  {dialogError}
                </p>
              ) : null}
              <div className="flex items-center justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setDialogError(null);
                    setAddAddrOpen(false);
                  }}
                >
                  {t('settings.cancel')}
                </Button>
                <Button type="submit" size="sm" disabled={busy || !addrUrl.trim()} data-testid="gateway-add-addr-submit-btn">
                  {busy ? t('gateway.onboardingConnecting') : t('settings.gatewaySaveBtn')}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
