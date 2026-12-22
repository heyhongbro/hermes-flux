/**
 * 移动端即发新建会话页 (MobileNewChatSheet)
 *
 * 【设计意图 (Why)】
 *   1:1 遵循用户提供参考图交互架构：点击首屏 `＋` 后，底部升起圆角 Page Sheet：
 *   1. 第一步 (`compose`)：左上角 `[ 头像 智能体名 ⌄ ]` 纯哑光切换胶囊，下拉可选任意 Bot 或点击
 *      「发起多智能体群聊 ›」横向滑入第二步；中部居中留白舞台展示 78px 大圆头像/群拼贴、
 *      名称、简介与 `Plugins · MCP · Skills` 能力统计；底部直接放 `MobileMorphingComposer`，
 *      输入首条消息即自动建单聊或建群并平滑进入对话舞台；
 *   2. 第二步 (`group-members`)：横向推入多选参会智能体页面（支持可选群聊名称输入），
 *      确认后左上角切为拼贴群头像并回到第一步直接开聊。
 */

import * as React from 'react';
import { Check, ChevronDown, ChevronLeft, ChevronRight, Folder, Users, X } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { renderBotAvatar, renderGroupCollageAvatar } from '../../utils/botAvatar.js';
import type { LeftRailProfile, LeftRailProject } from '../leftRailModel.js';
import { EntityGatewayBadgePill } from '../RailEntityRow.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { BotSelector, type BotSelectorOption } from '../patterns/BotSelector.js';
import { ModalShell } from '../patterns/ModalShell.js';
import {
  filterProfilesForGateway,
  filterProjectsForGateway,
  hasAnyConnectedGateway,
  isMultiGatewayProfiles,
  makeNewChatProfileKey,
  resolveActiveNewChatProjects,
  resolveNewChatProfileGatewayMeta,
  sortNewChatProfiles,
  type NewChatGatewayOption,
} from '../newChatModel.js';
import type { InputAttachmentItem } from '../input-dock/inputDockModel.js';
import type { MobileNewChatStep } from './mobileShellModel.js';
import type { MobileModelOption } from './types.js';
import { MobileMorphingComposer } from './MobileMorphingComposer.js';

export interface MobileNewChatSheetProps {
  open: boolean;
  step: MobileNewChatStep;
  targetKind: 'bot' | 'group';
  targetBot: string;
  groupMembers: string[];
  groupName: string;
  allProfiles: LeftRailProfile[];
  projects?: LeftRailProject[];
  selectedProjectId?: string;
  gateways?: readonly NewChatGatewayOption[];
  selectedGatewayId?: string;
  stats?: {
    pluginsCount: number;
    mcpCount: number;
    skillsCount: number;
  };
  gatewayConnected: boolean;
  selectedModel: string;
  currentProvider?: string;
  availableModels: string[];
  modelDetails: MobileModelOption[];
  attachments: InputAttachmentItem[];
  dockNotice?: string;
  onClose: () => void;
  onSetStep: (step: MobileNewChatStep) => void;
  onSelectBot: (botName: string, gatewayId?: string) => void;
  onSetGroupMembers: (members: string[], gatewayId?: string) => void;
  onSetGroupName: (name: string) => void;
  onSelectProject?: (projectId?: string) => void;
  onSelectGateway?: (gatewayId: string) => void;
  onSubmitFirstMessage: (text: string) => void;
  onSelectModel: (model: string, provider?: string) => void;
  onRefreshModels?: () => void;
  onOpenAttachmentPicker: () => void;
  onRemoveAttachment: (id: string) => void;
  forceModelPickerOpen?: boolean;
  onModelPickerOpenChange?: (open: boolean) => void;
  externalModelPicker?: boolean;
  forceProjectPickerOpen?: boolean;
  onProjectPickerOpenChange?: (open: boolean) => void;
}

