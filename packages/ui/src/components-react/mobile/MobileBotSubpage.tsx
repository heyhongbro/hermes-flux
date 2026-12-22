/**
 * 移动端 Bot 专属详情子页与新建向导 (MobileBotSubpage & MobileBotWizardSheet)
 *
 * 【设计意图 (Why)】
 *   从 `MobileBotHubScreen` 的分级菜单点击进入，全屏悬浮滑入对应详情面板：
 *   1. `identity`：头像上传/恢复、显示名、职责描述、ID 复制与设为默认开关；
 *   2. `model`：按模型或提供方搜索，确认选择后更新当前 BOT 草稿；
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
  Activity,
  Wrench,
  Blocks,
  Box,
  CircleCheck,
  Settings2,
  ChevronRight,
  Plug,
  Terminal,
  Camera,
  Check,
  Copy,
  Download,
  Lock,
  Plus,
  RotateCcw,
  Search,
  Trash2,
} from 'lucide-react';
import {
  draftFromDetail,
  isBotDraftDirty,
  type BotCapabilityList,
  type BotCapabilityRow,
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
import { Switch } from '../primitives/Switch.js';
import { Textarea } from '../primitives/Textarea.js';
import { EmptyState } from '../patterns/EmptyState.js';
import { SegmentedControl } from '../patterns/SegmentedControl.js';
import { FilterTabs } from '../patterns/FilterTabs.js';
import { ModelVendorIcon } from '../patterns/ModelSelector.js';
import { BotWizardForm } from '../settings/BotWizardForm.js';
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
import { SkillMarkdownView } from '../patterns/SkillMarkdownView.js';
import { SkillDetailDialog } from '../settings/SkillDetailDialog.js';
import { SkillInstallDialog } from '../settings/SkillInstallDialog.js';
import type { MobileBotSubpage } from './mobileShellModel.js';
import { MobileConstellationPanel } from './MobileConstellationPanel.js';
import {
  MobileBotSaveBar,
  MobileFloatingBackBar,
  MobileMenuCard,
  MobileMenuRow,
  runMobileMcpRemove,
  runMobileMcpTest,
} from './MobileMenuPrimitives.js';

export interface MobileBotSubpagePanelProps {
  subpage: MobileBotSubpage;
  settingsSnapshot: SettingsSnapshot;
  settingsActions: SettingsActions;
  onBack: () => void;
  onOpenBotChat: (botName: string, gatewayId?: string) => void;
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
  identity: 'mobile.botHub.basic',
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

  const [identityModelOpen, setIdentityModelOpen] = React.useState(false);
  const fromIdentity = subpage === 'identity' && identityModelOpen;
  const [modelChoice, setModelChoice] = React.useState<Pick<BotDraftState, 'model' | 'provider'> | null>(null);
  const choosingModel = subpage === 'model' || fromIdentity;
  const [modelQuery, setModelQuery] = React.useState('');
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
  const [serviceId, setServiceId] = React.useState<string | null>(null);
  const service = activeDetail?.mcpServers.rows.find(row => row.id === serviceId);
  const gatewayName = settingsSnapshot.gateways?.find(g => g.id === settingsSnapshot.selectedGatewayId)?.name;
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
  const [preview, setPreview] = React.useState(false);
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
    setPreview(false);
    setCapQuery('');
    setCapFilter('all');
    setModelQuery('');
    setIdentityModelOpen(false);
    setModelChoice(null);
    setMcpAddOpen(false);
    setServiceId(null);
    setTestingMcpId(null);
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
  }, [subpage, activeId, settingsSnapshot.selectedGatewayId]);

  React.useEffect(() => {
    probeEpochRef.current += 1;
    setMcpOverrides({});
    return () => { probeEpochRef.current++; };
  }, [activeId, settingsSnapshot.selectedGatewayId]);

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
      const token = probeEpochRef.current;
      const dataUrl = await cropAvatarFn(file);
      if (token !== probeEpochRef.current) return;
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
    setPreview(false);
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
        setServiceId(null);
        setTestingMcpId(null);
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
    if (fromIdentity) return { title: t('flow.model'), onBack: () => setIdentityModelOpen(false) };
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
      if (service) return { title: t('flow.detail'), onBack: () => setServiceId(null) };
    }
    if (subpage === 'memory') {
      return constellationNestedNav;
    }
    return null;
  }, [
    hasReadyDetail,
    fromIdentity,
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
    service,
    closeConfirmRemoveMcp,
    removingMcp,
    constellationNestedNav,
  ]);

  const activeNestedKey = fromIdentity ? 'identity-model' : hasReadyDetail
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
            : service ? `mcp-detail:${service.id}` : ''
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
              placeholder={t('rail.searchShortPlaceholder')}
              aria-label={t('bot.capSearchPlaceholder')}
              onChange={(e) => setCapQuery(e.target.value)}
              className="pl-9"
            />
          </div>
          {rightAction}
        </div>
        <FilterTabs
          variant="segmented"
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

  const serviceInfo = (row: BotCapabilityRow) => {
    const probe = mcpOverrides[row.id];
    const online = probe?.ok ?? row.online;
    const count = probe?.ok ? probe.tools.length : row.toolCount;
    const status = t(online === undefined ? 'bot.mcpUnknown' : online ? 'bot.mcpOnline' : 'bot.mcpOffline');
    const tools = count === undefined ? row.description : t('bot.mcpToolCount', { count });
    return { probe, status, tools, summary: [status, row.transport, tools].filter(Boolean).join(' · ') };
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
              const Icon = kind === 'mcp' ? Plug : kind === 'skills' ? Blocks : Terminal;
              const description = kind === 'mcp' ? serviceInfo(row).summary : row.description;
              const inspect = kind === 'mcp' ? () => setServiceId(row.id)
                : kind === 'skills' && settingsActions.onInspectSkill
                  ? () => setInspectingSkill({ name: row.id, description: row.description }) : undefined;
              const content = <>
                <span className="m-bot-cap-row__title" title={row.label}>{row.label}</span>
                {description && <span className="m-bot-cap-row__desc" title={description}>{description}</span>}
              </>;
              const toggleLabel =
                kind === 'skills'
                  ? t('bot.skillsToggleLabel', { name: row.label })
                  : kind === 'toolsets'
                    ? t('bot.toolsetToggleLabel', { name: row.label })
                    : t('bot.mcpToggleLabel', { name: row.label });

              return (
                <div key={row.id} className="m-bot-cap-row" data-bot-capability-row={row.id}>
                  <span className="m-bot-cap-icon"><Icon size={18} aria-hidden="true" /></span>
                  {inspect ? (
                    <button type="button" className="m-bot-cap-row__main" onClick={inspect}
                      data-testid={kind === 'mcp' ? `mobile-mcp-detail-${row.id}` : undefined}>
                      {content}
                    </button>
                  ) : <div className="m-bot-cap-row__main">{content}</div>}
                  {inspect && <ChevronRight className="shrink-0 text-muted-foreground" size={14} aria-hidden="true" />}
                  <div className="m-bot-cap-row__right">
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
                    size="action"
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
                  size="action"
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
                    size="action"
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

    if (subpage === 'identity' && !fromIdentity) {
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
        <div className="flex flex-col gap-5">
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
                  __html: renderBotAvatar(activeId, displayTitle, effectiveAvatar, 52, 'circle'),
                }}
              />
              <span className="m-bot-identity-avatar-cam" aria-hidden="true">
                <Camera size={14} />
              </span>
            </button>
            <div className="m-bot-identity-id-col">
              <strong className="truncate">{displayTitle}</strong>
              <div className="m-bot-identity-id-row">
                <code className="m-bot-id-code" title={activeId}>{[gatewayName, activeId].filter(Boolean).join(' · ')}</code>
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
                  density="mobile"
                  data-testid="mobile-bot-avatar-reset"
                  onClick={() => patchDraft({ avatar: { kind: 'clear' } })}
                >
                  <RotateCcw size={13} aria-hidden="true" />
                  <span>{t('bot.avatarReset')}</span>
                </Button>
              ) : null}
            </div>
          </div>

          <label className="flex flex-col gap-1">
            <span className="text-caption text-muted-foreground">{t('bot.nameLabel')}</span>
            <Input
              type="text"
              density="mobile"
              value={draft.displayName}
              placeholder={t('bot.namePlaceholder')}
              disabled={saving}
              onChange={(e) => patchDraft({ displayName: e.target.value })}
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-caption text-muted-foreground">{t('bot.descLabel')}</span>
            <Textarea
              rows={3}
              value={draft.description}
              placeholder={t('bot.descPlaceholder')}
              disabled={saving}
              onChange={(e) => patchDraft({ description: e.target.value })}
            />
          </label>

          <MobileMenuCard>
            <MobileMenuRow
              icon={<Box size={18} aria-hidden="true" />}
              title={t('flow.model')}
              summary={draft.model ? presentModel(draft.model, draft.provider).name : t('bot.modelUnbound')}
              testId="mobile-identity-model"
              onClick={() => { setModelChoice(null); setModelQuery(''); setIdentityModelOpen(true); }}
            />
            <div className="flex w-full items-center justify-between gap-3 px-4 py-3">
              <div>
                <div className="text-body text-foreground">{t('bot.setDefault')}</div>
                <div className="text-caption text-muted-foreground">{t('bot.setDefaultHint')}</div>
              </div>
              <Switch
                density="mobile"
                checked={draft.isDefault}
                disabled={saving}
                aria-label={t('bot.setDefault')}
                onCheckedChange={(next) => patchDraft({ isDefault: next })}
              />
            </div>
          </MobileMenuCard>
        </div>
      );
    }

    if (choosingModel) {
      const needle = modelQuery.trim().toLowerCase();
      const selection = modelChoice ?? draft;
      const ids = new Set<string>();
      const duplicates = new Set<string>();
      const filtered = view.availableModels.filter((m) => {
        if (ids.has(m.id)) duplicates.add(m.id);
        ids.add(m.id);
        return [m.id, m.name, m.provider, m.providerName].some(value => value?.toLowerCase().includes(needle));
      });
      const isOffline = Boolean(
        draft.model && !view.availableModels.some((opt) => opt.id === draft.model && (!draft.provider || opt.provider === draft.provider)),
      );
      const renderBotModelRow = (opt: (typeof view.availableModels)[number]): React.ReactElement => {
        const selected = selection.model === opt.id && (!selection.provider || selection.provider === opt.provider);
        const showProviderSubtitle = duplicates.has(opt.id) || Boolean(needle);
        const viewModel = presentModel(opt.id, opt.providerName);
        const displayName = viewModel.name || opt.name;
        const metaParts = [opt.id, showProviderSubtitle ? opt.providerName || opt.provider : '', viewModel.context].filter(
          Boolean,
        );
        return (
          <button
            key={`${opt.provider}:${opt.id}`}
            type="button"
            className="m-menu-row m-bot-model-opt"
            data-model={opt.id}
            data-provider={opt.provider}
            data-active={selected ? 'true' : 'false'}
            aria-pressed={selected}
            disabled={saving}
            onClick={() => setModelChoice({ model: opt.id, provider: opt.provider })}
          >
            <span className="m-menu-row__icon"><ModelVendorIcon modelId={opt.id} providerName={opt.providerName || opt.provider} size={20} /></span>
            <span className="m-bot-model-opt__body">
              <span className="m-menu-row__title">{displayName}</span>
              {metaParts.length > 0 ? (
                <span className="m-bot-cap-row__desc">{metaParts.join(' · ')}</span>
              ) : null}
            </span>
            {selected ? <CircleCheck size={16} className="m-sheet-option__check" aria-hidden="true" /> : null}
          </button>
        );
      };

      return (
        <>
          <div data-testid="mobile-model-context">
            <h1 className="text-title font-semibold">{t('mobile.botHub.rowModel')}</h1>
            <p className="mt-1 break-words text-aux text-muted-foreground">
              {[draft.displayName || activeDetail.displayName || activeId, gatewayName].filter(Boolean).join(' · ')}
            </p>
          </div>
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
              placeholder={t('mobile.botHub.searchModel')}
              aria-label={t('mobile.botHub.searchModel')}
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
          ) : (
            <MobileMenuCard>{filtered.map(renderBotModelRow)}</MobileMenuCard>
          )}

          <Button
            type="button"
            variant="ghost"
            density="mobile"
            size="action"
            data-testid="mobile-bot-manage-providers"
            className="self-start"
            onClick={onOpenProviders}
          >
            <Settings2 size={16} aria-hidden="true" />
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
        <div className="flex flex-col gap-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedControl density="mobile" ariaLabel={t('bot.skillViewModeAria')} roleMode="radiogroup"
              options={[{ value: 'edit', label: t('flow.edit') }, { value: 'preview', label: t('flow.preview'), testId: 'bot-soul-preview' }]}
              value={preview ? 'preview' : 'edit'} onChange={value => setPreview(value === 'preview')} />
            <details className="m-bot-templates">
              <summary className="flex min-h-11 cursor-pointer items-center gap-2 text-aux"><Plus size={16} />{t('bot.soulTemplates')}</summary>
              <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="xs"
              density="mobile"
              data-soul-chip="true"
              onClick={() => insertSoulText('{{user_name}}')}
            >
              {t('bot.soulVarUserShort')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              density="mobile"
              data-soul-chip="true"
              onClick={() => insertSoulText('{{workspace_root}}')}
            >
              {t('bot.soulVarWorkspaceShort')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              density="mobile"
              data-soul-chip="true"
              onClick={() => insertSoulText(t('bot.soulTemplateArchitectBody'))}
            >
              {t('bot.soulTemplateArchitect')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              density="mobile"
              data-soul-chip="true"
              onClick={() => insertSoulText(t('bot.soulTemplateReviewerBody'))}
            >
              {t('bot.soulTemplateReviewer')}
            </Button>
              </div>
            </details>
          </div>
          <div className="m-bot-document">
            <div className="flex items-center justify-between border-b border-border-subtle px-4 py-2 text-caption">
              <strong>SOUL.md</strong><span className="text-muted-foreground">Markdown</span>
            </div>
          {preview ? <SkillMarkdownView markdown={draft.soul} viewMode="rendered" surface="card" /> : <Textarea
            ref={soulRef}
            rows={14}
            aria-label={t('bot.soulEditorLabel')}
            value={draft.soul}
            disabled={saving}
            onChange={(e) => patchDraft({ soul: e.target.value })}
            className="font-code text-aux leading-relaxed"
          />}
          </div>
          <div className="flex w-full items-center justify-between gap-3 m-bot-soul-meta">
            <span className="text-caption text-muted-foreground">{t('bot.soulLines', { count: soulLines })}</span>
            <span className={overLimit ? 'text-aux text-destructive' : 'text-caption text-muted-foreground'}>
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
                size="action"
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
      if (service) {
        const { probe, status, tools } = serviceInfo(service);
        return (
          <section className="flex flex-col gap-5" data-testid="mobile-mcp-service" data-bot-capability-row={service.id}>
            <div className="flex items-center gap-3">
              <span className="m-bot-cap-icon"><Plug size={18} aria-hidden="true" /></span>
              <div className="min-w-0 flex-1 break-words">
                <h2 className="text-title font-semibold">{service.label}</h2>
                <p className="text-aux text-muted-foreground">{[gatewayName, service.transport].filter(Boolean).join(' · ')}</p>
              </div>
            </div>
            <MobileMenuCard>
              <div className="flex items-center gap-3 px-4 py-3">
                <span className="m-bot-cap-icon"><Activity size={18} aria-hidden="true" /></span>
                <div className="min-w-0 flex-1 break-words">
                  <strong>{t('mobile.botHub.serviceStatus')}</strong>
                  <p className="text-aux text-muted-foreground">
                    {status}
                  </p>
                </div>
                {settingsActions.onTestMcpServer && (
                  <Button density="mobile" size="action" variant="outline" aria-label={t('bot.mcpTestBtn')}
                    disabled={saving || Boolean(testingMcpId)} onClick={() => handleTestMcp(service.id)}>
                    {t('mobile.botHub.testConnection')}
                  </Button>
                )}
              </div>
              <div className="flex items-start gap-3 border-t border-border-subtle px-4 py-3" data-testid="mobile-mcp-tools">
                <span className="m-bot-cap-icon"><Wrench size={18} aria-hidden="true" /></span>
                <div className="min-w-0 flex-1 break-words">
                  <strong>{t('mobile.botHub.tools')}</strong>
                  <p className="text-aux text-muted-foreground">
                    {tools}
                  </p>
                  {probe?.ok && probe.tools.map(tool => (
                    <div key={tool.name} className="mt-2">
                      <strong>{tool.name}</strong>
                      <p className="text-aux text-muted-foreground">{tool.description}</p>
                    </div>
                  ))}
                </div>
              </div>
            </MobileMenuCard>
            {probe?.error && <p role="alert" className="break-words text-aux text-destructive">{probe.error}</p>}
            {settingsActions.onRemoveMcpServer && (
              <Button density="mobile" size="action" variant="ghost" aria-label={t('bot.mcpRemoveBtn')}
                disabled={saving || removingMcp} onClick={() => setConfirmRemoveMcp(service.id)}>
                <Trash2 size={16} aria-hidden="true" />{t('bot.mcpRemoveBtn')}
              </Button>
            )}
          </section>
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
                size="action"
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
          <div className="flex flex-col gap-5">
            <div className="m-bot-memory-head">
              <Lock size={16} aria-hidden="true" />
              <span className="text-body text-foreground">{t('bot.memoryTitle')}</span>
            </div>
            <div>
              <Badge variant="secondary">{t('bot.memoryLocked')}</Badge>
            </div>
            <p className="text-caption text-muted-foreground">{t('bot.memoryNotice')}</p>
            <Button
              type="button"
              variant="default"
              size="action"
              density="mobile"
              data-testid="mobile-bot-memory-open-chat"
              className="w-full"
              onClick={() => {
                onBack();
                onOpenBotChat(activeId, settingsSnapshot.selectedGatewayId);
              }}
            >
              {t('mobile.botHub.openBotChat')}
            </Button>
          </div>
        ) : null}
      </>
    );
  };

  const leavePicker = () => {
    setModelChoice(null);
    if (fromIdentity) setIdentityModelOpen(false);
    else onBack();
  };
  const validChoice = modelChoice && view.availableModels.some(
    opt => opt.id === modelChoice.model && opt.provider === modelChoice.provider,
  );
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
        title={activeNestedNav?.title ?? (subpage === 'model' ? t('mobile.botHub.shortTitle') : title)}
        onBack={activeNestedNav ? activeNestedNav.onBack : onBack}
        backDisabled={activeNestedNav?.backDisabled}
        backAriaLabel={t('mobile.settings.backAria')}
        backTestId="mobile-bot-subpage-back"
      />

      <div ref={scrollRef} className="m-bot-subpage__scroll">{renderBody()}</div>

      {choosingModel && hasReadyDetail ? (
        <MobileBotSaveBar
          choosingModel
          persistent
          testId="mobile-bot-save-bar"
          dirty={Boolean(validChoice)}
          saving={saving}
          onReset={leavePicker}
          onSave={() => {
            if (!validChoice || !modelChoice || saving) return;
            patchDraft(modelChoice);
            leavePicker();
          }}
        />
      ) : subpage && !activeNestedNav ? (
        <MobileBotSaveBar
          persistent={hasReadyDetail && subpage !== 'memory'}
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
  const { wizard } = settingsSnapshot.botManagement;
  const scrollRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (wizard.open && scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [wizard.open]);

  if (!wizard.open) return null;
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
        title={t('mobile.botHub.shortTitle')}
        onBack={closeWizard}
        backDisabled={wizard.busy}
        backAriaLabel={t('mobile.common.close')}
        backTestId="mobile-bot-wizard-back"
      />

      <div ref={scrollRef} className="m-bot-subpage__scroll">
        <BotWizardForm settingsSnapshot={settingsSnapshot} settingsActions={settingsActions} density="mobile" />
      </div>
    </aside>
  );
}
