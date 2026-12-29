import * as React from 'react';
import { ArrowLeft, Bot as BotIcon, WifiOff, X } from 'lucide-react';
import {
  draftFromDetail,
  isBotDraftDirty,
  type BotDraftState,
} from '@hermes-flux/core';
import { t, type I18nKey } from '../../i18n/index.js';
import { presentModel } from '../../lib/modelPresentation.js';
import { Button } from '../primitives/Button.js';
import { Skeleton } from '../primitives/Skeleton.js';
import { Tabs, TabsList, TabsTrigger } from '../primitives/Tabs.js';
import { Tooltip } from '../primitives/Tooltip.js';
import { EmptyState } from '../patterns/EmptyState.js';
import type { BotRosterGatewayOption, BotRosterItem } from '../patterns/BotRosterList.js';
import { BotAvatarPickerPanel } from './BotAvatarPickerPanel.js';
import { BotBasicInfoForm } from './BotBasicInfoForm.js';
import {
  BotCapabilityWorkbench,
  type BotCapabilityKind,
  type BotCapabilitySubview,
} from './BotCapabilityWorkbench.js';
import { BotDiscardDialog } from './BotDiscardDialog.js';
import { BotModelPickerPanel } from './BotModelPickerPanel.js';
import { BotProfileHeader } from './BotProfileHeader.js';
import { BotSoulEditorForm } from './BotSoulEditorForm.js';
import { BotWizardForm } from './BotWizardForm.js';
import {
  canResetBotAvatar,
  resolveAnchorNavigation,
  resolveBotAvatar,
  resolveBotDisplayTitle,
  toggleCapabilityId,
  type BotDetailTab,
} from './botPanelLogic.js';
import type { SettingsActions, SettingsSnapshot } from './settingsModel.js';

export interface BotHeaderOverride {
  readonly title: string;
  readonly onBack: () => void;
  readonly backDisabled?: boolean;
}

const DETAIL_TABS: readonly BotDetailTab[] = ['basic', 'soul', 'toolsets', 'skills', 'mcp', 'constellation'];
const TAB_LABEL_KEYS: Record<BotDetailTab, I18nKey> = {
  basic: 'bot.tabBasic',
  soul: 'bot.tabSoul',
  toolsets: 'bot.tabToolsets',
  skills: 'bot.tabSkills',
  mcp: 'bot.tabMcp',
  constellation: 'bot.tabConstellation',
};

const MemoBotTabPanel = React.memo(
  function MemoBotTabPanel({
    tab,
    anchorId,
    className,
    children,
  }: {
    tab: BotDetailTab;
    anchorId?: string;
    className: string;
    deps: readonly unknown[];
    children: React.ReactNode;
  }): React.ReactElement {
    return (
      <div role="tabpanel" data-bot-tabpanel={tab} data-settings-anchor={anchorId} className={className}>
        {children}
      </div>
    );
  },
  (prev, next) =>
    prev.tab === next.tab &&
    prev.anchorId === next.anchorId &&
    prev.className === next.className &&
    prev.deps.length === next.deps.length &&
    prev.deps.every((v, i) => Object.is(v, next.deps[i])),
);

type DesktopSubpage = null | 'models' | 'avatar';
type PendingLeaveAction =
  | { readonly kind: 'switch'; readonly item: BotRosterItem }
  | { readonly kind: 'create' };

function capKindForTab(tab: BotDetailTab): BotCapabilityKind | null {
  if (tab === 'toolsets') return 'toolsets';
  if (tab === 'skills') return 'skills';
  if (tab === 'mcp') return 'mcp';
  if (tab === 'constellation') return 'memory';
  return null;
}

/**
 * 桌面端 BOT 配置工作台（100% 对齐 Flux-DS2-BOT.html，基于 DS 2.0 共享组件）。
 * 直接落入当前 BOT 详情页，通过头部「切换 BOT」浮层跨网关切换，彻底移除独立画廊落地页。
 */
