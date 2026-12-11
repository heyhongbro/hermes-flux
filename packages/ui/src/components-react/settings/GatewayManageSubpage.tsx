import * as React from 'react';
import { ChevronLeft, Cloud, KeyRound, Plus, Trash2, X } from 'lucide-react';
import { classifyConnectionError, convertWsToHttpUrl, detectWebsocketScheme } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../primitives/Dialog.js';
import { Input } from '../primitives/Input.js';
import { Switch } from '../primitives/Switch.js';
import { SegmentedControl } from './SegmentedControl.js';
import { SettingField, SettingTwoColumn } from './SettingRow.js';
import {
  endpointKindLabelKey,
  resolveActiveRouteInfo,
  type RelayEndpointView,
  type RelayRoutePolicyView,
  type SettingsActions,
  type SettingsGatewayItem,
} from './settingsModel.js';

export interface GatewayManageSubpageProps {
  gateway: SettingsGatewayItem;
  cloudSignedIn: boolean;
  canRemove: boolean;
  showDefaultOption?: boolean;
  hideBackHeader?: boolean;
  onBack: () => void;
  onBindRelay: () => void;
  onOpenCredentials: () => void;
  onOpenRemoveConfirm: () => void;
  actions: SettingsActions;
}

const normalizeEndpointUrl = (u?: string): string =>
  (u || '').trim().replace(/\/+$/, '').toLowerCase();

/**
 * Level-2 Subpage: Unified management for one Gateway (Display Name, Multi-Address Direct URLs,
 * Route Policy arbitration, Cloud Relay link, Local Credentials modal, and Delete/Unbind).
 */
