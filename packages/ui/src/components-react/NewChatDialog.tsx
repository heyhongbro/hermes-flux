/**
 * 桌面端新建会话与多智能体群聊弹窗 (NewChatDialog)。
 *
 * 【设计意图 (Why)】
 *   1. 第一步 (`mode === 'solo'`，默认入口)：直接列出所有可用智能体，点击任一智能体名称立即创建并进入会话，无需点击确认；
 *      列表底部提供「发起多智能体群聊 ›」入口，点击切换至第二步多选成员；
 *   2. 第二步 (`mode === 'group'`)：选中 ≥2 位智能体后点击「确认创建」，
 *      自动由所选成员名称派生群聊标题，无需手工填写会话/群聊名称；
 *   3. 较长名单在宽屏分两列展示，切换步骤保留卡片顺序和弹窗宽度。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 弹窗关闭时直接卸载内部主体 `NewChatDialogBody`，从根源消灭零帧闪回与跨次打开的陈旧锁/错误残留；
 *   2. 使用单调递增令牌锁 `createNewChatSubmitGate()` 拦截连击重入与在途关窗重开后的陈旧 finally 解锁；
 *   3. 提交期间锁定选角/工作区/切步控件，RPC 失败或 reject 时在弹窗内直接展示 `[data-testid="new-chat-error"]`
 *      高对比错误条（绝不藏到 backdrop 遮罩后的 dockNotice）；
 *   4. 所有图标按钮一律消费 `<Tooltip>`，严禁出现原生 `title` 黑块墨渍。
 *
 * 【约束与规则 (Rules)】
 *   - 关闭态返回 null；
 *   - `DialogContent` 全量收编 `primitives/Dialog`（`portal={false}`、唯一 `bg-backdrop/80` 遮罩、IME 保护 Esc）；
 *   - 所有文案全量走 `t()` 国际化字典。
 */

import * as React from 'react';
import { ChevronLeft, ChevronRight, Folder, MessageSquarePlus, Users, X } from 'lucide-react';
import { extractProjectIdFromContainer } from '@hermes-flux/core';
import { t } from '../i18n/index.js';
import { cn } from '../lib/utils.js';
import { BotSelector, type BotSelectorOption } from './patterns/BotSelector.js';
import { Button } from './primitives/Button.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './primitives/Dialog.js';
import { Select } from './primitives/Select.js';
import { Tooltip } from './primitives/Tooltip.js';
import { CollageAvatar, EntityGatewayBadgePill } from './RailEntityRow.js';
import type { LeftRailProfile } from './leftRailModel.js';
import {
  buildAutoGroupTitle,
  buildNewChatSubmitPayload,
  createNewChatSubmitGate,
  filterProfilesForGateway,
  filterProjectsForGateway,
  hasAnyConnectedGateway,
  isMultiGatewayProfiles,
  makeNewChatProfileKey,
  resolveActiveNewChatProjects,
  resolveNewChatProfileGatewayMeta,
  resolveValidProjectId,
  sortNewChatProfiles,
  stabilizeNewChatProfileOrder,
  toggleGroupMember,
  type NewChatDialogActions,
  type NewChatDialogSnapshot,
  type NewChatMode,
  type NewChatSubmitPayload,
} from './newChatModel.js';

export interface NewChatDialogProps {
  snapshot: NewChatDialogSnapshot;
  actions: NewChatDialogActions;
}

