import * as React from 'react';
import {
  Bot as BotIcon,
  Box,
  Brain,
  ChevronLeft,
  ChevronRight,
  Clock3,
  List,
  Network,
  NotebookPen,
  Plus,
  Shapes,
  UserRound,
  WifiOff,
  Wrench,
  X,
} from 'lucide-react';
import {
  draftFromDetail,
  isBotDraftDirty,
  normalizeLearningProfile,
  type GatewayConnectionPhase,
  type LearningLoadState,
} from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { presentModel } from '../../lib/modelPresentation.js';
import { Button } from '../primitives/Button.js';
import { BotAvatarDeck, type BotAvatarDeckItem } from '../patterns/BotAvatarDeck.js';
import {
  BotRosterList,
  type BotRosterGatewayOption,
  type BotRosterItem,
} from '../patterns/BotRosterList.js';
import { EmptyState } from '../patterns/EmptyState.js';
import { ModelVendorIcon } from '../patterns/ModelSelector.js';
import type { LeftRailProfile } from '../leftRailModel.js';
import type { BotRosterEntry, SettingsActions, SettingsSnapshot } from '../settings/settingsModel.js';
import {
  computeSoulLineCount,
  countEnabledCapabilities,
  resolveBotAvatar,
  resolveBotDisplayTitle,
} from '../settings/botPanelLogic.js';
import { BotDiscardDialog } from '../settings/BotDiscardDialog.js';
import {
  resolveShortModelName,
  type MobileBotSubpage,
} from './mobileShellModel.js';
import { MobileBotSaveBar } from './MobileMenuPrimitives.js';
import type { MobileModelOption } from './types.js';

export interface MobileBotHubScreenProps {
  allProfiles: LeftRailProfile[];
  activeBotName: string;
  onBackToChats?: () => void;
  detailBack?: React.MutableRefObject<(() => void) | null>;
  gatewayConnected: boolean;
  connectionPhase?: GatewayConnectionPhase;
  settingsSnapshot: SettingsSnapshot;
  modelDetails: MobileModelOption[];
  learningState?: LearningLoadState;
  onSelectBotSubpage: (subpage: Exclude<MobileBotSubpage, null>) => void;
  onOpenBotChat: (botName: string, gatewayId?: string) => void;
  onOpenSettingsGateway: () => void;
  onOpenBotAutomation?: (botName: string, gatewayId?: string) => void;
  botCronCount?: number;
  onHapticSelection?: () => void;
  settingsActions: SettingsActions;
}

type PendingMobileLeave =
  | { readonly kind: 'switch'; readonly item: BotRosterItem }
  | { readonly kind: 'list' }
  | { readonly kind: 'create' }
  | { readonly kind: 'chats' };

function toFallbackRoster(
  profiles: readonly LeftRailProfile[],
  settingsProfiles: SettingsSnapshot['profiles'],
  defaultGatewayId: string,
): Array<BotRosterEntry & { gatewayId: string }> {
  const modelMap = new Map<string, string>();
  const descMap = new Map<string, string>();
  if (settingsProfiles.status === 'ready') {
    for (const sp of settingsProfiles.data) {
      if (sp.model) modelMap.set(sp.name.toLowerCase(), sp.model);
      if (sp.description) descMap.set(sp.name.toLowerCase(), sp.description);
    }
  }
  return profiles.map((p) => ({
    id: p.name,
    gatewayId: p.gatewayId || defaultGatewayId,
    displayName: p.displayName || p.name,
    model: modelMap.get(p.name.toLowerCase()) || '',
    description: descMap.get(p.name.toLowerCase()) || p.description || '',
    avatar: p.avatar,
    isDefault: Boolean(p.isDefault || p.name.toLowerCase() === 'default'),
    hasDraft: false,
  }));
}

/**
 * 移动端 BOT 首页与「全部 BOT」列表页（100% 对齐 Flux-DS2-BOT.html，复用 DS 2.0 共享模式）。
 */
