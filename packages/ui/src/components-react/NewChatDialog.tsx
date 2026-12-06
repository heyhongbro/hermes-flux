/**
 * 桌面端新建会话与多智能体群聊弹窗 (NewChatDialog)。
 *
 * 【设计意图 (Why)】
 *   1:1 借鉴移动端 `MobileNewChatSheet` 的极简两步选角流与纯哑光表面语言：
 *   1. 第一步 (`mode === 'solo'`，默认入口)：直接列出所有可用智能体，点击任一智能体名称立即创建并进入会话，无需点击确认；
 *      列表底部提供「发起多智能体群聊 ›」入口，点击切换至第二步多选成员；
 *   2. 第二步 (`mode === 'group'`)：顶部返回钮 + 无外框纯哑光内嵌列表 + 柔和选中态，选中 ≥2 位智能体后点击「确认创建」，
 *      自动由所选成员名称派生群聊标题，无需手工填写会话/群聊名称；
 *   3. 拒绝生硬盒中盒边框分割，统一使用 4px 整数网格留白与纯哑光表面阶梯拉开层级。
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
import { Check, ChevronLeft, ChevronRight, Folder, Users, X } from 'lucide-react';
import { extractProjectIdFromContainer } from '@hermes-flux/core';
import { t } from '../i18n/index.js';
import { Button } from './primitives/Button.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './primitives/Dialog.js';
import { Select } from './primitives/Select.js';
import { Tooltip } from './primitives/Tooltip.js';
import { Avatar, CollageAvatar, EntityGatewayBadgePill } from './RailEntityRow.js';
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

  const renderProjectSelector = (forGroup: boolean): React.ReactNode => {
    if (activeProjects.length === 0 && !selectedCustomFolder) return null;
    return (
      <div className="flex flex-col gap-1">
        {activeProjects.length > 0 ? (
          <div className="flex items-center gap-2">
            <label
              htmlFor={forGroup ? 'new-chat-group-project-select' : 'new-chat-project-select'}
              className="shrink-0 text-caption font-medium text-muted-foreground"
            >
              {t('newChat.projectLabel')}
            </label>
            <div className="min-w-0 flex-1">
              <Select
                id={forGroup ? 'new-chat-group-project-select' : 'new-chat-project-select'}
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
          <span className="truncate text-caption text-muted-foreground">
            {forGroup
              ? t('newChat.groupProjectDefaultNote', { name: selectedProject.name })
              : t('newChat.projectBoundHint', { path: selectedProject.path || selectedProject.name })}
          </span>
        ) : null}
        {selectedCustomFolder ? (
          <div className="flex items-center justify-between gap-2 rounded-panel bg-input px-2 py-1 text-caption text-muted-foreground">
            <span className="flex min-w-0 items-center gap-1 truncate">
              <Folder size={12} aria-hidden="true" className="shrink-0" />
              <span className="truncate">{t('newChat.folderBoundHint', { name: selectedCustomFolder.name })}</span>
            </span>
            <Tooltip content={t('ctx.removeFromFolder')} placement="top">
              <button
                type="button"
                aria-label={t('ctx.removeFromFolder')}
                disabled={submitting}
                onClick={() => setContainerId('')}
                className="relative flex size-7 shrink-0 items-center justify-center rounded-card text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground"
              >
                <X size={12} aria-hidden="true" />
              </button>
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
        style={{ width: 'calc(100vw - 32px)', maxWidth: '400px' }}
        className="flux-new-chat-dialog flex max-h-modal-sm flex-col gap-0 overflow-hidden rounded-window border-border-subtle bg-popover p-0"
      >
        {!isGroup ? (
          <>
            <header className="flex items-center justify-between gap-2 px-5 pb-2 pt-4">
              <DialogTitle className="truncate text-title font-semibold text-foreground">
                {t('newChat.dialogTitle')}
              </DialogTitle>
              <DialogDescription className="sr-only">{t('newChat.chooseAgent')}</DialogDescription>
              <Tooltip content={t('newChat.close')} placement="bottom">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t('newChat.close')}
                  onClick={actions.onClose}
                  className="-mr-1 shrink-0 rounded-full text-muted-foreground hover:text-foreground"
                >
                  <X size={14} aria-hidden="true" />
                </Button>
              </Tooltip>
            </header>

            <div className="flex min-h-0 flex-1 flex-col gap-2 px-5 pb-4">
              {submitError ? (
                <div
                  role="alert"
                  data-testid="new-chat-error"
                  className="rounded-panel bg-input px-3 py-2 text-caption text-destructive"
                >
                  {submitError}
                </div>
              ) : null}

              {!anyGatewayConnected ? (
                <div data-testid="new-chat-offline-hint" className="rounded-panel bg-input px-3 py-2 text-caption text-warning">
                  {gateways.length > 0 ? t('newChat.gatewayOfflineHint') : t('newChat.offlineHint')}
                </div>
              ) : null}

              {renderProjectSelector(false)}

              <div className="pt-1 text-caption font-medium text-muted-foreground">
                {t('newChat.chooseAgent')}
              </div>

              <div
                role="list"
                className="scrollbar-thin -mr-2 flex max-h-picker-menu flex-col gap-1 overflow-y-auto pr-2"
              >
                {displayProfiles.map((profile) => {
                  const meta = resolveNewChatProfileGatewayMeta(profile, gateways, gatewayConnected);
                  const desc = (profile.description || '').trim();
                  return (
                    <button
                      key={makeNewChatProfileKey(profile)}
                      type="button"
                      data-new-chat-bot={profile.name}
                      data-gateway-id={meta.gatewayId}
                      disabled={!meta.connected || submitting}
                      onClick={() => void handleSelectAgent(profile)}
                      className="group flex min-h-12 w-full items-center gap-3 rounded-window px-3 py-2 text-left transition-colors hover:bg-card-hover active:bg-card-active disabled:pointer-events-none disabled:opacity-50"
                    >
                      <Avatar profile={profile} size={36} shape="circle" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-body font-medium text-foreground">
                          {profile.displayName || profile.name}
                        </span>
                        {desc ? (
                          <span className="block truncate text-caption text-muted-foreground">
                            {desc}
                          </span>
                        ) : null}
                      </span>
                      {isMultiGateway && meta.gatewayLabel ? (
                        <EntityGatewayBadgePill
                          badge={{ label: meta.gatewayLabel, offline: !meta.connected }}
                          className="max-w-28 shrink-0"
                        />
                      ) : null}
                    </button>
                  );
                })}
              </div>

              <div className="pt-1">
                <button
                  type="button"
                  data-testid="new-chat-start-group"
                  disabled={submitting}
                  onClick={() => handleModeSwitch('group')}
                  className="group flex min-h-12 w-full items-center gap-3 rounded-window surface-raised px-3 py-2 text-left transition-colors hover:bg-card-hover active:bg-card-active disabled:pointer-events-none disabled:opacity-50"
                >
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary-subtle text-primary">
                    <Users size={16} aria-hidden="true" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium text-foreground">
                      {t('newChat.startGroup')}
                    </span>
                    <span className="block truncate text-caption text-muted-foreground">
                      {t('newChat.startGroupDesc')}
                    </span>
                  </span>
                  <ChevronRight
                    size={15}
                    aria-hidden="true"
                    className="shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
                  />
                </button>
              </div>
            </div>
          </>
        ) : (
          <>
            <header className="flex items-center justify-between gap-2 px-4 pb-2 pt-4">
              <Tooltip content={t('newChat.back')} placement="bottom">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  data-testid="new-chat-back-btn"
                  aria-label={t('newChat.back')}
                  disabled={submitting}
                  onClick={() => handleModeSwitch('solo')}
                  className="shrink-0 rounded-full text-muted-foreground hover:text-foreground"
                >
                  <ChevronLeft size={16} aria-hidden="true" />
                </Button>
              </Tooltip>
              <DialogTitle className="min-w-0 flex-1 truncate text-title font-semibold text-foreground">
                {t('newChat.groupStepTitle')}
              </DialogTitle>
              <DialogDescription className="sr-only">{t('modal.selectMembers')}</DialogDescription>
              <Tooltip content={t('newChat.close')} placement="bottom">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t('newChat.close')}
                  onClick={actions.onClose}
                  className="shrink-0 rounded-full text-muted-foreground hover:text-foreground"
                >
                  <X size={14} aria-hidden="true" />
                </Button>
              </Tooltip>
            </header>

            <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 pb-3">
              {submitError ? (
                <div
                  role="alert"
                  data-testid="new-chat-error"
                  className="rounded-panel bg-input px-3 py-2 text-caption text-destructive"
                >
                  {submitError}
                </div>
              ) : null}

              <div className="flex items-center justify-between gap-3 px-1">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <CollageAvatar
                    members={selectedMembers}
                    profiles={groupScopedProfiles}
                    size={24}
                    gatewayId={groupGatewayId || undefined}
                  />
                  <span className="truncate text-aux font-medium text-foreground">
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
                <p data-testid="new-chat-group-gw-hint" className="px-1 text-caption text-muted-foreground">
                  {t('newChat.groupSameGatewayHint', { gateway: lockedGatewayLabel })}
                </p>
              ) : null}

              {renderProjectSelector(true)}

              <div
                role="group"
                aria-label={t('modal.selectMembers')}
                className="scrollbar-thin flex max-h-picker-menu flex-col gap-1 overflow-y-auto rounded-window bg-input p-2"
              >
                {displayProfiles.map((profile) => {
                  const meta = resolveNewChatProfileGatewayMeta(profile, gateways, gatewayConnected);
                  const rowGw = meta.gatewayId || '';
                  const picked =
                    selectedMembers.some((name) => name.toLowerCase() === profile.name.toLowerCase()) &&
                    (!isMultiGateway || !groupGatewayId || rowGw === groupGatewayId);
                  const lockedOut = isMultiGateway && Boolean(groupGatewayId) && rowGw !== groupGatewayId;
                  const rowDisabled = submitting || !meta.connected || lockedOut;
                  return (
                    <button
                      key={makeNewChatProfileKey(profile)}
                      type="button"
                      role="checkbox"
                      aria-checked={picked}
                      disabled={rowDisabled}
                      data-new-chat-member={profile.name}
                      data-gateway-id={meta.gatewayId}
                      data-locked={lockedOut ? 'true' : undefined}
                      onClick={() => {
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
                      className={`flex min-h-12 w-full items-center gap-3 rounded-panel px-3 py-2 text-left transition-colors disabled:pointer-events-none disabled:opacity-50 ${
                        picked
                          ? 'bg-card text-foreground shadow-card'
                          : 'text-secondary-foreground hover:bg-card-hover hover:text-foreground'
                      }`}
                    >
                      <Avatar profile={profile} size={36} shape="circle" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-body font-medium text-foreground">
                          {profile.displayName || profile.name}
                        </span>
                        {(profile.description || '').trim() ? (
                          <span className="block truncate text-caption text-muted-foreground">
                            {profile.description}
                          </span>
                        ) : null}
                      </span>
                      {isMultiGateway && meta.gatewayLabel ? (
                        <EntityGatewayBadgePill
                          badge={{ label: meta.gatewayLabel, offline: !meta.connected }}
                          className="max-w-28 shrink-0"
                        />
                      ) : null}
                      <span
                        className={`flex size-5 shrink-0 items-center justify-center rounded-full border transition-colors ${
                          picked
                            ? 'border-primary bg-primary text-primary-foreground'
                            : 'border-border-strong bg-transparent'
                        }`}
                      >
                        {picked ? <Check size={12} strokeWidth={2.5} aria-hidden="true" /> : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <footer className="flex items-center justify-between gap-3 px-4 pb-4 pt-2">
              {!groupGatewayConnected ? (
                <span data-testid="new-chat-offline-hint" className="truncate text-caption text-warning">
                  {gateways.length > 0 ? t('newChat.gatewayOfflineHint') : t('newChat.offlineHint')}
                </span>
              ) : (
                <span />
              )}
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={actions.onClose}
                >
                  {t('modal.cancel')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  data-testid="new-chat-submit-btn"
                  disabled={!canSubmitGroup || submitting}
                  onClick={() => void handleConfirmGroup()}
                >
                  {selectedMembers.length >= 2
                    ? t('newChat.confirmCreateCount', { count: String(selectedMembers.length) })
                    : t('newChat.confirmCreate')}
                </Button>
              </div>
            </footer>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function NewChatDialog({ snapshot, actions }: NewChatDialogProps): React.ReactElement | null {
  if (!snapshot.isOpen) return null;
  return <NewChatDialogBody snapshot={snapshot} actions={actions} />;
}
