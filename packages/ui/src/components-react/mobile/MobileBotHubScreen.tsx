import { BotGalleryView, useBotGalleryState } from '../settings/BotGalleryView.js';
import * as React from 'react';
import {
  Blocks,
  Brain,
  CalendarClock,
  Box,
  Feather,
  Monitor,
  Plus,
  MessageSquare,
  Plug,
  UserRound,
  Wrench,
  X,
} from 'lucide-react';
import { draftFromDetail, isBotDraftDirty, type GatewayConnectionPhase } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { renderBotAvatar } from '../../utils/botAvatar.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import type { LeftRailProfile } from '../leftRailModel.js';
import type { BotRosterEntry, SettingsActions, SettingsSnapshot } from '../settings/settingsModel.js';
import { GatewayScopeGuard } from '../patterns/GatewaySwitcher.js';
import {
  computeSoulLineCount,
  countEnabledCapabilities,
  resolveBotAvatar,
  resolveBotDisplayTitle,
} from '../settings/botPanelLogic.js';
import {
  resolveShortModelName,
  type MobileBotSubpage,
} from './mobileShellModel.js';
import { MobileFloatingBackBar, MobileBotSaveBar, MobileMenuCard, MobileMenuGroup, MobileMenuRow } from './MobileMenuPrimitives.js';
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
  onSelectBotSubpage: (subpage: Exclude<MobileBotSubpage, null>) => void;
  onOpenBotChat: (botName: string, gatewayId?: string) => void;
  onOpenSettingsGateway: () => void;
  onOpenBotAutomation?: (botName: string, gatewayId?: string) => void;
  botCronCount?: number;
  onHapticSelection?: () => void;
  settingsActions: SettingsActions;
}

function toFallbackRoster(
  profiles: readonly LeftRailProfile[],
  settingsProfiles: SettingsSnapshot['profiles'],
): BotRosterEntry[] {
  const modelMap = new Map<string, string>();
  if (settingsProfiles.status === 'ready') {
    for (const sp of settingsProfiles.data) {
      if (sp.model) modelMap.set(sp.name.toLowerCase(), sp.model);
    }
  }
  return profiles.map((p) => ({
    id: p.name,
    displayName: p.displayName || p.name,
    model: modelMap.get(p.name.toLowerCase()) || '',
    avatar: p.avatar,
    isDefault: Boolean(p.isDefault || p.name.toLowerCase() === 'default'),
    hasDraft: false,
  }));
}

