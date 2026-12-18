/**
 * 移动端 Bot 专属详情子页与新建向导 (MobileBotSubpage & MobileBotWizardSheet)
 *
 * 【设计意图 (Why)】
 *   从 `MobileBotHubScreen` 的分级菜单点击进入，全屏悬浮滑入对应详情面板：
 *   1. `identity`：头像上传/恢复、显示名、职责描述、ID 复制与设为默认开关；
 *   2. `model`：按提供商分组筛选绑定该 Bot 的主推理模型，并直达全局提供商管理；
 *   3. `soul`：`SOUL.md` 等宽编辑器、快捷变量、角色模板与 64KB 字节预警；
 *   4. `skills` / `toolsets` / `mcp`：高密度可搜索过滤清单，复用 `@hermes-flux/core`
 *      与桌面端共享的 `McpAddDialog` / `McpRemoveConfirmDialog` / `SkillInstallDialog` / `SkillDetailDialog`；
 *   5. `memory`：展示终身主工位物理隔离说明与直达入口；
 *   6. `MobileBotWizardSheet`：支持空白创建 / 克隆已有数字员工。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 离线或 `list_error` 下点击兜底花名册行进入子页时，`activeDetail` 为空，严禁永久停留在“正在加载...”，必须呈现明确错误与重试/连网入口（Failure Is Not Empty）；
 *   2. `.m-bot-subpage` 层级必须严格低于 `.m-settings-page`，否则从模型子页点击“管理全局模型提供商”时设置页会被压在子页之下；
 *   3. 删除 MCP 或 `wizard.busy` 在途提交时须清理陈旧探活缓存并拦截遮罩误关。
 *
 * 【约束与规则 (Rules)】
 *   - 复用的桌面弹窗须在窄屏保持零横向溢出且 `>=44px` 触控热区。
 */

import * as React from 'react';
import {
  Camera,
  Check,
  Copy,
  Download,
  Lock,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Zap,
} from 'lucide-react';
import {
  draftFromDetail,
  isBotDraftDirty,
  type BotCapabilityList,
  type BotDraftState,
  type LearningDetailState,
  type LearningLoadState,
  type McpTestResultView,
} from '@hermes-flux/core';
import { t, type I18nKey } from '../../i18n/index.js';
import { presentModel } from '../../lib/modelPresentation.js';
import { renderBotAvatar } from '../../utils/botAvatar.js';
import { AvatarProcessingError, cropAvatarToDataUrl } from '../../utils/cropAvatar.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { Select } from '../primitives/Select.js';
import { Switch } from '../primitives/Switch.js';
import { Textarea } from '../primitives/Textarea.js';
import { EmptyState } from '../patterns/EmptyState.js';
import { FilterTabs } from '../patterns/FilterTabs.js';
import {
  HorizontalSourceRail,
  ModelVendorIcon,
  ProviderVendorIcon,
  type HorizontalSourceRailItem,
} from '../patterns/ModelSelector.js';
import { SegmentedControl } from '../patterns/SegmentedControl.js';
import type { SettingsActions, SettingsSnapshot } from '../settings/settingsModel.js';
import {
  canResetBotAvatar,
  computeSoulByteLength,
  computeSoulLineCount,
  countEnabledCapabilities,
  filterCapabilities,
  insertTextAtSelection,
  isSoulOverLimit,
  resolveBotAvatar,
  resolveBotDisplayTitle,
  SOUL_SOFT_LIMIT_BYTES,
  toggleCapabilityId,
  type BotCapFilterMode,
} from '../settings/botPanelLogic.js';
import { McpAddDialog } from '../settings/McpAddDialog.js';
import { McpRemoveConfirmDialog } from '../settings/McpRemoveConfirmDialog.js';
import { SkillDetailDialog } from '../settings/SkillDetailDialog.js';
import { SkillInstallDialog } from '../settings/SkillInstallDialog.js';
import type { MobileBotSubpage } from './mobileShellModel.js';
import { MobileConstellationPanel } from './MobileConstellationPanel.js';
import {
  MobileBotSaveBar,
  MobileFloatingBackBar,
  MobileMenuCard,
  runMobileMcpRemove,
  runMobileMcpTest,
} from './MobileMenuPrimitives.js';

export interface MobileBotSubpagePanelProps {
  subpage: MobileBotSubpage;
  settingsSnapshot: SettingsSnapshot;
  settingsActions: SettingsActions;
  onBack: () => void;
  onOpenBotChat: (botName: string) => void;
  onOpenProviders: () => void;
  onOpenGateway?: () => void;
  learningState?: LearningLoadState;
  learningDetail?: LearningDetailState;
  onEnsureLearning?: (profile: string) => void;
  onRefreshLearning?: (profile?: string) => void;
  onLoadLearningDetail?: (id: string, profile?: string) => void;
  onEditLearningNode?: (id: string, content: string, profile?: string) => Promise<{ ok: boolean; message?: string }>;
  onDeleteLearningNode?: (id: string, profile?: string) => Promise<{ ok: boolean; message?: string }>;
  onCopyText?: (text: string) => void;
  onNestedBackStateChange?: (handler: (() => void) | null) => void;
  cropAvatarFn?: (file: File) => Promise<string>;
}

const SUBPAGE_TITLE_KEY: Record<Exclude<MobileBotSubpage, null>, I18nKey> = {
  identity: 'mobile.botHub.rowIdentity',
  model: 'mobile.botHub.rowModel',
  soul: 'mobile.botHub.rowSoul',
  skills: 'mobile.botHub.rowSkills',
  toolsets: 'mobile.botHub.rowToolsets',
  mcp: 'mobile.botHub.rowMcp',
  memory: 'mobile.botHub.rowMemory',
};

