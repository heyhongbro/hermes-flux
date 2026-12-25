import * as React from 'react';
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  Cloud,
  Copy,
  Download,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Network,
  Pencil,
  Plus,
  RefreshCw,
  Star,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import {
  classifyConnectionError,
  convertWsToHttpUrl,
  detectWebsocketScheme,
  evaluateGatewayRelayAccess,
  formatPluginVersionOrRef,
  isRelayDeviceIdentityError,
  isRelayQuotaExceededError,
  resolveManualPluginUpdateCommand,
} from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { Switch } from '../primitives/Switch.js';
import { ModalShell } from '../patterns/ModalShell.js';
import { SegmentedControl } from '../patterns/SegmentedControl.js';
import { InlineStrip } from './InlineStrip.js';
import { GatewayPluginUpdateDialogs, MobileGatewayManageView } from './GatewayMobileViews.js';
import { MobileDirectAddressesPage, MobileDirectAddressFormPage } from './GatewayMobileSubpages.js';
import { GatewayRouteSection } from './GatewayRouteSection.js';
import {
  GatewayPluginMissingSection,
  GatewayPluginSection,
  resolveMissingPluginLabel,
} from './GatewayPluginSection.js';
import { GatewayDirectInstallModal } from './GatewayDirectInstallModal.js';
import { settingsStack, SettingField, SettingTwoColumn } from './SettingRow.js';
import {
  endpointKindLabelKey,
  resolveActiveRouteInfo,
  resolveGatewayStatusVisual,
  type GatewayRouteIconKind,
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
  mobileSheet?: boolean;
  relayBusy?: boolean;
  onSubModalBackChange?: (modalBack: { title: string; onBack: () => void; rightAction?: React.ReactNode } | null) => void;
  onRenameActionChange?: (action: React.ReactNode) => void;
  onBack: () => void;
  manualInstall?: React.ReactNode;
  onBindRelay: () => void;
  onOpenCloudLogin?: () => void;
  onOpenCredentials: () => void;
  onOpenRemoveConfirm: () => void;
  autoOpenDirectInstall?: boolean;
  onDirectInstallAutoOpened?: () => void;
  admittedRelayCount?: number;
  maxRelayGateways?: number;
  onToggleRelayAccess?: (nextEnabled: boolean) => void;
  onOpenRelayAccess?: () => void;
  actions: SettingsActions;
}

const normalizeEndpointUrl = (u?: string): string =>
  (u || '').trim().replace(/\/+$/, '').toLowerCase();

const VALID_ENDPOINT_SCHEME = /^(https?|wss?):\/\//i;
const LOOPBACK_ENDPOINT_REGEX = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(\/|$)/i;

function RouteTypeIcon({ kind }: { kind: GatewayRouteIconKind }): React.ReactElement {
  switch (kind) {
    case 'relay':
      return <Cloud size={17} aria-hidden="true" />;
    case 'lan':
      return <Wifi size={17} aria-hidden="true" />;
    case 'tailscale':
      return <Network size={17} aria-hidden="true" />;
    case 'public':
    default:
      return <Globe size={17} aria-hidden="true" />;
  }
}

/**
 * Level-2 Subpage: Unified management for one Gateway (Telemetry Hero, Explicit Name Save,
 * Multi-Address Direct URLs w/ Edit + Undo + Pinning, Route Policy, Cloud Relay link, Credentials, Remove).
 */
