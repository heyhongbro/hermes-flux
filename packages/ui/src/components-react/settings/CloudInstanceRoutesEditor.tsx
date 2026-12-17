import * as React from 'react';
import { X } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { SegmentedControl } from '../patterns/SegmentedControl.js';
import {
  endpointKindLabelKey,
  type RelayAccountInstanceView,
  type RelayEndpointView,
  type RelayRoutePolicyView,
  type SettingsActions,
} from './settingsModel.js';

export interface CloudInstanceRoutesEditorProps {
  instance: RelayAccountInstanceView;
  busy: boolean;
  onSetRowBusy: (id: string | null) => void;
  onSetPanelError: (message: string | null) => void;
  onUpdateInstanceRoutes: NonNullable<SettingsActions['onRelayUpdateInstanceRoutes']>;
}

/**
 * Inline editor for per-instance route arbitration policy and zero-credential direct endpoints.
 */
export function CloudInstanceRoutesEditor({
  instance,
  busy,
  onSetRowBusy,
  onSetPanelError,
  onUpdateInstanceRoutes,
}: CloudInstanceRoutesEditorProps): React.ReactElement {
  const [newEndpointUrl, setNewEndpointUrl] = React.useState('');
  const [newEndpointLabel, setNewEndpointLabel] = React.useState('');
  const [newEndpointKind, setNewEndpointKind] = React.useState<RelayEndpointView['kind']>('lan');

  const handleUpdateRoutePolicy = async (routePolicy: RelayRoutePolicyView): Promise<void> => {
    if (busy) return;
    onSetRowBusy(instance.instanceId);
    onSetPanelError(null);
    try {
      const res = await onUpdateInstanceRoutes(instance.instanceId, instance.endpoints ?? [], routePolicy);
      if (!res.ok) {
        onSetPanelError(res.message || t('settings.cloudActionFailed'));
      }
    } finally {
      onSetRowBusy(null);
    }
  };

  const handleAddEndpoint = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    const url = newEndpointUrl.trim();
    if (!url) return;
    onSetRowBusy(instance.instanceId);
    onSetPanelError(null);
    try {
      const nextEndpoints = [
        ...(instance.endpoints ?? []),
        {
          kind: newEndpointKind,
          url,
          ...(newEndpointLabel.trim() ? { label: newEndpointLabel.trim() } : {}),
          enabled: true,
        },
      ];
      const res = await onUpdateInstanceRoutes(
        instance.instanceId,
        nextEndpoints,
        instance.routePolicy ?? 'auto',
      );
      if (res.ok) {
        setNewEndpointUrl('');
        setNewEndpointLabel('');
      } else {
        onSetPanelError(res.message || t('settings.cloudActionFailed'));
      }
    } finally {
      onSetRowBusy(null);
    }
  };

  const handleRemoveEndpoint = async (endpointId: string): Promise<void> => {
    if (busy) return;
    onSetRowBusy(instance.instanceId);
    onSetPanelError(null);
    try {
      const nextEndpoints = (instance.endpoints ?? []).filter((e) => e.id !== endpointId);
      const nextPolicy =
        instance.routePolicy === `pinned:${endpointId}` ? 'auto' : (instance.routePolicy ?? 'auto');
      const res = await onUpdateInstanceRoutes(instance.instanceId, nextEndpoints, nextPolicy);
      if (!res.ok) {
        onSetPanelError(res.message || t('settings.cloudActionFailed'));
      }
    } finally {
      onSetRowBusy(null);
    }
  };

  return (
    <div
      className="flex flex-col gap-2 border-t border-border-subtle pt-3"
      data-testid={`cloud-routes-panel-${instance.instanceId}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-caption text-muted-foreground">{t('settings.cloudRoutesHint')}</span>
        <SegmentedControl
          variant="compact"
          ariaLabel={t('settings.cloudRoutesBtn')}
          value={
            instance.routePolicy === 'direct-only' || instance.routePolicy === 'relay-only'
              ? instance.routePolicy
              : 'auto'
          }
          options={[
            { value: 'auto', label: t('settings.cloudRoutePolicyAuto') },
            { value: 'direct-only', label: t('settings.cloudRoutePolicyDirectOnly') },
            { value: 'relay-only', label: t('settings.cloudRoutePolicyRelayOnly') },
          ]}
          onChange={(policy) => void handleUpdateRoutePolicy(policy as RelayRoutePolicyView)}
        />
      </div>

      {(instance.endpoints ?? []).map((ep) => (
        <div key={ep.id} className="flex items-center justify-between gap-2 text-caption">
          <div className="flex min-w-0 items-center gap-2">
            <Badge variant="outline">{ep.label || t(endpointKindLabelKey(ep.kind))}</Badge>
            <span className="truncate font-code text-foreground">{ep.url}</span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={busy}
            data-testid={`cloud-route-del-${instance.instanceId}-${ep.id}`}
            onClick={() => void handleRemoveEndpoint(ep.id)}
          >
            <X size={12} aria-hidden="true" />
          </Button>
        </div>
      ))}

      <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => void handleAddEndpoint(e)}>
        <SegmentedControl
          variant="compact"
          ariaLabel={t('settings.cloudRouteAddBtn')}
          value={newEndpointKind}
          options={[
            { value: 'lan', label: t('settings.gatewayAddressKindLan') },
            { value: 'tailscale', label: 'TS' },
            { value: 'public', label: t('settings.gatewayAddressKindPublic') },
          ]}
          onChange={(val) => setNewEndpointKind(val as RelayEndpointView['kind'])}
        />
        <Input
          size="xs"
          value={newEndpointLabel}
          placeholder={t('settings.cloudRouteAddLabelPlaceholder')}
          onChange={(e) => setNewEndpointLabel(e.target.value)}
          className="w-28"
        />
        <Input
          size="xs"
          value={newEndpointUrl}
          placeholder={t('settings.cloudRouteAddPlaceholder')}
          data-testid={`cloud-route-url-input-${instance.instanceId}`}
          onChange={(e) => setNewEndpointUrl(e.target.value)}
          className="min-w-44 flex-1 font-code"
        />
        <Button
          type="submit"
          size="xs"
          variant="outline"
          disabled={busy || !newEndpointUrl.trim()}
          data-testid={`cloud-route-add-btn-${instance.instanceId}`}
        >
          {t('settings.cloudRouteAddBtn')}
        </Button>
      </form>
    </div>
  );
}