export function MobileBotSubpagePanel({
  subpage,
  settingsSnapshot,
  settingsActions,
  onBack,
  onOpenBotChat,
  onOpenProviders,
  onOpenGateway,
  learningState,
  learningDetail,
  onEnsureLearning,
  onRefreshLearning,
  onLoadLearningDetail,
  onEditLearningNode,
  onDeleteLearningNode,
  onCopyText,
  onNestedBackStateChange,
  cropAvatarFn = cropAvatarToDataUrl,
}: MobileBotSubpagePanelProps): React.ReactElement {
  const view = settingsSnapshot.botManagement;
  const activeId = view.activeBotId;
  const targetBotId = activeId || view.roster[0]?.id || '';
  const gatewayConnected = settingsSnapshot.gateway.status === 'connected';
  const activeDetail = view.activeDetail;
  const draft: BotDraftState | null =
    view.activeDraft ?? (activeDetail ? draftFromDetail(activeDetail) : null);

  const dirty = Boolean(activeDetail && draft && isBotDraftDirty(activeDetail, draft));
  const saving = view.status.status === 'saving' || view.isBusy;

  const [modelQuery, setModelQuery] = React.useState('');
  const [modelProviderFilter, setModelProviderFilter] = React.useState('all');
  const [capQuery, setCapQuery] = React.useState('');
  const [capFilter, setCapFilter] = React.useState<BotCapFilterMode>('all');
  const [copyDone, setCopyDone] = React.useState(false);
  const [mcpAddOpen, setMcpAddOpen] = React.useState(false);
  const [mcpAddBusy, setMcpAddBusy] = React.useState(false);
  const [skillHubOpen, setSkillHubOpen] = React.useState(false);
  const [skillHubBusy, setSkillHubBusy] = React.useState(false);
  const [inspectingSkill, setInspectingSkill] = React.useState<{
    name: string;
    description?: string;
  } | null>(null);
  const [testingMcpId, setTestingMcpId] = React.useState<string | null>(null);
  const [mcpOverrides, setMcpOverrides] = React.useState<Record<string, McpTestResultView>>({});
  const [confirmRemoveMcp, setConfirmRemoveMcp] = React.useState<string | null>(null);
  const [removingMcp, setRemovingMcp] = React.useState(false);
  const [constellationNestedNav, setConstellationNestedNav] = React.useState<{
    title: string;
    onBack: () => void;
    backDisabled?: boolean;
  } | null>(null);

  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const soulRef = React.useRef<HTMLTextAreaElement>(null);
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const onNestedBackStateChangeRef = React.useRef(onNestedBackStateChange);
  onNestedBackStateChangeRef.current = onNestedBackStateChange;
  const probeEpochRef = React.useRef(0);
  const mcpAddBusyRef = React.useRef(false);
  const skillHubBusyRef = React.useRef(false);
  const removingMcpRef = React.useRef(false);

  const handleMcpAddBusyChange = React.useCallback((busy: boolean) => {
    mcpAddBusyRef.current = busy;
    setMcpAddBusy(busy);
  }, []);

  const handleSkillHubBusyChange = React.useCallback((busy: boolean) => {
    skillHubBusyRef.current = busy;
    setSkillHubBusy(busy);
  }, []);

  const setRemovingMcpState = React.useCallback((next: boolean) => {
    removingMcpRef.current = next;
    setRemovingMcp(next);
  }, []);

  const closeMcpAdd = React.useCallback(() => {
    if (mcpAddBusyRef.current) return;
    setMcpAddOpen(false);
  }, []);

  const closeSkillHub = React.useCallback(() => {
    if (skillHubBusyRef.current) return;
    setSkillHubOpen(false);
  }, []);

  const closeSkillDetail = React.useCallback(() => {
    setInspectingSkill(null);
  }, []);

  const closeConfirmRemoveMcp = React.useCallback(() => {
    if (removingMcpRef.current) return;
    setConfirmRemoveMcp(null);
  }, []);

  const constellationMobileShell = React.useMemo(
    () => ({
      onNestedNavChange: (
        nav: { title: string; onBack: () => void; backDisabled?: boolean } | null,
      ) => setConstellationNestedNav(nav),
    }),
    [],
  );

  React.useEffect(() => {
    probeEpochRef.current += 1;
    setCapQuery('');
    setCapFilter('all');
    setModelQuery('');
    setMcpAddOpen(false);
    setMcpAddBusy(false);
    mcpAddBusyRef.current = false;
    setSkillHubOpen(false);
    setSkillHubBusy(false);
    skillHubBusyRef.current = false;
    setInspectingSkill(null);
    setConfirmRemoveMcp(null);
    setRemovingMcp(false);
    removingMcpRef.current = false;
    setConstellationNestedNav(null);
  }, [subpage, activeId]);

  React.useEffect(() => {
    probeEpochRef.current += 1;
    setMcpOverrides({});
    setTestingMcpId(null);
  }, [activeId]);

  const patchDraft = (patch: Partial<BotDraftState>): void => {
    if (!activeId || saving) return;
    settingsActions.onBotDraftChange(activeId, patch);
  };

  const handleCopyId = async (): Promise<void> => {
    if (!activeId) return;
    const copied = await settingsActions.onCopy(activeId);
    if (copied) {
      setCopyDone(true);
      settingsActions.onNotify(t('bot.copied'));
      setTimeout(() => setCopyDone(false), 1600);
    }
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file || !activeId) return;
    try {
      const dataUrl = await cropAvatarFn(file);
      patchDraft({ avatar: { kind: 'replace', dataUrl } });
    } catch (err) {
      const code = err instanceof AvatarProcessingError ? err.code : null;
      const key: I18nKey =
        code === 'too-large'
          ? 'bot.avatarTooLarge'
          : code === 'invalid-type'
            ? 'bot.avatarInvalidType'
            : 'bot.avatarCropFailed';
      settingsActions.onNotify(t(key));
    }
  };

  const insertSoulText = (snippet: string): void => {
    if (!draft || saving) return;
    const node = soulRef.current;
    const nextEdit = insertTextAtSelection(draft.soul, snippet, node?.selectionStart, node?.selectionEnd);
    patchDraft({ soul: nextEdit.value });
  };

  const handleTestMcp = (name: string): Promise<void> => {
    const epoch = probeEpochRef.current;
    return runMobileMcpTest({
      targetProfile: activeId,
      serverName: name,
      busy: Boolean(testingMcpId),
      testServer: settingsActions.onTestMcpServer,
      notify: settingsActions.onNotify,
      setTesting: setTestingMcpId,
      shouldCommit: () => epoch === probeEpochRef.current,
      onResult: (result) => setMcpOverrides((prev) => ({ ...prev, [name]: result })),
    });
  };

  const handleConfirmRemoveMcp = (): Promise<void> => {
    const epoch = probeEpochRef.current;
    return runMobileMcpRemove({
      targetProfile: activeId,
      serverName: confirmRemoveMcp,
      busy: removingMcpRef.current,
      removeServer: settingsActions.onRemoveMcpServer,
      notify: settingsActions.onNotify,
      setRemoving: setRemovingMcpState,
      shouldCommit: () => epoch === probeEpochRef.current,
      onRemoved: (removedName) => {
        probeEpochRef.current += 1;
        setMcpOverrides((prev) => {
          const next = { ...prev };
          delete next[removedName];
          return next;
        });
        setConfirmRemoveMcp(null);
      },
    });
  };

  const hasReadyDetail = Boolean(subpage && activeDetail && draft);
  const activeNestedNav = React.useMemo<{
    title: string;
    onBack: () => void;
    backDisabled?: boolean;
  } | null>(() => {
    if (!hasReadyDetail) return null;
    if (subpage === 'skills') {
      if (skillHubOpen) {
        return {
          title: t('bot.skillHubTitle'),
          onBack: closeSkillHub,
          backDisabled: skillHubBusy,
        };
      }
      if (inspectingSkill) {
        return {
          title: inspectingSkill.name,
          onBack: closeSkillDetail,
        };
      }
    }
    if (subpage === 'mcp') {
      if (mcpAddOpen) {
        return {
          title: t('bot.mcpAddTitle'),
          onBack: closeMcpAdd,
          backDisabled: mcpAddBusy,
        };
      }
      if (confirmRemoveMcp) {
        return {
          title: t('bot.mcpRemoveConfirmTitle'),
          onBack: closeConfirmRemoveMcp,
          backDisabled: removingMcp,
        };
      }
    }
    if (subpage === 'memory') {
      return constellationNestedNav;
    }
    return null;
  }, [
    hasReadyDetail,
    subpage,
    skillHubOpen,
    closeSkillHub,
    skillHubBusy,
    inspectingSkill,
    closeSkillDetail,
    mcpAddOpen,
    closeMcpAdd,
    mcpAddBusy,
    confirmRemoveMcp,
    closeConfirmRemoveMcp,
    removingMcp,
    constellationNestedNav,
  ]);

  const activeNestedKey = hasReadyDetail
    ? subpage === 'skills'
      ? skillHubOpen
        ? 'skill-hub'
        : inspectingSkill
          ? `skill-detail:${inspectingSkill.name}`
          : ''
      : subpage === 'mcp'
        ? mcpAddOpen
          ? 'mcp-add'
          : confirmRemoveMcp
            ? `mcp-remove:${confirmRemoveMcp}`
            : ''
        : subpage === 'memory' && constellationNestedNav
          ? `memory:${constellationNestedNav.title}`
          : ''
    : '';

  React.useEffect(() => {
    onNestedBackStateChangeRef.current?.(activeNestedNav ? activeNestedNav.onBack : null);
  }, [activeNestedNav]);

  React.useEffect(() => () => {
    probeEpochRef.current += 1;
    onNestedBackStateChangeRef.current?.(null);
  }, []);

  React.useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [subpage, activeId, activeNestedKey]);

  const renderCapFilterBar = (total: number, enabledCount: number, rightAction?: React.ReactNode): React.ReactElement => {
    const filterModes: ReadonlyArray<readonly [BotCapFilterMode, string]> = [
      ['all', t('bot.capFilterAll', { count: total })],
      ['enabled', t('bot.capFilterEnabled', { count: enabledCount })],
      ['disabled', t('bot.capFilterDisabled', { count: Math.max(0, total - enabledCount) })],
    ];
    return (
      <div className="m-bot-cap-toolbar">
        <div className="m-bot-cap-toolbar__top">
          <div className="relative min-w-0 flex-1">
            <Search
              size={15}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              type="search"
              density="mobile"
              value={capQuery}
              placeholder={t('bot.capSearchPlaceholder')}
              aria-label={t('bot.capSearchPlaceholder')}
              onChange={(e) => setCapQuery(e.target.value)}
              className="pl-9"
            />
          </div>
          {rightAction}
        </div>
        <FilterTabs
          variant="underline"
          density="mobile"
          ariaLabel={t('bot.capSearchPlaceholder')}
          value={capFilter}
          onChange={setCapFilter}
          options={filterModes.map(([mode, label]) => ({
            id: mode,
            label,
            testId: `mobile-bot-cap-filter-${mode}`,
          }))}
        />
      </div>
    );
  };

  const renderCapabilityRows = (
    list: BotCapabilityList,
    enabledIds: readonly string[],
    kind: 'skills' | 'toolsets' | 'mcp',
    onToggle: (id: string, next: boolean) => void,
  ): React.ReactElement => {
    const filtered = filterCapabilities(list.rows, enabledIds, capFilter, capQuery);
    const enabledSet = new Set(enabledIds);
    const readonly = saving || !list.authoritative;

    return (
      <>
        {!list.authoritative ? (
          <div className="m-bot-banner m-bot-banner--warn">{t('bot.capabilityReadonly')}</div>
        ) : null}
        {list.rows.length === 0 ? (
          <EmptyState
            size="compact"
            title={list.authoritative ? t('bot.capabilityNone') : t('bot.capabilityEmpty')}
          />
        ) : filtered.length === 0 ? (
          <EmptyState size="compact" title={t('bot.capEmptyFiltered')} />
        ) : (
          <MobileMenuCard>
            {filtered.map((row) => {
              const checked = enabledSet.has(row.id);
              const probe = kind === 'mcp' ? mcpOverrides[row.id] : undefined;
              const online = probe ? probe.ok : row.online;
              const statusText =
                kind === 'mcp'
                  ? online === undefined
                    ? t('bot.mcpUnknown')
                    : online
                      ? t('bot.mcpOnline')
                      : t('bot.mcpOffline')
                  : null;
              const toggleLabel =
                kind === 'skills'
                  ? t('bot.skillsToggleLabel', { name: row.label })
                  : kind === 'toolsets'
                    ? t('bot.toolsetToggleLabel', { name: row.label })
                    : t('bot.mcpToggleLabel', { name: row.label });

              return (
                <div key={row.id} className="m-bot-cap-row" data-bot-capability-row={row.id}>
                  {kind === 'skills' && settingsActions.onInspectSkill ? (
                    <button
                      type="button"
                      className="m-bot-cap-row__main"
                      onClick={() => setInspectingSkill({ name: row.id, description: row.description })}
                    >
                      <span className="m-bot-cap-row__title">{row.label}</span>
                      {row.description ? <span className="m-bot-cap-row__desc">{row.description}</span> : null}
                    </button>
                  ) : (
                    <div className="m-bot-cap-row__main">
                      <span className="m-bot-cap-row__title">{row.label}</span>
                      {(row.description || statusText) ? (
                        <span className="m-bot-cap-row__desc">
                          {[statusText, row.transport, row.description].filter(Boolean).join(' · ')}
                        </span>
                      ) : null}
                    </div>
                  )}

                  <div className="m-bot-cap-row__right">
                    {kind === 'mcp' && settingsActions.onTestMcpServer ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        density="mobile"
                        aria-label={t('bot.mcpTestBtn')}
                        disabled={saving || testingMcpId === row.id}
                        onClick={() => void handleTestMcp(row.id)}
                      >
                        <Zap size={15} aria-hidden="true" />
                      </Button>
                    ) : null}
                    {kind === 'mcp' && settingsActions.onRemoveMcpServer ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        density="mobile"
                        aria-label={t('bot.mcpRemoveBtn')}
                        disabled={saving || removingMcp}
                        onClick={() => setConfirmRemoveMcp(row.id)}
                      >
                        <Trash2 size={15} aria-hidden="true" />
                      </Button>
                    ) : null}
                    <Switch
                      density="mobile"
                      checked={checked}
                      disabled={readonly}
                      aria-label={toggleLabel}
                      onCheckedChange={(next) => onToggle(row.id, next)}
                    />
                  </div>
                </div>
              );
            })}
          </MobileMenuCard>
        )}
      </>
    );
  };

  const renderBody = (): React.ReactNode => {
    if (!subpage) return null;

    if (!activeDetail || !draft) {
      if (!gatewayConnected) {
        return (
          <div className="m-bot-subpage__empty" data-testid="mobile-bot-subpage-offline">
            <EmptyState
              size="compact"
              title={t('mobile.botHub.offlineHint')}
              actions={
                onOpenGateway ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    density="mobile"
                    data-testid="mobile-bot-subpage-action"
                    onClick={onOpenGateway}
                  >
                    {t('mobile.home.offlineAction')}
                  </Button>
                ) : undefined
              }
            />
          </div>
        );
      }
      if (view.status.status === 'list_error') {
        return (
          <div className="m-bot-subpage__empty" data-testid="mobile-bot-subpage-error">
            <EmptyState
              size="compact"
              tone="error"
              title={view.status.message}
              actions={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  density="mobile"
                  data-testid="mobile-bot-subpage-action"
                  onClick={settingsActions.onRetryBotList}
                >
                  {t('bot.retry')}
                </Button>
              }
            />
          </div>
        );
      }
      if (view.status.status === 'detail_error') {
        return (
          <div className="m-bot-subpage__empty" data-testid="mobile-bot-subpage-error">
            <EmptyState
              size="compact"
              tone="error"
              title={view.status.message}
              actions={
                targetBotId ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    density="mobile"
                    data-testid="mobile-bot-subpage-action"
                    onClick={() => settingsActions.onSelectBotSettle(targetBotId)}
                  >
                    {t('bot.retry')}
                  </Button>
                ) : undefined
              }
            />
          </div>
        );
      }
      return (
        <div className="m-bot-subpage__empty">
          <EmptyState size="compact" title={t('settings.loading')} />
        </div>
      );
    }

    if (subpage === 'identity') {
      const rosterAvatar = view.roster.find((r) => r.id === activeId)?.avatar;
      const effectiveAvatar = resolveBotAvatar(activeDetail.avatar || rosterAvatar, draft);
      const displayTitle = resolveBotDisplayTitle(activeDetail.displayName, activeId, draft);
      const canReset = canResetBotAvatar({
        activeId,
        hasDetail: true,
        draft,
        effectiveAvatar,
        locked: saving,
        status: view.status.status,
      });

      return (
        <div className="m-settings-card m-settings-card--form">
          <div className="m-bot-identity-avatar-row">
            <button
              type="button"
              className="m-bot-identity-avatar-btn"
              aria-label={t('bot.avatarUpload')}
              disabled={saving}
              onClick={() => fileInputRef.current?.click()}
            >
              <span
                aria-hidden="true"
                dangerouslySetInnerHTML={{
                  __html: renderBotAvatar(activeId, displayTitle, effectiveAvatar, 64, 'circle'),
                }}
              />
              <span className="m-bot-identity-avatar-cam" aria-hidden="true">
                <Camera size={14} />
              </span>
            </button>
            <div className="m-bot-identity-id-col">
              <div className="m-bot-identity-id-row">
                <code className="m-bot-id-code">{activeId}</code>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  density="mobile"
                  aria-label={copyDone ? t('bot.copied') : t('bot.copyId')}
                  onClick={() => void handleCopyId()}
                >
                  {copyDone ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
                </Button>
              </div>
              {canReset ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  data-testid="mobile-bot-avatar-reset"
                  onClick={() => patchDraft({ avatar: { kind: 'clear' } })}
                >
                  <RotateCcw size={13} aria-hidden="true" />
                  <span>{t('bot.avatarReset')}</span>
                </Button>
              ) : null}
            </div>
          </div>

          <label className="m-settings-field">
            <span className="m-settings-field__label">{t('bot.nameLabel')}</span>
            <Input
              type="text"
              density="mobile"
              value={draft.displayName}
              placeholder={t('bot.namePlaceholder')}
              disabled={saving}
              onChange={(e) => patchDraft({ displayName: e.target.value })}
            />
          </label>

          <label className="m-settings-field">
            <span className="m-settings-field__label">{t('bot.descLabel')}</span>
            <Textarea
              rows={3}
              value={draft.description}
              placeholder={t('bot.descPlaceholder')}
              disabled={saving}
              onChange={(e) => patchDraft({ description: e.target.value })}
            />
          </label>

          <div className="m-settings-kv-row">
            <div>
              <div className="m-settings-kv-row__label">{t('bot.setDefault')}</div>
              <div className="m-settings-field__label">{t('bot.setDefaultHint')}</div>
            </div>
            <Switch
              density="mobile"
              checked={draft.isDefault}
              disabled={saving}
              aria-label={t('bot.setDefault')}
              onCheckedChange={(next) => patchDraft({ isDefault: next })}
            />
          </div>
        </div>
      );
    }

    if (subpage === 'model') {
      const needle = modelQuery.trim().toLowerCase();
      const providerBuckets: Array<{ id: string; label: string; models: typeof view.availableModels }> = [];
      const bucketById = new Map<string, { id: string; label: string; models: typeof view.availableModels }>();
      for (const opt of view.availableModels) {
        const pid = opt.provider;
        let bucket = bucketById.get(pid);
        if (!bucket) {
          bucket = { id: pid, label: opt.providerName || opt.provider, models: [] };
          bucketById.set(pid, bucket);
          providerBuckets.push(bucket);
        }
        bucket.models.push(opt);
      }

      const effectiveFilter =
        !needle && bucketById.has(modelProviderFilter) ? modelProviderFilter : 'all';
      const railItems: HorizontalSourceRailItem[] =
        providerBuckets.length > 1
          ? [
              { id: 'all', label: t('dock.allModels'), count: view.availableModels.length },
              ...providerBuckets.map((b) => ({
                id: b.id,
                label: b.label,
                count: b.models.length,
                providerSlug: b.id,
                providerName: b.label,
              })),
            ]
          : [];

      const filtered = view.availableModels.filter((m) => {
        if (needle) {
          return (
            m.id.toLowerCase().includes(needle) ||
            m.name.toLowerCase().includes(needle) ||
            m.providerName.toLowerCase().includes(needle)
          );
        }
        return effectiveFilter === 'all' || m.provider === effectiveFilter;
      });
      const isOffline = Boolean(
        draft.model && !view.availableModels.some((opt) => opt.id === draft.model),
      );
      const groupedInAll = !needle && effectiveFilter === 'all' && providerBuckets.length > 1;

      const renderBotModelRow = (
        opt: (typeof view.availableModels)[number],
        showProviderSubtitle: boolean,
      ): React.ReactElement => {
        const selected = draft.model === opt.id && (!draft.provider || draft.provider === opt.provider);
        const viewModel = presentModel(opt.id, opt.providerName);
        const displayName = viewModel.name || opt.name;
        const metaParts = [showProviderSubtitle ? opt.providerName || opt.provider : '', viewModel.context].filter(
          Boolean,
        );
        return (
          <button
            key={`${opt.provider}:${opt.id}`}
            type="button"
            className="m-menu-row m-bot-model-opt"
            data-active={selected ? 'true' : 'false'}
            onClick={() => patchDraft({ model: opt.id, provider: opt.provider })}
          >
            <ModelVendorIcon modelId={opt.id} providerName={opt.providerName || opt.provider} size={18} />
            <span className="m-bot-model-opt__body">
              <span className="m-menu-row__title">{displayName}</span>
              {metaParts.length > 0 ? (
                <span className="m-bot-cap-row__desc">{metaParts.join(' · ')}</span>
              ) : null}
            </span>
            {selected ? <Check size={16} className="m-sheet-option__check" aria-hidden="true" /> : null}
          </button>
        );
      };

      return (
        <>
          {railItems.length > 0 && !needle ? (
            <HorizontalSourceRail
              items={railItems}
              activeId={effectiveFilter}
              onSelect={setModelProviderFilter}
              density="mobile"
              ariaLabel={t('bot.modelSearchPlaceholder')}
            />
          ) : null}

          <div className="relative min-w-0">
            <Search
              size={15}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              type="search"
              density="mobile"
              value={modelQuery}
              placeholder={t('bot.modelSearchPlaceholder')}
              aria-label={t('bot.modelSearchPlaceholder')}
              onChange={(e) => setModelQuery(e.target.value)}
              className="pl-9"
            />
          </div>

          {isOffline ? (
            <div className="m-bot-banner m-bot-banner--warn">
              {t('bot.modelOffline', { model: draft.model })}
            </div>
          ) : null}

          {view.availableModels.length === 0 ? (
            <EmptyState
              size="compact"
              title={t('bot.modelCatalogUnavailable')}
              description={t('bot.modelCatalogHint')}
            />
          ) : filtered.length === 0 ? (
            <EmptyState size="compact" title={t('bot.modelEmptySearch')} />
          ) : groupedInAll ? (
            <div className="flex flex-col gap-2">
              {providerBuckets.map((bucket) => {
                const items = filtered.filter((opt) => opt.provider === bucket.id);
                if (items.length === 0) return null;
                return (
                  <div key={bucket.id} className="flex flex-col gap-1">
                    <div className="m-sheet-group-head">
                      <ProviderVendorIcon
                        providerSlug={bucket.id}
                        providerName={bucket.label}
                        size={12}
                      />
                      <span className="truncate">{bucket.label}</span>
                      <span className="m-sheet-group-count">{items.length}</span>
                    </div>
                    <MobileMenuCard>{items.map((opt) => renderBotModelRow(opt, false))}</MobileMenuCard>
                  </div>
                );
              })}
            </div>
          ) : (
            <MobileMenuCard>{filtered.map((opt) => renderBotModelRow(opt, Boolean(needle)))}</MobileMenuCard>
          )}

          <Button
            type="button"
            variant="outline"
            density="mobile"
            data-testid="mobile-bot-manage-providers"
            className="w-full"
            onClick={onOpenProviders}
          >
            {t('mobile.botHub.manageProviders')}
          </Button>
        </>
      );
    }

    if (subpage === 'soul') {
      const soulBytes = computeSoulByteLength(draft.soul);
      const soulLines = computeSoulLineCount(draft.soul);
      const overLimit = isSoulOverLimit(soulBytes);
      return (
        <div className="m-settings-card m-settings-card--form">
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-soul-chip="true"
              onClick={() => insertSoulText('{{user_name}}')}
            >
              {t('bot.soulVarUserShort')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-soul-chip="true"
              onClick={() => insertSoulText('{{workspace_root}}')}
            >
              {t('bot.soulVarWorkspaceShort')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-soul-chip="true"
              onClick={() => insertSoulText(t('bot.soulTemplateArchitectBody'))}
            >
              {t('bot.soulTemplateArchitect')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-soul-chip="true"
              onClick={() => insertSoulText(t('bot.soulTemplateReviewerBody'))}
            >
              {t('bot.soulTemplateReviewer')}
            </Button>
          </div>
          <Textarea
            ref={soulRef}
            rows={14}
            aria-label={t('bot.soulEditorLabel')}
            value={draft.soul}
            disabled={saving}
            onChange={(e) => patchDraft({ soul: e.target.value })}
            className="font-code text-aux leading-relaxed"
          />
          <div className="m-settings-kv-row m-bot-soul-meta">
            <span className="m-settings-field__label">{t('bot.soulLines', { count: soulLines })}</span>
            <span className={overLimit ? 'm-settings-test-msg' : 'm-settings-field__label'}>
              {overLimit ? t('bot.soulLengthWarn') : t('bot.soulCount', { bytes: soulBytes })}
            </span>
          </div>
        </div>
      );
    }

    if (subpage === 'skills') {
      const installedSkills = new Set(activeDetail.skills.rows.map((r) => r.id));
      if (skillHubOpen) {
        return (
          <SkillInstallDialog
            key="skill-install"
            open
            presentation="page"
            targetProfile={activeId}
            installedNames={installedSkills}
            onClose={closeSkillHub}
            onBusyChange={handleSkillHubBusyChange}
            onSearchSkills={settingsActions.onSearchSkillsHub}
            onInstallSkill={settingsActions.onInstallSkill}
            onNotify={settingsActions.onNotify}
          />
        );
      }
      if (inspectingSkill) {
        return (
          <SkillDetailDialog
            key="skill-detail"
            skillName={inspectingSkill.name}
            presentation="page"
            targetProfile={activeId}
            fallbackDescription={inspectingSkill.description}
            onClose={closeSkillDetail}
            onInspectSkill={settingsActions.onInspectSkill}
            onCopy={settingsActions.onCopy}
            onNotify={settingsActions.onNotify}
          />
        );
      }
      const enabledSkillIds = activeDetail.skills.rows
        .filter((r) => !draft.disabledSkills.includes(r.id))
        .map((r) => r.id);
      const enabledCount = countEnabledCapabilities(activeDetail.skills, enabledSkillIds);
      return (
        <>
          {renderCapFilterBar(
            activeDetail.skills.rows.length,
            enabledCount,
            settingsActions.onInstallSkill ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                density="mobile"
                data-testid="mobile-bot-cap-action"
                onClick={() => setSkillHubOpen(true)}
              >
                <Download size={14} aria-hidden="true" />
                <span>{t('bot.skillInstallBtn')}</span>
              </Button>
            ) : null,
          )}
          {renderCapabilityRows(activeDetail.skills, enabledSkillIds, 'skills', (id, next) => {
            const disabled = new Set(draft.disabledSkills);
            if (next) disabled.delete(id);
            else disabled.add(id);
            patchDraft({ disabledSkills: Array.from(disabled) });
          })}
        </>
      );
    }

    if (subpage === 'toolsets') {
      const enabledCount = countEnabledCapabilities(activeDetail.toolsets, draft.enabledToolsets);
      return (
        <>
          {renderCapFilterBar(activeDetail.toolsets.rows.length, enabledCount)}
          {renderCapabilityRows(activeDetail.toolsets, draft.enabledToolsets, 'toolsets', (id, next) => {
            patchDraft({
              enabledToolsets: toggleCapabilityId(activeDetail.toolsets, draft.enabledToolsets, id, next),
            });
          })}
        </>
      );
    }

    if (subpage === 'mcp') {
      const installedMcp = new Set(activeDetail.mcpServers.rows.map((r) => r.id));
      if (mcpAddOpen) {
        return (
          <McpAddDialog
            key="mcp-add"
            open
            presentation="page"
            targetProfile={activeId}
            targetLabel={activeDetail.displayName || activeId}
            installedNames={installedMcp}
            onClose={closeMcpAdd}
            onBusyChange={handleMcpAddBusyChange}
            onFetchCatalog={settingsActions.onFetchMcpCatalog}
            onAddServer={settingsActions.onAddMcpServer}
            onNotify={settingsActions.onNotify}
          />
        );
      }
      if (confirmRemoveMcp) {
        return (
          <McpRemoveConfirmDialog
            key="mcp-remove"
            serverName={confirmRemoveMcp}
            presentation="page"
            busy={removingMcp}
            onCancel={closeConfirmRemoveMcp}
            onConfirm={() => void handleConfirmRemoveMcp()}
          />
        );
      }
      const enabledCount = countEnabledCapabilities(activeDetail.mcpServers, draft.enabledMcpServers);
      return (
        <>
          {renderCapFilterBar(
            activeDetail.mcpServers.rows.length,
            enabledCount,
            settingsActions.onAddMcpServer ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                density="mobile"
                data-testid="mobile-bot-cap-action"
                onClick={() => setMcpAddOpen(true)}
              >
                <Plus size={14} aria-hidden="true" />
                <span>{t('bot.mcpAddBtn')}</span>
              </Button>
            ) : null,
          )}
          {renderCapabilityRows(activeDetail.mcpServers, draft.enabledMcpServers, 'mcp', (id, next) => {
            patchDraft({
              enabledMcpServers: toggleCapabilityId(activeDetail.mcpServers, draft.enabledMcpServers, id, next),
            });
          })}
        </>
      );
    }

    const activeBotLabel = view.roster.find((b) => b.id === activeId)?.displayName || activeDetail?.displayName || activeId;

    return (
      <>
        {learningState && onRefreshLearning && onLoadLearningDetail ? (
          <MobileConstellationPanel
            targetProfile={targetBotId || activeId || 'default'}
            targetBotLabel={activeBotLabel || undefined}
            learningState={learningState}
            learningDetail={learningDetail ?? { status: 'idle' }}
            mobileShell={constellationMobileShell}
            onEnsureLoaded={onEnsureLearning}
            onRefresh={onRefreshLearning}
            onSelectNodeDetail={onLoadLearningDetail}
            onSaveEdit={onEditLearningNode}
            onDeleteNode={onDeleteLearningNode}
            onInspectSkill={settingsActions.onInspectSkill}
            onCopyText={onCopyText}
            onNotify={settingsActions.onNotify}
          />
        ) : null}
        {!constellationNestedNav ? (
          <div className="m-settings-card m-settings-card--form">
            <div className="m-bot-memory-head">
              <Lock size={16} aria-hidden="true" />
              <span className="m-settings-kv-row__label">{t('bot.memoryTitle')}</span>
            </div>
            <div>
              <Badge variant="secondary">{t('bot.memoryLocked')}</Badge>
            </div>
            <p className="m-settings-field__label">{t('bot.memoryNotice')}</p>
            <Button
              type="button"
              variant="default"
              density="mobile"
              data-testid="mobile-bot-memory-open-chat"
              className="w-full"
              onClick={() => {
                onBack();
                onOpenBotChat(activeId);
              }}
            >
              {t('mobile.botHub.openBotChat')}
            </Button>
          </div>
        ) : null}
      </>
    );
  };

  const title = subpage ? t(SUBPAGE_TITLE_KEY[subpage]) : '';

  return (
    <aside
      className="m-bot-subpage m-no-swipe flux-settings"
      data-flux-island=""
      data-open={subpage !== null ? 'true' : 'false'}
      data-subpage={subpage || ''}
      aria-hidden={subpage === null}
      role="dialog"
      aria-label={activeNestedNav?.title || title || t('mobile.botHub.title')}
    >
      <MobileFloatingBackBar
        title={activeNestedNav ? activeNestedNav.title : title}
        onBack={activeNestedNav ? activeNestedNav.onBack : onBack}
        backDisabled={activeNestedNav?.backDisabled}
        backAriaLabel={t('mobile.settings.backAria')}
        backTestId="mobile-bot-subpage-back"
      />

      <div ref={scrollRef} className="m-bot-subpage__scroll">{renderBody()}</div>

      {subpage && !activeNestedNav ? (
        <MobileBotSaveBar
          testId="mobile-bot-save-bar"
          dirty={dirty}
          saving={saving}
          onReset={() => settingsActions.onResetBotDraft(activeId)}
          onSave={() => void settingsActions.onSaveBotConfig(activeId)}
        />
      ) : null}

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="m-hidden-anchor"
        tabIndex={-1}
        onChange={(e) => void handleFileChange(e)}
      />
    </aside>
  );
}

