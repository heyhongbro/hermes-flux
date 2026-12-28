import * as React from 'react';
import { Server, Sparkles } from 'lucide-react';
import type {
  KanbanGatewayCapabilities,
  KanbanLoadState,
  KanbanOrchestrationSettings,
  KanbanProfileRosterItem,
} from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Skeleton } from '../primitives/Skeleton.js';
import { Textarea } from '../primitives/Textarea.js';
import { BotMiniAvatar, BotSelector, type BotSelectorOption } from '../patterns/BotSelector.js';
import { EmptyState } from '../patterns/EmptyState.js';
import { GatewayScopeGuard, GatewaySwitcher, type GatewaySwitcherItem } from '../patterns/GatewaySwitcher.js';
import { ModalShell } from '../patterns/ModalShell.js';
import { OptionSwitcher } from '../patterns/OptionSwitcher.js';
import type { KanbanProfileOption, KanbanWorkspaceActions } from './types.js';

export interface KanbanOrchestrationModalProps {
  readonly open: boolean;
  readonly mobile: boolean;
  readonly gateways: readonly GatewaySwitcherItem[];
  readonly initialGatewayId?: string;
  readonly profiles: readonly KanbanProfileOption[];
  readonly orchestrationByGateway?: Readonly<Record<string, KanbanLoadState<KanbanOrchestrationSettings>>>;
  readonly rosterByGateway?: Readonly<Record<string, KanbanLoadState<readonly KanbanProfileRosterItem[]>>>;
  readonly capabilitiesByGateway?: Readonly<Record<string, KanbanGatewayCapabilities>>;
  readonly actions: KanbanWorkspaceActions;
  readonly onOpenChange: (open: boolean) => void;
}