export function MobileNewChatSheet({
  open,
  step,
  targetKind,
  targetBot,
  groupMembers,
  groupName,
  allProfiles,
  projects = [],
  selectedProjectId,
  gateways = [],
  selectedGatewayId,
  stats,
  gatewayConnected,
  selectedModel,
  currentProvider,
  availableModels,
  modelDetails,
  attachments,
  dockNotice,
  onClose,
  onSetStep,
  onSelectBot,
  onSetGroupMembers,
  onSetGroupName,
  onSelectProject,
  onSelectGateway,
  onSubmitFirstMessage,
  onSelectModel,
  onRefreshModels,
  onOpenAttachmentPicker,
  onRemoveAttachment,
  forceModelPickerOpen,
  onModelPickerOpenChange,
  externalModelPicker,
  forceProjectPickerOpen,
  onProjectPickerOpenChange,
}: MobileNewChatSheetProps): React.ReactElement | null {
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [localProjectPickerOpen, setLocalProjectPickerOpen] = React.useState(false);

  const projectPickerControlled = typeof forceProjectPickerOpen === 'boolean';
  const isProjectPickerOpen = projectPickerControlled
    ? Boolean(forceProjectPickerOpen)
    : localProjectPickerOpen;
  const setProjectPickerOpen = (next: boolean): void => {
    if (!projectPickerControlled) {
      setLocalProjectPickerOpen(next);
    }
    onProjectPickerOpenChange?.(next);
  };

  React.useEffect(() => {
    if (!open) {
      setPickerOpen(false);
      setLocalProjectPickerOpen(false);
    }
  }, [open]);

  if (!open) return null;

  const sortedProfiles = sortNewChatProfiles(allProfiles, gateways);
  const isMultiGateway = isMultiGatewayProfiles(gateways, sortedProfiles);
  const targetGwTrimmed = (selectedGatewayId || '').trim();

  const activeProfile =
    (isMultiGateway && targetGwTrimmed
      ? sortedProfiles.find(
          (p) => p.name.toLowerCase() === targetBot.toLowerCase() && (p.gatewayId || '') === targetGwTrimmed,
        )
      : undefined) ||
    sortedProfiles.find((p) => p.name.toLowerCase() === targetBot.toLowerCase()) ||
    sortedProfiles.find((p) => p.isDefault) ||
    sortedProfiles[0] || {
      name: targetBot || 'default',
      displayName: targetBot || t('rail.defaultAssistant'),
      avatar: '',
      description: '',
    };

  const isGroupMode = targetKind === 'group' && groupMembers.length >= 2;
  const activeGatewayId = isGroupMode ? targetGwTrimmed : (activeProfile.gatewayId || targetGwTrimmed);
  const activeGateway = activeGatewayId ? gateways.find((g) => g.id === activeGatewayId) : undefined;
  const activeGatewayLabel = (
    (isGroupMode ? undefined : activeProfile.gatewayLabel) ||
    activeGateway?.label ||
    activeGatewayId ||
    ''
  ).trim() || undefined;
  const effectiveGatewayConnected = activeGateway
    ? activeGateway.connected
    : isGroupMode
      ? hasAnyConnectedGateway(gateways, gatewayConnected)
      : activeProfile.gatewayOffline
        ? false
        : gatewayConnected;

  const groupScopedProfiles =
    isMultiGateway && activeGatewayId ? filterProfilesForGateway(allProfiles, activeGatewayId) : allProfiles;
  const scopedProjects = filterProjectsForGateway(
    projects,
    isMultiGateway && activeGatewayId ? activeGatewayId : undefined,
  );

  const activeProjects = resolveActiveNewChatProjects(scopedProjects);
  const selectedProject = activeProjects.find((p) => p.id === selectedProjectId);

  const resolvedGroupName = groupName.trim() || t('mobile.newChat.groupDefaultName');
  const heroTitle = isGroupMode ? resolvedGroupName : activeProfile.displayName || activeProfile.name;
  const heroDesc = isGroupMode
    ? t('mobile.home.groupMembersCount', { count: groupMembers.length })
    : (activeProfile.description || '').trim() || t('mobile.newChat.noDescription');

  const smallAvatarHtml = isGroupMode
    ? renderGroupCollageAvatar(groupMembers, groupScopedProfiles, 24, activeGatewayId || undefined)
    : renderBotAvatar(activeProfile.name, activeProfile.displayName, activeProfile.avatar, 24, 'circle');

  const heroAvatarHtml = isGroupMode
    ? renderGroupCollageAvatar(groupMembers, groupScopedProfiles, 78, activeGatewayId || undefined)
    : renderBotAvatar(activeProfile.name, activeProfile.displayName, activeProfile.avatar, 78, 'circle');

  const lockedGroupGatewayId = isMultiGateway && groupMembers.length > 0 ? targetGwTrimmed : '';
  const lockedGroupGateway = lockedGroupGatewayId
    ? gateways.find((g) => g.id === lockedGroupGatewayId)
    : undefined;
  const lockedGroupGatewayLabel =
    lockedGroupGateway?.label ||
    (lockedGroupGatewayId
      ? allProfiles.find((p) => p.gatewayId === lockedGroupGatewayId)?.gatewayLabel || lockedGroupGatewayId
      : '');

  const toggleMember = (profile: LeftRailProfile): void => {
    const meta = resolveNewChatProfileGatewayMeta(profile, gateways, gatewayConnected);
    const rowGw = meta.gatewayId || '';
    if (groupMembers.length === 0) {
      onSetGroupMembers([profile.name], rowGw);
      return;
    }
    if (isMultiGateway && lockedGroupGatewayId && rowGw !== lockedGroupGatewayId) return;
    const exists = groupMembers.includes(profile.name);
    const next = exists ? groupMembers.filter((m) => m !== profile.name) : [...groupMembers, profile.name];
    onSetGroupMembers(next, next.length === 0 ? '' : lockedGroupGatewayId);
  };

  const botDropdownOptions: BotSelectorOption[] = sortedProfiles.map((profile) => {
    const meta = resolveNewChatProfileGatewayMeta(profile, gateways, gatewayConnected);
    const selected =
      !isGroupMode &&
      profile.name === activeProfile.name &&
      (!isMultiGateway || (meta.gatewayId || '') === (activeProfile.gatewayId || ''));
    return {
      key: makeNewChatProfileKey(profile),
      id: profile.name,
      displayName: profile.displayName || profile.name,
      avatar: profile.avatar,
      disabled: !meta.connected,
      selected,
      dataAttributes: {
        'data-gateway-id': meta.gatewayId,
        'data-newchat-target-item': 'true',
      },
      trailing:
        isMultiGateway && meta.gatewayLabel ? (
          <EntityGatewayBadgePill
            badge={{ label: meta.gatewayLabel, offline: !meta.connected }}
            className="max-w-28"
          />
        ) : undefined,
    };
  });

  const groupMemberOptions: BotSelectorOption[] = sortedProfiles.map((profile) => {
    const meta = resolveNewChatProfileGatewayMeta(profile, gateways, gatewayConnected);
    const rowGw = meta.gatewayId || '';
    const picked =
      groupMembers.includes(profile.name) &&
      (!isMultiGateway || !lockedGroupGatewayId || rowGw === lockedGroupGatewayId);
    const lockedOut = isMultiGateway && Boolean(lockedGroupGatewayId) && rowGw !== lockedGroupGatewayId;
    return {
      key: makeNewChatProfileKey(profile),
      id: profile.name,
      displayName: profile.displayName || profile.name,
      avatar: profile.avatar,
      subtitle: profile.description || undefined,
      disabled: !meta.connected || lockedOut,
      selected: picked,
      dataAttributes: {
        'data-picked': picked ? 'true' : 'false',
        'data-gateway-id': meta.gatewayId,
        'data-locked': lockedOut ? 'true' : undefined,
        'data-newchat-member-row': 'true',
      },
      trailing:
        isMultiGateway && meta.gatewayLabel ? (
          <EntityGatewayBadgePill
            badge={{ label: meta.gatewayLabel, offline: !meta.connected }}
            className="max-w-28"
          />
        ) : undefined,
    };
  });

  return (
    <ModalShell
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      portal
      mobileSheet
      hideHeader
      scrollableBody={false}
      maxHeight="none"
      title={t('mobile.newChat.sheetTitle')}
      srDescription={t('mobile.newChat.sheetTitle')}
      data-testid="mobile-new-chat-sheet"
      contentClassName="m-page-sheet m-no-swipe"
      contentDataAttrs={{ 'data-step': step }}
      bodyClassName="flex min-h-0 flex-1 flex-col p-0"
    >
        <div className="m-newchat__track" data-step={step}>
          {/* Step 1: 选定对象 + 中央人物舞台 + 底部即发输入框 */}
          <div className="m-newchat__step" data-active={step === 'compose' ? 'true' : 'false'}>
            <header className="m-newchat__header">
              <button
                type="button"
                className="m-target-pill"
                aria-expanded={pickerOpen}
                onClick={() => setPickerOpen((prev) => !prev)}
              >
                <span
                  className="m-target-pill__avatar"
                  aria-hidden="true"
                  dangerouslySetInnerHTML={{ __html: smallAvatarHtml }}
                />
                <span className="m-target-pill__name">{heroTitle}</span>
                {isMultiGateway && activeGatewayLabel ? (
                  <EntityGatewayBadgePill
                    badge={{ label: activeGatewayLabel, offline: !effectiveGatewayConnected }}
                    className="max-w-24"
                  />
                ) : null}
                <ChevronDown size={14} className="m-target-pill__caret" aria-hidden="true" />
              </button>

              <Button
                type="button"
                variant="ghost"
                size="icon"
                density="mobile"
                className="m-icon-btn"
                aria-label={t('mobile.newChat.closeAria')}
                onClick={onClose}
              >
                <X size={20} strokeWidth={1.8} />
              </Button>
            </header>

            {pickerOpen ? (
              <div className="m-target-dropdown" role="menu">
                <div className="m-target-dropdown__title">{t('mobile.newChat.switchTarget')}</div>
                <BotSelector
                  variant="list"
                  listStyle="cards"
                  listRole="group"
                  mode="single"
                  density="mobile"
                  avatarSize={28}
                  includeAll={false}
                  value={activeProfile.name}
                  ariaLabel={t('mobile.newChat.switchTarget')}
                  stripTestId="mobile-newchat-target-list"
                  chipTestIdPrefix="mobile-newchat-bot"
                  className="m-target-dropdown__list"
                  profiles={botDropdownOptions}
                  onChange={() => {}}
                  onSelectOption={(opt) => {
                    const pickedProfile = sortedProfiles.find((p) => makeNewChatProfileKey(p) === opt.key);
                    const meta = pickedProfile
                      ? resolveNewChatProfileGatewayMeta(pickedProfile, gateways, gatewayConnected)
                      : undefined;
                    onSelectBot(opt.id, meta?.gatewayId);
                    setPickerOpen(false);
                  }}
                />
                <button
                  type="button"
                  className="m-target-dropdown__group-btn"
                  data-testid="mobile-newchat-start-group"
                  onClick={() => {
                    setPickerOpen(false);
                    if (!isMultiGateway && groupMembers.length === 0) {
                      const seed = allProfiles.slice(0, 2).map((p) => p.name);
                      onSetGroupMembers(seed);
                    }
                    onSetStep('group-members');
                  }}
                >
                  <Users size={15} aria-hidden="true" />
                  <span>{t('mobile.newChat.startGroup')}</span>
                  <ChevronRight size={15} aria-hidden="true" />
                </button>
              </div>
            ) : null}

            {!effectiveGatewayConnected ? (
              <div
                data-testid="mobile-new-chat-offline-hint"
                className="m-newchat__hint"
                style={{ paddingInline: '16px', color: 'var(--warning)' }}
              >
                {t('mobile.newChat.gatewayOfflineHint')}
              </div>
            ) : null}

            <div className="m-newchat__hero">
              <div
                className="m-newchat__hero-avatar"
                aria-hidden="true"
                dangerouslySetInnerHTML={{ __html: heroAvatarHtml }}
              />
              <h2 className="m-newchat__hero-title">{heroTitle}</h2>
              {isMultiGateway && activeGatewayLabel ? (
                <EntityGatewayBadgePill
                  badge={{ label: activeGatewayLabel, offline: !effectiveGatewayConnected }}
                  className="max-w-36"
                />
              ) : null}
              <p className="m-newchat__hero-desc">{heroDesc}</p>
              {stats ? (
                <div className="m-newchat__hero-stats">
                  {t('mobile.newChat.statsLine', {
                    plugins: stats.pluginsCount,
                    mcp: stats.mcpCount,
                    skills: stats.skillsCount,
                  })}
                </div>
              ) : null}
              {activeProjects.length > 0 ? (
                <button
                  type="button"
                  className="m-newchat__project-chip"
                  data-testid="mobile-newchat-project-chip"
                  aria-label={t('mobile.newChat.projectLabel')}
                  aria-expanded={isProjectPickerOpen}
                  onClick={() => {
                    setPickerOpen(false);
                    setProjectPickerOpen(!isProjectPickerOpen);
                  }}
                >
                  <Folder size={13} aria-hidden="true" />
                  <span>
                    {selectedProject ? selectedProject.name : t('mobile.newChat.projectChipDefault')}
                  </span>
                  <ChevronDown size={13} aria-hidden="true" />
                </button>
              ) : null}
            </div>

            <ModalShell
              open={isProjectPickerOpen && activeProjects.length > 0}
              onOpenChange={setProjectPickerOpen}
              portal
              mobileSheet
              maxHeight="none"
              title={t('mobile.newChat.projectPickerTitle')}
              srDescription={t('mobile.newChat.projectPickerTitle')}
              closeAriaLabel={t('mobile.common.close')}
              overlayClassName="m-sheet-overlay--model"
              contentDataAttrs={{ 'data-sheet-kind': 'model' }}
              data-testid="mobile-newchat-project-picker"
              contentClassName="m-bottom-sheet m-no-swipe"
              bodyClassName="p-0"
              scrollableBody={false}
            >
              <div className="m-sheet-list">
                <button
                  type="button"
                  className="m-sheet-option"
                  data-active={!selectedProject ? 'true' : 'false'}
                  data-newchat-project-opt=""
                  onClick={() => {
                    onSelectProject?.(undefined);
                    setProjectPickerOpen(false);
                  }}
                >
                  <Folder size={16} aria-hidden="true" />
                  <span className="m-sheet-option__title">{t('mobile.newChat.projectChipDefault')}</span>
                  {!selectedProject ? <Check size={16} className="m-sheet-option__check" /> : null}
                </button>
                {activeProjects.map((proj) => {
                  const picked = proj.id === selectedProject?.id;
                  return (
                    <button
                      key={proj.id}
                      type="button"
                      className="m-sheet-option"
                      data-active={picked ? 'true' : 'false'}
                      data-newchat-project-opt={proj.id}
                      onClick={() => {
                        onSelectProject?.(proj.id);
                        setProjectPickerOpen(false);
                      }}
                    >
                      <Folder size={16} aria-hidden="true" />
                      <span className="m-sheet-option__main">
                        <span className="m-sheet-option__title">{proj.name}</span>
                        {proj.path ? <span className="m-sheet-option__meta">{proj.path}</span> : null}
                      </span>
                      {picked ? <Check size={16} className="m-sheet-option__check" /> : null}
                    </button>
                  );
                })}
              </div>
            </ModalShell>

            {dockNotice ? <div className="m-stage__notice" role="status">{dockNotice}</div> : null}

            <div className="m-newchat__composer-wrap">
              <MobileMorphingComposer
                placeholder={t('mobile.newChat.composerPlaceholder', { target: heroTitle })}
                disabled={!effectiveGatewayConnected}
                selectedModel={selectedModel}
                currentProvider={currentProvider}
                availableModels={availableModels}
                modelDetails={modelDetails}
                attachments={attachments}
                onSend={(text) => {
                  onSubmitFirstMessage(text);
                }}
                onAttach={onOpenAttachmentPicker}
                onRemoveAttachment={onRemoveAttachment}
                onSelectModel={onSelectModel}
                onRefreshModels={onRefreshModels}
                forceModelPickerOpen={forceModelPickerOpen}
                onModelPickerOpenChange={onModelPickerOpenChange}
                externalModelPicker={externalModelPicker}
              />
            </div>
          </div>

          {/* Step 2: 发起多智能体群聊 —— 选择参会智能体 */}
          <div className="m-newchat__step" data-active={step === 'group-members' ? 'true' : 'false'}>
            <header className="m-newchat__header m-newchat__header--step2">
              <Button
                type="button"
                variant="ghost"
                density="mobile"
                size="action"
                data-testid="mobile-new-chat-back-step"
                onClick={() => onSetStep('compose')}
              >
                <ChevronLeft size={18} strokeWidth={2} />
                <span>{t('mobile.newChat.backStep')}</span>
              </Button>
              <span className="m-newchat__step-title">{t('mobile.newChat.pickMembersTitle')}</span>
              <span className="m-newchat__step-spacer" />
            </header>

            <div className="m-newchat__group-body">
              <Input
                type="text"
                density="mobile"
                className="m-matte-input"
                value={groupName}
                placeholder={t('mobile.newChat.groupNamePlaceholder')}
                onChange={(e) => onSetGroupName(e.target.value)}
              />
              <p className="m-newchat__hint" data-testid={isMultiGateway && lockedGroupGatewayId ? 'mobile-new-chat-group-gw-hint' : undefined}>
                {isMultiGateway && lockedGroupGatewayId
                  ? t('mobile.newChat.groupSameGatewayHint', { gateway: lockedGroupGatewayLabel })
                  : t('mobile.newChat.pickMembersHint')}
              </p>

              <BotSelector
                variant="list"
                listStyle="cards"
                listRole="group"
                mode="multi"
                density="mobile"
                avatarSize={36}
                includeAll={false}
                value=""
                selectedValues={groupMembers}
                ariaLabel={t('mobile.newChat.pickMembersTitle')}
                stripTestId="mobile-newchat-member-list"
                chipTestIdPrefix="mobile-newchat-member"
                className="m-newchat__member-list"
                profiles={groupMemberOptions}
                onChange={() => {}}
                onSelectOption={(opt) => {
                  const pickedProfile = sortedProfiles.find((p) => makeNewChatProfileKey(p) === opt.key);
                  if (pickedProfile) toggleMember(pickedProfile);
                }}
              />
            </div>

            <div className="m-newchat__group-footer">
              <Button
                type="button"
                density="mobile"
                size="action"
                className="w-full"
                data-testid="mobile-confirm-group-members"
                disabled={groupMembers.length < 2}
                onClick={() => onSetStep('compose')}
              >
                {t('mobile.newChat.confirmGroup', { count: groupMembers.length })}
              </Button>
            </div>
          </div>
        </div>
    </ModalShell>
  );
}