export function GatewayManageSubpage({
  gateway,
  cloudSignedIn,
  canRemove,
  showDefaultOption = false,
  hideBackHeader = false,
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
  const [authNeeded, setAuthNeeded] = React.useState(false);
  const [addrUser, setAddrUser] = React.useState(gateway.username ?? '');
  const [addrPass, setAddrPass] = React.useState('');
  const [dialogError, setDialogError] = React.useState<string | null>(null);
  const savedNameRef = React.useRef(gateway.name);
  const renameTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    savedNameRef.current = gateway.name;
    setNameDraft(gateway.name);
  }, [gateway.id, gateway.name]);

  React.useEffect(() => {
    setAddrUser(gateway.username ?? '');
  }, [gateway.id, gateway.username]);

  React.useEffect(() => {
    return () => {
      if (renameTimerRef.current !== null) {
        clearTimeout(renameTimerRef.current);
        renameTimerRef.current = null;
      }
    };
  }, []);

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
    credsOverride?: { username: string; password: string },
  ): Promise<{ ok: boolean; message?: string }> => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const nextPrimaryUrl = nextEndpoints[0]?.url || gateway.url;
      const effectiveUsername = credsOverride ? credsOverride.username.trim() : (gateway.username ?? '');
      const effectivePassword = credsOverride ? credsOverride.password : '';
      if (actions.onUpdateGateway) {
        const res = await actions.onUpdateGateway(gateway.id, {
          id: gateway.id,
          name: nameDraft.trim() || gateway.name,
          url: nextPrimaryUrl,
          username: effectiveUsername,
          password: effectivePassword,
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
        if (credsOverride?.password && actions.onReauthGateway) {
          const authRes = await actions.onReauthGateway(gateway.id, {
            username: effectiveUsername,
            password: effectivePassword,
          });
          if (!authRes.ok) {
            const msg = authRes.message || t('settings.gatewayStatusAuthError');
            setErrorMsg(msg);
            return { ok: false, message: msg };
          }
        }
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

  const handleSaveName = async (candidateName = nameDraft): Promise<void> => {
    if (renameTimerRef.current !== null) {
      clearTimeout(renameTimerRef.current);
      renameTimerRef.current = null;
    }
    const trimmed = candidateName.trim();
    if (!trimmed || trimmed === savedNameRef.current || savingName) return;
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
      savedNameRef.current = trimmed;
      setSavedNotice(true);
    } finally {
      setSavingName(false);
    }
  };

  const handleNameChange = (nextVal: string): void => {
    setNameDraft(nextVal);
    setSavedNotice(false);
    if (renameTimerRef.current !== null) {
      clearTimeout(renameTimerRef.current);
      renameTimerRef.current = null;
    }
    const trimmed = nextVal.trim();
    if (trimmed && trimmed !== savedNameRef.current) {
      renameTimerRef.current = setTimeout(() => {
        renameTimerRef.current = null;
        void handleSaveName(nextVal);
      }, 450);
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
      const effectiveUser = (authNeeded ? addrUser.trim() : '') || gateway.username || '';
      const effectivePass = authNeeded ? addrPass : '';
      if (actions.onTestGatewayInstance) {
        const probe = await actions.onTestGatewayInstance({
          id: gateway.id,
          name: gateway.name,
          url: cleanUrl,
          username: effectiveUser,
          password: effectivePass,
          profileName: gateway.profileName || 'default',
        });
        if (!probe.ok) {
          const isAuthFailure =
            Boolean(probe.authError) || classifyConnectionError(probe.message) === 'auth';
          if (isAuthFailure) {
            setAuthNeeded(true);
          }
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
      const credsOverride =
        authNeeded && (effectivePass || effectiveUser !== (gateway.username ?? ''))
          ? { username: effectiveUser, password: effectivePass }
          : undefined;
      const res = await persistEndpointsAndPolicy(
        nextEndpoints,
        gateway.routePolicy ?? 'auto',
        credsOverride,
      );
      if (res.ok) {
        setAddrUrl('');
        setAddrLabel('');
        setAddrPass('');
        setAuthNeeded(false);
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

  const handleSetDefault = async (): Promise<void> => {
    if (busy || gateway.isDefault || !actions.onSetDefaultGateway) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await actions.onSetDefaultGateway(gateway.id);
      if (!res.ok) {
        setErrorMsg(res.message || t('settings.saveFailed'));
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('settings.saveFailed'));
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

  const isNameDirty = Boolean(nameDraft.trim() && nameDraft.trim() !== savedNameRef.current);
  const activeRouteInfo = resolveActiveRouteInfo(gateway);
  const activeRouteLabel = activeRouteInfo.customLabel ?? t(activeRouteInfo.labelKey);
  const isEnabled = gateway.enabled !== false;
  const statusDotClass = !isEnabled
    ? 'bg-muted-foreground'
    : gateway.status === 'connected'
      ? 'bg-success'
      : gateway.status === 'auth_error'
        ? 'bg-destructive'
        : 'bg-warning';
  const statusText = !isEnabled
    ? t('settings.gatewayStatusDisabled')
    : gateway.status === 'connected'
      ? `${t('settings.gatewayConnected')} · ${activeRouteLabel}`
      : gateway.status === 'connecting'
        ? t('settings.gatewayConnecting')
        : gateway.status === 'auth_error'
          ? t('settings.gatewayStatusAuthError')
          : t('settings.gatewayDisconnected');

  return (
    <div className="flex flex-col gap-6 pb-6" data-testid={`gateway-manage-subpage-${gateway.id}`}>
      {hideBackHeader ? null : (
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
          <span className="inline-flex items-center gap-2 text-caption text-muted-foreground">
            <span className={`size-2 rounded-full shrink-0 ${statusDotClass}`} />
            <span className={gateway.status === 'connected' && isEnabled ? 'font-medium text-success' : undefined}>
              {statusText}
            </span>
          </span>
        </div>
      )}

      {/* General: Single Auto-Save Name Row, Enable Switch & Default Gateway */}
      <section
        className={
          hideBackHeader
            ? 'flex flex-col divide-y divide-border-subtle rounded-window border border-border-subtle bg-card shadow-card'
            : 'flex flex-col gap-1'
        }
      >
        <div
          className={
            hideBackHeader
              ? 'flex items-center justify-between gap-4 px-4 py-3'
              : 'flex items-center justify-between gap-4 py-2'
          }
        >
          <label htmlFor="gateway-manage-name" className="shrink-0 text-body font-medium text-foreground">
            {t('settings.gatewayRenameLabel')}
          </label>
          <div className="flex min-w-0 flex-1 items-center justify-end gap-2 sm:max-w-72">
            <Input
              id="gateway-manage-name"
              value={nameDraft}
              disabled={savingName}
              data-testid="gateway-manage-name-input"
              onChange={(e) => handleNameChange(e.target.value)}
              onBlur={() => void handleSaveName()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleSaveName();
                }
              }}
              className="flex-1"
            />
            {isNameDirty ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={savingName}
                data-testid="gateway-manage-name-save-btn"
                onClick={() => void handleSaveName()}
              >
                {t('settings.gatewaySaveBtn')}
              </Button>
            ) : savedNotice ? (
              <span className="shrink-0 text-caption text-success">{t('settings.gatewayRenameSaved')}</span>
            ) : null}
          </div>
        </div>

        <div
          className={
            hideBackHeader
              ? 'flex items-center justify-between gap-3 px-4 py-3'
              : 'flex items-center justify-between gap-3 py-2'
          }
          data-testid="gateway-manage-enable-row"
        >
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-body font-medium text-foreground">
              {t('settings.gatewayEnabledLabel')}
            </span>
            {hideBackHeader ? (
              <span className="inline-flex items-center gap-2 text-caption text-muted-foreground">
                <span className={`size-2 rounded-full shrink-0 ${statusDotClass}`} />
                <span className={gateway.status === 'connected' && isEnabled ? 'font-medium text-success' : undefined}>
                  {statusText}
                </span>
              </span>
            ) : null}
          </div>
          {actions.onToggleGatewayEnabled ? (
            <Switch
              checked={gateway.enabled}
              aria-label={`${t('settings.gatewayEnabledLabel')} ${gateway.name}`}
              data-testid="gateway-manage-enable-switch"
              onCheckedChange={(checked) => void actions.onToggleGatewayEnabled?.(gateway.id, checked)}
            />
          ) : null}
        </div>

        {showDefaultOption && actions.onSetDefaultGateway ? (
          <div
            className={
              hideBackHeader
                ? 'flex items-center justify-between gap-3 px-4 py-3'
                : 'flex items-center justify-between gap-3 py-2'
            }
            data-testid="gateway-manage-default-row"
          >
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-body font-medium text-foreground">
                {t('settings.gatewayDefaultLabel')}
              </span>
              <span className="text-caption text-muted-foreground">
                {t('settings.gatewayDefaultHint')}
              </span>
            </div>
            {gateway.isDefault ? (
              <span
                data-testid="gateway-manage-is-default"
                className="shrink-0 text-caption font-medium text-muted-foreground"
              >
                {t('settings.gatewayIsDefaultLabel')}
              </span>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0"
                disabled={busy}
                data-testid="gateway-manage-set-default-btn"
                onClick={() => void handleSetDefault()}
              >
                {t('settings.gatewaySetDefaultBtn')}
              </Button>
            )}
          </div>
        ) : null}
      </section>

      {/* Multi-Address Direct Routes + Route Policy (Explanation placed at TOP under heading) */}
      <section className="flex flex-col gap-3">
        <div className={hideBackHeader ? 'flex flex-col gap-1 px-1' : 'flex flex-col gap-1'}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-aux font-semibold text-foreground">
                {t('settings.gatewayAddressesHeading')}
              </span>
              {hasRelay ? (
                <span className="inline-flex items-center gap-1 rounded-full badge-tint-cloud px-2 py-0 text-caption font-medium">
                  <Cloud size={12} aria-hidden="true" />
                  <span>{t('settings.gatewayCloudBadge')}</span>
                </span>
              ) : null}
              {directEndpoints.length > 0 ? (
                <span className="inline-flex items-center rounded-full bg-secondary px-2 py-0 text-caption font-medium text-secondary-foreground">
                  {directEndpoints.length > 1
                    ? t('settings.gatewayDirectCountBadge', { count: String(directEndpoints.length) })
                    : t('settings.gatewayDirectBadge')}
                </span>
              ) : null}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={busy}
              data-testid="gateway-manage-add-address-btn"
              onClick={() => {
                setDialogError(null);
                setAuthNeeded(false);
                setAddrPass('');
                setAddrUser(gateway.username ?? '');
                setAddAddrOpen(true);
              }}
            >
              <Plus size={12} aria-hidden="true" />
              <span>{t('settings.gatewayAddressAddBtn')}</span>
            </Button>
          </div>
          <p className="text-caption text-muted-foreground">{t('settings.gatewayAddressesHint')}</p>
        </div>

        {hasRelay || directEndpoints.length > 0 ? (
          <div
            className={
              hideBackHeader
                ? 'flex flex-col divide-y divide-border-subtle rounded-window border border-border-subtle bg-card shadow-card'
                : 'flex flex-col gap-1'
            }
          >
            {hasRelay && directEndpoints.length > 0 ? (
              <div
                className={
                  hideBackHeader
                    ? 'flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between'
                    : 'flex flex-col gap-2 py-2 sm:flex-row sm:items-center sm:justify-between'
                }
              >
                <span className="text-body font-medium text-foreground">{t('settings.cloudRoutesBtn')}</span>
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

            {directEndpoints.map((ep) => {
              const disableDel = busy || (directEndpoints.length <= 1 && !hasRelay);
              const isEndpointActive =
                gateway.status === 'connected' &&
                isEnabled &&
                gateway.activeRouteKind !== 'relay' &&
                normalizeEndpointUrl(gateway.activeEndpointUrl || gateway.url) === normalizeEndpointUrl(ep.url);
              return (
                <div
                  key={ep.id}
                  className={
                    hideBackHeader
                      ? 'flex items-center justify-between gap-2 px-4 py-3 text-caption'
                      : 'flex items-center justify-between gap-2 py-2 text-caption'
                  }
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    {isEndpointActive ? (
                      <span
                        className="size-2 shrink-0 rounded-full bg-success"
                        data-testid={`gateway-manage-active-addr-${ep.id}`}
                        aria-label={t('settings.gatewayConnected')}
                      />
                    ) : null}
                    <span className="inline-flex shrink-0 items-center rounded-full bg-secondary px-2 py-0 text-caption font-medium text-secondary-foreground">
                      {ep.label || t(endpointKindLabelKey(ep.kind))}
                    </span>
                    <span className="min-w-0 truncate font-code text-foreground">{ep.url}</span>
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
      </section>

      {/* Credentials & Cloud Relay Link (Explanation placed at TOP under heading) */}
      <section className="flex flex-col gap-3">
        <div className={hideBackHeader ? 'flex flex-col gap-1 px-1' : 'flex flex-col gap-1'}>
          <span className="text-aux font-semibold text-foreground">
            {t('settings.gatewayCredentialsSection')}
          </span>
          <p className="text-caption text-muted-foreground">{t('settings.onboardLocalCredNotice')}</p>
        </div>
        <div
          className={
            hideBackHeader
              ? 'flex flex-col divide-y divide-border-subtle rounded-window border border-border-subtle bg-card shadow-card'
              : 'flex flex-col gap-1'
          }
        >
          {!hasRelay && cloudSignedIn ? (
            <div
              className={
                hideBackHeader
                  ? 'flex items-center justify-between gap-3 px-4 py-3'
                  : 'flex items-center justify-between gap-3 py-2'
              }
            >
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="text-body font-medium text-foreground">{t('settings.gatewayBindRelayCtaTitle')}</span>
                <span className="text-caption text-muted-foreground">{t('settings.gatewayBindRelayCtaDesc')}</span>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0"
                data-testid="gateway-manage-bind-relay-btn"
                onClick={onBindRelay}
              >
                <Cloud size={13} aria-hidden="true" />
                <span>{t('settings.gatewayBindRelayCtaBtn')}</span>
              </Button>
            </div>
          ) : null}

          <div
            className={
              hideBackHeader
                ? 'flex items-center justify-between gap-3 px-4 py-3'
                : 'flex items-center justify-between gap-3 py-2'
            }
          >
            <span className="text-body font-medium text-foreground">{t('settings.gatewayCredentialsBtn')}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0"
              data-testid="gateway-manage-credentials-btn"
              onClick={onOpenCredentials}
            >
              <KeyRound size={13} aria-hidden="true" />
              <span>{t('settings.gatewayCredentialsBtn')}</span>
            </Button>
          </div>
        </div>
      </section>

      {canRemove ? (
        <div className="pt-1 sm:flex sm:justify-end">
          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="w-full justify-center sm:w-auto"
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
              if (!next) {
                setDialogError(null);
                setAuthNeeded(false);
                setAddrPass('');
              }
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
              {authNeeded ? (
                <SettingTwoColumn>
                  <SettingField label={t('settings.gatewayUsername')} htmlFor="gateway-add-addr-username">
                    <Input
                      id="gateway-add-addr-username"
                      value={addrUser}
                      disabled={busy}
                      placeholder={t('gateway.onboardingOptionalPlaceholder')}
                      autoComplete="off"
                      data-testid="gateway-add-addr-username-input"
                      onChange={(e) => {
                        setAddrUser(e.target.value);
                        setDialogError(null);
                      }}
                      className="font-code"
                    />
                  </SettingField>
                  <SettingField label={t('settings.gatewayPassword')} htmlFor="gateway-add-addr-password">
                    <Input
                      id="gateway-add-addr-password"
                      type="password"
                      value={addrPass}
                      disabled={busy}
                      placeholder={t('gateway.onboardingOptionalPlaceholder')}
                      autoComplete="new-password"
                      data-testid="gateway-add-addr-password-input"
                      onChange={(e) => {
                        setAddrPass(e.target.value);
                        setDialogError(null);
                      }}
                      className="font-code"
                    />
                  </SettingField>
                </SettingTwoColumn>
              ) : null}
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
                    setAuthNeeded(false);
                    setAddrPass('');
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