export function MobileBotHubScreen(
  props: MobileBotHubScreenProps & { currentOverride?: BotRosterEntry },
): React.ReactElement {
  const {
    allProfiles,
    activeBotName,
    onBackToChats,
    detailBack,
    gatewayConnected,
    connectionPhase,
    settingsSnapshot,
    modelDetails,
    learningState: propLearningState,
    onSelectBotSubpage,
    onOpenSettingsGateway,
    onOpenBotAutomation,
    botCronCount = 0,
    onHapticSelection,
    settingsActions,
    currentOverride,
  } = props;

  const view = settingsSnapshot.botManagement;
  const gateways = settingsSnapshot.gateways ?? [];
  const selectedGatewayId = settingsSnapshot.selectedGatewayId ?? gateways[0]?.id ?? 'default';
  const gatewayById = React.useMemo(() => new Map(gateways.map((gw) => [gw.id, gw])), [gateways]);

  const [listOpen, setListOpen] = React.useState(false);
  const [searchQuery, setSearchQuery] = React.useState('');
  const [gatewayScope, setGatewayScope] = React.useState('all');
  const [pendingLeave, setPendingLeave] = React.useState<PendingMobileLeave | null>(null);
  const [selectedRef, setSelectedRef] = React.useState<BotRosterItem | null>(null);

  const roster = view.roster ?? [];
  const availableModels = view.availableModels ?? [];
  const rawEntries = React.useMemo<Array<BotRosterEntry & { gatewayId: string }>>(() => {
    if (settingsSnapshot.botDirectory && settingsSnapshot.botDirectory.length > 0) {
      return settingsSnapshot.botDirectory;
    }
    if (roster.length > 0) {
      return roster.map((row) => ({ ...row, gatewayId: selectedGatewayId }));
    }
    if (allProfiles.length > 0) {
      return toFallbackRoster(allProfiles, settingsSnapshot.profiles, selectedGatewayId);
    }
    if (currentOverride) {
      return [{ ...currentOverride, gatewayId: selectedGatewayId }];
    }
    return [];
  }, [
    settingsSnapshot.botDirectory,
    settingsSnapshot.profiles,
    roster,
    allProfiles,
    selectedGatewayId,
    currentOverride,
  ]);

  const activeId =
    currentOverride?.id ||
    view.activeBotId ||
    activeBotName ||
    rawEntries[0]?.id ||
    '';

  const activeDetail =
    view.activeDetail && view.activeDetail.id.toLowerCase() === activeId.toLowerCase()
      ? view.activeDetail
      : undefined;
  const draft = activeDetail ? (view.activeDraft ?? draftFromDetail(activeDetail)) : null;
  const dirty = Boolean(activeDetail && draft && isBotDraftDirty(activeDetail, draft));
  const saving = view.status.status === 'saving' || view.isBusy;

  const selectedGateway = gatewayById.get(selectedGatewayId) ?? gateways[0];
  const isGatewayOffline = Boolean(
    selectedGateway
      ? selectedGateway.status !== 'connected'
      : !gatewayConnected && !activeDetail && (connectionPhase === undefined || connectionPhase === 'unconfigured'),
  );

  const effectiveAvatar = resolveBotAvatar(
    activeDetail?.avatar ||
      roster.find((r) => r.id === activeId)?.avatar ||
      rawEntries.find((r) => r.id === activeId && r.gatewayId === selectedGatewayId)?.avatar,
    draft ?? undefined,
  );
  const effectiveTitle = resolveBotDisplayTitle(
    activeDetail?.displayName ||
      roster.find((r) => r.id === activeId)?.displayName ||
      rawEntries.find((r) => r.id === activeId && r.gatewayId === selectedGatewayId)?.displayName ||
      currentOverride?.displayName ||
      '',
    activeId,
    draft ?? undefined,
  );

  const rosterGateways: BotRosterGatewayOption[] = React.useMemo(() => {
    if (gateways.length > 0) {
      return gateways.map((gw) => ({
        id: gw.id,
        name: gw.name,
        offline: gw.status !== 'connected',
      }));
    }
    const ids = new Set<string>();
    for (const entry of rawEntries) ids.add(entry.gatewayId);
    return Array.from(ids).map((id) => ({ id, name: id }));
  }, [gateways, rawEntries]);

  const rosterItems: BotRosterItem[] = React.useMemo(
    () =>
      rawEntries.map((entry) => {
        const gw = gatewayById.get(entry.gatewayId);
        const isCurrent = entry.id.toLowerCase() === activeId.toLowerCase() && entry.gatewayId === selectedGatewayId;
        const modelId = isCurrent && draft ? draft.model : entry.model;
        const providerId = isCurrent && draft ? draft.provider : undefined;
        const matchedOpt = availableModels.find(
          (m) => m.id === modelId && (!providerId || m.provider === providerId),
        );
        const presented = modelId ? presentModel(modelId, matchedOpt?.providerName || providerId) : null;
        const modelLabel =
          matchedOpt?.name ||
          (modelId ? resolveShortModelName(modelId, modelDetails, presented?.name || modelId, providerId) : t('bot.modelDefault'));
        const providerName = matchedOpt?.providerName || presented?.vendor || '';
        return {
          key: `${entry.gatewayId}\0${entry.id}`,
          id: entry.id,
          gatewayId: entry.gatewayId,
          gatewayName: gw?.name ?? (gateways.length > 0 ? entry.gatewayId : ''),
          displayName: isCurrent ? effectiveTitle : entry.displayName || entry.id,
          avatar: isCurrent ? effectiveAvatar ?? entry.avatar : entry.avatar,
          modelId,
          modelLabel,
          providerName,
          isDefault: isCurrent && draft ? draft.isDefault : entry.isDefault,
          hasDraft: isCurrent ? dirty : entry.hasDraft,
          isOffline: gw ? gw.status !== 'connected' : false,
        };
      }),
    [
      rawEntries,
      gatewayById,
      activeId,
      selectedGatewayId,
      draft,
      availableModels,
      modelDetails,
      gateways.length,
      effectiveTitle,
      effectiveAvatar,
      dirty,
    ],
  );

  const deckItems: BotAvatarDeckItem[] = React.useMemo(
    () =>
      rosterItems.map((item, idx) => ({
        key: item.key,
        id: item.id,
        name: item.displayName,
        avatar: item.avatar,
        gatewayName: item.gatewayName,
        description: rawEntries[idx]?.description ?? '',
        isDefault: item.isDefault,
        hasDraft: item.hasDraft,
        isOffline: item.isOffline,
      })),
    [rosterItems, rawEntries],
  );

  const activeKey =
    selectedRef && isGatewayOffline && selectedRef.gatewayId === selectedGatewayId
      ? selectedRef.key
      : rosterItems.find((item) => item.id.toLowerCase() === activeId.toLowerCase() && item.gatewayId === selectedGatewayId)?.key ??
        rosterItems[0]?.key ??
        '';

  const currentItem =
    rosterItems.find((item) => item.key === activeKey) ??
    (selectedRef && selectedRef.gatewayId === selectedGatewayId ? selectedRef : rosterItems[0]);

  const performSwitch = React.useCallback(
    (item: BotRosterItem, keepDraft = false): void => {
      onHapticSelection?.();
      setSelectedRef(item);
      setListOpen(false);
      settingsActions.onSelectBotSettle(item.id, item.gatewayId, keepDraft ? { keepDraft: true } : undefined);
    },
    [onHapticSelection, settingsActions],
  );

  const requestSelectBot = (item: BotRosterItem): void => {
    if (item.key === activeKey) {
      setListOpen(false);
      return;
    }
    if (dirty) {
      setPendingLeave({ kind: 'switch', item });
      return;
    }
    performSwitch(item);
  };

  const requestOpenList = (): void => {
    setSearchQuery('');
    setGatewayScope('all');
    setListOpen(true);
  };

  const requestCreate = (): void => {
    if (dirty) {
      setPendingLeave({ kind: 'create' });
      return;
    }
    settingsActions.onOpenBotWizard('blank');
  };

  const requestBackToChats = React.useCallback((): void => {
    if (dirty) {
      setPendingLeave({ kind: 'chats' });
      return;
    }
    onBackToChats?.();
  }, [dirty, onBackToChats]);

  // 接入移动端硬件返回键（关闭确认弹窗 -> 退出全部 BOT 列表 -> 脏拦截离开）
  React.useLayoutEffect(() => {
    if (!detailBack) return;
    if (pendingLeave) {
      detailBack.current = () => setPendingLeave(null);
    } else if (listOpen) {
      detailBack.current = () => setListOpen(false);
    } else if (dirty) {
      detailBack.current = () => setPendingLeave({ kind: 'chats' });
    } else {
      detailBack.current = null;
    }
    return () => {
      detailBack.current = null;
    };
  }, [detailBack, pendingLeave, listOpen, dirty]);

  const discardDialog = (
    <BotDiscardDialog
      open={Boolean(pendingLeave) || Boolean(view.exitPrompt)}
      density="mobile"
      busy={saving}
      onKeepDraft={() => {
        if (view.exitPrompt) {
          settingsActions.onConfirmBotExit('keep');
          return;
        }
        const pending = pendingLeave;
        setPendingLeave(null);
        if (pending?.kind === 'switch') performSwitch(pending.item, true);
        else if (pending?.kind === 'create') settingsActions.onOpenBotWizard('blank');
        else if (pending?.kind === 'list') requestOpenList();
        else if (pending?.kind === 'chats') onBackToChats?.();
      }}
      onDiscard={() => {
        if (view.exitPrompt) {
          settingsActions.onConfirmBotExit('discard');
          return;
        }
        const pending = pendingLeave;
        setPendingLeave(null);
        if (currentItem) settingsActions.onResetBotDraft(currentItem.id);
        if (pending?.kind === 'switch') performSwitch(pending.item, false);
        else if (pending?.kind === 'create') settingsActions.onOpenBotWizard('blank');
        else if (pending?.kind === 'list') requestOpenList();
        else if (pending?.kind === 'chats') onBackToChats?.();
      }}
      onStay={() => {
        if (view.exitPrompt) settingsActions.onCancelBotExit();
        setPendingLeave(null);
      }}
    />
  );

  // ---------------- 全部 BOT 列表页 ----------------
  if (listOpen) {
    return (
      <div className="m-bot-hub flux-settings flux-bot-col" data-flux-island="" data-testid="mobile-bot-all-screen">
        <header className="flux-bot-mobile-header m-no-swipe">
          <div className="flex items-center">
            <Button
              type="button"
              density="mobile"
              variant="ghost"
              size="icon-sm"
              data-testid="mobile-bots-back-btn"
              aria-label={t('flow.back')}
              onClick={() => setListOpen(false)}
            >
              <ChevronLeft size={20} aria-hidden="true" />
            </Button>
          </div>
          <b>{t('bot.allBots')}</b>
          <div className="flux-bot-mobile-header-right">
            <Button
              type="button"
              density="mobile"
              variant="ghost"
              size="icon-sm"
              data-testid="mobile-bot-create-trigger"
              aria-label={t('flow.newBot')}
              title={t('flow.newBot')}
              onClick={requestCreate}
            >
              <Plus size={20} aria-hidden="true" />
            </Button>
          </div>
        </header>

        <BotRosterList
          density="mobile"
          items={rosterItems}
          gateways={rosterGateways}
          activeKey={activeKey}
          searchQuery={searchQuery}
          onSearchQueryChange={setSearchQuery}
          gatewayScope={gatewayScope}
          onGatewayScopeChange={setGatewayScope}
          onSelect={requestSelectBot}
        />

        {discardDialog}
      </div>
    );
  }

  // ---------------- BOT 首页（Hero Deck + 两组偏好菜单） ----------------
  const boundModelId = draft?.model ?? currentItem?.modelId ?? '';
  const boundProvider = draft?.provider ?? activeDetail?.provider;
  const matchedModelOpt = availableModels.find(
    (m) => m.id === boundModelId && (!boundProvider || m.provider === boundProvider),
  );
  const modelProviderLabel = matchedModelOpt?.providerName || boundProvider || '';
  const modelSummary = boundModelId
    ? resolveShortModelName(boundModelId, modelDetails, matchedModelOpt?.name || boundModelId, boundProvider)
    : t('bot.modelDefault');

  const soulLines = draft ? computeSoulLineCount(draft.soul) : 0;
  const soulSummary = draft
    ? draft.soul.trim()
      ? soulLines === 1
        ? t('bot.soulLinesOne')
        : t('bot.soulLinesMany', { count: soulLines })
      : t('mobile.botHub.soulEmptySummary')
    : '';

  const toolsetsSummary =
    activeDetail && draft
      ? `${countEnabledCapabilities(activeDetail.toolsets, draft.enabledToolsets)} / ${activeDetail.toolsets.rows.length}`
      : '';
  const skillsSummary =
    activeDetail && draft
      ? `${activeDetail.skills.rows.filter((r) => !draft.disabledSkills.includes(r.id)).length} / ${activeDetail.skills.rows.length}`
      : '';
  const mcpSummary =
    activeDetail && draft
      ? `${countEnabledCapabilities(activeDetail.mcpServers, draft.enabledMcpServers)} / ${activeDetail.mcpServers.rows.length}`
      : '';

  const effectiveLearning = propLearningState ?? settingsSnapshot.learningState;
  const normalizedActiveProfile = currentItem ? normalizeLearningProfile(currentItem.id) : '';
  const memoryCount =
    effectiveLearning?.status === 'ready' &&
    (!effectiveLearning.profile || normalizeLearningProfile(effectiveLearning.profile) === normalizedActiveProfile)
      ? effectiveLearning.graph.nodes.length
      : undefined;
  const memorySummary =
    memoryCount !== undefined ? t('bot.memoryCountSummary', { count: memoryCount }) : '';

  const gatewayName = selectedGateway?.name || currentItem?.gatewayName || '';

  return (
    <div className="m-bot-hub flux-settings flux-bot-col" data-flux-island="" data-testid="mobile-bot-hub">
      <header className="flux-bot-mobile-header m-no-swipe">
        <div className="flex items-center">
          <Button
            type="button"
            density="mobile"
            variant="ghost"
            size="icon-sm"
            data-testid="mobile-bots-back-btn"
            aria-label={t('automation.backToChatsAria')}
            onClick={requestBackToChats}
          >
            <ChevronLeft size={20} aria-hidden="true" />
          </Button>
        </div>
        <b>{t('settings.sectionAgents')}</b>
        <div className="flux-bot-mobile-header-right">
          {rosterItems.length > 0 ? (
            <Button
              type="button"
              density="mobile"
              variant="ghost"
              size="icon-sm"
              data-testid="mobile-bot-list-trigger"
              aria-label={t('bot.allBots')}
              title={t('bot.allBots')}
              onClick={requestOpenList}
            >
              <List size={20} aria-hidden="true" />
            </Button>
          ) : null}
          <Button
            type="button"
            density="mobile"
            variant="ghost"
            size="icon-sm"
            data-testid="mobile-bot-create-trigger"
            aria-label={t('flow.newBot')}
            title={t('flow.newBot')}
            onClick={requestCreate}
          >
            <Plus size={20} aria-hidden="true" />
          </Button>
        </div>
      </header>

      <div className="m-bot-hub__scroll flux-bot-scroll flux-bot-grow">
        {view.errorBanner ? (
          <div className="m-bot-banner m-bot-banner--error mx-4 mb-3" role="alert">
            <span className="m-bot-banner__text">{view.errorBanner}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              density="mobile"
              aria-label={t('bot.errorBannerDismiss')}
              onClick={settingsActions.onDismissBotError}
            >
              <X size={16} aria-hidden="true" />
            </Button>
          </div>
        ) : null}

        {view.confirmPending && currentItem ? (
          <div className="m-bot-banner m-bot-banner--warn mx-4 mb-3" role="status">
            <span className="m-bot-banner__text">{view.confirmPending.message || t('bot.confirmRequired')}</span>
            <div className="m-settings-btn-row">
              <Button
                type="button"
                variant="outline"
                size="action"
                density="mobile"
                onClick={settingsActions.onDismissBotConfirm}
              >
                {t('bot.confirmDismiss')}
              </Button>
              <Button
                type="button"
                variant="default"
                size="action"
                density="mobile"
                onClick={() => void settingsActions.onSaveBotConfig(currentItem.id, { confirmExpensive: true })}
              >
                {t('bot.confirmSave')}
              </Button>
            </div>
          </div>
        ) : null}

        {view.status.status === 'list_error' ? (
          <div className="m-bot-banner m-bot-banner--error mx-4 mb-3" role="alert">
            <span className="m-bot-banner__text">{view.status.message}</span>
            <Button
              type="button"
              variant="outline"
              size="action"
              density="mobile"
              onClick={settingsActions.onRetryBotList}
            >
              {t('bot.retry')}
            </Button>
          </div>
        ) : null}

        {view.status.status === 'detail_error' && currentItem ? (
          <div className="m-bot-banner m-bot-banner--error mx-4 mb-3" role="alert">
            <span className="m-bot-banner__text">{view.status.message}</span>
            <Button
              type="button"
              variant="outline"
              size="action"
              density="mobile"
              onClick={() => settingsActions.onSelectBotSettle(currentItem.id, currentItem.gatewayId)}
            >
              {t('bot.retry')}
            </Button>
          </div>
        ) : null}

        {connectionPhase === 'unconfigured' ? (
          <div className="m-home__offline-banner mx-4 mt-3" role="status">
            <span className="m-home__offline-text">{t('mobile.home.offlineTitle')}</span>
            <Button
              type="button"
              density="mobile"
              size="sm"
              variant="outline"
              onClick={onOpenSettingsGateway}
            >
              {t('mobile.home.offlineAction')}
            </Button>
          </div>
        ) : null}

        {rosterItems.length === 0 ? (
          <div className="px-4 py-8">
            <EmptyState
              icon={<BotIcon size={24} />}
              title={t('bot.emptyRoster')}
              description={t('bot.emptyRosterHint')}
              actions={
                <Button
                  type="button"
                  density="mobile"
                  size="action"
                  variant="default"
                  onClick={() => settingsActions.onOpenBotWizard('blank')}
                >
                  {t('bot.createFirst')}
                </Button>
              }
            />
          </div>
        ) : (
          <>
            <BotAvatarDeck
              items={deckItems}
              activeKey={activeKey}
              activeDisplayName={currentItem?.displayName}
              activeDescription={draft?.description ?? activeDetail?.description}
              activeIsDefault={draft?.isDefault ?? currentItem?.isDefault}
              activeOriginalIsDefault={activeDetail?.isDefault ?? currentItem?.isDefault}
              activeIsDirty={dirty}
              activeIsOffline={isGatewayOffline}
              onSelect={(deckItem) => {
                const matched = rosterItems.find((item) => item.key === deckItem.key);
                if (matched) requestSelectBot(matched);
              }}
            />

            {isGatewayOffline ? (
              <div className="px-4">
                <EmptyState
                  tone="error"
                  icon={<WifiOff size={22} />}
                  title={t('bot.gatewayOfflineTitle', { name: gatewayName || selectedGatewayId })}
                  description={t('bot.gatewayOfflineDesc')}
                  actions={
                    selectedGateway?.status === 'auth_error' && settingsActions.onRelayReauthorizeDevice ? (
                      <Button
                        type="button"
                        density="mobile"
                        size="action"
                        variant="default"
                        data-testid="relay-reauthorize-device-btn"
                        disabled={Boolean(settingsSnapshot.relayAccount?.busy)}
                        onClick={() => void settingsActions.onRelayReauthorizeDevice?.()}
                      >
                        {t('bot.reconnectBtn')}
                      </Button>
                    ) : settingsActions.onConnectGatewayInstance && selectedGateway ? (
                      <Button
                        type="button"
                        density="mobile"
                        size="action"
                        variant="default"
                        onClick={() => void settingsActions.onConnectGatewayInstance?.(selectedGateway.id)}
                      >
                        {t('bot.reconnectBtn')}
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        density="mobile"
                        size="action"
                        variant="outline"
                        onClick={onOpenSettingsGateway}
                      >
                        {t('bot.reconnectBtn')}
                      </Button>
                    )
                  }
                />
              </div>
            ) : (
              <div className="flux-bot-groups" data-testid="mobile-bot-groups">
                <section className="flux-bot-group">
                  <div className="flux-bot-group-card">
                    <button
                      type="button"
                      className="flux-bot-pref"
                      data-testid="mobile-bot-row-identity"
                      onClick={() => onSelectBotSubpage('identity')}
                    >
                      <UserRound size={18} aria-hidden="true" />
                      <span className="flux-bot-pref-label">{t('bot.tabBasic')}</span>
                      <span className="flux-bot-value" />
                      <ChevronRight size={16} aria-hidden="true" />
                    </button>

                    <button
                      type="button"
                      className="flux-bot-pref flux-bot-model-pref"
                      data-item="models"
                      data-testid="mobile-bot-row-model"
                      onClick={() => onSelectBotSubpage('model')}
                    >
                      <Box size={18} aria-hidden="true" />
                      <span className="flux-bot-pref-label">{t('bot.primaryModel')}</span>
                      <span className="flux-bot-value flux-bot-shortmodel">
                        {boundModelId ? (
                          <ModelVendorIcon
                            modelId={boundModelId}
                            providerName={modelProviderLabel}
                            size={16}
                            title={modelProviderLabel}
                          />
                        ) : null}
                        <span className="truncate">{modelSummary}</span>
                      </span>
                      <ChevronRight size={16} aria-hidden="true" />
                    </button>

                    <button
                      type="button"
                      className="flux-bot-pref"
                      data-testid="mobile-bot-row-soul"
                      onClick={() => onSelectBotSubpage('soul')}
                    >
                      <NotebookPen size={18} aria-hidden="true" />
                      <span className="flux-bot-pref-label">{t('bot.tabSoul')}</span>
                      <span className="flux-bot-value">{soulSummary}</span>
                      <ChevronRight size={16} aria-hidden="true" />
                    </button>
                  </div>
                </section>

                <section className="flux-bot-group">
                  <h3>{t('bot.capabilitiesSection')}</h3>
                  <div className="flux-bot-group-card">
                    <button
                      type="button"
                      className="flux-bot-pref"
                      data-testid="mobile-bot-row-toolsets"
                      onClick={() => onSelectBotSubpage('toolsets')}
                    >
                      <Wrench size={18} aria-hidden="true" />
                      <span className="flux-bot-pref-label">{t('bot.tabToolsets')}</span>
                      <span className="flux-bot-value">{toolsetsSummary}</span>
                      <ChevronRight size={16} aria-hidden="true" />
                    </button>

                    <button
                      type="button"
                      className="flux-bot-pref"
                      data-testid="mobile-bot-row-skills"
                      onClick={() => onSelectBotSubpage('skills')}
                    >
                      <Shapes size={18} aria-hidden="true" />
                      <span className="flux-bot-pref-label">{t('bot.tabSkills')}</span>
                      <span className="flux-bot-value">{skillsSummary}</span>
                      <ChevronRight size={16} aria-hidden="true" />
                    </button>

                    <button
                      type="button"
                      className="flux-bot-pref"
                      data-testid="mobile-bot-row-mcp"
                      onClick={() => onSelectBotSubpage('mcp')}
                    >
                      <Network size={18} aria-hidden="true" />
                      <span className="flux-bot-pref-label">{t('bot.tabMcp')}</span>
                      <span className="flux-bot-value">{mcpSummary}</span>
                      <ChevronRight size={16} aria-hidden="true" />
                    </button>

                    <button
                      type="button"
                      className="flux-bot-pref"
                      data-testid="mobile-bot-row-memory"
                      onClick={() => onSelectBotSubpage('memory')}
                    >
                      <Brain size={18} aria-hidden="true" />
                      <span className="flux-bot-pref-label">{t('bot.tabConstellation')}</span>
                      <span className="flux-bot-value">{memorySummary}</span>
                      <ChevronRight size={16} aria-hidden="true" />
                    </button>

                    {onOpenBotAutomation && currentItem ? (
                      <button
                        type="button"
                        className="flux-bot-pref"
                        data-testid="mobile-bot-row-automation"
                        onClick={() => onOpenBotAutomation(currentItem.id, selectedGatewayId)}
                      >
                        <Clock3 size={18} aria-hidden="true" />
                        <span className="flux-bot-pref-label">{t('bot.cronTab')}</span>
                        <span className="flux-bot-value">
                          {t('bot.cronCountSummary', { count: botCronCount })}
                        </span>
                        <ChevronRight size={16} aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                </section>
              </div>
            )}
          </>
        )}
      </div>

      {!isGatewayOffline && currentItem ? (
        <MobileBotSaveBar
          dirty={dirty}
          saving={saving}
          testId="mobile-bot-save-bar"
          onReset={() => settingsActions.onResetBotDraft(currentItem.id)}
          onSave={() => void settingsActions.onSaveBotConfig(currentItem.id)}
        />
      ) : null}

      {discardDialog}
    </div>
  );
}

/** 兼容旧单测引用的导出别名，统一委托至新版 MobileBotHubScreen。 */
export function MobileBotOverview(
  props: MobileBotHubScreenProps & { current: BotRosterEntry },
): React.ReactElement {
  return <MobileBotHubScreen {...props} currentOverride={props.current} />;
}
