import * as React from 'react';
import {
  BookOpen,
  Brain,
  ChevronRight,
  Copy,
  Network,
  PlugZap,
  Plus,
  Search,
  Server,
  Shapes,
  Trash2,
  Wrench,
} from 'lucide-react';
import {
  normalizeLearningProfile,
  type BotCapabilityList,
  type BotCapabilityRow,
  type ConstellationNode,
  type LearningDetailState,
  type LearningLoadState,
  type McpTestResultView,
} from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { renderBotAvatar } from '../../utils/botAvatar.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Skeleton } from '../primitives/Skeleton.js';
import { Switch } from '../primitives/Switch.js';
import { EmptyState } from '../patterns/EmptyState.js';
import { FilterTabs, type FilterTabOption } from '../patterns/FilterTabs.js';
import { SearchField } from '../patterns/SearchField.js';
import { SegmentedControl } from '../patterns/SegmentedControl.js';
import { SkillMarkdownView, type SkillMarkdownViewMode } from '../patterns/SkillMarkdownView.js';
import { countEnabledCapabilities, filterCapabilities, type BotCapFilterMode } from './botPanelLogic.js';
import { McpAddDialog } from './McpAddDialog.js';
import { SkillInstallDialog } from './SkillInstallDialog.js';
import type { SettingsActions } from './settingsModel.js';

export type BotCapabilityKind = 'toolsets' | 'skills' | 'mcp' | 'memory';

export type BotCapabilitySubview =
  | { readonly kind: 'list' }
  | { readonly kind: 'detail'; readonly id: string; readonly returnToMemoryId?: string }
  | { readonly kind: 'add' }
  | { readonly kind: 'remove'; readonly id: string; readonly label: string };

export interface BotCapabilityWorkbenchProps {
  readonly kind: BotCapabilityKind;
  readonly density: 'desktop' | 'mobile';
  readonly botId: string;
  readonly botName: string;
  readonly botAvatar?: string;
  readonly gatewayId?: string;
  readonly gatewayVersion?: string | null;
  readonly gatewayName?: string;
  readonly showBotSummary?: boolean;
  readonly isVisible?: boolean;
  readonly dirty: boolean;
  readonly locked: boolean;
  readonly subview: BotCapabilitySubview;
  readonly onSubviewChange: (next: BotCapabilitySubview) => void;
  readonly onBusyChange?: (busy: boolean) => void;
  /** 能力清单与启用集合（toolsets / skills / mcp）。 */
  readonly list?: BotCapabilityList;
  readonly enabledIds?: readonly string[];
  readonly onToggle?: (id: string, next: boolean) => void;
  /** 记忆图谱与详情状态（kind === 'memory'）。 */
  readonly learningState?: LearningLoadState;
  readonly learningDetail?: LearningDetailState;
  readonly onLoadLearningGraph?: SettingsActions['onLoadLearningGraph'];
  readonly onLoadLearningDetail?: SettingsActions['onLoadLearningDetail'];
  readonly onOpenRelatedSkill?: (skillName: string) => void;
  /** 技能与 MCP 异步动作。 */
  readonly onInspectSkill?: SettingsActions['onInspectSkill'];
  readonly onSearchSkillsHub?: SettingsActions['onSearchSkillsHub'];
  readonly onInstallSkill?: SettingsActions['onInstallSkill'];
  readonly onFetchMcpCatalog?: SettingsActions['onFetchMcpCatalog'];
  readonly onAddMcpServer?: SettingsActions['onAddMcpServer'];
  readonly onTestMcpServer?: SettingsActions['onTestMcpServer'];
  readonly onRemoveMcpServer?: SettingsActions['onRemoveMcpServer'];
  readonly onCopy?: SettingsActions['onCopy'];
  readonly onNotify?: SettingsActions['onNotify'];
}

function sectionTitleForKind(kind: BotCapabilityKind): string {
  switch (kind) {
    case 'toolsets':
      return t('bot.tabToolsets');
    case 'skills':
      return t('bot.tabSkills');
    case 'mcp':
      return t('bot.tabMcp');
    case 'memory':
      return t('bot.tabConstellation');
  }
}

function formatToolCount(count?: number): string {
  if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) {
    return t('bot.toolCountUnknown');
  }
  return count === 1 ? t('bot.toolCountSingle') : t('bot.toolCountMany', { count });
}

function formatMemoryUses(uses: number): string {
  return uses === 1 ? t('bot.memoryUsesSingle') : t('bot.memoryUsesMany', { count: uses });
}

function renderKindIcon(kind: BotCapabilityKind | 'skill', size = 16): React.ReactElement {
  switch (kind) {
    case 'toolsets':
      return <Wrench size={size} aria-hidden="true" />;
    case 'skills':
      return <Shapes size={size} aria-hidden="true" />;
    case 'skill':
      return <BookOpen size={size} aria-hidden="true" />;
    case 'mcp':
      return <Network size={size} aria-hidden="true" />;
    case 'memory':
      return <Brain size={size} aria-hidden="true" />;
  }
}