export function MobileBotHubScreen(props: MobileBotHubScreenProps): React.ReactElement {
  const {
    allProfiles, detailBack, gatewayConnected, connectionPhase, settingsSnapshot,
    onOpenSettingsGateway, onHapticSelection, settingsActions,
  } = props;
  const view = settingsSnapshot.botManagement;
  const isMultiGateway = (settingsSnapshot.gateways?.length ?? 0) >= 2;
  const selectedGatewayId = settingsSnapshot.selectedGatewayId;
  const scopedProfiles =
    isMultiGateway && selectedGatewayId
      ? allProfiles.filter((p) => !p.gatewayId || p.gatewayId === selectedGatewayId)
      : allProfiles;
  const roster = view.roster.length > 0 ? view.roster : toFallbackRoster(scopedProfiles, settingsSnapshot.profiles);
  const gallery = useBotGalleryState();
  const [target, setTarget] = React.useState<{ id: string; gatewayId?: string } | null>(null);
  React.useLayoutEffect(() => {
    if (!detailBack) return;
    detailBack.current = target ? () => setTarget(null) : null;
    return () => { detailBack.current = null; };
  }, [target, detailBack]);
  React.useEffect(() => {
    if (target && !view.wizard?.open && view.activeBotId && view.activeBotId !== target.id &&
        view.status.status === 'idle' && selectedGatewayId === target.gatewayId) setTarget(null);
  }, [target, view.activeBotId, view.wizard?.open, view.status.status, selectedGatewayId]);
  const current = target && (!target.gatewayId || target.gatewayId === selectedGatewayId)
    ? roster.find(row => row.id === target.id) : null;
  const showOfflineBanner =
    !gatewayConnected && (connectionPhase === undefined || connectionPhase === 'unconfigured');

  const navigation = (
    <MobileFloatingBackBar
      title={t(current ? 'mobile.botHub.overview' : 'mobile.settings.title')}
      backAriaLabel={t(current ? 'mobile.botHub.backList' : 'automation.backToChatsAria')}
      backTestId="mobile-bots-back-btn"
      onBack={() => current ? setTarget(null) : props.onBackToChats?.()}
    />
  );

  if (!current) {
    return (
      <div className="m-bot-hub flux-settings" data-flux-island="" data-testid="mobile-bot-hub">
        {navigation}
        <div className="m-bot-hub__scroll flex min-h-0 flex-col">
          {showOfflineBanner && <Button className="m-home__offline-banner" density="mobile" size="action" variant="outline" onClick={onOpenSettingsGateway}>{t('mobile.botHub.offlineHint')}</Button>}
          {view.status.status === 'list_error' && <Button density="mobile" size="action" variant="outline" onClick={settingsActions.onRetryBotList}>{t('bot.retry')}</Button>}
          {!roster.length && !settingsSnapshot.botDirectory?.length && !settingsSnapshot.gateways?.length ? (
            <div className="flex flex-col items-center gap-4 px-4 py-8 text-center">
              <p className="text-aux text-muted-foreground">{t('mobile.botHub.emptyBots')}</p>
              <Button
                type="button"
                variant="outline"
                density="mobile"
                size="action"
                data-testid="mobile-bot-create-trigger"
                onClick={() => settingsActions.onOpenBotWizard('blank')}
              >
                <Plus size={16} aria-hidden="true" />
                <span>{t('flow.newBot')}</span>
              </Button>
            </div>
          ) : <BotGalleryView view={{ ...view, roster }} state={gallery} density="mobile"
            onCreate={() => settingsActions.onOpenBotWizard('blank')}
            directory={settingsSnapshot.botDirectory ?? allProfiles.flatMap(p => p.gatewayId ? [{ ...toFallbackRoster([p], { status: 'idle' })[0], gatewayId: p.gatewayId }] : [])}
            gateways={settingsSnapshot.gateways} selectedGatewayId={selectedGatewayId}
            onRelayReauthorizeDevice={settingsActions.onRelayReauthorizeDevice} relayBusy={Boolean(settingsSnapshot.relayAccount?.busy)}
            onConnectGateway={settingsActions.onConnectGatewayInstance}
            onToggleGatewayEnabled={settingsActions.onToggleGatewayEnabled}
            onOpenGatewaySettings={(gatewayId) => {
              if (gatewayId) settingsActions.onSelectSettingsGateway?.(gatewayId);
              onOpenSettingsGateway();
            }}
            onSelectBot={(id, gatewayId) => {
              onHapticSelection?.();
              settingsActions.onSelectBotSettle(id, gatewayId);
              setTarget({ id, gatewayId });
            }} />}
        </div>
      </div>
    );
  }

  return <>{navigation}<MobileBotOverview {...props} current={current} /></>;
}