export interface MobileBotWizardSheetProps {
  settingsSnapshot: SettingsSnapshot;
  settingsActions: SettingsActions;
}

export function MobileBotWizardSheet({
  settingsSnapshot,
  settingsActions,
}: MobileBotWizardSheetProps): React.ReactElement | null {
  const { wizard, roster } = settingsSnapshot.botManagement;
  const scrollRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (wizard.open && scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [wizard.open]);

  if (!wizard.open) return null;
  const draft = wizard.draft;
  const closeWizard = (): void => {
    if (!wizard.busy) settingsActions.onCloseBotWizard();
  };

  return (
    <aside
      className="m-bot-subpage m-no-swipe flux-settings"
      data-flux-island=""
      data-open="true"
      data-presentation="page"
      data-testid="mobile-bot-wizard-sheet"
      role="region"
      aria-label={t('mobile.botHub.wizardTitle')}
    >
      <MobileFloatingBackBar
        title={t('mobile.botHub.wizardTitle')}
        onBack={closeWizard}
        backDisabled={wizard.busy}
        backAriaLabel={t('mobile.common.close')}
        backTestId="mobile-bot-wizard-back"
      />

      <div ref={scrollRef} className="m-bot-subpage__scroll">
        <SegmentedControl
          density="mobile"
          fullWidth
          disabled={wizard.busy}
          roleMode="radiogroup"
          ariaLabel={t('mobile.botHub.wizardTitle')}
          value={draft.mode}
          onChange={(mode) => {
            if (mode === 'blank') {
              settingsActions.onBotWizardDraftChange({ mode: 'blank' });
            } else {
              settingsActions.onBotWizardDraftChange({
                mode: 'clone',
                cloneFrom: draft.cloneFrom || roster[0]?.id || '',
              });
            }
          }}
          options={[
            { value: 'blank', label: t('mobile.botHub.wizardBlank') },
            { value: 'clone', label: t('mobile.botHub.wizardClone') },
          ]}
        />

        <div className="m-settings-card m-settings-card--form">
          <label className="m-settings-field">
            <span className="m-settings-field__label">{t('bot.idLabel')}</span>
            <Input
              type="text"
              density="mobile"
              disabled={wizard.busy}
              value={draft.name}
              placeholder={t('bot.idPlaceholder')}
              onChange={(e) => settingsActions.onBotWizardDraftChange({ name: e.target.value })}
            />
          </label>
          <label className="m-settings-field">
            <span className="m-settings-field__label">{t('bot.nameLabel')}</span>
            <Input
              type="text"
              density="mobile"
              disabled={wizard.busy}
              value={draft.displayName}
              placeholder={t('bot.namePlaceholder')}
              onChange={(e) => settingsActions.onBotWizardDraftChange({ displayName: e.target.value })}
            />
          </label>
          <label className="m-settings-field">
            <span className="m-settings-field__label">{t('bot.descLabel')}</span>
            <Input
              type="text"
              density="mobile"
              disabled={wizard.busy}
              value={draft.description}
              placeholder={t('bot.descPlaceholder')}
              onChange={(e) => settingsActions.onBotWizardDraftChange({ description: e.target.value })}
            />
          </label>

          {draft.mode === 'clone' && roster.length > 0 ? (
            <>
              <div className="m-settings-field">
                <span className="m-settings-field__label">{t('bot.cloneFrom')}</span>
                <Select
                  density="mobile"
                  disabled={wizard.busy}
                  ariaLabel={t('bot.cloneFrom')}
                  value={draft.cloneFrom}
                  groups={[
                    {
                      label: '',
                      options: roster.map((item) => ({
                        value: item.id,
                        label: item.displayName || item.id,
                      })),
                    },
                  ]}
                  onChange={(next) => settingsActions.onBotWizardDraftChange({ cloneFrom: next })}
                />
              </div>
              <div className="m-settings-kv-row">
                <span className="m-settings-kv-row__label">{t('bot.cloneChannels')}</span>
                <Switch
                  density="mobile"
                  disabled={wizard.busy}
                  checked={draft.cloneChannels}
                  onCheckedChange={(next) => settingsActions.onBotWizardDraftChange({ cloneChannels: next })}
                />
              </div>
              <div className="m-settings-kv-row">
                <span className="m-settings-kv-row__label">{t('bot.mirrorCredentials')}</span>
                <Switch
                  density="mobile"
                  disabled={wizard.busy}
                  checked={draft.mirrorCredentials}
                  onCheckedChange={(next) => settingsActions.onBotWizardDraftChange({ mirrorCredentials: next })}
                />
              </div>
            </>
          ) : null}

          {wizard.error ? <div className="m-settings-test-msg" role="alert">{wizard.error}</div> : null}
        </div>

        <div className="flex flex-col-reverse gap-2 pt-2">
          <Button
            type="button"
            variant="outline"
            density="mobile"
            data-testid="mobile-bot-wizard-cancel"
            disabled={wizard.busy}
            className="w-full"
            onClick={closeWizard}
          >
            {t('common.cancel')}
          </Button>
          <Button
            type="button"
            variant="default"
            density="mobile"
            data-testid="mobile-bot-wizard-submit"
            disabled={wizard.busy}
            className="w-full"
            onClick={() => void settingsActions.onSubmitCreateBot()}
          >
            {wizard.busy ? t('bot.wizardCreating') : t('mobile.botHub.wizardSubmit')}
          </Button>
        </div>
      </div>
    </aside>
  );
}