export function BotManagerView({
  snapshot,
  actions,
  focusAnchor,
  onHeaderChange,
}: {
  snapshot: SettingsSnapshot;
  actions: SettingsActions;
  focusAnchor?: { anchorId: string; seq: number } | null;
  onHeaderChange?: (header: BotHeaderOverride | null) => void;
}): React.ReactElement {
  const view = snapshot.botManagement;
  const status = view.status;
  const gateways = snapshot.gateways ?? [];
  const selectedGatewayId = snapshot.selectedGatewayId ?? gateways[0]?.id ?? 'default';
  const roster = view.roster ?? [];
  const availableModels = view.availableModels ?? [];
  const activeId = view.activeBotId || roster[0]?.id || '';
  const activeDetail = view.activeDetail;
  const draft: BotDraftState | null =
    view.activeDraft ?? (activeDetail ? draftFromDetail(activeDetail) : null);
  const dirty = Boolean(activeDetail && draft && isBotDraftDirty(activeDetail, draft));
  const saving = status.status === 'saving';
  const [submitting, setSubmitting] = React.useState(false);
  const locked = saving || submitting || view.isBusy;

  const [activeTab, setActiveTab] = React.useState<BotDetailTab>('basic');
  const [subpage, setSubpage] = React.useState<DesktopSubpage>(null);
  const [capSubview, setCapSubview] = React.useState<BotCapabilitySubview>({ kind: 'list' });
  const [capBusy, setCapBusy] = React.useState(false);
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [pendingLeave, setPendingLeave] = React.useState<PendingLeaveAction | null>(null);
  const [selectedRef, setSelectedRef] = React.useState<BotRosterItem | null>(null);

  const onHeaderChangeRef = React.useRef(onHeaderChange);
  onHeaderChangeRef.current = onHeaderChange;

  React.useEffect(() => {
    setSubpage(null);
    setCapSubview({ kind: 'list' });
    setPickerOpen(false);
  }, [activeId, snapshot.selectedGatewayId]);

  React.useEffect(() => {
    if (!focusAnchor) return;
    const nav = resolveAnchorNavigation(focusAnchor.anchorId);
    setSubpage(null);
    setCapSubview({ kind: 'list' });
    setPickerOpen(false);
    setActiveTab(nav.tab);
  }, [focusAnchor]);

  React.useEffect(() => {
    if (!view.requestedTab) return;
    setSubpage(null);
    setCapSubview({ kind: 'list' });
    setPickerOpen(false);
    setActiveTab(view.requestedTab.tab);
  }, [view.requestedTab]);

  const bootstrapRequestedRef = React.useRef(false);
  React.useEffect(() => {
    if (bootstrapRequestedRef.current) return;
    if (status.status !== 'idle' || activeDetail || !activeId) return;
    bootstrapRequestedRef.current = true;
    actions.onSelectBotSettle(activeId, snapshot.selectedGatewayId);
  }, [status.status, activeDetail, activeId, snapshot.selectedGatewayId, actions]);

  React.useEffect(() => {
    actions.onRegisterBotDirtyGuard?.(() => dirty);
    return () => actions.onRegisterBotDirtyGuard?.(null);
  }, [actions, dirty]);

  const gatewayById = React.useMemo(() => new Map(gateways.map((gw) => [gw.id, gw])), [gateways]);

  const rosterGateways: BotRosterGatewayOption[] = React.useMemo(() => {
    if (gateways.length > 0) {
      return gateways.map((gw) => ({
        id: gw.id,
        name: gw.name,
        offline: gw.status !== 'connected',
      }));
    }
    const ids = new Set<string>();
    for (const entry of snapshot.botDirectory ?? []) ids.add(entry.gatewayId);
    return Array.from(ids).map((id) => ({ id, name: id }));
  }, [gateways, snapshot.botDirectory]);

  const activeRosterAvatar = roster.find((item) => item.id === activeId)?.avatar;
  const effectiveAvatar = resolveBotAvatar(activeDetail?.avatar || activeRosterAvatar, draft ?? undefined);
  const effectiveDisplayName = resolveBotDisplayTitle(
    activeDetail?.displayName ?? roster.find((item) => item.id === activeId)?.displayName ?? '',
    activeId,
    draft ?? undefined,
  );

  const rosterItems: BotRosterItem[] = React.useMemo(() => {
    const dir = snapshot.botDirectory;
    const rawEntries =
      dir && dir.length > 0
        ? dir
        : roster.map((row) => ({ ...row, gatewayId: selectedGatewayId }));

    return rawEntries.map((entry) => {
      const gw = gatewayById.get(entry.gatewayId);
      const isCurrent = entry.id === activeId && entry.gatewayId === selectedGatewayId;
      const modelId = isCurrent && draft ? draft.model : entry.model;
      const providerId = isCurrent && draft ? draft.provider : undefined;
      const matchedOpt = availableModels.find(
        (m) => m.id === modelId && (!providerId || m.provider === providerId),
      );
      const presented = modelId ? presentModel(modelId, matchedOpt?.providerName || providerId) : null;
      const modelLabel = matchedOpt?.name || presented?.name || modelId || t('bot.modelUnbound');
      const providerName = matchedOpt?.providerName || presented?.vendor || '';
      return {
        key: `${entry.gatewayId}\0${entry.id}`,
        id: entry.id,
        gatewayId: entry.gatewayId,
        gatewayName: gw?.name ?? (gateways.length > 0 ? entry.gatewayId : ''),
        displayName: isCurrent ? effectiveDisplayName : entry.displayName || entry.id,
        avatar: isCurrent ? effectiveAvatar : entry.avatar,
        modelId,
        modelLabel,
        providerName,
        isDefault: isCurrent && draft ? draft.isDefault : entry.isDefault,
        hasDraft: isCurrent ? dirty : entry.hasDraft,
        isOffline: gw ? gw.status !== 'connected' : false,
      };
    });
  }, [
    snapshot.botDirectory,
    roster,
    availableModels,
    selectedGatewayId,
    gatewayById,
    gateways.length,
    activeId,
    draft,
    effectiveDisplayName,
    effectiveAvatar,
    dirty,
  ]);

  const selectedGateway = gatewayById.get(selectedGatewayId) ?? gateways[0];
  const isGatewayOffline = Boolean(
    selectedGateway
      ? selectedGateway.status !== 'connected' && (!activeDetail || snapshot.gateway?.status !== 'connected')
      : snapshot.gateway && snapshot.gateway.status !== 'connected' && !activeDetail && view.roster.length === 0,
  );

  const activeRosterKey =
    selectedRef && isGatewayOffline && selectedRef.gatewayId === selectedGatewayId
      ? selectedRef.key
      : `${selectedGatewayId}\0${activeId}`;

  const currentRosterItem =
    rosterItems.find((item) => item.key === activeRosterKey) ??
    (selectedRef && selectedRef.gatewayId === selectedGatewayId ? selectedRef : undefined);

  const headerBotId = currentRosterItem?.id || activeId;
  const headerBotName = currentRosterItem?.displayName || effectiveDisplayName || headerBotId;
  const headerBotAvatar = isGatewayOffline ? currentRosterItem?.avatar : effectiveAvatar ?? currentRosterItem?.avatar;
  const headerGatewayName = selectedGateway?.name || currentRosterItem?.gatewayName || '';
  const headerIsDefault = draft ? draft.isDefault : Boolean(currentRosterItem?.isDefault);
  const headerOriginalIsDefault = activeDetail ? activeDetail.isDefault : Boolean(currentRosterItem?.isDefault);

  const patchDraft = (patch: Partial<BotDraftState>): void => {
    if (!activeId || locked) return;
    actions.onBotDraftChange(activeId, patch);
  };

  const handleSave = async (options?: { confirmExpensive?: boolean }): Promise<void> => {
    if (!activeDetail || !draft || !dirty || locked) return;
    setSubmitting(true);
    try {
      await actions.onSaveBotConfig(activeId, options);
    } catch {
      actions.onNotify(t('bot.saveFailed'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyId = async (): Promise<void> => {
    if (!headerBotId) return;
    const copied = await actions.onCopy(headerBotId);
    if (copied) actions.onNotify(t('bot.copied'));
  };

  const performSwitch = React.useCallback(
    (item: BotRosterItem, keepDraft = false): void => {
      setSelectedRef(item);
      setSubpage(null);
      setCapSubview({ kind: 'list' });
      setPickerOpen(false);
      actions.onSelectBotSettle(item.id, item.gatewayId, keepDraft ? { keepDraft: true } : undefined);
    },
    [actions],
  );

  const handleRequestSelectBot = (item: BotRosterItem): void => {
    if (item.key === activeRosterKey) {
      setPickerOpen(false);
      return;
    }
    setPickerOpen(false);
    if (dirty) {
      setPendingLeave({ kind: 'switch', item });
      return;
    }
    performSwitch(item);
  };

  const handleRequestCreateBot = (): void => {
    setPickerOpen(false);
    if (dirty) {
      setPendingLeave({ kind: 'create' });
      return;
    }
    actions.onOpenBotWizard('blank');
  };

  const activeCapKind = capKindForTab(activeTab);
  const activeHeader = React.useMemo<BotHeaderOverride | null>(() => {
    if (view.wizard?.open) {
      return {
        title: t('flow.newBot'),
        backDisabled: view.wizard.busy,
        onBack: () => {
          if (!view.wizard.busy) actions.onCloseBotWizard();
        },
      };
    }
    if (subpage === 'models') {
      return {
        title: t('flow.models'),
        onBack: () => setSubpage(null),
      };
    }
    if (subpage === 'avatar') {
      return {
        title: t('bot.changeAvatar'),
        onBack: () => setSubpage(null),
      };
    }
    if (activeCapKind && capSubview.kind !== 'list') {
      if (capSubview.kind === 'add') {
        return {
          title: activeCapKind === 'skills' ? t('bot.skillInstallBtn') : t('bot.mcpAddBtn'),
          backDisabled: capBusy,
          onBack: () => {
            if (!capBusy) setCapSubview({ kind: 'list' });
          },
        };
      }
      if (capSubview.kind === 'remove') {
        return {
          title: t('bot.confirmRemoveTitle'),
          backDisabled: capBusy,
          onBack: () => {
            if (!capBusy) setCapSubview({ kind: 'detail', id: capSubview.id });
          },
        };
      }
      const sectionLabel = t(TAB_LABEL_KEYS[activeTab]);
      return {
        title: t('bot.detailTitleSuffix', { label: sectionLabel }),
        backDisabled: capBusy,
        onBack: () => {
          if (capBusy) return;
          if (capSubview.returnToMemoryId) {
            setActiveTab('constellation');
            setCapSubview({ kind: 'detail', id: capSubview.returnToMemoryId });
          } else {
            setCapSubview({ kind: 'list' });
          }
        },
      };
    }
    return null;
  }, [view.wizard, subpage, activeCapKind, capSubview, capBusy, activeTab, actions]);

  React.useLayoutEffect(() => {
    onHeaderChangeRef.current?.(activeHeader);
    return () => {
      onHeaderChangeRef.current?.(null);
    };
  }, [activeHeader]);

  React.useEffect(() => {
    if (!activeHeader || typeof document === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
      if (view.exitPrompt || pendingLeave || document.getElementById('flux-confirm-modal-overlay')) return;
      if (activeHeader.backDisabled) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      activeHeader.onBack();
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [activeHeader, view.exitPrompt, pendingLeave]);

  const boundModelId = draft?.model ?? '';
  const boundProvider = draft?.provider ?? activeDetail?.provider;
  const matchedModelOpt = availableModels.find(
    (m) => m.id === boundModelId && (!boundProvider || m.provider === boundProvider),
  );
  const currentModelOffline = Boolean(
    boundModelId && availableModels.length > 0 && !matchedModelOpt,
  );
  const modelPresentation = boundModelId
    ? presentModel(boundModelId, matchedModelOpt?.providerName || boundProvider)
    : null;
  const modelDisplayLabel = currentModelOffline
    ? t('bot.modelOffline', { model: boundModelId })
    : matchedModelOpt?.name || modelPresentation?.name || boundModelId || t('bot.modelUnbound');
  const modelProviderLabel =
    matchedModelOpt?.providerName || modelPresentation?.vendor || boundProvider || '';

  const enabledSkillIds = React.useMemo(
    () =>
      activeDetail && draft
        ? activeDetail.skills.rows.filter((row) => !draft.disabledSkills.includes(row.id)).map((row) => row.id)
        : [],
    [activeDetail, draft],
  );

  const canResetAvatar = canResetBotAvatar({
    activeId,
    hasDetail: Boolean(activeDetail),
    draft,
    effectiveAvatar,
    locked,
    status: status.status,
  });

  const isEmptyRoster =
    !isGatewayOffline &&
    rosterItems.length === 0 &&
    (status.status === 'empty_list' ||
      (view.roster.length === 0 &&
        status.status !== 'fetching_list' &&
        status.status !== 'uninitialized' &&
        status.status !== 'list_error'));

  const showForm =
    !isGatewayOffline &&
    Boolean(activeDetail && draft) &&
    status.status !== 'detail_error' &&
    status.status !== 'loading_detail';

  const showUnsavedFooter =
    dirty &&
    showForm &&
    !view.wizard?.open &&
    subpage === null &&
    capSubview.kind !== 'add' &&
    capSubview.kind !== 'remove';

  const standaloneSubpageHeader =
    activeHeader && !onHeaderChange ? (
      <div className="mb-3 flex shrink-0 items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          density="desktop"
          data-bot-subpage-back="true"
          disabled={activeHeader.backDisabled}
          aria-label={t('flow.back')}
          onClick={activeHeader.onBack}
        >
          <ArrowLeft size={16} aria-hidden="true" />
        </Button>
        <h3 className="text-section font-semibold text-foreground">{activeHeader.title}</h3>
      </div>
    ) : null;

  const discardDialog = (
    <BotDiscardDialog
      open={Boolean(view.exitPrompt) || Boolean(pendingLeave)}
      density="desktop"
      busy={locked}
      onKeepDraft={() => {
        if (view.exitPrompt) {
          actions.onConfirmBotExit('keep');
          return;
        }
        const pending = pendingLeave;
        setPendingLeave(null);
        if (pending?.kind === 'switch') performSwitch(pending.item, true);
        else if (pending?.kind === 'create') actions.onOpenBotWizard('blank');
      }}
      onDiscard={() => {
        if (view.exitPrompt) {
          actions.onConfirmBotExit('discard');
          return;
        }
        const pending = pendingLeave;
        setPendingLeave(null);
        if (activeId) actions.onResetBotDraft(activeId);
        if (pending?.kind === 'switch') performSwitch(pending.item, false);
        else if (pending?.kind === 'create') actions.onOpenBotWizard('blank');
      }}
      onStay={() => {
        if (view.exitPrompt) actions.onCancelBotExit();
        setPendingLeave(null);
      }}
    />
  );

  if (view.wizard?.open) {
    return (
      <div data-bot-manager="true" data-bot-subpage="wizard" className="flux-bot-detail flux-bot-col h-full">
        {standaloneSubpageHeader}
        <div className="flux-bot-padded flux-bot-scroll flux-bot-grow scrollbar-thin">
          <BotWizardForm settingsSnapshot={snapshot} settingsActions={actions} density="desktop" />
        </div>
        {discardDialog}
      </div>
    );
  }

  if (subpage === 'models' && showForm && draft) {
    return (
      <div data-bot-manager="true" data-bot-subpage="models" className="flux-bot-detail flux-bot-col h-full">
        {standaloneSubpageHeader}
        <BotModelPickerPanel
          key="model"
          density="desktop"
          botId={headerBotId}
          botName={headerBotName}
          botAvatar={headerBotAvatar}
          gatewayName={headerGatewayName}
          currentModel={draft.model}
          currentProvider={draft.provider}
          availableModels={availableModels}
          disabled={locked}
          onCancel={() => setSubpage(null)}
          onApply={(model, provider) => {
            patchDraft({ model, provider });
            setSubpage(null);
          }}
          onOpenProviders={() => actions.onSelectSection('providers')}
        />
        {discardDialog}
      </div>
    );
  }

  if (subpage === 'avatar' && showForm) {
    return (
      <div data-bot-manager="true" data-bot-subpage="avatar" className="flux-bot-detail flux-bot-col h-full">
        {standaloneSubpageHeader}
        <BotAvatarPickerPanel
          key="avatar"
          density="desktop"
          botId={headerBotId}
          botName={headerBotName}
          botAvatar={headerBotAvatar}
          gatewayName={headerGatewayName}
          canReset={canResetAvatar}
          disabled={locked}
          onSelectAvatarDataUrl={(dataUrl) => {
            patchDraft({ avatar: { kind: 'replace', dataUrl } });
            setSubpage(null);
          }}
          onResetAvatar={() => {
            patchDraft({ avatar: { kind: 'clear' } });
            setSubpage(null);
          }}
        />
        {discardDialog}
      </div>
    );
  }

  const renderWorkbenchForTab = (kind: BotCapabilityKind): React.ReactElement => {
    const isCurrentTab = capKindForTab(activeTab) === kind;
    const effectiveSubview: BotCapabilitySubview = isCurrentTab ? capSubview : { kind: 'list' };
    return (
      <BotCapabilityWorkbench
        kind={kind}
        density="desktop"
        botId={activeId}
        botName={headerBotName}
        botAvatar={headerBotAvatar}
        gatewayId={snapshot.selectedGatewayId}
        gatewayVersion={
          snapshot.selectedGatewayCapabilityProfile?.rawVersion ??
          snapshot.gateways?.find((g) => g.id === snapshot.selectedGatewayId)?.version ??
          null
        }
        gatewayName={headerGatewayName}
        isVisible={isCurrentTab}
        dirty={dirty}
        locked={locked}
        subview={effectiveSubview}
        onSubviewChange={(next) => {
          setCapSubview(next);
        }}
        onBusyChange={isCurrentTab ? setCapBusy : undefined}
        list={
          kind === 'toolsets'
            ? activeDetail?.toolsets
            : kind === 'skills'
              ? activeDetail?.skills
              : kind === 'mcp'
                ? activeDetail?.mcpServers
                : undefined
        }
        enabledIds={
          kind === 'toolsets'
            ? draft?.enabledToolsets
            : kind === 'skills'
              ? enabledSkillIds
              : kind === 'mcp'
                ? draft?.enabledMcpServers
                : undefined
        }
        onToggle={(id, next) => {
          if (!activeDetail || !draft) return;
          if (kind === 'toolsets') {
            patchDraft({
              enabledToolsets: toggleCapabilityId(activeDetail.toolsets, draft.enabledToolsets, id, next),
            });
          } else if (kind === 'skills') {
            if (!activeDetail.skills.authoritative) return;
            const disabledSet = new Set(draft.disabledSkills);
            if (next) disabledSet.delete(id);
            else disabledSet.add(id);
            patchDraft({ disabledSkills: Array.from(disabledSet) });
          } else if (kind === 'mcp') {
            patchDraft({
              enabledMcpServers: toggleCapabilityId(activeDetail.mcpServers, draft.enabledMcpServers, id, next),
            });
          }
        }}
        learningState={snapshot.learningState}
        learningDetail={snapshot.learningDetail}
        onLoadLearningGraph={actions.onLoadLearningGraph}
        onLoadLearningDetail={actions.onLoadLearningDetail}
        onOpenRelatedSkill={
          kind === 'memory'
            ? (skillName) => {
                const matched = activeDetail?.skills.rows.find(
                  (row) => row.id === skillName || row.label === skillName,
                );
                const returnId = capSubview.kind === 'detail' ? capSubview.id : undefined;
                if (matched) {
                  setActiveTab('skills');
                  setCapSubview({ kind: 'detail', id: matched.id, returnToMemoryId: returnId });
                } else {
                  setActiveTab('skills');
                  setCapSubview({ kind: 'list' });
                }
              }
            : undefined
        }
        onInspectSkill={actions.onInspectSkill}
        onSearchSkillsHub={actions.onSearchSkillsHub}
        onInstallSkill={actions.onInstallSkill}
        onFetchMcpCatalog={actions.onFetchMcpCatalog}
        onAddMcpServer={actions.onAddMcpServer}
        onTestMcpServer={actions.onTestMcpServer}
        onRemoveMcpServer={actions.onRemoveMcpServer}
        onCopy={actions.onCopy}
        onNotify={actions.onNotify}
      />
    );
  };

  if (showForm && activeCapKind && capSubview.kind !== 'list') {
    return (
      <div data-bot-manager="true" data-bot-view="studio" className="flux-bot-detail flux-bot-col h-full">
        {standaloneSubpageHeader}
        <div className="flux-bot-padded flux-bot-scroll flux-bot-grow scrollbar-thin">
          {renderWorkbenchForTab(activeCapKind)}
        </div>
        {showUnsavedFooter ? (
          <div className="flux-bot-footer" data-testid="bot-unsaved-footer">
            <span className="mr-auto text-aux text-muted-foreground">{t('bot.unsavedChanges')}</span>
            <Button
              type="button"
              density="desktop"
              size="action"
              variant="outline"
              data-bot-reset="true"
              disabled={locked}
              onClick={() => actions.onResetBotDraft(activeId)}
            >
              {t('bot.resetBtn')}
            </Button>
            <Button
              type="button"
              density="desktop"
              size="action"
              variant="default"
              data-bot-save="true"
              disabled={locked}
              onClick={() => void handleSave()}
            >
              {locked ? t('bot.saving') : t('bot.saveChangesBtn')}
            </Button>
          </div>
        ) : null}
        {discardDialog}
      </div>
    );
  }

  return (
    <div data-bot-manager="true" data-bot-view="studio" className="flux-bot-detail flux-bot-col h-full">
      {!isGatewayOffline && (status.status === 'uninitialized' || status.status === 'fetching_list') && rosterItems.length === 0 ? (
        <div className="flex flex-1 flex-col gap-5 py-5" aria-busy="true">
          <div className="flex items-center gap-4">
            <Skeleton className="size-20 rounded-full" />
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton className="h-6 w-40 rounded-card" />
              <Skeleton className="h-4 w-56 rounded-card" />
            </div>
          </div>
          <Skeleton className="h-9 w-full rounded-card" />
          <Skeleton className="h-48 w-full rounded-card" />
        </div>
      ) : isEmptyRoster ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState
            icon={<BotIcon size={24} />}
            title={t('bot.emptyRoster')}
            description={t('bot.emptyRosterHint')}
            actions={
              <Button
                type="button"
                density="desktop"
                size="action"
                variant="default"
                data-testid="bot-create"
                onClick={() => actions.onOpenBotWizard('blank')}
              >
                {t('bot.createFirst')}
              </Button>
            }
          />
        </div>
      ) : (
        <>
          {view.errorBanner && !view.confirmPending ? (
            <div
              role="alert"
              className="mb-3 flex shrink-0 items-start justify-between gap-3 rounded-card border border-destructive bg-card px-3 py-2"
            >
              <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-caption text-destructive">
                {view.errorBanner}
              </p>
              <Tooltip content={t('bot.errorBannerDismiss')} placement="left">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  type="button"
                  aria-label={t('bot.errorBannerDismiss')}
                  onClick={actions.onDismissBotError}
                  className="shrink-0"
                >
                  <X aria-hidden="true" className="size-3" />
                </Button>
              </Tooltip>
            </div>
          ) : null}

          {view.confirmPending ? (
            <div
              role="status"
              aria-live="polite"
              data-bot-confirm="true"
              className="mb-3 flex shrink-0 flex-col gap-2 rounded-card border border-warning bg-card px-3 py-2"
            >
              <p className="whitespace-pre-wrap break-words text-caption text-warning">
                {view.confirmPending.message || t('bot.confirmRequired')}
              </p>
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="action"
                  disabled={locked}
                  onClick={actions.onDismissBotConfirm}
                >
                  {t('bot.confirmDismiss')}
                </Button>
                <Button
                  type="button"
                  variant="default"
                  size="action"
                  disabled={locked}
                  onClick={() => void handleSave({ confirmExpensive: true })}
                >
                  {t('bot.confirmSave')}
                </Button>
              </div>
            </div>
          ) : null}

          <div
            className={
              activeTab === 'soul' && showForm && !isGatewayOffline
                ? 'flux-bot-padded flux-bot-scroll flux-bot-scroll-fill flux-bot-grow scrollbar-thin'
                : 'flux-bot-padded flux-bot-scroll flux-bot-grow scrollbar-thin'
            }
          >
            {headerBotId ? (
              <BotProfileHeader
                density="desktop"
                botId={headerBotId}
                displayName={headerBotName}
                draftDisplayName={draft?.displayName}
                avatar={headerBotAvatar}
                gatewayName={headerGatewayName}
                isDefault={headerIsDefault}
                originalIsDefault={headerOriginalIsDefault}
                isDirty={dirty}
                isOffline={isGatewayOffline}
                disabled={locked}
                onOpenAvatar={() => setSubpage('avatar')}
                onDisplayNameChange={showForm && draft ? (value) => patchDraft({ displayName: value }) : undefined}
                onDefaultChange={showForm && draft ? (checked) => patchDraft({ isDefault: checked }) : undefined}
                onCopyId={() => void handleCopyId()}
                rosterItems={rosterItems}
                rosterGateways={rosterGateways}
                activeRosterKey={activeRosterKey}
                pickerOpen={pickerOpen}
                onPickerOpenChange={setPickerOpen}
                onSelectRosterBot={handleRequestSelectBot}
                onCreateBot={handleRequestCreateBot}
              />
            ) : null}

            {isGatewayOffline ? (
              <EmptyState
                tone="error"
                icon={<WifiOff size={22} />}
                title={t('bot.gatewayOfflineTitle', { name: headerGatewayName || selectedGatewayId })}
                description={t('bot.gatewayOfflineDesc')}
                actions={
                  selectedGateway?.status === 'auth_error' && actions.onRelayReauthorizeDevice ? (
                    <Button
                      type="button"
                      density="desktop"
                      size="action"
                      variant="default"
                      data-testid="relay-reauthorize-device-btn"
                      disabled={Boolean(snapshot.relayAccount?.busy)}
                      onClick={() => void actions.onRelayReauthorizeDevice?.()}
                    >
                      {t('bot.reconnectBtn')}
                    </Button>
                  ) : actions.onConnectGatewayInstance && selectedGateway ? (
                    <Button
                      type="button"
                      density="desktop"
                      size="action"
                      variant="default"
                      onClick={() => void actions.onConnectGatewayInstance?.(selectedGateway.id)}
                    >
                      {t('bot.reconnectBtn')}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      density="desktop"
                      size="action"
                      variant="outline"
                      onClick={() => actions.onSelectSection('gateway')}
                    >
                      {t('bot.reconnectBtn')}
                    </Button>
                  )
                }
              />
            ) : status.status === 'list_error' ? (
              <EmptyState
                title={t('bot.loadFailedTitle')}
                description={status.message}
                actions={
                  <Button type="button" density="desktop" size="action" variant="outline" onClick={actions.onRetryBotList}>
                    {t('bot.retry')}
                  </Button>
                }
              />
            ) : status.status === 'detail_error' ? (
              <EmptyState
                title={t('bot.loadFailed')}
                description={status.message}
                actions={
                  <Button
                    type="button"
                    density="desktop"
                    size="action"
                    variant="outline"
                    onClick={() => actions.onSelectBotSettle(activeId, snapshot.selectedGatewayId)}
                  >
                    {t('bot.retry')}
                  </Button>
                }
              />
            ) : !showForm || !activeDetail || !draft ? (
              <div className="flex flex-col gap-4 py-4" aria-busy="true">
                <Skeleton className="h-9 w-full rounded-card" />
                <Skeleton className="h-12 w-full rounded-card" />
                <Skeleton className="h-24 w-full rounded-card" />
              </div>
            ) : (
              <Tabs
                value={activeTab}
                className={activeTab === 'soul' ? 'flex min-h-0 flex-1 flex-col' : undefined}
                onValueChange={(next) => {
                  setActiveTab(next as BotDetailTab);
                  setCapSubview({ kind: 'list' });
                }}
              >
                <div className="flux-bot-tabscroll shrink-0">
                  <TabsList
                    align="equal"
                    hairline
                    itemCount={DETAIL_TABS.length}
                    ariaLabel={t('settings.sectionAgents')}
                    className="h-full"
                  >
                    {DETAIL_TABS.map((tab) => (
                      <TabsTrigger key={tab} value={tab} data-bot-tab={tab}>
                        {t(TAB_LABEL_KEYS[tab])}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </div>

                <MemoBotTabPanel
                  tab="basic"
                  className={activeTab === 'basic' ? 'min-w-0' : 'hidden min-w-0'}
                  deps={[
                    activeId,
                    draft.displayName,
                    draft.description,
                    draft.model,
                    draft.provider,
                    draft.isDefault,
                    headerGatewayName,
                    locked,
                    modelDisplayLabel,
                    modelProviderLabel,
                  ]}
                >
                  <BotBasicInfoForm
                    density="desktop"
                    botId={activeId}
                    displayName={draft.displayName}
                    description={draft.description}
                    modelId={boundModelId}
                    modelLabel={modelDisplayLabel}
                    providerLabel={modelProviderLabel}
                    isDefault={draft.isDefault}
                    gatewayName={headerGatewayName}
                    disabled={locked}
                    showModelPicker
                    onDisplayNameChange={(value) => patchDraft({ displayName: value })}
                    onDescriptionChange={(value) => patchDraft({ description: value })}
                    onOpenModelPicker={() => setSubpage('models')}
                    onDefaultChange={(checked) => patchDraft({ isDefault: checked })}
                    onCopyId={() => void handleCopyId()}
                  />
                </MemoBotTabPanel>

                <MemoBotTabPanel
                  tab="soul"
                  anchorId="bot-soul"
                  className={activeTab === 'soul' ? 'flex min-h-0 flex-1 flex-col' : 'hidden min-w-0'}
                  deps={[activeId, draft.soul, locked]}
                >
                  <BotSoulEditorForm
                    soul={draft.soul}
                    disabled={locked}
                    onChange={(value) => patchDraft({ soul: value })}
                  />
                </MemoBotTabPanel>

                <MemoBotTabPanel
                  tab="toolsets"
                  anchorId="bot-toolsets"
                  className={activeTab === 'toolsets' ? 'min-w-0' : 'hidden min-w-0'}
                  deps={[activeId, activeDetail.toolsets, draft.enabledToolsets, dirty, locked, activeTab, capSubview]}
                >
                  {renderWorkbenchForTab('toolsets')}
                </MemoBotTabPanel>

                <MemoBotTabPanel
                  tab="skills"
                  anchorId="bot-skills"
                  className={activeTab === 'skills' ? 'min-w-0' : 'hidden min-w-0'}
                  deps={[activeId, activeDetail.skills, enabledSkillIds, dirty, locked, activeTab, capSubview]}
                >
                  {renderWorkbenchForTab('skills')}
                </MemoBotTabPanel>

                <MemoBotTabPanel
                  tab="mcp"
                  anchorId="bot-mcp"
                  className={activeTab === 'mcp' ? 'min-w-0' : 'hidden min-w-0'}
                  deps={[activeId, activeDetail.mcpServers, draft.enabledMcpServers, dirty, locked, activeTab, capSubview]}
                >
                  {renderWorkbenchForTab('mcp')}
                </MemoBotTabPanel>

                <MemoBotTabPanel
                  tab="constellation"
                  anchorId="bot-memory"
                  className={activeTab === 'constellation' ? 'min-w-0' : 'hidden min-w-0'}
                  deps={[activeId, snapshot.learningState, snapshot.learningDetail, activeTab, capSubview]}
                >
                  {renderWorkbenchForTab('memory')}
                </MemoBotTabPanel>
              </Tabs>
            )}
          </div>

          {showUnsavedFooter ? (
            <div className="flux-bot-footer" data-testid="bot-unsaved-footer">
              <span className="mr-auto text-aux text-muted-foreground">{t('bot.unsavedChanges')}</span>
              <Button
                type="button"
                density="desktop"
                size="action"
                variant="outline"
                data-bot-reset="true"
                disabled={locked}
                onClick={() => actions.onResetBotDraft(activeId)}
              >
                {t('bot.resetBtn')}
              </Button>
              <Button
                type="button"
                density="desktop"
                size="action"
                variant="default"
                data-bot-save="true"
                disabled={locked}
                onClick={() => void handleSave()}
              >
                {locked ? t('bot.saving') : t('bot.saveChangesBtn')}
              </Button>
            </div>
          ) : null}
        </>
      )}
      {discardDialog}
    </div>
  );
}