export function KanbanOrchestrationModal({
  open,
  mobile,
  gateways,
  initialGatewayId,
  profiles,
  orchestrationByGateway,
  rosterByGateway,
  capabilitiesByGateway,
  actions,
  onOpenChange,
}: KanbanOrchestrationModalProps): React.ReactElement | null {
  const connectedGateways = React.useMemo(
    () => gateways.filter((g) => g.enabled && g.status === 'connected'),
    [gateways],
  );
  const firstGatewayId = connectedGateways[0]?.id ?? gateways[0]?.id ?? '';
  const [activeGwId, setActiveGwId] = React.useState(initialGatewayId || firstGatewayId);
  const [orchProfile, setOrchProfile] = React.useState('');
  const [defaultAssignee, setDefaultAssignee] = React.useState('');
  const [savingOrch, setSavingOrch] = React.useState(false);
  const [draftDescs, setDraftDescs] = React.useState<Record<string, string>>({});
  const [savingProfile, setSavingProfile] = React.useState<string | null>(null);
  const [autoBusyProfile, setAutoBusyProfile] = React.useState<string | null>(null);
  const [bulkAutoBusy, setBulkAutoBusy] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    const nextGw = initialGatewayId || firstGatewayId;
    if (nextGw) setActiveGwId(nextGw);
  }, [open, initialGatewayId, firstGatewayId]);

  React.useEffect(() => {
    if (!open || !activeGwId) return;
    void actions.onLoadOrchestration?.(activeGwId);
  }, [open, activeGwId, actions.onLoadOrchestration]);

  const orchState = activeGwId ? orchestrationByGateway?.[activeGwId] : undefined;
  const rosterState = activeGwId ? rosterByGateway?.[activeGwId] : undefined;
  const caps = activeGwId ? capabilitiesByGateway?.[activeGwId] : undefined;
  const unsupported = caps?.orchestration === 'unsupported';

  React.useEffect(() => {
    if (orchState?.status === 'ready') {
      setOrchProfile(orchState.data.orchestratorProfile ?? '');
      setDefaultAssignee(orchState.data.defaultAssignee ?? '');
    } else {
      setOrchProfile('');
      setDefaultAssignee('');
    }
  }, [activeGwId, orchState]);

  React.useEffect(() => {
    if (rosterState?.status === 'ready') {
      const next: Record<string, string> = {};
      for (const item of rosterState.data) {
        next[item.name] = item.description;
      }
      setDraftDescs(next);
    } else {
      setDraftDescs({});
    }
  }, [activeGwId, rosterState]);

  const botOptions = React.useMemo<BotSelectorOption[]>(() => {
    const seen = new Set<string>();
    const out: BotSelectorOption[] = [];
    if (rosterState?.status === 'ready') {
      for (const item of rosterState.data) {
        if (seen.has(item.name)) continue;
        seen.add(item.name);
        const prof = profiles.find(
          (p) => (!p.gatewayId || p.gatewayId === activeGwId) && p.id === item.name,
        );
        out.push({
          id: item.name,
          displayName: prof?.displayName?.trim() || item.name,
          avatar: prof?.avatar,
        });
      }
    }
    for (const p of profiles) {
      if (activeGwId && p.gatewayId && p.gatewayId !== activeGwId) continue;
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      out.push({ id: p.id, displayName: p.displayName?.trim() || p.id, avatar: p.avatar });
    }
    return out;
  }, [rosterState, profiles, activeGwId]);

  if (!open) return null;

  const density = mobile ? 'mobile' : 'desktop';
  const roster = rosterState?.status === 'ready' ? rosterState.data : [];
  const emptyRosterNames = roster.filter((r) => !r.description.trim()).map((r) => r.name);
  const loading = orchState?.status === 'loading' || rosterState?.status === 'loading';

  const handleSaveOrch = async (): Promise<void> => {
    if (!activeGwId || !actions.onSaveOrchestration) return;
    setSavingOrch(true);
    try {
      await actions.onSaveOrchestration(activeGwId, {
        orchestratorProfile: orchProfile,
        defaultAssignee,
      });
    } finally {
      setSavingOrch(false);
    }
  };

  const handleSaveProfile = async (name: string): Promise<void> => {
    if (!activeGwId || !actions.onSaveProfileDescription) return;
    setSavingProfile(name);
    try {
      await actions.onSaveProfileDescription(activeGwId, name, draftDescs[name] ?? '');
    } finally {
      setSavingProfile(null);
    }
  };

  const handleAutoProfile = async (name: string): Promise<void> => {
    if (!activeGwId || !actions.onAutoDescribeProfile) return;
    setAutoBusyProfile(name);
    try {
      const res = await actions.onAutoDescribeProfile(activeGwId, name, true);
      if (res.ok && res.description !== undefined) {
        setDraftDescs((prev) => ({ ...prev, [name]: res.description ?? '' }));
      }
    } finally {
      setAutoBusyProfile(null);
    }
  };

  const handleBulkAuto = async (): Promise<void> => {
    if (!activeGwId || !actions.onAutoDescribeProfile || emptyRosterNames.length === 0) return;
    setBulkAutoBusy(true);
    try {
      for (const name of emptyRosterNames) {
        const res = await actions.onAutoDescribeProfile(activeGwId, name, false);
        if (res.ok && res.description !== undefined) {
          setDraftDescs((prev) => ({ ...prev, [name]: res.description ?? '' }));
        }
      }
    } finally {
      setBulkAutoBusy(false);
    }
  };

  return (
    <ModalShell
      open
      onOpenChange={onOpenChange}
      mobileSheet={mobile}
      showClose={!mobile}
      portal={false}
      size={mobile ? 'flow' : '2xl'}
      maxHeight="lg"
      data-testid="kanban-orchestration-modal"
      title={t('kanban.orchestrationTitle')}
      description={t('kanban.orchestrationDesc')}
      footer={
        <Button
          density={density}
          variant={mobile ? 'default' : 'outline'}
          size="action"
          fullWidth={mobile}
          onClick={() => onOpenChange(false)}
        >
          {t('kanban.done')}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        {gateways.length > 1 ? (
          mobile ? (
            <div className="kanban-field">
              <span className="kanban-field-label">{t('kanban.deviceLabel')}</span>
              <OptionSwitcher
                variant="card"
                leadingStyle="tile"
                elevated={false}
                ariaLabel={t('kanban.deviceLabel')}
                data-testid="kanban-orch-gateway-switcher"
                value={activeGwId}
                onChange={setActiveGwId}
                options={gateways.map((gw) => ({
                  value: gw.id,
                  label: gw.name,
                  leading: <Server size={16} />,
                }))}
              />
            </div>
          ) : (
            <GatewaySwitcher
              variant="toolbar"
              triggerVariant="field"
              density={density}
              fit="auto"
              includeAll={false}
              showHost={false}
              gateways={gateways}
              selectedGatewayId={activeGwId}
              onSelectGateway={setActiveGwId}
              data-testid="kanban-orch-gateway-switcher"
            />
          )
        ) : null}

        <GatewayScopeGuard
          gateways={gateways}
          selectedGatewayId={activeGwId}
          onConnectGateway={actions.onConnectGateway}
          onOpenGatewaySettings={actions.onOpenGatewaySettings}
          density={density}
        >
          {unsupported ? (
            <EmptyState
              size="compact"
              data-testid="kanban-orch-unsupported"
              icon={<Server size={18} aria-hidden="true" />}
              title={t('kanban.orchestrationUnsupportedTitle')}
              description={t('kanban.orchestrationUnsupportedDesc')}
            />
          ) : loading && roster.length === 0 ? (
            <div className="flex flex-col gap-3" role="status" data-testid="kanban-orch-loading">
              <Skeleton className="h-12 w-full rounded-panel" />
              <Skeleton className="h-12 w-full rounded-panel" />
              <Skeleton className="h-24 w-full rounded-panel" />
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <section className="kanban-detail-section">
                <div className="kanban-section-head">
                  <span>{t('kanban.routingSection')}</span>
                </div>
                <div className={mobile ? 'flex flex-col gap-4' : 'flex flex-col divide-y divide-border-subtle rounded-panel border border-border-subtle bg-card'}>
                  <div className={mobile ? 'flex flex-col gap-2' : 'flex items-center justify-between gap-4 px-4 py-3'}>
                    <div className="flex min-w-0 flex-col gap-1">
                      <span className="text-body font-medium text-foreground">{t('kanban.orchestratorRole')}</span>
                      <span className="text-caption text-muted-foreground">{t('kanban.orchestratorRoleHint')}</span>
                    </div>
                    {mobile ? (
                      <BotSelector
                        mode="single"
                        variant="list"
                        listStyle="card"
                        density="mobile"
                        includeAll={false}
                        ariaLabel={t('kanban.orchestratorRole')}
                        profiles={botOptions}
                        value={orchProfile || (orchState?.status === 'ready' ? orchState.data.resolvedOrchestrator ?? '' : '')}
                        onChange={setOrchProfile}
                        stripTestId="kanban-orch-orchestrator-select"
                        className="max-h-44 overflow-y-auto"
                      />
                    ) : (
                      <BotSelector
                        mode="single"
                        variant="select"
                        density="desktop"
                        size="sm"
                        includeAll={false}
                        ariaLabel={t('kanban.orchestratorRole')}
                        profiles={botOptions}
                        value={orchProfile || (orchState?.status === 'ready' ? orchState.data.resolvedOrchestrator ?? '' : '')}
                        onChange={setOrchProfile}
                        selectTestId="kanban-orch-orchestrator-select"
                        className="w-44 max-w-48 shrink-0"
                        contentClassName="w-64"
                      />
                    )}
                  </div>
                  <div className={mobile ? 'flex flex-col gap-2' : 'flex items-center justify-between gap-4 px-4 py-3'}>
                    <div className="flex min-w-0 flex-col gap-1">
                      <span className="text-body font-medium text-foreground">{t('kanban.defaultAssigneeRole')}</span>
                      <span className="text-caption text-muted-foreground">{t('kanban.defaultAssigneeRoleHint')}</span>
                    </div>
                    {mobile ? (
                      <BotSelector
                        mode="single"
                        variant="list"
                        listStyle="card"
                        density="mobile"
                        includeAll={false}
                        ariaLabel={t('kanban.defaultAssigneeRole')}
                        profiles={botOptions}
                        value={defaultAssignee || (orchState?.status === 'ready' ? orchState.data.resolvedDefaultAssignee ?? '' : '')}
                        onChange={setDefaultAssignee}
                        stripTestId="kanban-orch-default-assignee-select"
                        className="max-h-44 overflow-y-auto"
                      />
                    ) : (
                      <BotSelector
                        mode="single"
                        variant="select"
                        density="desktop"
                        size="sm"
                        includeAll={false}
                        ariaLabel={t('kanban.defaultAssigneeRole')}
                        profiles={botOptions}
                        value={defaultAssignee || (orchState?.status === 'ready' ? orchState.data.resolvedDefaultAssignee ?? '' : '')}
                        onChange={setDefaultAssignee}
                        selectTestId="kanban-orch-default-assignee-select"
                        className="w-44 max-w-48 shrink-0"
                        contentClassName="w-64"
                      />
                    )}
                  </div>
                </div>
              </section>

              <div className="flex justify-end">
                <Button
                  type="button"
                  density={density}
                  variant="default"
                  size={mobile ? 'action' : 'sm'}
                  disabled={savingOrch || !activeGwId}
                  data-testid="kanban-orch-save-btn"
                  onClick={() => void handleSaveOrch()}
                >
                  {t('kanban.saveOrchestration')}
                </Button>
              </div>

              <div className="kanban-detail-section">
                <div className="kanban-section-head">
                  <span>{t('kanban.rosterSection')}</span>
                  {emptyRosterNames.length > 0 && actions.onAutoDescribeProfile ? (
                    <Button
                      type="button"
                      density={density}
                      variant="outline"
                      size="xs"
                      disabled={bulkAutoBusy || Boolean(autoBusyProfile)}
                      data-testid="kanban-roster-auto-all-btn"
                      onClick={() => void handleBulkAuto()}
                    >
                      <Sparkles size={12} aria-hidden="true" />
                      {t('kanban.rosterAutoAllBtn')}
                    </Button>
                  ) : null}
                </div>

                {roster.length === 0 ? (
                  <div className="kanban-muted-note">{t('kanban.rosterEmpty')}</div>
                ) : (
                  <div className="kanban-roster-list">
                    {roster.map((item) => {
                      const prof = profiles.find(
                        (p) => (!p.gatewayId || p.gatewayId === activeGwId) && p.id === item.name,
                      );
                      const draft = draftDescs[item.name] ?? item.description;
                      const dirty = draft.trim() !== item.description.trim();
                      return (
                        <div key={item.name} className="kanban-roster-row" data-testid={`kanban-roster-row-${item.name}`}>
                          <div className="kanban-roster-head">
                            <div className="kanban-run-owner">
                              <BotMiniAvatar
                                id={item.name}
                                label={prof?.displayName || item.name}
                                avatar={prof?.avatar}
                                size={20}
                              />
                              <span>{prof?.displayName || item.name}</span>
                              {item.model ? (
                                <Badge variant="secondary" size="status">{item.model}</Badge>
                              ) : null}
                              <Badge variant={item.descriptionAuto ? 'info' : 'secondary'} size="status">
                                {t(item.descriptionAuto ? 'kanban.rosterAutoTag' : 'kanban.rosterManualTag')}
                              </Badge>
                            </div>
                            {actions.onAutoDescribeProfile ? (
                              <Button
                                type="button"
                                density={density}
                                variant="ghost"
                                size="xs"
                                className="shrink-0 whitespace-nowrap"
                                disabled={autoBusyProfile === item.name || bulkAutoBusy}
                                data-testid={`kanban-roster-auto-btn-${item.name}`}
                                onClick={() => void handleAutoProfile(item.name)}
                              >
                                <Sparkles size={12} aria-hidden="true" />
                                {t('kanban.rosterAutoBtn')}
                              </Button>
                            ) : null}
                          </div>
                          <div className="kanban-roster-edit">
                            <Textarea
                              size="sm"
                              value={draft}
                              placeholder={t('kanban.rosterDescPlaceholder')}
                              data-testid={`kanban-roster-input-${item.name}`}
                              onChange={(e) =>
                                setDraftDescs((prev) => ({ ...prev, [item.name]: e.target.value }))
                              }
                            />
                            {dirty && actions.onSaveProfileDescription ? (
                              <div className="flex justify-end">
                                <Button
                                  type="button"
                                  density={density}
                                  variant="outline"
                                  size="xs"
                                  disabled={savingProfile === item.name}
                                  data-testid={`kanban-roster-save-btn-${item.name}`}
                                  onClick={() => void handleSaveProfile(item.name)}
                                >
                                  {t('kanban.rosterSave')}
                                </Button>
                              </div>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </GatewayScopeGuard>
      </div>
    </ModalShell>
  );
}