function renderMcpStatusBadge(online?: boolean, oauthNeeded?: boolean): React.ReactElement {
  if (oauthNeeded) {
    return (
      <Badge size="status" variant="secondary">
        {t('bot.mcpStatusAuthRequired')}
      </Badge>
    );
  }
  if (online === true) {
    return (
      <Badge size="status" variant="success">
        {t('bot.mcpStatusOnline')}
      </Badge>
    );
  }
  if (online === false) {
    return (
      <Badge size="status" variant="destructive">
        {t('bot.mcpStatusOffline')}
      </Badge>
    );
  }
  return (
    <Badge size="status" variant="secondary">
      {t('bot.mcpStatusUnknown')}
    </Badge>
  );
}

/**
 * 统一能力与记忆工作台（工具 / 技能 / MCP / 记忆），桌面端与移动端共用唯一实现。
 */
export function BotCapabilityWorkbench({
  kind,
  density,
  botId,
  botName,
  botAvatar,
  gatewayId,
  gatewayVersion,
  gatewayName,
  showBotSummary = false,
  isVisible = true,
  dirty,
  locked,
  subview,
  onSubviewChange,
  onBusyChange,
  list,
  enabledIds = [],
  onToggle,
  learningState,
  learningDetail,
  onLoadLearningGraph,
  onLoadLearningDetail,
  onOpenRelatedSkill,
  onInspectSkill,
  onSearchSkillsHub,
  onInstallSkill,
  onFetchMcpCatalog,
  onAddMcpServer,
  onTestMcpServer,
  onRemoveMcpServer,
  onCopy,
  onNotify,
}: BotCapabilityWorkbenchProps): React.ReactElement {
  const [query, setQuery] = React.useState('');
  const [capFilter, setCapFilter] = React.useState<BotCapFilterMode>('all');
  const [memoryFilter, setMemoryFilter] = React.useState<'all' | 'memory' | 'skill'>('all');
  const [skillViewMode, setSkillViewMode] = React.useState<SkillMarkdownViewMode>('rendered');
  const [skillRetryNonce, setSkillRetryNonce] = React.useState(0);
  const [skillDoc, setSkillDoc] = React.useState<{
    loading: boolean;
    content: string;
    source?: string;
    error?: string;
  }>({ loading: false, content: '' });
  const [copyFeedback, setCopyFeedback] = React.useState<'idle' | 'copied' | 'failed'>('idle');
  const [mcpProbe, setMcpProbe] = React.useState<{
    serverId: string;
    testing: boolean;
    result?: McpTestResultView & { message?: string };
    error?: string;
  } | null>(null);
  const [removing, setRemoving] = React.useState(false);
  const [childBusy, setChildBusy] = React.useState(false);
  const [removeError, setRemoveError] = React.useState<string | undefined>(undefined);

  const probeEpochRef = React.useRef(0);
  const onBusyChangeRef = React.useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;
  const detailId = subview.kind === 'detail' ? subview.id : '';

  React.useEffect(() => {
    onBusyChangeRef.current?.(removing || childBusy);
  }, [removing, childBusy]);

  React.useEffect(() => () => {
    probeEpochRef.current += 1;
    onBusyChangeRef.current?.(false);
  }, []);

  React.useEffect(() => {
    setQuery('');
    setCapFilter('all');
    setMemoryFilter('all');
    setMcpProbe(null);
    setRemoveError(undefined);
    setRemoving(false);
    setChildBusy(false);
    probeEpochRef.current += 1;
  }, [botId, kind]);

  React.useEffect(() => {
    setCopyFeedback('idle');
    setRemoveError(undefined);
  }, [subview]);

  // 记忆列表自动加载
  const normalizedProfile = normalizeLearningProfile(botId);
  const loadedLearningProfile =
    learningState && learningState.status !== 'idle' && learningState.profile
      ? normalizeLearningProfile(learningState.profile)
      : undefined;
  const isLearningMismatch = Boolean(loadedLearningProfile && loadedLearningProfile !== normalizedProfile);

  React.useEffect(() => {
    if (!isVisible || kind !== 'memory' || !onLoadLearningGraph) return;
    if (!learningState || learningState.status === 'idle' || isLearningMismatch) {
      onLoadLearningGraph(normalizedProfile);
    }
  }, [isVisible, kind, learningState, isLearningMismatch, normalizedProfile, onLoadLearningGraph]);

  // 记忆详情自动拉取
  React.useEffect(() => {
    if (kind !== 'memory' || subview.kind !== 'detail' || !onLoadLearningDetail) return;
    if (
      learningDetail &&
      (learningDetail.status === 'ready' || learningDetail.status === 'loading') &&
      learningDetail.id === subview.id
    ) {
      return;
    }
    onLoadLearningDetail(subview.id, normalizedProfile);
  }, [kind, subview, learningDetail, normalizedProfile, onLoadLearningDetail]);

  // 技能文档详情自动拉取
  const activeCapRow = React.useMemo(
    () => (detailId && list ? list.rows.find((row) => row.id === detailId) : undefined),
    [detailId, list],
  );

  React.useEffect(() => {
    if (kind !== 'skills' || subview.kind !== 'detail' || !activeCapRow) return;
    let cancelled = false;
    setSkillViewMode('rendered');
    if (!onInspectSkill) {
      setSkillDoc({ loading: false, content: activeCapRow.description ?? '' });
      return;
    }
    setSkillDoc({ loading: true, content: '' });
    void onInspectSkill(botId, activeCapRow.id, activeCapRow.description)
      .then((res) => {
        if (cancelled) return;
        if (res.ok && res.data) {
          setSkillDoc({ loading: false, content: res.data.markdown, source: res.data.source });
        } else {
          setSkillDoc({ loading: false, content: '', error: res.message || t('settings.loadFailed') });
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setSkillDoc({
          loading: false,
          content: '',
          error: err instanceof Error ? err.message : String(err),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [kind, subview, activeCapRow, botId, onInspectSkill, skillRetryNonce]);

  const handleCopy = async (text: string): Promise<void> => {
    if (!text) return;
    let ok = false;
    if (onCopy) {
      ok = await onCopy(text);
    } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        ok = true;
      // gate-degrade: 剪贴板权限受限时提示用户手动复制
      } catch {
        ok = false;
      }
    }
    if (ok) {
      setCopyFeedback('copied');
      onNotify?.(t('bot.copied'));
    } else {
      setCopyFeedback('failed');
    }
  };

  const handleTestMcp = async (serverId: string): Promise<void> => {
    if (!onTestMcpServer) return;
    const epoch = ++probeEpochRef.current;
    setMcpProbe({ serverId, testing: true });
    try {
      const result = await onTestMcpServer(botId, serverId);
      if (epoch !== probeEpochRef.current) return;
      setMcpProbe({ serverId, testing: false, result });
    } catch (err) {
      if (epoch !== probeEpochRef.current) return;
      setMcpProbe({
        serverId,
        testing: false,
        error: err instanceof Error ? err.message : t('bot.mcpTestTimeoutDesc'),
      });
    }
  };

  const handleConfirmRemoveMcp = async (serverId: string, label: string): Promise<void> => {
    if (!onRemoveMcpServer || removing) return;
    const epoch = probeEpochRef.current;
    setRemoving(true);
    setRemoveError(undefined);
    try {
      const res = await onRemoveMcpServer(botId, serverId);
      if (epoch !== probeEpochRef.current) return;
      if (res.ok) {
        probeEpochRef.current += 1;
        setMcpProbe(null);
        onNotify?.(t('bot.mcpRemoved', { name: label }));
        onSubviewChange({ kind: 'list' });
      } else {
        setRemoveError(res.message || t('bot.mcpRemoveFailed', { message: '' }));
      }
    } catch (err) {
      if (epoch !== probeEpochRef.current) return;
      setRemoveError(err instanceof Error ? err.message : String(err));
    } finally {
      if (epoch === probeEpochRef.current) {
        setRemoving(false);
      }
    }
  };

  const renderContextBar = (): React.ReactElement => {
    const avatarHtml = renderBotAvatar(botId, botName, botAvatar, 24, 'circle');
    return (
      <div className="flux-bot-feature-context">
        <span className="inline-flex min-w-0 items-center gap-2">
          <span
            aria-hidden="true"
            className="flux-bot-face"
            // eslint-disable-next-line react/no-danger
            dangerouslySetInnerHTML={{ __html: avatarHtml }}
          />
          <span className="truncate font-medium text-foreground">{botName || botId}</span>
        </span>
        <span className="flux-bot-source min-w-0 truncate">
          {gatewayName ? (
            <>
              <Server size={14} aria-hidden="true" />
              {gatewayName}
              <span>·</span>
            </>
          ) : null}
          @{botId}
        </span>
      </div>
    );
  };

  const renderBotSummary = (): React.ReactElement | null => {
    if (!showBotSummary) return null;
    const avatarHtml = renderBotAvatar(botId, botName, botAvatar, 36, 'circle');
    return (
      <div className="flux-bot-summary slim">
        <span
          aria-hidden="true"
          className="flux-bot-face"
          // eslint-disable-next-line react/no-danger
          dangerouslySetInnerHTML={{ __html: avatarHtml }}
        />
        <div className="min-w-0 flex-1">
          <strong className="block truncate font-semibold text-foreground">{botName || botId}</strong>
          <div className="flux-bot-source">
            {gatewayName ? (
              <>
                <Server size={14} aria-hidden="true" />
                {gatewayName}
                <span>·</span>
              </>
            ) : null}
            @{botId}
          </div>
        </div>
      </div>
    );
  };

  const installedNames = React.useMemo(
    () => new Set((list?.rows ?? []).map((row) => row.id)),
    [list],
  );

  // ---------------- 1. Add Skill / Add MCP 子页 ----------------
  if (subview.kind === 'add' && kind === 'skills') {
    return (
      <div className="flux-bot-col flux-bot-grow" data-bot-subpage="skill-add">
        <SkillInstallDialog
          open
          presentation="page"
          pageDensity={density}
          gatewayId={gatewayId}
          gatewayVersion={gatewayVersion}
          targetProfile={botId}
          installedNames={installedNames}
          onClose={() => onSubviewChange({ kind: 'list' })}
          onBusyChange={setChildBusy}
          onSearchSkills={onSearchSkillsHub}
          onInstallSkill={onInstallSkill}
          onNotify={onNotify ?? (() => {})}
        />
      </div>
    );
  }

  if (subview.kind === 'add' && kind === 'mcp') {
    return (
      <div className="flux-bot-col flux-bot-grow" data-bot-subpage="mcp-add">
        <McpAddDialog
          open
          presentation="page"
          pageDensity={density}
          targetProfile={botId}
          targetLabel={botName || botId}
          installedNames={installedNames}
          onClose={() => onSubviewChange({ kind: 'list' })}
          onBusyChange={setChildBusy}
          onFetchCatalog={onFetchMcpCatalog}
          onAddServer={onAddMcpServer}
          onNotify={onNotify ?? (() => {})}
        />
      </div>
    );
  }

  // ---------------- 2. Remove MCP 确认子页 ----------------
  if (subview.kind === 'remove' && kind === 'mcp') {
    return (
      <div
        className="flux-bot-feat-detail"
        data-mcp-remove-dialog="true"
        data-presentation="page"
        data-bot-subpage="mcp-remove"
      >
        {renderContextBar()}
        <div>
          <h3>{t('bot.confirmRemoveTitle')}</h3>
          <p>{t('bot.mcpRemovePrompt', { bot: botName || botId, name: subview.label })}</p>
        </div>
        {removeError ? (
          <p role="alert" className="flux-bot-err-text text-aux">
            {removeError}
          </p>
        ) : null}
        <div className="flux-bot-feat-actions">
          <Button
            type="button"
            density={density}
            size="action"
            variant="outline"
            disabled={removing}
            data-mcp-remove-cancel="true"
            onClick={() => onSubviewChange({ kind: 'detail', id: subview.id })}
          >
            {t('common.cancel')}
          </Button>
          <Button
            type="button"
            density={density}
            size="action"
            variant="destructive"
            disabled={removing}
            data-mcp-remove-confirm="true"
            onClick={() => void handleConfirmRemoveMcp(subview.id, subview.label)}
          >
            {removing ? t('bot.mcpRemoving') : t('bot.mcpRemoveConfirmAction', { name: subview.label })}
          </Button>
        </div>
      </div>
    );
  }

  // ---------------- 3. 记忆列表与详情 ----------------
  if (kind === 'memory') {
    const effectiveLearning: LearningLoadState =
      !learningState || isLearningMismatch
        ? { status: 'loading', profile: normalizedProfile }
        : learningState;

    if (subview.kind === 'detail') {
      const graph = effectiveLearning.status === 'ready' ? effectiveLearning.graph : undefined;
      const node: ConstellationNode | undefined = graph?.nodes.find((n) => n.id === subview.id);
      const relatedNodes: ConstellationNode[] = [];
      if (graph && node) {
        const byId = new Map(graph.nodes.map((n) => [n.id, n]));
        const seen = new Set<string>();
        for (const edge of graph.edges) {
          const peerId = edge.source === node.id ? edge.target : edge.target === node.id ? edge.source : '';
          if (peerId && peerId !== node.id && !seen.has(peerId)) {
            seen.add(peerId);
            const peer = byId.get(peerId);
            if (peer) relatedNodes.push(peer);
          }
        }
      }

      const detailReady =
        learningDetail && learningDetail.status === 'ready' && learningDetail.id === subview.id
          ? learningDetail
          : undefined;
      const detailLoading = learningDetail?.status === 'loading' && learningDetail.id === subview.id;
      const detailError = learningDetail?.status === 'error' && learningDetail.id === subview.id ? learningDetail : undefined;

      return (
        <div className="flux-bot-feat-detail" data-bot-subpage="memory">
          {renderContextBar()}
          {!node ? (
            <EmptyState title={t('bot.memoryNoContent')} />
          ) : (
            <>
              <div className="flux-bot-feature-title">
                <span className="flux-bot-feature-icon" data-kind={node.kind}>
                  {renderKindIcon(node.kind === 'skill' ? 'skill' : 'memory', 20)}
                </span>
                <div className="flux-bot-grow">
                  <h2 className="text-foreground">{node.label}</h2>
                  <small className="flux-bot-subtext">
                    {node.kind === 'skill' ? t('bot.memoryNodeKindSkill') : t('bot.memoryNodeKindMemory')} ·{' '}
                    {formatMemoryUses(node.uses)}
                  </small>
                </div>
              </div>

              <div className="flux-bot-body-copy">
                <div className="flux-bot-between">
                  <span className="flux-bot-cap">{formatMemoryUses(node.uses)}</span>
                  <Button
                    type="button"
                    density={density}
                    size="action"
                    variant="outline"
                    disabled={!detailReady?.content}
                    onClick={() => void handleCopy(detailReady?.content ?? '')}
                  >
                    <Copy size={14} aria-hidden="true" />
                    <span>{copyFeedback === 'copied' ? t('bot.copied') : t('bot.copyTextBtn')}</span>
                  </Button>
                </div>

                {copyFeedback === 'failed' ? (
                  <p className="mb-2 text-aux text-muted-foreground">{t('bot.copyManualFallback')}</p>
                ) : null}

                {detailLoading ? (
                  <Skeleton className="h-24 w-full rounded-card" />
                ) : detailError ? (
                  <EmptyState
                    title={detailError.message || t('mobile.memory.loadError')}
                    actions={
                      <Button
                        type="button"
                        density={density}
                        size="action"
                        variant="outline"
                        onClick={() => onLoadLearningDetail?.(node.id, normalizedProfile)}
                      >
                        {t('bot.retry')}
                      </Button>
                    }
                  />
                ) : (
                  <p className="whitespace-pre-wrap">{detailReady?.content || t('bot.memoryNoContent')}</p>
                )}
              </div>

              {node.kind === 'skill' && onOpenRelatedSkill ? (
                <div>
                  <Button
                    type="button"
                    density={density}
                    size="action"
                    variant="outline"
                    data-testid="memory-open-skill-btn"
                    onClick={() => onOpenRelatedSkill(node.label)}
                  >
                    <span>{t('bot.openSkillDetails')}</span>
                    <ChevronRight size={14} aria-hidden="true" />
                  </Button>
                </div>
              ) : null}

              {relatedNodes.length > 0 ? (
                <div>
                  <h3>{t('bot.relatedMemoriesSkills')}</h3>
                  <div className="flux-bot-cap-list">
                    {relatedNodes.map((rel) => (
                      <div key={rel.id} className="flux-bot-cap-line">
                        <button
                          type="button"
                          className="flux-bot-inspect"
                          data-entry={rel.id}
                          onClick={() => onSubviewChange({ kind: 'detail', id: rel.id })}
                        >
                          <span className="flux-bot-feature-icon" data-kind={rel.kind}>
                            {renderKindIcon(rel.kind === 'skill' ? 'skill' : 'memory', 16)}
                          </span>
                          <span className="flux-bot-grow">
                            <b className="block truncate text-foreground">{rel.label}</b>
                            <small className="flux-bot-subtext">
                              {rel.kind === 'skill' ? t('bot.memoryNodeKindSkill') : t('bot.memoryNodeKindMemory')}
                            </small>
                          </span>
                          <span className="flux-bot-used">{formatMemoryUses(rel.uses)}</span>
                          <ChevronRight size={16} aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </>
          )}
        </div>
      );
    }

    // 记忆列表态
    if (effectiveLearning.status === 'idle' || effectiveLearning.status === 'loading') {
      return (
        <div className="flux-bot-feat-panel" data-testid="desktop-constellation-loading" aria-busy="true">
          {renderBotSummary()}
          <Skeleton className="h-9 w-full rounded-card" />
          <Skeleton className="h-40 w-full rounded-card" />
        </div>
      );
    }

    if (effectiveLearning.status === 'error') {
      return (
        <div className="flux-bot-feat-panel">
          {renderBotSummary()}
          <EmptyState
            title={effectiveLearning.message || t('mobile.memory.loadError')}
            actions={
              <Button
                type="button"
                density={density}
                size="action"
                variant="outline"
                onClick={() => onLoadLearningGraph?.(normalizedProfile, true)}
              >
                {t('bot.retry')}
              </Button>
            }
          />
        </div>
      );
    }

    const allNodes = effectiveLearning.graph.nodes;
    const memoryCount = allNodes.filter((n) => n.kind === 'memory').length;
    const skillCount = allNodes.filter((n) => n.kind === 'skill').length;
    const needle = query.trim().toLowerCase();
    const visibleNodes = allNodes.filter((node) => {
      if (memoryFilter !== 'all' && node.kind !== memoryFilter) return false;
      if (!needle) return true;
      return node.label.toLowerCase().includes(needle) || node.id.toLowerCase().includes(needle);
    });

    const memoryOptions: readonly FilterTabOption<'all' | 'memory' | 'skill'>[] = [
      { id: 'all', label: t('bot.capFilterAllLabel'), count: allNodes.length },
      { id: 'memory', label: t('bot.capFilterMemoryLabel'), count: memoryCount },
      { id: 'skill', label: t('bot.capFilterSkillLabel'), count: skillCount },
    ];

    return (
      <div className="flux-bot-feat-panel" data-bot-memory-workbench="true">
        {renderBotSummary()}
        <div className="flux-bot-feat-tools">
          <SearchField
            density={density}
            value={query}
            onChange={setQuery}
            placeholder={t('bot.capSearchShortPlaceholder')}
          />
        </div>
        <div className="flux-bot-filterline">
          <FilterTabs
            variant="underline"
            density={density}
            ariaLabel={t('bot.tabConstellation')}
            value={memoryFilter}
            options={memoryOptions}
            onChange={setMemoryFilter}
          />
        </div>
        {allNodes.length === 0 ? (
          <EmptyState title={t('mobile.inspector.emptyMemory')} />
        ) : visibleNodes.length === 0 ? (
          <EmptyState icon={<Search size={20} />} title={t('bot.capNoMatches')} />
        ) : (
          <div className="flux-bot-cap-list">
            {visibleNodes.map((node) => (
              <div key={node.id} className="flux-bot-cap-line" data-memory-node={node.id}>
                <button
                  type="button"
                  className="flux-bot-inspect"
                  data-entry={node.id}
                  onClick={() => onSubviewChange({ kind: 'detail', id: node.id })}
                >
                  <span className="flux-bot-feature-icon" data-kind={node.kind}>
                    {renderKindIcon(node.kind === 'skill' ? 'skill' : 'memory', 16)}
                  </span>
                  <span className="flux-bot-grow">
                    <b className="block truncate text-foreground">{node.label}</b>
                    <small className="flux-bot-subtext">
                      {node.kind === 'skill' ? t('bot.memoryNodeKindSkill') : t('bot.memoryNodeKindMemory')}
                    </small>
                  </span>
                  <span className="flux-bot-used">{formatMemoryUses(node.uses)}</span>
                  <ChevronRight size={16} aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // ---------------- 4. Toolsets / Skills / MCP 详情子页 ----------------
  const capList: BotCapabilityList = list ?? { authoritative: false, rows: [] };
  const listLocked = locked || !capList.authoritative;
  const enabledSet = new Set(enabledIds);

  if (subview.kind === 'detail') {
    const row = activeCapRow;
    if (!row) {
      return (
        <div className="flux-bot-feat-detail" data-bot-subpage={kind}>
          {renderContextBar()}
          <EmptyState title={t('bot.capNoMatches')} />
        </div>
      );
    }

    const isEnabled = enabledSet.has(row.id);
    const currentProbe = mcpProbe && mcpProbe.serverId === row.id ? mcpProbe : undefined;
    const discoveredTools = currentProbe?.result?.ok ? currentProbe.result.tools : [];
    const effectiveToolCount = currentProbe?.result?.ok ? currentProbe.result.tools.length : row.toolCount;
    const effectiveOnline = currentProbe?.result ? currentProbe.result.ok : row.online;

    return (
      <div className="flux-bot-feat-detail" data-bot-subpage={kind} data-entry-detail={row.id}>
        {renderContextBar()}

        <div className="flux-bot-feature-title">
          <span className="flux-bot-feature-icon" data-kind={kind}>
            {renderKindIcon(kind, 20)}
          </span>
          <div className="flux-bot-grow">
            <h2 className="text-foreground">{row.label}</h2>
            <small className="flux-bot-subtext">
              {kind === 'toolsets' ? formatToolCount(row.toolCount) : null}
              {kind === 'skills' ? (skillDoc.source || row.description || t('bot.skillsTitle')) : null}
              {kind === 'mcp' ? (
                <span className="inline-flex flex-wrap items-center gap-2">
                  <span>
                    {[row.transport, formatToolCount(effectiveToolCount)].filter(Boolean).join(' · ')}
                  </span>
                  {renderMcpStatusBadge(effectiveOnline, currentProbe?.result?.oauthNeeded)}
                </span>
              ) : null}
            </small>
          </div>
        </div>

        {!capList.authoritative ? (
          <p className="text-caption text-warning">{t('bot.capabilityReadonly')}</p>
        ) : null}

        <div className="flux-bot-enable-line">
          <div className="flux-bot-toggle-label">
            <strong className="block text-body text-foreground">
              {isEnabled ? t('bot.capEnabledState') : t('bot.capDisabledState')}
            </strong>
            <small className="flux-bot-subtext">{t('bot.capSaveToApplyHint')}</small>
          </div>
          <Switch
            density={density}
            checked={isEnabled}
            disabled={listLocked}
            aria-label={t('bot.enableItemAria', { name: row.label })}
            data-bot-capability={row.id}
            onCheckedChange={(next) => onToggle?.(row.id, next)}
          />
        </div>

        {kind === 'toolsets' ? (
          <>
            <div>
              <h3>{t('bot.toolsetAboutTitle')}</h3>
              <p>{row.description || t('bot.toolsetsBuiltinHint')}</p>
            </div>
            <div>
              <h3>{t('bot.toolsetUsageTitle')}</h3>
              <p>{t('bot.toolsetBuiltinNote')}</p>
            </div>
          </>
        ) : null}

        {kind === 'skills' ? (
          <>
            <div className="flux-bot-docbar flux-bot-between">
              <SegmentedControl
                density={density}
                ariaLabel={t('bot.skillViewModeAria')}
                value={skillViewMode}
                onChange={(next) => setSkillViewMode(next as SkillMarkdownViewMode)}
                options={[
                  { value: 'rendered', label: t('bot.skillPreviewTab') },
                  { value: 'raw', label: t('bot.skillSourceTab') },
                ]}
              />
              <Button
                type="button"
                density={density}
                size="action"
                variant="outline"
                disabled={!skillDoc.content}
                onClick={() => void handleCopy(skillDoc.content)}
              >
                <Copy size={14} aria-hidden="true" />
                <span>{copyFeedback === 'copied' ? t('bot.copied') : t('bot.copyBtn')}</span>
              </Button>
            </div>
            {copyFeedback === 'failed' ? (
              <p className="text-aux text-muted-foreground">{t('bot.copyManualFallback')}</p>
            ) : null}
            <div className="flux-bot-skill-content">
              {skillDoc.loading ? (
                <Skeleton className="h-40 w-full rounded-card" />
              ) : skillDoc.error ? (
                <EmptyState
                  title={skillDoc.error}
                  actions={
                    <Button
                      type="button"
                      density={density}
                      size="action"
                      variant="outline"
                      onClick={() => setSkillRetryNonce((n) => n + 1)}
                    >
                      {t('bot.retry')}
                    </Button>
                  }
                />
              ) : !skillDoc.content ? (
                <EmptyState title={row.description || t('bot.skillInspectEmpty')} />
              ) : (
                <SkillMarkdownView
                  markdown={skillDoc.content}
                  viewMode={skillViewMode}
                  surface="document"
                />
              )}
            </div>
          </>
        ) : null}

        {kind === 'mcp' ? (
          <>
            {row.description ? <p>{row.description}</p> : null}

            <div className="flux-bot-test-block">
              <div className="flux-bot-between">
                <b className="font-semibold text-foreground">{t('bot.mcpTestTitle')}</b>
                <Button
                  type="button"
                  density={density}
                  size="action"
                  variant="outline"
                  data-mcp-test={row.id}
                  disabled={locked || Boolean(currentProbe?.testing) || !onTestMcpServer}
                  onClick={() => void handleTestMcp(row.id)}
                >
                  <PlugZap size={14} aria-hidden="true" />
                  <span>
                    {currentProbe?.testing
                      ? t('bot.mcpTesting', { name: row.label })
                      : t('bot.mcpTestAction')}
                  </span>
                </Button>
              </div>

              {currentProbe?.error ? (
                <p role="alert" className="flux-bot-err-text text-aux">
                  {currentProbe.error}
                </p>
              ) : currentProbe?.result ? (
                currentProbe.result.oauthNeeded ? (
                  <p className="text-aux text-warning">{t('bot.mcpTestOauthDesc')}</p>
                ) : currentProbe.result.ok ? (
                  <p className="flux-bot-pass-text text-aux">
                    {t('bot.mcpTestOk', {
                      name: row.label,
                      count: currentProbe.result.tools.length,
                    })}
                  </p>
                ) : (
                  <p role="alert" className="flux-bot-err-text text-aux">
                    {currentProbe.result.error || currentProbe.result.message || t('bot.mcpTestTimeoutDesc')}
                  </p>
                )
              ) : (
                <p className="text-aux text-muted-foreground">{t('bot.mcpTestNeutralHint')}</p>
              )}
            </div>

            {discoveredTools.length > 0 ? (
              <div>
                <h3>{t('bot.mcpAvailableTools')}</h3>
                <div className="flux-bot-cap-list">
                  {discoveredTools.map((tool) => (
                    <div key={tool.name} className="flux-bot-cap-line py-3">
                      <div className="flux-bot-grow">
                        <b className="block text-body font-medium text-foreground">{tool.name}</b>
                        {tool.description ? <small className="flux-bot-subtext">{tool.description}</small> : null}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {onRemoveMcpServer ? (
              <div className="flux-bot-danger-zone">
                {dirty ? <span className="flux-bot-cap">{t('bot.mcpRemoveDirtyHint')}</span> : null}
                <Button
                  type="button"
                  density={density}
                  size="action"
                  variant="ghost-destructive"
                  data-mcp-remove={row.id}
                  data-remove="true"
                  disabled={locked || dirty}
                  onClick={() => onSubviewChange({ kind: 'remove', id: row.id, label: row.label })}
                >
                  <Trash2 size={14} aria-hidden="true" />
                  <span>{t('bot.mcpRemoveServerBtn')}</span>
                </Button>
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    );
  }

  // ---------------- 5. Toolsets / Skills / MCP 列表视图 ----------------
  const totalCount = capList.rows.length;
  const enabledCount = countEnabledCapabilities(capList, enabledIds);
  const disabledCount = Math.max(0, totalCount - enabledCount);
  const visibleRows = filterCapabilities(capList.rows, enabledIds, capFilter, query);

  const filterOptions: readonly FilterTabOption<BotCapFilterMode>[] = [
    { id: 'all', label: t('bot.capFilterAllLabel'), count: totalCount },
    { id: 'enabled', label: t('bot.capFilterEnabledLabel'), count: enabledCount },
    { id: 'disabled', label: t('bot.capFilterDisabledLabel'), count: disabledCount },
  ];

  const hasSkillAddHandler = Boolean(onSearchSkillsHub || onInstallSkill);
  const hasMcpAddHandler = Boolean(onAddMcpServer);

  return (
    <div className="flux-bot-feat-panel" data-bot-cap-panel={kind}>
      {renderBotSummary()}

      <div className="flux-bot-feat-tools">
        <SearchField
          density={density}
          value={query}
          onChange={setQuery}
          placeholder={t('bot.capSearchShortPlaceholder')}
        />
        {kind === 'skills' ? (
          <Button
            type="button"
            density={density}
            size="action"
            variant="outline"
            data-testid="bot-skill-install-btn"
            disabled={locked || !hasSkillAddHandler}
            onClick={() => onSubviewChange({ kind: 'add' })}
          >
            <Plus size={14} aria-hidden="true" />
            <span>{t('bot.skillInstallBtn')}</span>
          </Button>
        ) : null}
        {kind === 'mcp' ? (
          <Button
            type="button"
            density={density}
            size="action"
            variant="outline"
            data-testid="bot-mcp-add-btn"
            disabled={locked || !hasMcpAddHandler}
            onClick={() => onSubviewChange({ kind: 'add' })}
          >
            <Plus size={14} aria-hidden="true" />
            <span>{t('bot.mcpAddBtn')}</span>
          </Button>
        ) : null}
      </div>

      {!capList.authoritative ? (
        <p className="text-caption text-warning">{t('bot.capabilityReadonly')}</p>
      ) : null}

      <div className="flux-bot-filterline">
        <FilterTabs
          variant="underline"
          density={density}
          ariaLabel={sectionTitleForKind(kind)}
          value={capFilter}
          options={filterOptions}
          onChange={setCapFilter}
        />
      </div>

      {totalCount === 0 ? (
        <EmptyState
          title={capList.authoritative ? t('bot.capabilityNone') : t('bot.capabilityEmpty')}
        />
      ) : visibleRows.length === 0 ? (
        <EmptyState icon={<Search size={20} />} title={t('bot.capNoMatches')} />
      ) : (
        <div className="flux-bot-cap-list">
          {visibleRows.map((row) => {
            const isChecked = enabledSet.has(row.id);
            const subtitle =
              kind === 'mcp'
                ? [row.transport, row.toolCount !== undefined ? formatToolCount(row.toolCount) : undefined, row.description]
                    .filter(Boolean)
                    .join(' · ')
                : row.description || (kind === 'toolsets' ? formatToolCount(row.toolCount) : undefined);

            return (
              <div key={row.id} className="flux-bot-cap-line" data-bot-capability-row={row.id}>
                <button
                  type="button"
                  className="flux-bot-inspect"
                  data-entry={row.id}
                  data-bot-capability-inspect={row.id}
                  aria-label={t('bot.skillInspectLabel', { name: row.label })}
                  onClick={() => onSubviewChange({ kind: 'detail', id: row.id })}
                >
                  <span className="flux-bot-feature-icon" data-kind={kind}>
                    {renderKindIcon(kind, 16)}
                  </span>
                  <span className="flux-bot-grow">
                    <span className="flex flex-wrap items-center gap-2">
                      <b className="truncate text-foreground">{row.label}</b>
                      {kind === 'mcp' ? renderMcpStatusBadge(row.online) : null}
                    </span>
                    {subtitle ? <small className="flux-bot-subtext truncate">{subtitle}</small> : null}
                  </span>
                  <ChevronRight size={16} aria-hidden="true" />
                </button>
                <div className="flux-bot-toggle-slot">
                  <Switch
                    density={density}
                    checked={isChecked}
                    disabled={listLocked}
                    aria-label={t('bot.enableItemAria', { name: row.label })}
                    data-bot-capability={row.id}
                    onCheckedChange={(next) => onToggle?.(row.id, next)}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
