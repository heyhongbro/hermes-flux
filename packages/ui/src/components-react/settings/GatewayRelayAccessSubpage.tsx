import * as React from 'react';
import { ChevronLeft, Info } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Switch } from '../primitives/Switch.js';
import {
  type RelayAccountInstanceView,
  type RelayAccountSnapshot,
  type SettingsActionResult,
  type SettingsGatewayItem,
} from './settingsModel.js';

export interface GatewayRelayAccessSubpageProps {
  relayAccount: RelayAccountSnapshot;
  gateways: readonly SettingsGatewayItem[];
  targetInstanceId?: string;
  mobileSheet?: boolean;
  hideBackHeader?: boolean;
  onBack: () => void;
  onSave: (admittedInstanceIds: string[]) => Promise<SettingsActionResult>;
}

function isRelayBound(inst: RelayAccountInstanceView): boolean {
  return typeof inst.hasRelay === 'boolean' ? inst.hasRelay : Boolean(inst.gwPubKeyHex);
}

function hasDirectEndpoints(
  inst: RelayAccountInstanceView,
  matchedGw?: SettingsGatewayItem,
): boolean {
  if ((inst.endpoints ?? []).some((ep) => ep.enabled !== false)) return true;
  if ((matchedGw?.endpoints ?? []).some((ep) => ep.enabled !== false)) return true;
  return Boolean(
    matchedGw?.url &&
      !matchedGw.url.includes('.relay.hermes.internal') &&
      !matchedGw.url.includes('.relay.internal'),
  );
}