export function GatewayManageSubpage({
  gateway,
  cloudSignedIn,
  canRemove,
  showDefaultOption = false,
  hideBackHeader = false,
  mobileSheet = false,
  relayBusy = false,
  onSubModalBackChange,
  onRenameActionChange,
  onBack,
  manualInstall,
  onBindRelay,
  onOpenCloudLogin,
  onOpenCredentials,
  onOpenRemoveConfirm,
  autoOpenDirectInstall,
  onDirectInstallAutoOpened,
  admittedRelayCount,
  maxRelayGateways,
  onToggleRelayAccess,
  onOpenRelayAccess,
  actions,
}: GatewayManageSubpageProps): React.ReactElement {
  const density = mobileSheet || hideBackHeader ? 'mobile' : 'desktop';
  const [nameDraft, setNameDraft] = React.useState(gateway.name);
  const [savingName, setSavingName] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [probing, setProbing] = React.useState(false);
  const [probeNotice, setProbeNotice] = React.useState<'settings.gatewayProbeDone' | 'settings.gatewayProbeUnchanged' | null>(null);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [savedNotice, setSavedNotice] = React.useState(false);

  const [addAddrOpen, setAddAddrOpen] = React.useState(false);
  const [editingEpId, setEditingEpId] = React.useState<string | null>(null);
  const [addrKind, setAddrKind] = React.useState<RelayEndpointView['kind']>('lan');
  const [addrLabel, setAddrLabel] = React.useState('');
  const [addrUrl, setAddrUrl] = React.useState('');
  const [addrPinnedDraft, setAddrPinnedDraft] = React.useState(false);
  const [authNeeded, setAuthNeeded] = React.useState(false);
  const [addrUser, setAddrUser] = React.useState(gateway.username ?? '');
  const [addrPass, setAddrPass] = React.useState('');
  const [showAddrPass, setShowAddrPass] = React.useState(false);
  const [allowOfflineAddr, setAllowOfflineAddr] = React.useState(false);
  const [dialogError, setDialogError] = React.useState<string | null>(null);

  const [undoDelete, setUndoDelete] = React.useState<{
    endpoint: RelayEndpointView;
    prevEndpoints: readonly RelayEndpointView[];
    prevPolicy: RelayRoutePolicyView;
  } | null>(null);

  const [addressesOpen, setAddressesOpen] = React.useState(false);
  const [renameOpen, setRenameOpen] = React.useState(false);
  const [nameError, setNameError] = React.useState<string | null>(null);
  const nameRowRef = React.useRef<HTMLDivElement>(null);
  const savedNameRef = React.useRef(gateway.name);
  const undoTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyCmdTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pluginCmdCopied, setPluginCmdCopied] = React.useState(false);
  const [installView, setInstallView] = React.useState<'closed' | 'direct' | 'manual' | 'login'>('closed');

  const hasRelay = Boolean(
    gateway.hasRelay === true ||
      (gateway.hasRelay !== false && (gateway.routeKind === 'relay' || gateway.relayInstanceId)),
  );
  const relayAccess = evaluateGatewayRelayAccess({
    cloudSignedIn,
    hasRelay,
    relayEnabled: gateway.relayEnabled,
    status: gateway.status,
    activeRouteKind: gateway.activeRouteKind,
    routeKind: gateway.routeKind,
    url: gateway.url,
    activeEndpointUrl: gateway.activeEndpointUrl,
    pluginUpdate: gateway.pluginUpdate,
    hasDirectInstallAction: Boolean(actions.onStartDirectRelayInstall),
  });
  const canOpenDirectInstall = relayAccess.canDirectInstall;

  const handleTriggerBindRelay = React.useCallback((): void => {
    if (!mobileSheet && canOpenDirectInstall) setInstallView('direct');
    else if (!mobileSheet && manualInstall) setInstallView('manual');
    else onBindRelay();
  }, [mobileSheet, canOpenDirectInstall, manualInstall, onBindRelay]);

  React.useEffect(() => {
    if (autoOpenDirectInstall && !mobileSheet) {
      handleTriggerBindRelay();
      onDirectInstallAutoOpened?.();
    }
  }, [autoOpenDirectInstall, mobileSheet, handleTriggerBindRelay, onDirectInstallAutoOpened]);

  React.useEffect(() => {
    savedNameRef.current = gateway.name;
    setNameDraft(gateway.name);
  }, [gateway.id, gateway.name]);

  const wasEditing = React.useRef(false);
  React.useEffect(() => {
    if (wasEditing.current && !renameOpen) nameRowRef.current?.querySelector('button')?.focus();
    wasEditing.current = !mobileSheet && renameOpen;
  }, [mobileSheet, renameOpen]);

  React.useEffect(() => {
    setAddrUser(gateway.username ?? '');
  }, [gateway.id, gateway.username]);

  const mountedRef = React.useRef(true);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (undoTimerRef.current !== null) {
        clearTimeout(undoTimerRef.current);
        undoTimerRef.current = null;
      }
      if (copyCmdTimerRef.current !== null) {
        clearTimeout(copyCmdTimerRef.current);
        copyCmdTimerRef.current = null;
      }
    };
  }, []);

  const handleCopyPluginCmd = React.useCallback(
    async (cmd: string): Promise<void> => {
      let ok = false;
      try {
        if (actions.onCopy) {
          ok = await actions.onCopy(cmd);
        } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(cmd);
          ok = true;
        }
      } catch {
        // gate-degrade: clipboard API may reject outside secure context; keep feedback unchanged
        ok = false;
      }
      if (!mountedRef.current || !ok) return;
      setPluginCmdCopied(true);
      if (copyCmdTimerRef.current !== null) clearTimeout(copyCmdTimerRef.current);
      copyCmdTimerRef.current = setTimeout(() => {
        copyCmdTimerRef.current = null;
        if (mountedRef.current) setPluginCmdCopied(false);
      }, 1800);
    },
    [actions],
  );

  const closeAddrDialog = React.useCallback((): void => {
    setDialogError(null);
    setAuthNeeded(false);
    setAddrPass('');
    setShowAddrPass(false);
    setAllowOfflineAddr(false);
    setEditingEpId(null);
    setAddAddrOpen(false);
  }, []);

  const openAddRef = React.useRef<() => void>(() => {});
  React.useEffect(() => {
    if (!onSubModalBackChange) return;
    if (addAddrOpen) {
      onSubModalBackChange({
        title: editingEpId ? t('settings.gatewayEditAddressDialogTitle') : t('settings.gatewayAddressDialogTitle'),
        onBack: closeAddrDialog,
      });
    } else if (addressesOpen) {
      onSubModalBackChange({
        title: mobileSheet ? t('settings.gatewayMobileDirectAddrRow') : t('settings.gatewayAddressesHeading'),
        onBack: () => setAddressesOpen(false),
        ...(mobileSheet ? {
          rightAction: (
            <Button density="mobile" type="button" variant="ghost" size="icon-sm" className="hf-press" disabled={busy} aria-label={t('settings.gatewayAddressAddBtn')} data-testid="gateway-manage-add-address-btn" onClick={() => openAddRef.current()}>
              <Plus size={19} aria-hidden="true" />
            </Button>
          ),
        } : {}),
      });
    } else {
      onSubModalBackChange(null);
    }
    return () => onSubModalBackChange(null);
  }, [addAddrOpen, editingEpId, closeAddrDialog, onSubModalBackChange, addressesOpen, mobileSheet, busy]);

  React.useEffect(() => {
    if (!onRenameActionChange) return;
    if (mobileSheet && !addressesOpen) {
      onRenameActionChange(
        <Button
          density="mobile"
          type="button"
          variant="ghost"
          size="icon-sm"
          className="hf-press"
          aria-label={t('settings.gatewayRenameLabel')}
          data-testid="gateway-mobile-rename-btn"
          onClick={() => setRenameOpen(true)}
        >
          <Pencil size={18} aria-hidden="true" />
        </Button>,
      );
    } else {
      onRenameActionChange(null);
    }
    return () => onRenameActionChange(null);
  }, [onRenameActionChange, mobileSheet, addressesOpen]);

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
          name: gateway.name,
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

  const closeRename = (): void => {
    setRenameOpen(false);
    setNameError(null);
    setNameDraft(savedNameRef.current);
  };

  const handleSaveName = async (): Promise<void> => {
    if (savingName) return;
    const trimmed = nameDraft.trim();
    if (!trimmed) {
      if (!mobileSheet) setNameError(t('settings.gatewayNameRequired'));
      return;
    }
    if (trimmed === savedNameRef.current) {
      if (!mobileSheet) closeRename();
      return;
    }
    const reportError = mobileSheet ? setErrorMsg : setNameError;
    setSavingName(true);
    reportError(null);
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
          reportError(res.message || t('settings.saveFailed'));
          return;
        }
      } else if (cloudInstanceId && actions.onRelayRenameInstance) {
        const res = await actions.onRelayRenameInstance(cloudInstanceId, trimmed);
        if (!res.ok) {
          reportError(res.message || t('settings.cloudActionFailed'));
          return;
        }
      }
      savedNameRef.current = trimmed;
      if (mobileSheet) setSavedNotice(true);
      else closeRename();
    } catch (err) {
      reportError(err instanceof Error ? err.message : t('settings.saveFailed'));
    } finally {
      setSavingName(false);
    }
  };

  const handleNameChange = (nextVal: string): void => {
    setNameDraft(nextVal);
    setNameError(null);
    setSavedNotice(false);
  };

  const openAddAddressDialog = (): void => {
    setEditingEpId(null);
    setAddrKind('lan');
    setAddrLabel('');
    setAddrUrl('');
    setDialogError(null);
    setAuthNeeded(false);
    setAllowOfflineAddr(false);
    setAddrPass('');
    setShowAddrPass(false);
    setAddrUser(gateway.username ?? '');
    setAddrPinnedDraft(false);
    setAddAddrOpen(true);
  };

  const openEditAddressDialog = (ep: RelayEndpointView): void => {
    setEditingEpId(ep.id);
    setAddrKind(ep.kind);
    setAddrLabel(ep.label ?? '');
    setAddrUrl(ep.url);
    setDialogError(null);
    setAuthNeeded(false);
    setAllowOfflineAddr(false);
    setAddrPass('');
    setShowAddrPass(false);
    setAddrUser(gateway.username ?? '');
    setAddrPinnedDraft(gateway.routePolicy === `pinned:${ep.id}`);
    setAddAddrOpen(true);
  };
  openAddRef.current = openAddAddressDialog;

  const submitAddress = async (allowOffline = false): Promise<void> => {
    if (busy) return;
    const raw = addrUrl.trim();
    if (!raw) return;
    if (!VALID_ENDPOINT_SCHEME.test(raw)) {
      setDialogError(t('settings.gatewayValidationUrlScheme'));
      return;
    }
    const cleanUrl = (detectWebsocketScheme(raw) ? convertWsToHttpUrl(raw) : raw).replace(/\/+$/, '');
    const normalized = normalizeEndpointUrl(cleanUrl);
    const hasDuplicate = directEndpoints.some(
      (ep) => ep.id !== editingEpId && normalizeEndpointUrl(ep.url) === normalized,
    );
    if (hasDuplicate) {
      setDialogError(t('settings.gatewayAddressDuplicateErr'));
      return;
    }

    setBusy(true);
    setDialogError(null);
    try {
      const effectiveUser = (authNeeded ? addrUser.trim() : '') || gateway.username || '';
      const effectivePass = authNeeded ? addrPass : '';
      if (!allowOffline && actions.onTestGatewayInstance) {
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
            setAllowOfflineAddr(false);
          } else {
            setAllowOfflineAddr(true);
          }
          setDialogError(probe.message || t('settings.testFailed'));
          return;
        }
      }

      const nextEndpoints: RelayEndpointView[] = editingEpId
        ? directEndpoints.map((ep) =>
            ep.id === editingEpId
              ? {
                  ...ep,
                  kind: addrKind,
                  url: cleanUrl,
                  ...(addrLabel.trim() ? { label: addrLabel.trim() } : { label: undefined }),
                }
              : ep,
          )
        : [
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
      const prevPolicy = gateway.routePolicy ?? 'auto';
      const nextPolicy: RelayRoutePolicyView =
        mobileSheet && editingEpId
          ? addrPinnedDraft
            ? (`pinned:${editingEpId}` as RelayRoutePolicyView)
            : prevPolicy === `pinned:${editingEpId}`
              ? 'auto'
              : prevPolicy
          : prevPolicy;
      const res = await persistEndpointsAndPolicy(nextEndpoints, nextPolicy, credsOverride);
      if (res.ok) {
        setAddrUrl('');
        setAddrLabel('');
        closeAddrDialog();
      } else {
        setDialogError(res.message || t('settings.saveFailed'));
      }
    } catch (err) {
      setAllowOfflineAddr(true);
      setDialogError(err instanceof Error ? err.message : t('settings.testFailed'));
    } finally {
      setBusy(false);
    }
  };

  const handleAddAddressSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    await submitAddress(false);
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

  const handleRemoveAddress = async (ep: RelayEndpointView): Promise<void> => {
    if (directEndpoints.length <= 1 && !hasRelay) return;
    const prevEndpoints = [...directEndpoints];
    const prevPolicy = gateway.routePolicy ?? 'auto';
    const nextEndpoints = directEndpoints.filter((e) => e.id !== ep.id);
    const nextPolicy = prevPolicy === `pinned:${ep.id}` ? 'auto' : prevPolicy;
    const res = await persistEndpointsAndPolicy(nextEndpoints, nextPolicy);
    if (res.ok) {
      if (undoTimerRef.current !== null) {
        clearTimeout(undoTimerRef.current);
      }
      setUndoDelete({ endpoint: ep, prevEndpoints, prevPolicy });
      undoTimerRef.current = setTimeout(() => {
        undoTimerRef.current = null;
        setUndoDelete(null);
      }, 5000);
    }
  };

  const handleUndoRemoveAddress = async (): Promise<void> => {
    if (!undoDelete || busy) return;
    const snapshot = undoDelete;
    if (undoTimerRef.current !== null) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    setUndoDelete(null);
    await persistEndpointsAndPolicy(snapshot.prevEndpoints, snapshot.prevPolicy);
  };

  const handleReprobe = async (): Promise<void> => {
    if (!actions.onReprobeGatewayRoutes || probing) return;
    setProbing(true);
    setProbeNotice(null);
    setErrorMsg(null);
    try {
      const switched = await actions.onReprobeGatewayRoutes(gateway.id);
      setProbeNotice(switched === false ? 'settings.gatewayProbeUnchanged' : 'settings.gatewayProbeDone');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('settings.loadFailed'));
    } finally {
      setProbing(false);
    }
  };

  const canRename = Boolean(actions.onUpdateGateway || (cloudInstanceId && actions.onRelayRenameInstance));
  const canSetDefault = showDefaultOption && Boolean(actions.onSetDefaultGateway);
  const isEnabled = gateway.enabled !== false;
  const connected = isEnabled && gateway.status === 'connected';
  React.useEffect(() => {
    if (!connected) setProbeNotice(null);
  }, [connected]);
  const activeRouteInfo = resolveActiveRouteInfo(gateway);
  const activeRouteLabel = activeRouteInfo.customLabel ?? t(activeRouteInfo.labelKey);
  const effectiveStatus = isEnabled ? gateway.status : 'disabled';
  const statusVisual = resolveGatewayStatusVisual(effectiveStatus);
  const statusText = !isEnabled
    ? t('settings.gatewayStatusDisabled')
    : gateway.status === 'connected'
      ? `${t('settings.gatewayConnected')} · ${activeRouteLabel}`
      : t(statusVisual.labelKey);

  const normalizedPolicy =
    gateway.routePolicy === 'direct-only' || gateway.routePolicy === 'relay-only'
      ? gateway.routePolicy
      : 'auto';
  const policyDescKey =
    normalizedPolicy === 'direct-only'
      ? 'settings.gatewayRoutePolicyDescDirect'
      : normalizedPolicy === 'relay-only'
        ? 'settings.gatewayRoutePolicyDescRelay'
        : 'settings.gatewayRoutePolicyDescAuto';
  const formattedVersion = gateway.version
    ? gateway.version.startsWith('v')
      ? gateway.version
      : `v${gateway.version}`
    : '—';
  const isAddrCleartext =
    addrUrl.trim() &&
    /^http:\/\//i.test(addrUrl.trim()) &&
    addrKind === 'public' &&
    !LOOPBACK_ENDPOINT_REGEX.test(addrUrl.trim());

  const squircleCls =
    !isEnabled
      ? 'hf-gw-squircle'
      : activeRouteInfo.iconKind === 'relay'
        ? 'hf-gw-squircle badge-tint-cloud'
        : gateway.status === 'connected'
          ? 'hf-gw-squircle hf-gw-squircle--connected'
          : gateway.status === 'auth_error'
            ? 'hf-gw-squircle hf-gw-squircle--error'
            : 'hf-gw-squircle';

  const pluginInitialChecking = !gateway.pluginUpdate?.installed && gateway.pluginUpdate?.phase === 'checking';
  const missingLabel = resolveMissingPluginLabel(gateway.pluginUpdate);
  const pluginSummary = (() => {
    const pu = gateway.pluginUpdate;
    if (!pu?.installed) return null;
    const currentLabel = formatPluginVersionOrRef(
      pu.currentVersion ?? pu.currentSha,
      t('settings.pluginUpdateUnknownVersion'),
    );
    const targetRaw = pu.updateTarget ?? pu.latestVersion ?? pu.latestSha;
    const targetLabel = formatPluginVersionOrRef(targetRaw, currentLabel);
    const pluginBusy = pu.phase === 'checking' || pu.phase === 'updating' || pu.phase === 'restarting' || pu.phase === 'reconnecting';
    const manualCmd = pu.manualCommand || resolveManualPluginUpdateCommand({ provenanceClass: pu.provenanceClass, reason: pu.reason, pinnedSha: targetRaw, restartOnly: pu.phase === 'restart_manual_required' });
    const badgeVariant: 'default' | 'secondary' | 'outline' | 'destructive' = pu.phase === 'scan_blocked' || pu.phase === 'failed' ? 'destructive' : pu.phase === 'up_to_date' || pu.phase === 'updated' ? 'outline' : 'secondary';
    const STATUS_KEYS: Record<typeof pu.phase, string> = {
      idle: 'settings.pluginUpdateStatusInstalled', available: 'settings.pluginUpdateStatusAvailable', checking: 'settings.pluginUpdateStatusChecking',
      updating: 'settings.pluginUpdateStatusUpdating', restarting: 'settings.pluginUpdateStatusRestarting', reconnecting: 'settings.pluginUpdateStatusReconnecting',
      updated: 'settings.pluginUpdateStatusUpdated', restart_manual_required: 'settings.pluginUpdateStatusRestartManual',
      manual_required: 'settings.pluginUpdateStatusManualRequired', consent_required: 'settings.pluginUpdateStatusConsentRequired',
      scan_caution: 'settings.pluginUpdateStatusScanCaution', scan_blocked: 'settings.pluginUpdateStatusScanBlocked',
      failed: 'settings.pluginUpdateStatusFailed', up_to_date: 'settings.pluginUpdateStatusUpToDate',
    };
    const statusText = t(STATUS_KEYS[pu.phase] as Parameters<typeof t>[0], { target: targetLabel });
    const showManualStrip = pu.phase === 'manual_required' || pu.phase === 'restart_manual_required' || (pu.phase === 'failed' && !pu.autoUpdateSupported);
    const showErrorStrip = pu.phase === 'scan_blocked' || (pu.phase === 'failed' && pu.autoUpdateSupported);
    const manualHint =
      pu.phase === 'restart_manual_required'
        ? pu.errorMessage || t('settings.pluginUpdateRestartManualHint')
        : pu.needsFixing === 'min_hermes' || pu.minHermes
          ? t('settings.pluginUpdateHintMinHermes', { version: pu.minHermes || '' })
          : pu.provenanceClass === 'manual'
            ? t('settings.pluginUpdateHintManual')
            : pu.provenanceClass === 'self_cloned'
              ? pu.reason && /linked to/i.test(pu.reason)
                ? pu.reason
                : t('settings.pluginUpdateHintSelfCloned')
              : pu.provenanceClass === 'pinned'
                ? t('settings.pluginUpdateHintPinned', { ref: formatPluginVersionOrRef(pu.currentSha, currentLabel) })
                : pu.needsFixing
                  ? pu.reason || pu.needsFixing
                  : t('settings.pluginUpdateHintLegacy');
    const versionHint =
      pu.updateAvailable && targetRaw
        ? t('settings.pluginUpdateVersionTransition', { current: currentLabel, latest: targetLabel })
        : currentLabel;
    const isActionablePhase =
      Boolean(pu.updateAvailable) ||
      pluginBusy ||
      pu.phase === 'updated' ||
      showManualStrip ||
      showErrorStrip;
    const pluginSize = density === 'mobile' ? 'action' : 'xs';
    const showCheck = hasRelay || !cloudSignedIn || isActionablePhase || density === 'mobile';
    const actionButtons = (
      <div className="flex flex-wrap items-center gap-3">
        {relayAccess.needsPluginInstallOrBind && cloudSignedIn ? (
          <Button density={density} type="button" variant="outline" size={pluginSize} disabled={pluginBusy} data-testid="gateway-plugin-bind-btn" onClick={handleTriggerBindRelay}>
            <span>{t(canOpenDirectInstall ? 'settings.gatewayDesktopPluginCtaBind' : 'settings.gatewayMobileRelayGuideStep2BindCta')}</span>
          </Button>
        ) : null}
        {showCheck && <Button density={density} type="button" variant="outline" size={pluginSize} disabled={pluginBusy} data-testid="gateway-plugin-check-btn" onClick={() => void actions.onCheckGatewayPluginUpdate?.(gateway.id, { force: true })}>
          <RefreshCw size={12} className={pu.phase === 'checking' ? 'animate-spin' : undefined} aria-hidden="true" />
          <span>{pu.phase === 'checking' ? t('settings.pluginUpdateStatusChecking') : t('settings.pluginUpdateBtnCheck')}</span>
        </Button>}
        {pu.phase === 'restart_manual_required' ? (
          <Button density={density} type="button" variant="default" size={pluginSize} disabled={pluginBusy} data-testid="gateway-plugin-restart-btn" onClick={() => void actions.onRestartGatewayAfterPluginUpdate?.(gateway.id)}>
            <RefreshCw size={12} aria-hidden="true" />
            <span>{t('settings.pluginUpdateBtnRestart')}</span>
          </Button>
        ) : (pu.updateAvailable || pluginBusy || pu.phase === 'failed') && pu.autoUpdateSupported ? (
          <Button density={density} type="button" variant="default" size={pluginSize} disabled={pluginBusy} data-testid="gateway-plugin-update-btn" onClick={() => void actions.onUpdateGatewayPlugin?.(gateway.id)}>
            <Download size={12} aria-hidden="true" />
            <span>{pluginBusy ? statusText : t('settings.pluginUpdateBtnUpdate')}</span>
          </Button>
        ) : null}
      </div>
    );
    const isPluginUpdatingActive = pu.phase === 'updating' || pu.phase === 'restarting' || pu.phase === 'reconnecting';
    const stripNode = isPluginUpdatingActive ? (
      <div
        role="status"
        data-testid="gateway-plugin-update-keepalive-notice"
        className="flex items-start gap-2 rounded-card border border-warning/25 bg-warning/10 px-3 py-2 text-aux font-normal leading-5 text-foreground"
      >
        <span className="inline-flex h-5 shrink-0 items-center text-warning" aria-hidden="true">
          <AlertTriangle size={14} className="text-warning" />
        </span>
        <span className="min-w-0 break-words">
          {t(
            density === 'mobile'
              ? 'settings.pluginUpdateKeepAliveNoticeMobile'
              : 'settings.pluginUpdateKeepAliveNoticeDesktop',
          )}
        </span>
      </div>
    ) : showManualStrip || showErrorStrip ? (
      <InlineStrip
        testId={showErrorStrip ? 'gateway-plugin-error-strip' : 'gateway-plugin-manual-strip'}
        surface="raised"
        title={showErrorStrip ? (pu.phase === 'scan_blocked' ? t('settings.pluginUpdateScanBlockedTitle') : t('settings.pluginUpdateStatusFailed')) : statusText}
        titleId={showErrorStrip ? 'gateway-plugin-error-title' : 'gateway-plugin-manual-title'}
        hint={showErrorStrip ? pu.errorMessage || t('settings.pluginUpdateFailedGeneric') : manualHint}
      >
        {pu.phase === 'scan_blocked' ? (
          (pu.scanFindings?.length ?? 0) > 0 ? (
            <ul data-testid="gateway-plugin-scan-findings" className="flex flex-col gap-2 text-caption text-foreground">
              {pu.scanFindings!.map((finding, idx) => (
                <li key={`${finding.code ?? 'finding'}-${idx}`} className="rounded-card border border-border-subtle bg-card px-3 py-2">
                  <div className="font-semibold">
                    {finding.severity ? `${finding.severity} · ` : ''}{finding.category ?? finding.code ?? 'Notice'}
                    {finding.path ? ` · ${finding.path}${finding.line ? `:${finding.line}` : ''}` : ''}
                  </div>
                  <p className="mt-1 text-muted-foreground">{finding.message}</p>
                </li>
              ))}
            </ul>
          ) : null
        ) : (
          <>
            <code data-testid="gateway-plugin-manual-cmd" className="block overflow-x-auto rounded-card border border-border-subtle bg-card px-3 py-2 font-code text-caption text-foreground select-all">
              {manualCmd}
            </code>
            <div className="flex flex-wrap items-center gap-3">
              <Button density={density} type="button" variant="outline" size={pluginSize} data-testid="gateway-plugin-copy-cmd-btn" onClick={() => void handleCopyPluginCmd(manualCmd)}>
                {pluginCmdCopied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                <span>{pluginCmdCopied ? t('settings.pluginUpdateBtnCopied') : t('settings.pluginUpdateBtnCopy')}</span>
              </Button>
            </div>
          </>
        )}
      </InlineStrip>
    ) : null;
    const mobileBadge = <Badge variant={badgeVariant} data-testid="gateway-plugin-status-badge">{statusText}</Badge>;
    const mobileInlineSlot = isActionablePhase ? (
      <div className="flex flex-col gap-3 rounded-panel border border-border-subtle bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-code text-aux text-muted-foreground">{versionHint}</span>
          {mobileBadge}
        </div>
        {actionButtons}
        {stripNode}
      </div>
    ) : null;
    return {
      currentLabel,
      versionHint,
      badgeVariant,
      statusText,
      pluginBusy,
      actionButtons,
      stripNode,
      mobileBadge,
      mobileInlineSlot,
    };
  })();

  return (
    <div className={settingsStack(density) + ' pb-6'} data-testid={`gateway-manage-subpage-${gateway.id}`}>
      {hideBackHeader ? null : (
        <div className="flex items-center gap-2 border-b border-border-subtle pb-3">
          <Button
            density={density}
            type="button"
            variant="ghost"
            size="sm"
            className="hf-press shrink-0 whitespace-nowrap sm:-ml-2"
            data-testid="gateway-subpage-back-btn"
            onClick={onBack}
          >
            <ChevronLeft size={14} aria-hidden="true" />
            <span>{t('settings.gatewayBackToList')}</span>
          </Button>
          <span className="min-w-0 truncate text-aux font-medium text-foreground" title={gateway.name}>/ {gateway.name}</span>
        </div>
      )}

      {mobileSheet && addAddrOpen ? (
        <MobileDirectAddressFormPage
          editingEp={editingEpId ? directEndpoints.find((ep) => ep.id === editingEpId) ?? null : null}
          addrKind={addrKind} addrUrl={addrUrl} addrLabel={addrLabel} addrUser={addrUser} addrPass={addrPass}
          showAddrPass={showAddrPass} authNeeded={authNeeded} allowOfflineAddr={allowOfflineAddr}
          isAddrCleartext={Boolean(isAddrCleartext)} dialogError={dialogError} busy={busy}
          canPinRoute={directEndpoints.length > 1 || hasRelay} addrPinnedDraft={addrPinnedDraft}
          disableDelete={busy || (directEndpoints.length <= 1 && !hasRelay)}
          onAddrKindChange={setAddrKind}
          onAddrUrlChange={(val) => { setAddrUrl(val); setDialogError(null); setAllowOfflineAddr(false); }}
          onAddrLabelChange={setAddrLabel}
          onAddrUserChange={(val) => { setAddrUser(val); setDialogError(null); }}
          onAddrPassChange={(val) => { setAddrPass(val); setDialogError(null); }}
          onToggleShowPass={() => setShowAddrPass((prev) => !prev)}
          onPinnedDraftChange={setAddrPinnedDraft}
          onSubmit={(e) => void handleAddAddressSubmit(e)}
          onSaveOffline={() => void submitAddress(true)}
          onDeleteEditing={() => {
            const ep = directEndpoints.find((e) => e.id === editingEpId);
            if (!ep) return;
            void handleRemoveAddress(ep).then(() => closeAddrDialog());
          }}
        />
      ) : mobileSheet && addressesOpen ? (
        <MobileDirectAddressesPage
          hasRelay={hasRelay} isConnected={gateway.status === 'connected'} isEnabled={isEnabled}
          activeEndpointUrl={gateway.activeEndpointUrl || gateway.url} activeRouteKind={gateway.activeRouteKind}
          directEndpoints={directEndpoints} routePolicy={gateway.routePolicy ?? 'auto'}
          busy={busy}
          hasHeaderHost={Boolean(onSubModalBackChange)} undoDelete={undoDelete}
          normalizeUrl={normalizeEndpointUrl}
          onUndoDelete={() => void handleUndoRemoveAddress()}
          onAddAddress={openAddAddressDialog}
          onEditAddress={openEditAddressDialog}
        />
      ) : mobileSheet ? (
        <MobileGatewayManageView
          gateway={gateway}
          cloudSignedIn={cloudSignedIn}
          canRemove={canRemove}
          showDefaultOption={showDefaultOption}
          relayBusy={relayBusy}
          hasRelay={hasRelay}
          directEndpointCount={directEndpoints.length}
          routePolicy={gateway.routePolicy ?? 'auto'}
          normalizedPolicy={normalizedPolicy}
          policyDescKey={policyDescKey}
          formattedVersion={formattedVersion}
          isEnabled={isEnabled}
          probing={probing}
          probeNotice={probeNotice && t(probeNotice)}
          busy={busy}
          nameDraft={nameDraft}
          savingName={savingName}
          savedNotice={savedNotice}
          renameOpen={renameOpen}
          showInlineRenameFallback={!onRenameActionChange}
          pluginSummaryLabel={pluginSummary?.currentLabel ?? missingLabel}
          pluginInlineSlot={pluginSummary?.mobileInlineSlot ?? null}
          pluginSheetStatusBadge={pluginSummary?.mobileBadge ?? null}
          pluginChecking={Boolean(pluginSummary?.pluginBusy || pluginInitialChecking)}
          onRenameOpenChange={setRenameOpen}
          onNameDraftChange={handleNameChange}
          onSaveName={() => handleSaveName()}
          onChangePolicy={(policy) => void persistEndpointsAndPolicy(directEndpoints, policy)}
          onOpenAddresses={() => setAddressesOpen(true)}
          onOpenCredentials={onOpenCredentials}
          onOpenRemoveConfirm={onOpenRemoveConfirm}
          manualInstall={manualInstall}
          onBindRelay={onBindRelay}
          onOpenCloudLogin={onOpenCloudLogin}
          autoOpenDirectInstall={autoOpenDirectInstall}
          onDirectInstallAutoOpened={onDirectInstallAutoOpened}
          admittedRelayCount={admittedRelayCount}
          maxRelayGateways={maxRelayGateways}
          onToggleRelayAccess={onToggleRelayAccess}
          onOpenRelayAccess={onOpenRelayAccess}
          onReprobe={handleReprobe}
          onSetDefault={handleSetDefault}
          onError={setErrorMsg}
          actions={actions}
        />
      ) : null}

      {!mobileSheet && !addressesOpen && <>
      {/* Telemetry Summary Hero Card */}
      <section
        data-testid={`gateway-manage-telemetry-${gateway.id}`}
        className="flex flex-col gap-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 flex-1 basis-56 items-center gap-3">
            <span className={squircleCls}>
              <RouteTypeIcon kind={activeRouteInfo.iconKind} />
              <span
                className={`hf-gw-status-dot ${statusVisual.dotClass}${
                  statusVisual.dotPulse && isEnabled ? ' hf-gw-status-dot--pulse' : ''
                }`}
                aria-hidden="true"
              />
            </span>
            <div className="flex min-w-0 flex-1 flex-col" ref={nameRowRef}>
              {renameOpen ? (
                <div
                  data-gateway-name-editor=""
                  className="flex min-w-0 items-center gap-1"
                  onKeyDown={(event) => {
                    if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.keyCode === 229) return;
                    event.preventDefault();
                    event.stopPropagation();
                    if (!savingName) closeRename();
                  }}
                >
                  <Input
                    density={density}
                    size="xs"
                    autoFocus
                    autoComplete="off"
                    aria-label={t('settings.gatewayRenameLabel')}
                    aria-invalid={Boolean(nameError)}
                    aria-describedby={nameError ? 'gateway-manage-name-error' : undefined}
                    data-testid="gateway-manage-name-input"
                    value={nameDraft}
                    readOnly={savingName}
                    onFocus={(event) => event.currentTarget.select()}
                    onChange={(event) => handleNameChange(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return;
                      event.preventDefault();
                      void handleSaveName();
                    }}
                    className="min-w-0 max-w-56"
                  />
                  <Button
                    density={density} type="button" variant="ghost" size="icon-xs" className="shrink-0"
                    aria-label={t(savingName ? 'settings.gatewaySavingNameBtn' : 'settings.gatewaySaveNameBtn')}
                    title={t('settings.gatewaySaveNameBtn')}
                    data-testid="gateway-manage-name-save-btn"
                    disabled={savingName} onClick={handleSaveName}
                  >
                    <Check size={14} aria-hidden="true" />
                  </Button>
                  <Button
                    density={density} type="button" variant="ghost" size="icon-xs" className="shrink-0"
                    aria-label={t('settings.cancel')} title={t('settings.cancel')}
                    data-testid="gateway-manage-name-cancel-btn"
                    disabled={savingName} onClick={closeRename}
                  >
                    <X size={14} aria-hidden="true" />
                  </Button>
                </div>
              ) : (
                <div className="flex min-w-0 items-center gap-1">
                  <h2 className="truncate text-title font-semibold text-foreground" data-testid="gateway-manage-name" title={gateway.name}>
                    {gateway.name}
                  </h2>
                  {canRename && (
                    <Button
                      density={density} type="button" variant="ghost" size="icon-xs" className="shrink-0"
                      aria-label={t('settings.gatewayRenameAction')} title={t('settings.gatewayRenameAction')}
                      data-testid="gateway-manage-name-edit-btn"
                      onClick={() => setRenameOpen(true)}
                    >
                      <Pencil size={14} aria-hidden="true" />
                    </Button>
                  )}
                </div>
              )}
              {nameError && (
                <span role="alert" id="gateway-manage-name-error" data-testid="gateway-manage-name-error" className="break-words text-aux text-destructive">
                  {nameError}
                </span>
              )}
              <span
                className={`text-aux ${
                  connected
                    ? 'font-medium text-success'
                    : gateway.status === 'auth_error' && isEnabled
                      ? 'font-medium text-destructive'
                      : 'text-muted-foreground'
                }`}
              >
                {statusText}
                {connected && gateway.activePopRegion && activeRouteInfo.isRelay ? ` (${gateway.activePopRegion})` : ''}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            {canSetDefault && (
              <div data-testid="gateway-manage-default-row" title={t('settings.gatewayDefaultHint')}>
                {gateway.isDefault ? (
                  <Badge variant="info" data-testid="gateway-manage-is-default">
                    <Star size={13} fill="currentColor" aria-hidden="true" />
                    {t('settings.gatewayDefaultLabel')}
                  </Badge>
                ) : (
                  <Button
                    density={density} type="button" variant="outline" size="xs"
                    disabled={busy} data-testid="gateway-manage-set-default-btn"
                    onClick={handleSetDefault}
                  >
                    <Star size={14} aria-hidden="true" />
                    {t('settings.gatewaySetDefaultBtn')}
                  </Button>
                )}
              </div>
            )}
            {actions.onToggleGatewayEnabled && (
              <div className="flex items-center gap-2" data-testid="gateway-manage-enable-row">
                {canSetDefault && <span aria-hidden="true" className="mr-2 h-4 border-l border-border" />}
                <span className="text-body text-foreground">{t('settings.gatewayEnabledLabel')}</span>
                <Switch
                  density={density}
                  checked={isEnabled}
                  disabled={gateway.status === 'connecting'}
                  aria-label={`${t('settings.gatewayEnabledLabel')} ${gateway.name}`}
                  data-testid="gateway-manage-enable-switch"
                  onCheckedChange={(checked) => actions.onToggleGatewayEnabled?.(gateway.id, checked)}
                />
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4 border-y border-border-subtle py-4" data-testid="gateway-manage-metrics">
          <div className="grid min-w-0 flex-1 basis-96 grid-cols-4 gap-3">
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-caption text-muted-foreground">{t('settings.gatewayTelemetryRoute')}</span>
              <span className="truncate text-aux font-medium text-foreground">
                {connected ? activeRouteLabel : '—'}
              </span>
            </div>
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-caption text-muted-foreground">{t('settings.gatewayTelemetryLatency')}</span>
              <span className="font-code text-aux font-medium tabular-nums text-foreground">
                {connected && typeof gateway.latencyMs === 'number'
                  ? `${gateway.latencyMs} ms`
                  : '—'}
              </span>
            </div>
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-caption text-muted-foreground">{t('settings.gatewayTelemetryVersion')}</span>
              <span className="truncate font-code text-aux font-medium text-foreground">{connected ? formattedVersion : '—'}</span>
            </div>
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-caption text-muted-foreground">{t('settings.gatewayMobilePluginRow')}</span>
              <span className="truncate font-code text-aux font-medium text-foreground">
                {pluginSummary
                  ? hasRelay
                    ? pluginSummary.currentLabel
                    : `${pluginSummary.currentLabel} · ${t('settings.gatewayMobilePluginUnbound')}`
                  : missingLabel}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {actions.onReprobeGatewayRoutes ? (
              <Button
                density={density}
                type="button"
                variant="outline"
                size="xs"
                className="hf-press"
                disabled={probing || !connected}
                data-testid="gateway-manage-reprobe-btn"
                onClick={handleReprobe}
              >
                <RefreshCw size={12} className={probing ? 'animate-spin' : undefined} aria-hidden="true" />
                <span>{t('settings.gatewayProbeBtn')}</span>
              </Button>
            ) : null}
            {connected && actions.onDisconnectGatewayInstance ? (
              <Button
                density={density}
                type="button"
                variant="outline"
                size="xs"
                className="hf-press"
                data-testid="gateway-manage-disconnect-btn"
                onClick={() => actions.onDisconnectGatewayInstance?.(gateway.id)}
              >
                {t('settings.gatewayDisconnectBtn')}
              </Button>
            ) : isEnabled && gateway.status === 'auth_error' ? (
              isRelayQuotaExceededError(gateway.error) && actions.onConnectGatewayInstance ? (
                <Button
                  density={density}
                  type="button"
                  variant="outline"
                  size="xs"
                  className="hf-press"
                  data-testid="gateway-manage-reconnect-btn"
                  onClick={() => void actions.onConnectGatewayInstance?.(gateway.id)}
                >
                  {t('settings.gatewayReconnectBtn')}
                </Button>
              ) : isRelayDeviceIdentityError(gateway.error) && actions.onRelayReauthorizeDevice ? (
                <Button
                  density={density}
                  type="button"
                  variant="default"
                  size="xs"
                  className="hf-press"
                  disabled={Boolean(relayBusy)}
                  data-testid="relay-reauthorize-device-btn"
                  onClick={async () => {
                    setErrorMsg(null);
                    const res = await actions.onRelayReauthorizeDevice?.();
                    if (res && !res.ok) {
                      setErrorMsg(res.message || t('settings.cloudActionFailed'));
                    }
                  }}
                >
                  {relayBusy ? t('settings.cloudDeviceReauthorizingBtn') : t('settings.cloudDeviceReauthorizeBtn')}
                </Button>
              ) : (
                <Button
                  density={density}
                  type="button"
                  variant="default"
                  size="xs"
                  className="hf-press"
                  onClick={onOpenCredentials}
                >
                  {t('settings.gatewayEnterCredentials')}
                </Button>
              )
            ) : !connected && actions.onConnectGatewayInstance ? (
              <Button
                density={density}
                type="button"
                variant="outline"
                size="xs"
                className="hf-press"
                disabled={!isEnabled || gateway.status === 'connecting'}
                data-testid="gateway-manage-reconnect-btn"
                onClick={() => void actions.onConnectGatewayInstance?.(gateway.id)}
              >
                {t('settings.gatewayReconnectBtn')}
              </Button>
            ) : null}
          </div>
        </div>

        {connected && probeNotice ? (
          <p role="status" data-testid="gateway-manage-probe-notice" className="text-aux text-muted-foreground">{t(probeNotice)}</p>
        ) : null}
      </section>

      </>}
      {!mobileSheet ? (
        <GatewayRouteSection
          gateway={gateway}
          density={density}
          cloudSignedIn={cloudSignedIn}
          hasRelay={hasRelay}
          isEnabled={isEnabled}
          busy={busy}
          directEndpoints={directEndpoints}
          normalizedPolicy={normalizedPolicy}
          policyDescKey={policyDescKey}
          canInstallDirectly={canOpenDirectInstall}
          undoDelete={undoDelete}
          normalizeUrl={normalizeEndpointUrl}
          onChangePolicy={(policy) => void persistEndpointsAndPolicy(directEndpoints, policy)}
          onAddAddress={openAddAddressDialog}
          onEditAddress={openEditAddressDialog}
          onRemoveAddress={(ep) => void handleRemoveAddress(ep)}
          onUndoRemoveAddress={() => void handleUndoRemoveAddress()}
          onBindRelay={handleTriggerBindRelay}
          onOpenCloudLogin={onOpenCloudLogin ? () => setInstallView('login') : undefined}
          admittedRelayCount={admittedRelayCount}
          maxRelayGateways={maxRelayGateways}
          onToggleRelayAccess={onToggleRelayAccess}
          onOpenRelayAccess={onOpenRelayAccess}
        />
      ) : null}
      {!mobileSheet && !addressesOpen && <>
      {pluginSummary ? (
        <GatewayPluginSection
          summary={pluginSummary}
          hideBackHeader={hideBackHeader}
          compactSingleRow
          titleKey="settings.gatewayMobilePluginRow"
          hintKey={hasRelay
            ? directEndpoints.length ? 'settings.gatewayHybridHint' : 'settings.gatewayCloudOnlyHint'
            : canOpenDirectInstall ? 'settings.gatewayDesktopPluginHintUnbound' : 'settings.pluginUpdateHint'}
        />
      ) : (
        <GatewayPluginMissingSection
          hideBackHeader={hideBackHeader}
          density={density}
          gatewayId={gateway.id}
          connected={connected}
          hasRelay={hasRelay}
          cloudSignedIn={cloudSignedIn}
          canOpenDirectInstall={canOpenDirectInstall}
          pluginUpdate={gateway.pluginUpdate}
          onCheck={actions.onCheckGatewayPluginUpdate}
          onOpenLogin={onOpenCloudLogin ? () => setInstallView('login') : undefined}
          onInstall={handleTriggerBindRelay}
        />
      )}

      {/* Credentials */}
      <section className="flex flex-col gap-3 border-t border-border-subtle pt-4">
        <div className="flex flex-col gap-1">
          <span className="text-aux font-semibold text-foreground">
            {t('settings.gatewayCredentialsSection')}
          </span>
          <p className="text-caption text-muted-foreground">{t('settings.onboardLocalCredNotice')}</p>
        </div>
        <div className="flex flex-col gap-4">

          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="break-words text-body font-medium text-foreground">
                {gateway.username
                  ? `${t('settings.gatewayUsername')}: ${gateway.username}`
                  : t('settings.gatewayCredentialsUserLabel')}
              </span>
              <span className="text-caption text-muted-foreground">
                {gateway.hasStoredPassword
                  ? t('settings.gatewayPasswordSaved')
                  : t('gateway.onboardingOptionalPlaceholder')}
              </span>
            </div>
            <Button
              density={density}
              type="button"
              variant="outline"
              size="xs"
              className="hf-press shrink-0"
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
        <div className="border-t border-border-subtle pt-4 sm:flex sm:justify-end">
          <Button
            density={density}
            type="button"
            variant="destructive"
            size="sm"
            fullWidth
            className={density === 'mobile' ? 'hf-press' : 'hf-press sm:w-auto'}
            data-testid="gateway-manage-remove-btn"
            onClick={onOpenRemoveConfirm}
          >
            <Trash2 size={13} aria-hidden="true" />
            <span>{hasRelay ? t('settings.cloudInstanceUnbindBtn') : t('settings.gatewayRemoveSectionBtn')}</span>
          </Button>
        </div>
      ) : null}

      </>}
      {errorMsg ? <p className="text-caption text-destructive">{errorMsg}</p> : null}

      {!mobileSheet ? (
      <ModalShell
        open={addAddrOpen}
        onOpenChange={(next) => { if (!busy && !next) closeAddrDialog(); }}
        portal={false} mobileSheet={false} size="md" maxHeight="none" scrollableBody={false} showClose={false}
        data-testid="gateway-add-address-dialog"
        title={editingEpId ? t('settings.gatewayEditAddressDialogTitle') : t('settings.gatewayAddressDialogTitle')}
        description={t('settings.gatewayAddressesHint')}
        onSubmit={(e) => void handleAddAddressSubmit(e)}
        footer={
          <>
            <Button density="desktop" type="button" variant="ghost" size="sm" disabled={busy} onClick={closeAddrDialog}>
              {t('settings.cancel')}
            </Button>
            {allowOfflineAddr ? (
              <Button density="desktop" type="button" variant="outline" size="sm" disabled={busy || !addrUrl.trim()} data-testid="gateway-add-addr-save-offline-btn" onClick={() => void submitAddress(true)}>
                {t('settings.gatewaySaveOfflineBtn')}
              </Button>
            ) : null}
            <Button density="desktop" type="submit" size="sm" disabled={busy || !addrUrl.trim()} data-testid="gateway-add-addr-submit-btn">
              {busy ? t('gateway.onboardingConnecting') : t('settings.gatewaySaveBtn')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <div className="min-w-0 max-w-full overflow-x-auto">
            <SegmentedControl
              density="desktop" variant="compact" ariaLabel={t('settings.gatewayAddressDialogTitle')} value={addrKind}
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
            density="desktop" value={addrUrl} disabled={busy} placeholder={t('settings.cloudRouteAddPlaceholder')}
            data-testid="gateway-add-addr-url-input" className="font-code"
            onChange={(e) => { setAddrUrl(e.target.value); setDialogError(null); setAllowOfflineAddr(false); }}
          />
          {isAddrCleartext ? <p className="text-micro text-warning">{t('settings.gatewayCleartextWarning')}</p> : null}
          <Input
            density="desktop" value={addrLabel} disabled={busy} placeholder={t('settings.cloudRouteAddLabelPlaceholder')}
            onChange={(e) => setAddrLabel(e.target.value)}
          />
          {authNeeded ? (
            <SettingTwoColumn>
              <SettingField label={t('settings.gatewayUsername')} htmlFor="gateway-add-addr-username">
                <Input
                  density="desktop" id="gateway-add-addr-username" value={addrUser} disabled={busy}
                  placeholder={t('gateway.onboardingOptionalPlaceholder')} autoComplete="off"
                  data-testid="gateway-add-addr-username-input" className="font-code"
                  onChange={(e) => { setAddrUser(e.target.value); setDialogError(null); }}
                />
              </SettingField>
              <SettingField label={t('settings.gatewayPassword')} htmlFor="gateway-add-addr-password">
                <div className="hf-onboard-pass-wrap">
                  <Input
                    density="desktop" id="gateway-add-addr-password" type={showAddrPass ? 'text' : 'password'}
                    value={addrPass} disabled={busy} placeholder={t('gateway.onboardingOptionalPlaceholder')}
                    autoComplete="new-password" data-testid="gateway-add-addr-password-input" className="pr-9 font-code"
                    onChange={(e) => { setAddrPass(e.target.value); setDialogError(null); }}
                  />
                  <button
                    type="button" data-density="desktop" className="hf-onboard-pass-eye"
                    aria-label={showAddrPass ? t('settings.gatewayHidePassword') : t('settings.gatewayShowPassword')}
                    onClick={() => setShowAddrPass((prev) => !prev)}
                  >
                    {showAddrPass ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
                  </button>
                </div>
              </SettingField>
            </SettingTwoColumn>
          ) : null}
          {dialogError ? (
            <p role="alert" data-testid="gateway-add-addr-error" className="rounded-card border badge-tint-destructive px-3 py-2 text-aux">
              {dialogError}
            </p>
          ) : null}
        </div>
      </ModalShell>
      ) : null}

      <GatewayPluginUpdateDialogs
        gateway={gateway}
        density={density}
        mobileSheet={mobileSheet}
        actions={actions}
      />
      {!mobileSheet ? (
        <>
        <ModalShell open={installView === 'login'} size="flow"
          onOpenChange={() => setInstallView('closed')}
          title={t('settings.gatewayLoginFirst')}
          description={t('settings.gatewayLoginResume')}
          footer={<>
            <Button size="sm" variant="outline" onClick={() => setInstallView('closed')}>{t('settings.cancel')}</Button>
            <Button size="sm" data-testid="gateway-continue-login" onClick={onOpenCloudLogin}>{t('settings.gatewayMobileRelayGuideStep1Cta')}</Button>
          </>}
        >{null}</ModalShell>
        <GatewayDirectInstallModal
          open={installView === 'direct' || installView === 'manual'}
          manualContent={installView === 'manual' ? manualInstall : undefined}
          onBack={canOpenDirectInstall ? () => setInstallView('direct') : undefined}
          presentation="modal"
          density="desktop"
          gateway={gateway}
          actions={actions}
          onClose={() => setInstallView('closed')}
          onSwitchToManualInstall={() => {
            if (gateway.relayInstall) actions.onResetDirectRelayInstall?.(gateway.id);
            if (manualInstall) setInstallView('manual');
            else {
              setInstallView('closed');
              onBindRelay();
            }
          }}
          onSwitchPolicy={(policy) => void persistEndpointsAndPolicy(directEndpoints, policy)}
          admittedRelayCount={admittedRelayCount}
          maxRelayGateways={maxRelayGateways}
          onManageRelayAccess={onOpenRelayAccess}
        />
        </>
      ) : null}
    </div>
  );
}