function NewChatDialogBody({ snapshot, actions }: NewChatDialogProps): React.ReactElement {
  const {
    initialMode,
    profiles,
    projects,
    folders = [],
    selectedProjectId,
    selectedContainerId,
    gatewayConnected,
    gateways = [],
  } = snapshot;

  const isMultiGateway = isMultiGatewayProfiles(gateways, profiles);
  const anyGatewayConnected = hasAnyConnectedGateway(gateways, gatewayConnected);

  const [mode, setMode] = React.useState<NewChatMode>(initialMode);
  const stepTitle = React.useRef<HTMLHeadingElement>(null);
  const [selectedMembers, setSelectedMembers] = React.useState<string[]>([]);
  const [groupGatewayId, setGroupGatewayId] = React.useState<string>('');
  const isGroup = mode === 'group';

  const rawProfiles: LeftRailProfile[] = React.useMemo(
    () =>
      profiles.length > 0
        ? profiles
        : [
            {
              name: 'default',
              displayName: t('rail.defaultAssistant'),
              description: t('rail.defaultBotRole'),
              isDefault: true,
            },
          ],
    [profiles],
  );

  const sortedProfiles: LeftRailProfile[] = React.useMemo(
    () => sortNewChatProfiles(rawProfiles, gateways),
    [rawProfiles, gateways],
  );

  const lockedOrderRef = React.useRef<string[]>([]);
  if (lockedOrderRef.current.length === 0 && sortedProfiles.length > 0) {
    lockedOrderRef.current = sortedProfiles.map((p) => makeNewChatProfileKey(p));
  }

  const displayProfiles: LeftRailProfile[] = React.useMemo(
    () => stabilizeNewChatProfileOrder(sortedProfiles, lockedOrderRef.current),
    [sortedProfiles],
  );

  const expanded = displayProfiles.length >= 5;
  const listLayout = expanded ? 'gap-2 md:grid md:grid-cols-2' : undefined;
  const groupScopedProfiles = React.useMemo(
    () => (isMultiGateway && groupGatewayId ? filterProfilesForGateway(displayProfiles, groupGatewayId) : displayProfiles),
    [displayProfiles, groupGatewayId, isMultiGateway],
  );

  const scopedProjects = React.useMemo(
    () => (isGroup && isMultiGateway && groupGatewayId ? filterProjectsForGateway(projects, groupGatewayId) : projects),
    [groupGatewayId, isGroup, isMultiGateway, projects],
  );

  const activeProjects = React.useMemo(() => resolveActiveNewChatProjects(scopedProjects), [scopedProjects]);
  const initialProjectFromContainer = selectedContainerId
    ? extractProjectIdFromContainer(selectedContainerId)
    : null;
  const initialCustomFolderId =
    selectedContainerId && folders.some((f) => f.id === selectedContainerId)
      ? selectedContainerId
      : '';

  const [projectId, setProjectId] = React.useState<string>(() =>
    resolveValidProjectId(activeProjects, initialProjectFromContainer || selectedProjectId),
  );
  const [containerId, setContainerId] = React.useState<string>(initialCustomFolderId);
  const [submitting, setSubmitting] = React.useState<boolean>(false);
  const [submitError, setSubmitError] = React.useState<string | null>(null);

  const mountedRef = React.useRef<boolean>(true);
  const userPickedProjectRef = React.useRef<boolean>(false);
  const submitGateRef = React.useRef(createNewChatSubmitGate());

  React.useEffect(() => {
    mountedRef.current = true;
    const gate = submitGateRef.current;
    return () => {
      mountedRef.current = false;
      gate.reset();
    };
  }, []);

  React.useEffect(() => {
    if (!userPickedProjectRef.current && !projectId && activeProjects.length > 0) {
      const valid = resolveValidProjectId(activeProjects, initialProjectFromContainer || selectedProjectId);
      if (valid) setProjectId(valid);
    }
  }, [activeProjects, initialProjectFromContainer, selectedProjectId, projectId]);

  const lockedGateway = groupGatewayId ? gateways.find((g) => g.id === groupGatewayId) : undefined;
  const lockedGatewayLabel = lockedGateway?.label || groupScopedProfiles[0]?.gatewayLabel || groupGatewayId;
  const groupGatewayConnected = groupGatewayId
    ? (lockedGateway ? lockedGateway.connected : groupScopedProfiles[0]?.gatewayOffline ? false : gatewayConnected)
    : anyGatewayConnected;
  const canSubmitGroup = groupGatewayConnected && selectedMembers.length >= 2;
  const resolvedGroupName = buildAutoGroupTitle(
    selectedMembers,
    groupScopedProfiles,
    t('chat.defaultGroupTitle'),
  );

  const handleModeSwitch = (nextMode: NewChatMode): void => {
    if (submitting || nextMode === mode) return;
    // 切步前把焦点移到常驻标题，避免再次按回车时触发新步骤的取消按钮。
    stepTitle.current?.focus({ preventScroll: true });
    setSubmitError(null);
    setMode(nextMode);
    actions.onModeChange?.(nextMode);
  };

  const runSubmit = async (payload: NewChatSubmitPayload): Promise<void> => {
    const gate = submitGateRef.current;
    const token = gate.begin();
    if (token === null) return;
    setSubmitError(null);
    setSubmitting(true);
    try {
      const result = await actions.onSubmit(payload);
      if (mountedRef.current && result && typeof result === 'object' && result.ok === false) {
        setSubmitError(result.error || t('newChat.createFailed'));
      }
    } catch (err) {
      if (mountedRef.current) {
        setSubmitError(err instanceof Error && err.message ? err.message : t('newChat.createFailed'));
      }
    } finally {
      if (gate.end(token) && mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  const handleSelectAgent = async (profile: LeftRailProfile): Promise<void> => {
    const meta = resolveNewChatProfileGatewayMeta(profile, gateways, gatewayConnected);
    if (!meta.connected || submitGateRef.current.isBusy()) return;
    const selectedProj = activeProjects.find((p) => p.id === projectId);
    const compatibleProjectId =
      selectedProj && (!selectedProj.gatewayId || !meta.gatewayId || selectedProj.gatewayId === meta.gatewayId)
        ? selectedProj.id
        : undefined;
    const outcome = buildNewChatSubmitPayload({
      mode: 'solo',
      selectedBot: profile.name,
      selectedMembers: [],
      title: '',
      projectId: compatibleProjectId,
      containerId: selectedContainerId ? containerId : undefined,
      gatewayId: meta.gatewayId,
      firstMessage: '',
    });
    if (!outcome.ok) return;
    await runSubmit(outcome.payload);
  };

  const handleConfirmGroup = async (): Promise<void> => {
    if (!canSubmitGroup || submitGateRef.current.isBusy()) return;
    const outcome = buildNewChatSubmitPayload({
      mode: 'group',
      selectedBot: selectedMembers[0] || 'default',
      selectedMembers,
      title: resolvedGroupName,
      projectId,
      containerId: selectedContainerId ? containerId : undefined,
      gatewayId: groupGatewayId || undefined,
      firstMessage: '',
    });
    if (!outcome.ok) return;
    await runSubmit(outcome.payload);
  };

  const selectedProject = activeProjects.find((p) => p.id === projectId);
  const selectedCustomFolder = folders.find((f) => f.id === containerId);
  const gatewayLabelById = new Map(gateways.map((g) => [g.id, g.label]));
  const projectGroups =
    activeProjects.length > 0
      ? [
          {
            label: '',
            options: [
              { value: '', label: t('newChat.projectDefault') },
              ...activeProjects.map((p) => {
                const gwLabel = p.gatewayId ? gatewayLabelById.get(p.gatewayId) || p.gatewayId : '';
                const label = isMultiGateway && !(isGroup && groupGatewayId) && gwLabel ? `${p.name} (@${gwLabel})` : p.name;
                return { value: p.id, label };
              }),
            ],
          },
        ]
      : [];

  const renderProjectSelector = (): React.ReactNode => {
    if (activeProjects.length === 0 && !selectedCustomFolder) return null;
    return (
      <div className="mb-5 flex flex-col gap-2">
        {activeProjects.length > 0 ? (
          <div className="flex items-center gap-2">
            <label
              htmlFor={isGroup ? 'new-chat-group-project-select' : 'new-chat-project-select'}
              className="flex shrink-0 items-center gap-2 text-body font-medium text-secondary-foreground"
            >
              <Folder size={16} aria-hidden="true" />
              {t('newChat.projectLabel')}
            </label>
            <div className="min-w-0 flex-1">
              <Select
                id={isGroup ? 'new-chat-group-project-select' : 'new-chat-project-select'}
                variant="subtle"
                size="sm"
                disabled={submitting}
                value={projectId}
                groups={projectGroups}
                placeholder={t('newChat.projectDefault')}
                ariaLabel={t('newChat.projectLabel')}
                contentClassName="w-menu-trigger"
                onChange={(next) => {
                  userPickedProjectRef.current = true;
                  setProjectId(next);
                }}
              />
            </div>
          </div>
        ) : null}
        {selectedProject ? (
          <span className="text-aux wrap-anywhere text-muted-foreground">
            {isGroup
              ? t('newChat.groupProjectDefaultNote', { name: selectedProject.name })
              : t('newChat.projectBoundHint', { path: selectedProject.path || selectedProject.name })}
          </span>
        ) : null}
        {selectedCustomFolder ? (
          <div className="flex items-center justify-between gap-2 rounded-panel bg-input px-2 py-1 text-caption text-muted-foreground">
            <span className="flex min-w-0 items-center gap-1">
              <Folder size={12} aria-hidden="true" className="shrink-0" />
              <span className="wrap-anywhere">{t('newChat.folderBoundHint', { name: selectedCustomFolder.name })}</span>
            </span>
            <Tooltip content={t('ctx.removeFromFolder')} placement="top">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t('ctx.removeFromFolder')}
                disabled={submitting}
                onClick={() => setContainerId('')}
                className="relative shrink-0"
              >
                <X size={12} aria-hidden="true" />
              </Button>
            </Tooltip>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) actions.onClose();
      }}
    >
      <DialogContent
        portal={false}
        data-testid="new-chat-dialog"
        data-mode={mode}
        onEscapeKeyDown={(event) => {
          if (event.isComposing || event.keyCode === 229) {
            event.preventDefault();
          }
        }}
        style={{ width: 'calc(100vw - 32px)' }}
        className={cn(
          'flux-new-chat-dialog flex flex-col gap-0 overflow-hidden p-0',
          expanded ? 'max-h-modal-xl max-w-180' : 'max-h-modal-md max-w-flow',
        )}
      >
        <header className="flex shrink-0 items-center gap-3 px-6 pb-4 pt-5">
          {isGroup ? (
            <Tooltip content={t('newChat.back')} placement="bottom">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                data-testid="new-chat-back-btn"
                aria-label={t('newChat.back')}
                disabled={submitting}
                onClick={() => handleModeSwitch('solo')}
              >
                <ChevronLeft size={18} aria-hidden="true" />
              </Button>
            </Tooltip>
          ) : (
            <span className="flex size-9 shrink-0 items-center justify-center rounded-panel bg-primary-subtle text-primary">
              <MessageSquarePlus size={20} strokeWidth={1.8} aria-hidden="true" />
            </span>
          )}
          <DialogTitle ref={stepTitle} tabIndex={-1} className="min-w-0 flex-1 text-title font-semibold text-foreground">
            {isGroup ? t('newChat.groupStepTitle') : t('newChat.dialogTitle')}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {isGroup ? t('modal.selectMembers') : t('newChat.chooseAgent')}
          </DialogDescription>
          <Tooltip content={t('newChat.close')} placement="bottom">
            <Button type="button" variant="ghost" size="icon-sm" aria-label={t('newChat.close')} onClick={actions.onClose}>
              <X size={16} aria-hidden="true" />
            </Button>
          </Tooltip>
        </header>

        {submitError ? (
          <div
            role="alert"
            data-testid="new-chat-error"
            className="mx-6 mb-4 max-h-20 shrink-0 overflow-y-auto rounded-panel bg-input px-3 py-2 text-aux wrap-anywhere text-destructive"
          >
            {submitError}
          </div>
        ) : null}
        {!(isGroup ? groupGatewayConnected : anyGatewayConnected) ? (
          <div role="status" data-testid="new-chat-offline-hint" className="mx-6 mb-4 shrink-0 rounded-panel bg-input px-3 py-2 text-aux text-warning">
            {gateways.length > 0 ? t('newChat.gatewayOfflineHint') : t('newChat.offlineHint')}
          </div>
        ) : null}
        <div key={mode} className="scrollbar-thin min-h-0 overflow-y-auto px-6 pb-4">
          {renderProjectSelector()}
          {!isGroup ? (
            <>
              <div className="mb-2 text-aux font-medium text-muted-foreground">
                {t('newChat.chooseAgent')}
              </div>
              <BotSelector
                variant="list"
                listStyle={expanded ? 'filled' : 'cards'}
                listRole="list"
                mode="single"
                includeAll={false}
                value=""
                ariaLabel={t('newChat.chooseAgent')}
                stripTestId="new-chat-agent-list"
                chipTestIdPrefix="new-chat-bot-option"
                className={listLayout ?? '-mx-4'}
                profiles={displayProfiles.map((profile): BotSelectorOption => {
                  const meta = resolveNewChatProfileGatewayMeta(profile, gateways, gatewayConnected);
                  const desc = (profile.description || '').trim();
                  return {
                    key: makeNewChatProfileKey(profile),
                    id: profile.name,
                    displayName: profile.displayName || profile.name,
                    avatar: profile.avatar,
                    subtitle: desc || undefined,
                    disabled: !meta.connected || submitting,
                    selected: false,
                    dataAttributes: {
                      'data-new-chat-bot': profile.name,
                      'data-gateway-id': meta.gatewayId,
                    },
                    trailing:
                      isMultiGateway && meta.gatewayLabel ? (
                        <EntityGatewayBadgePill
                          badge={{ label: meta.gatewayLabel, offline: !meta.connected }}
                          className={expanded ? 'max-w-full' : undefined}
                        />
                      ) : undefined,
                  };
                })}
                onChange={() => {}}
                onSelectOption={(opt) => {
                  const target = displayProfiles.find((p) => makeNewChatProfileKey(p) === opt.key);
                  if (target) return handleSelectAgent(target);
                  return undefined;
                }}
              />
            </>
          ) : (
            <>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <CollageAvatar
                    members={selectedMembers}
                    profiles={groupScopedProfiles}
                    size={24}
                    gatewayId={groupGatewayId || undefined}
                  />
                  <span className="text-aux font-medium wrap-anywhere text-foreground">
                    {resolvedGroupName}
                  </span>
                </div>
                <span className="shrink-0 text-caption text-muted-foreground">
                  {selectedMembers.length < 2
                    ? t('newChat.minMembersHint')
                    : t('newChat.selectedMembersCount', { count: String(selectedMembers.length) })}
                </span>
              </div>

              {isMultiGateway && groupGatewayId ? (
                <p data-testid="new-chat-group-gw-hint" className="mb-3 text-aux wrap-anywhere text-muted-foreground">
                  {t('newChat.groupSameGatewayHint', { gateway: lockedGatewayLabel })}
                </p>
              ) : null}

              <BotSelector
                variant="list"
                listStyle={expanded ? 'filled' : 'cards'}
                listRole="group"
                mode="multi"
                includeAll={false}
                value=""
                selectedValues={selectedMembers}
                ariaLabel={t('modal.selectMembers')}
                stripTestId="new-chat-group-member-list"
                chipTestIdPrefix="new-chat-member-option"
                className={listLayout ?? '-mx-4 rounded-window bg-input p-1'}
                profiles={displayProfiles.map((profile): BotSelectorOption => {
                  const meta = resolveNewChatProfileGatewayMeta(profile, gateways, gatewayConnected);
                  const rowGw = meta.gatewayId || '';
                  const picked =
                    selectedMembers.some((name) => name.toLowerCase() === profile.name.toLowerCase()) &&
                    (!isMultiGateway || !groupGatewayId || rowGw === groupGatewayId);
                  const lockedOut = isMultiGateway && Boolean(groupGatewayId) && rowGw !== groupGatewayId;
                  const rowDisabled = submitting || !meta.connected || lockedOut;
                  const desc = (profile.description || '').trim();
                  return {
                    key: makeNewChatProfileKey(profile),
                    id: profile.name,
                    displayName: profile.displayName || profile.name,
                    avatar: profile.avatar,
                    subtitle: desc || undefined,
                    disabled: rowDisabled,
                    selected: picked,
                    dataAttributes: {
                      'data-new-chat-member': profile.name,
                      'data-gateway-id': meta.gatewayId,
                      'data-locked': lockedOut ? 'true' : undefined,
                    },
                    trailing:
                      isMultiGateway && meta.gatewayLabel ? (
                        <EntityGatewayBadgePill
                          badge={{ label: meta.gatewayLabel, offline: !meta.connected }}
                          className={expanded ? 'max-w-full' : undefined}
                        />
                      ) : undefined,
                  };
                })}
                onChange={() => {}}
                onSelectOption={(opt) => {
                  const profile = displayProfiles.find((p) => makeNewChatProfileKey(p) === opt.key);
                  if (!profile) return;
                  const meta = resolveNewChatProfileGatewayMeta(profile, gateways, gatewayConnected);
                  const rowGw = meta.gatewayId || '';
                  const lockedOut = isMultiGateway && Boolean(groupGatewayId) && rowGw !== groupGatewayId;
                  setSubmitError(null);
                  if (selectedMembers.length === 0) {
                    setSelectedMembers([profile.name]);
                    setGroupGatewayId(rowGw);
                    if (rowGw) {
                      const nextProjects = resolveActiveNewChatProjects(filterProjectsForGateway(projects, rowGw));
                      setProjectId((prev) => resolveValidProjectId(nextProjects, prev));
                    }
                    return;
                  }
                  if (lockedOut) return;
                  const next = toggleGroupMember(selectedMembers, profile.name);
                  setSelectedMembers(next);
                  if (next.length === 0) setGroupGatewayId('');
                }}
              />
            </>
          )}
        </div>

        <footer key={mode + '-actions'} className="shrink-0 border-t border-border-subtle">
          {isGroup ? (
            <div className="flex flex-wrap items-center justify-end gap-3 px-6 py-4">
              <Button type="button" variant="outline" size="action" onClick={actions.onClose}>
                {t('modal.cancel')}
              </Button>
              <Button
                type="button"
                size="action"
                data-testid="new-chat-submit-btn"
                disabled={!canSubmitGroup || submitting}
                onClick={() => void handleConfirmGroup()}
              >
                {selectedMembers.length >= 2
                  ? t('newChat.confirmCreateCount', { count: String(selectedMembers.length) })
                  : t('newChat.confirmCreate')}
              </Button>
            </div>
          ) : (
            <div className="px-3 py-3">
              <Button
                type="button"
                variant="ghost"
                data-testid="new-chat-start-group"
                disabled={submitting}
                onClick={() => handleModeSwitch('group')}
                className="h-auto w-full gap-3 px-3 py-2 text-left"
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary-subtle text-primary">
                  <Users size={20} strokeWidth={1.8} aria-hidden="true" />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span>{t('newChat.startGroup')}</span>
                  <span className="text-caption font-normal text-muted-foreground">{t('newChat.startGroupDesc')}</span>
                </span>
                <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-muted-foreground" />
              </Button>
            </div>
          )}
        </footer>
      </DialogContent>
    </Dialog>
  );
}

export function NewChatDialog({ snapshot, actions }: NewChatDialogProps): React.ReactElement | null {
  if (!snapshot.isOpen) return null;
  return <NewChatDialogBody snapshot={snapshot} actions={actions} />;
}