export function GatewayRelayAccessSubpage({
  relayAccount,
  gateways,
  targetInstanceId,
  mobileSheet = false,
  hideBackHeader = false,
  onBack,
  onSave,
}: GatewayRelayAccessSubpageProps): React.ReactElement {
  const density = mobileSheet || hideBackHeader ? 'mobile' : 'desktop';
  const relayInstances = React.useMemo(
    () => (relayAccount.instances ?? []).filter(isRelayBound),
    [relayAccount.instances],
  );
  const rawMax = relayAccount.maxRelayGateways ?? 2;
  const isUnlimited = rawMax <= 0;
  const limit = isUnlimited ? 0 : rawMax;

  const initialAdmittedKey = React.useMemo(
    () =>
      relayInstances
        .filter((i) => i.relayEnabled !== false)
        .map((i) => i.instanceId)
        .sort()
        .join(','),
    [relayInstances],
  );

  const [selectedIds, setSelectedIds] = React.useState<Set<string>>(
    () =>
      new Set(
        relayInstances.filter((i) => i.relayEnabled !== false).map((i) => i.instanceId),
      ),
  );
  const [saving, setSaving] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const isDirtyRef = React.useRef(false);
  const currentKey = React.useMemo(
    () => Array.from(selectedIds).sort().join(','),
    [selectedIds],
  );
  const isDirty = currentKey !== initialAdmittedKey;
  isDirtyRef.current = isDirty;

  React.useEffect(() => {
    if (isDirtyRef.current) return;
    setSelectedIds(
      new Set(
        relayInstances.filter((i) => i.relayEnabled !== false).map((i) => i.instanceId),
      ),
    );
    setErrorMsg(null);
  }, [initialAdmittedKey]);

  const isAtCap = !isUnlimited && selectedIds.size >= limit;
  const hasLockedRow = isAtCap && relayInstances.some((i) => !selectedIds.has(i.instanceId));

  const targetInst = targetInstanceId
    ? relayInstances.find((i) => i.instanceId === targetInstanceId)
    : undefined;
  const showSwapBanner = Boolean(
    targetInst && !selectedIds.has(targetInst.instanceId) && isAtCap,
  );

  const toggleInstance = (instanceId: string, nextChecked: boolean): void => {
    setErrorMsg(null);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (nextChecked) {
        if (!isUnlimited && next.size >= limit && !next.has(instanceId)) return prev;
        next.add(instanceId);
      } else {
        next.delete(instanceId);
      }
      return next;
    });
  };

  const handleSave = async (): Promise<void> => {
    if (saving || !isDirty) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      const res = await onSave(Array.from(selectedIds));
      if (!res.ok) {
        setErrorMsg(res.message || t('settings.cloudActionFailed'));
        return;
      }
      onBack();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('settings.cloudActionFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className={cn('flex flex-col gap-4 pb-6', mobileSheet && 'gap-5')}
      data-testid="gateway-relay-access-subpage"
      data-settings-anchor="gateway-relay-access"
    >
      {hideBackHeader ? null : (
        <div className="flex items-center justify-between gap-3 border-b border-border-subtle pb-3">
          <Button
            density={density}
            type="button"
            variant="ghost"
            size="sm"
            className="hf-press shrink-0 whitespace-nowrap sm:-ml-2"
            data-testid="gateway-subpage-back-btn"
            disabled={saving}
            onClick={onBack}
          >
            <ChevronLeft size={14} aria-hidden="true" />
            <span>{t('settings.gatewayBackToList')}</span>
          </Button>
          <Badge
            variant={isAtCap ? 'info' : 'secondary'}
            size="status"
            className="shrink-0 tabular-nums"
            data-testid="gateway-relay-access-quota-badge"
          >
            {isUnlimited ? `${selectedIds.size} / ∞` : `${selectedIds.size} / ${limit}`}
          </Badge>
        </div>
      )}

      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-section font-semibold text-foreground">
            {t('settings.gatewayRelayAccessTitle')}
          </h3>
          {hideBackHeader ? (
            <Badge
              variant={isAtCap ? 'info' : 'secondary'}
              size="status"
              className="shrink-0 tabular-nums"
              data-testid="gateway-relay-access-quota-badge"
            >
              {isUnlimited ? `${selectedIds.size} / ∞` : `${selectedIds.size} / ${limit}`}
            </Badge>
          ) : null}
        </div>
        <p className="text-aux text-muted-foreground">{t('settings.gatewayRelayAccessDesc')}</p>
      </div>

      {showSwapBanner && targetInst ? (
        <div
          role="status"
          data-testid="gateway-relay-access-swap-banner"
          className="flex items-start gap-2 rounded-card border border-border-subtle bg-secondary/60 px-3 py-2 text-aux leading-5 text-secondary-foreground"
        >
          <span className="inline-flex h-5 shrink-0 items-center text-info" aria-hidden="true">
            <Info size={14} />
          </span>
          <span className="min-w-0 break-words">
            {t('settings.gatewayRelayAccessSwapHint', {
              name: targetInst.displayName || targetInst.hostname || targetInst.instanceId,
            })}
          </span>
        </div>
      ) : null}

      <div
        className="divide-y divide-border-subtle overflow-hidden rounded-panel border border-border-subtle bg-card"
        data-testid="gateway-relay-access-list"
      >
        {relayInstances.map((inst) => {
          const checked = selectedIds.has(inst.instanceId);
          const locked = !checked && isAtCap;
          const isTarget = inst.instanceId === targetInstanceId;
          const matchedGw = gateways.find(
            (g) =>
              g.relayInstanceId === inst.instanceId ||
              g.id === `relay_${inst.instanceId}` ||
              Boolean(inst.installId && g.installId === inst.installId),
          );
          const displayName =
            inst.displayName || matchedGw?.name || inst.hostname || inst.instanceId;
          const hasDirect = hasDirectEndpoints(inst, matchedGw);
          const metaParts: string[] = [];
          if (inst.hostname && inst.hostname !== displayName) metaParts.push(inst.hostname);
          if (inst.activePopRegion) metaParts.push(inst.activePopRegion);

          const isOnline = Boolean(inst.online ?? inst.activePopHealthy);
          const badgeVariant = !checked
            ? 'secondary'
            : isOnline
              ? 'success'
              : 'info';
          const badgeLabel = !checked
            ? t('settings.gatewayRelayAccessBadgePaused')
            : isOnline
              ? t('settings.gatewayRelayAccessBadgeOnline')
              : t('settings.gatewayRelayAccessBadgeStandby');

          return (
            <div
              key={inst.instanceId}
              data-testid={`gateway-relay-access-row-${inst.instanceId}`}
              className={cn(
                'flex min-h-14 items-center justify-between gap-3 px-4 py-3',
                isTarget && 'bg-info/10',
              )}
            >
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-body font-medium text-foreground">
                    {displayName}
                  </span>
                  <Badge variant={badgeVariant} size="status">
                    {badgeLabel}
                  </Badge>
                  {hasDirect ? (
                    <Badge variant="secondary" size="status">
                      {t('settings.gatewayRelayAccessBadgeDirect')}
                    </Badge>
                  ) : null}
                </div>
                {metaParts.length > 0 ? (
                  <span className="truncate font-code text-caption text-muted-foreground">
                    {metaParts.join(' · ')}
                  </span>
                ) : null}
              </div>

              <Switch
                density={density}
                checked={checked}
                disabled={saving || locked}
                aria-label={`${t('settings.gatewayRelayAccessRowLabel')} ${displayName}`}
                data-testid={`gateway-relay-access-switch-${inst.instanceId}`}
                onCheckedChange={(next) => toggleInstance(inst.instanceId, next)}
              />
            </div>
          );
        })}
      </div>

      {hasLockedRow && !showSwapBanner ? (
        <p
          className="text-caption text-muted-foreground"
          data-testid="gateway-relay-access-full-hint"
        >
          {t('settings.gatewayRelayAccessFullHint', { limit: String(limit) })}
        </p>
      ) : null}

      {errorMsg ? (
        <p role="alert" className="text-caption text-destructive" data-testid="gateway-relay-access-error">
          {errorMsg}
        </p>
      ) : null}

      <div
        className={cn(
          'flex items-center gap-2 pt-2',
          mobileSheet ? 'flex-col-reverse sm:flex-row sm:justify-end' : 'justify-end',
        )}
      >
        <Button
          density={density}
          type="button"
          variant="outline"
          size="action"
          fullWidth={mobileSheet}
          disabled={saving}
          data-testid="gateway-relay-access-cancel-btn"
          onClick={onBack}
        >
          {t('settings.cancel')}
        </Button>
        <Button
          density={density}
          type="button"
          variant="default"
          size="action"
          fullWidth={mobileSheet}
          disabled={saving || !isDirty}
          data-testid="gateway-relay-access-save-btn"
          onClick={() => void handleSave()}
        >
          {saving
            ? t('settings.gatewayRelayAccessSavingBtn')
            : t('settings.gatewayRelayAccessSaveBtn')}
        </Button>
      </div>
    </div>
  );
}