export function MobileBotOverview({
  current, settingsSnapshot, settingsActions, modelDetails, gatewayConnected, connectionPhase,
  onSelectBotSubpage, onOpenBotChat, onOpenSettingsGateway, onOpenBotAutomation, botCronCount = 0, allProfiles,
}: MobileBotHubScreenProps & { current: BotRosterEntry }): React.ReactElement {
  const view = settingsSnapshot.botManagement;
  const selectedGatewayId = settingsSnapshot.selectedGatewayId;
  const showOfflineBanner = !gatewayConnected && (connectionPhase === undefined || connectionPhase === 'unconfigured');
  const detail =
    current && view.activeDetail && view.activeDetail.id.toLowerCase() === current.id.toLowerCase()
      ? view.activeDetail
      : undefined;
  const draft = detail ? (view.activeDraft ?? draftFromDetail(detail)) : null;
  const dirty = Boolean(detail && draft && isBotDraftDirty(detail, draft));
  const saving = view.status.status === 'saving' || view.isBusy;

  const gateway = settingsSnapshot.gateways?.find(g => g.id === selectedGatewayId);
  const gatewayName = gateway?.name;
  const currentAvatar = resolveBotAvatar(detail?.avatar || current.avatar, draft ?? undefined);
  const currentTitle = resolveBotDisplayTitle(detail?.displayName || current.displayName, current.id, draft ?? undefined);
  const boundModelId = draft?.model ?? current.model ?? '';
  const boundProvider = draft?.provider ?? detail?.provider;
  const modelSummary = boundModelId
    ? resolveShortModelName(boundModelId, modelDetails, boundModelId, boundProvider)
    : t('bot.modelDefault');

  const soulSummary = draft
    ? draft.soul.trim()
      ? t('mobile.botHub.soulLinesSummary', { lines: computeSoulLineCount(draft.soul) })
      : t('mobile.botHub.soulEmptySummary')
    : undefined;

  const skillsSummary =
    detail && draft
      ? t('mobile.botHub.enabledRatio', {
          enabled: detail.skills.rows.filter((r) => !draft.disabledSkills.includes(r.id)).length,
          total: detail.skills.rows.length,
        })
      : undefined;

  const toolsetsSummary =
    detail && draft
      ? t('mobile.botHub.enabledRatio', {
          enabled: countEnabledCapabilities(detail.toolsets, draft.enabledToolsets),
          total: detail.toolsets.rows.length,
        })
      : undefined;

  const mcpSummary =
    detail && draft
      ? t('mobile.botHub.enabledRatio', {
          enabled: countEnabledCapabilities(detail.mcpServers, draft.enabledMcpServers),
          total: detail.mcpServers.rows.length,
        })
      : undefined;

  return (
    <div className="m-bot-hub" data-flux-island="" data-testid="mobile-bot-hub">
      <div className="m-bot-hub__scroll">
        <div className="flux-settings m-settings-embedded-panel">
          <GatewayScopeGuard
            gateways={settingsSnapshot.gateways}
            selectedGatewayId={selectedGatewayId}
            onConnectGateway={settingsActions.onConnectGatewayInstance}
            onToggleGatewayEnabled={settingsActions.onToggleGatewayEnabled}
            onRelayReauthorizeDevice={settingsActions.onRelayReauthorizeDevice}
            relayBusy={Boolean(settingsSnapshot.relayAccount?.busy)}
            onOpenGatewaySettings={onOpenSettingsGateway}
            density="mobile"
          >
            {showOfflineBanner ? (
          <button
            type="button"
            className="m-home__offline-banner"
            onClick={onOpenSettingsGateway}
          >
            <span className="m-home__offline-text">{t('mobile.botHub.offlineHint')}</span>
            <span className="m-home__offline-action">{t('mobile.home.offlineAction')}</span>
          </button>
        ) : null}

        {view.errorBanner ? (
          <div className="m-bot-banner m-bot-banner--error" role="alert">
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

        {view.confirmPending ? (
          <div className="m-bot-banner m-bot-banner--warn" role="status">
            <span className="m-bot-banner__text">{view.confirmPending.message || t('bot.confirmRequired')}</span>
            <div className="m-settings-btn-row">
              <Button type="button" variant="outline" size="action" density="mobile" onClick={settingsActions.onDismissBotConfirm}>
                {t('bot.confirmDismiss')}
              </Button>
              <Button
                type="button"
                variant="default"
                size="action"
                density="mobile"
                onClick={() => void settingsActions.onSaveBotConfig(current.id, { confirmExpensive: true })}
              >
                {t('bot.confirmSave')}
              </Button>
            </div>
          </div>
        ) : null}

        {view.status.status === 'detail_error' ? (
          <div className="m-bot-banner m-bot-banner--error" role="alert">
            <span className="m-bot-banner__text">{view.status.message}</span>
            <Button
              type="button"
              variant="outline"
              size="action"
              density="mobile"
              onClick={() => settingsActions.onSelectBotSettle(current.id)}
            >
              {t('bot.retry')}
            </Button>
          </div>
        ) : null}

        <div className="m-bot-identity">
          <span data-testid="mobile-bot-current" className="size-14 shrink-0 overflow-hidden rounded-panel"
            dangerouslySetInnerHTML={{ __html: renderBotAvatar(current.id, currentTitle, currentAvatar, '100%', 'circle') }} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h2 className="m-bot-hub__name" title={currentTitle}>{currentTitle}</h2>
              {(draft?.isDefault ?? current.isDefault) && <Badge variant="secondary">{t('bot.defaultBadge')}</Badge>}
            </div>
            <div className="m-bot-hub__meta">
              {gatewayName && <><Monitor size={14} aria-hidden="true" /><span className="truncate" title={gatewayName}>{gatewayName}</span></>}
              <span className="m-bot-hub__model" title={modelSummary}>{modelSummary}</span>
            </div>
          </div>
          <Button type="button" variant="ghost" size="icon" density="mobile" data-testid="mobile-bot-create-trigger"
            aria-label={t('mobile.home.createBotAria')} onClick={() => settingsActions.onOpenBotWizard('blank')}>
            <Plus size={18} aria-hidden="true" />
          </Button>
        </div>

        {/* 核心分组菜单 */}
        <div className="m-bot-hub__menus">
          <MobileMenuGroup>
            <MobileMenuCard>
              <MobileMenuRow
                icon={<UserRound size={18} strokeWidth={1.85} />}
                title={t('mobile.botHub.rowIdentity')}
                testId="mobile-bot-row-identity"
                onClick={() => onSelectBotSubpage('identity')}
              />
              <MobileMenuRow
                icon={<Box size={18} strokeWidth={1.85} />}
                title={t('mobile.botHub.rowModel')}
                summary={modelSummary}
                testId="mobile-bot-row-model"
                onClick={() => onSelectBotSubpage('model')}
              />
              <MobileMenuRow
                icon={<Feather size={18} strokeWidth={1.85} />}
                title={t('mobile.botHub.rowSoul')}
                summary={soulSummary}
                testId="mobile-bot-row-soul"
                onClick={() => onSelectBotSubpage('soul')}
              />
            </MobileMenuCard>
          </MobileMenuGroup>

          <MobileMenuGroup title={t('mobile.botHub.groupIntegrations')}>
            <MobileMenuCard>
              <MobileMenuRow
                icon={<Wrench size={18} strokeWidth={1.85} />}
                title={t('mobile.botHub.rowToolsets')}
                summary={toolsetsSummary}
                testId="mobile-bot-row-toolsets"
                onClick={() => onSelectBotSubpage('toolsets')}
              />
              <MobileMenuRow
                icon={<Blocks size={18} strokeWidth={1.85} />}
                title={t('mobile.botHub.rowSkills')}
                summary={skillsSummary}
                testId="mobile-bot-row-skills"
                onClick={() => onSelectBotSubpage('skills')}
              />
              <MobileMenuRow
                icon={<Plug size={18} strokeWidth={1.85} />}
                title={t('mobile.botHub.rowMcp')}
                summary={mcpSummary}
                testId="mobile-bot-row-mcp"
                onClick={() => onSelectBotSubpage('mcp')}
              />
            </MobileMenuCard>
          </MobileMenuGroup>

          <MobileMenuGroup>
            <MobileMenuCard>
              <MobileMenuRow
                icon={<Brain size={18} strokeWidth={1.85} />}
                title={t('mobile.botHub.rowMemory')}
                testId="mobile-bot-row-memory"
                onClick={() => onSelectBotSubpage('memory')}
              />
              {onOpenBotAutomation ? (
                <MobileMenuRow
                  icon={<CalendarClock size={18} strokeWidth={1.85} />}
                  title={t('automation.mobileBotRowTitle')}
                  summary={
                    botCronCount > 0
                      ? t('automation.mobileBotRowSummary', { count: String(botCronCount) })
                      : t('automation.mobileBotRowNone')
                  }
                  testId="mobile-bot-row-automation"
                  onClick={() => onOpenBotAutomation(current.id, selectedGatewayId)}
                />
              ) : null}
            </MobileMenuCard>
          </MobileMenuGroup>
        </div>
          </GatewayScopeGuard>
        </div>
      </div>

      <div className="m-bot-chat-footer">
          <Button
            type="button"
            density="mobile"
            variant="default"
            size="action"
            className="w-full"
            disabled={Boolean(settingsSnapshot.gateways?.length && gateway?.status !== 'connected')}
            data-testid="mobile-bot-open-chat"
            onClick={() => {
              onOpenBotChat(current.id, selectedGatewayId || allProfiles.find(p => p.name === current.id)?.gatewayId);
            }}
          >
            <MessageSquare size={14} aria-hidden="true" />
            <span>{t('flow.openChat')}</span>
          </Button>
      </div>
      <MobileBotSaveBar
        dirty={dirty}
        saving={saving}
        testId="mobile-bot-save-bar"
        onReset={() => settingsActions.onResetBotDraft(current.id)}
        onSave={() => void settingsActions.onSaveBotConfig(current.id)}
      />
    </div>
  );
}
