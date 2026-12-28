import * as React from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Copy,
  ExternalLink,
  FileCode2,
  FileText,
  FolderOpen,
  GitBranch,
  Image as ImageIcon,
  Maximize2,
  MessageSquare,
  Paperclip,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  Server,
  Settings2,
  Sparkles,
  Square,
  SquareCheckBig,
  Zap,
} from 'lucide-react';
import {
  extractKanbanResultFilePaths,
  kanbanTaskKey,
  type KanbanAttachmentItem,
  type KanbanGatewayCapabilities,
  type KanbanLoadState,
  type KanbanTaskDetail,
  type KanbanTaskItem,
  type KanbanWorkerLog,
} from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { MarkdownBlock } from '../conversation/MarkdownBlock.js';
import { BotMiniAvatar, BotSelector, type BotSelectorOption } from '../patterns/BotSelector.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { Textarea } from '../primitives/Textarea.js';
import { Tooltip } from '../primitives/Tooltip.js';
import { formatKanbanRelativeTime, statusBadgeVariant, statusLabelKey } from './KanbanTaskCard.js';
import type { KanbanWorkspaceActions } from './types.js';

export interface KanbanTaskDetailProps {
  readonly task: KanbanTaskItem;
  readonly detailState: KanbanLoadState<KanbanTaskDetail | null>;
  readonly logState: KanbanLoadState<KanbanWorkerLog | null>;
  readonly density: 'desktop' | 'mobile';
  readonly isDockedDesktop?: boolean;
  readonly deviceName?: string;
  readonly assigneeProfile?: {
    readonly id: string;
    readonly displayName: string;
    readonly avatar?: string;
  };
  readonly resolveAssigneeProfile?: (
    gatewayId: string,
    assignee?: string,
  ) => { readonly id: string; readonly displayName: string; readonly avatar?: string } | undefined;
  readonly allTasks?: readonly KanbanTaskItem[];
  readonly capabilities?: KanbanGatewayCapabilities;
  readonly isDecomposing?: boolean;
  readonly showDeviceMeta?: boolean;
  readonly offline?: boolean;
  readonly pending?: boolean;
  readonly feedbackMode: boolean;
  readonly feedbackDraft: string;
  readonly onChangeFeedbackMode: (open: boolean) => void;
  readonly onChangeFeedbackDraft: (val: string) => void;
  readonly abortConfirmOpen?: boolean;
  readonly onChangeAbortConfirmOpen?: (open: boolean) => void;
  readonly onOpenOrchestration?: (gatewayId?: string) => void;
  readonly hideMobileFooterActions?: boolean;
  readonly assignees?: readonly BotSelectorOption[];
  readonly actions: KanbanWorkspaceActions;
}

const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|avif|svg)$/i;
const CODE_EXT_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|swift|c|cpp|h|hpp|sh|ps1|sql|json|ya?ml|toml|css|scss|less|html?|xml)$/i;

function basenameOf(pathStr: string): string {
  const parts = pathStr.replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] || pathStr;
}

function formatBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatRunDuration(startedAt?: number, endedAt?: number): string {
  if (!startedAt || !endedAt || endedAt < startedAt) return '';
  const totalSec = Math.round((endedAt - startedAt) / 1000);
  if (totalSec < 60) return t('kanban.durationSeconds', { seconds: totalSec });
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return sec > 0
    ? t('kanban.durationMinutesSeconds', { minutes: min, seconds: sec })
    : t('kanban.durationMinutes', { minutes: min });
}

function localizeRunStatus(raw?: string): string {
  const key = (raw || '').trim().toLowerCase();
  if (key === 'success' || key === 'succeeded' || key === 'completed' || key === 'ok') {
    return t('kanban.runStatusSuccess');
  }
  if (key === 'failed' || key === 'error') {
    return t('kanban.runStatusFailed');
  }
  if (key === 'running' || key === 'in_progress') {
    return t('kanban.runStatusRunning');
  }
  if (key === 'aborted' || key === 'cancelled' || key === 'canceled' || key === 'stopped') {
    return t('kanban.runStatusAborted');
  }
  if (key === 'queued' || key === 'pending') {
    return t('kanban.runStatusQueued');
  }
  return raw || '';
}

function formatElapsedClock(startedAt?: number, nowMs = Date.now()): string {
  if (!startedAt || !Number.isFinite(startedAt) || nowMs < startedAt) return '00:00';
  const totalSec = Math.floor((nowMs - startedAt) / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hours > 0 ? `${pad(hours)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

function renderDeliverableIcon(name: string): React.ReactElement {
  if (IMAGE_EXT_RE.test(name)) return <ImageIcon size={14} aria-hidden="true" />;
  if (CODE_EXT_RE.test(name)) return <FileCode2 size={14} aria-hidden="true" />;
  if (/\.(?:md|markdown|txt|pdf|docx?|csv|tsv|xlsx?|pptx?)$/i.test(name)) {
    return <FileText size={14} aria-hidden="true" />;
  }
  return <Paperclip size={14} aria-hidden="true" />;
}

export function KanbanTaskDetailView({
  task,
  detailState,
  logState,
  density,
  isDockedDesktop = false,
  deviceName,
  assigneeProfile,
  resolveAssigneeProfile,
  allTasks,
  capabilities,
  isDecomposing = false,
  showDeviceMeta = false,
  offline = false,
  pending = false,
  feedbackMode,
  feedbackDraft,
  onChangeFeedbackMode,
  onChangeFeedbackDraft,
  abortConfirmOpen: controlledAbortOpen,
  onChangeAbortConfirmOpen,
  onOpenOrchestration,
  hideMobileFooterActions = false,
  assignees,
  actions,
}: KanbanTaskDetailProps): React.ReactElement {
  const [logsExpanded, setLogsExpanded] = React.useState(false);
  const [expandedStepIds, setExpandedStepIds] = React.useState<readonly string[]>([]);
  const [commentDraft, setCommentDraft] = React.useState('');
  const [steerDraft, setSteerDraft] = React.useState('');
  const [tailFollow, setTailFollow] = React.useState(true);
  const [internalAbortOpen, setInternalAbortOpen] = React.useState(false);
  const [nowMs, setNowMs] = React.useState(() => Date.now());
  const liveLogRef = React.useRef<HTMLPreElement | null>(null);

  const abortConfirmOpen = controlledAbortOpen ?? internalAbortOpen;
  const setAbortConfirmOpen = React.useCallback(
    (open: boolean) => {
      if (onChangeAbortConfirmOpen) onChangeAbortConfirmOpen(open);
      else setInternalAbortOpen(open);
    },
    [onChangeAbortConfirmOpen],
  );

  const assigneeOptions = React.useMemo<readonly BotSelectorOption[]>(
    () =>
      assignees && assignees.length > 0
        ? assignees
        : [
            {
              id: 'default',
              displayName: t('kanban.defaultOrchestratorName'),
              ...(showDeviceMeta && deviceName ? { subtitle: deviceName } : {}),
            },
          ],
    [assignees, deviceName, showDeviceMeta],
  );
  const defaultAssignee = React.useMemo(
    () => assigneeOptions.find((opt) => opt.id === 'default')?.id ?? assigneeOptions[0]?.id ?? 'default',
    [assigneeOptions],
  );
  const [pickedAssignee, setPickedAssignee] = React.useState(defaultAssignee);

  React.useEffect(() => {
    setLogsExpanded(false);
    setExpandedStepIds([]);
    setCommentDraft('');
    setSteerDraft('');
    setTailFollow(true);
    setAbortConfirmOpen(false);
  }, [task.gatewayId, task.boardSlug, task.id, setAbortConfirmOpen]);

  React.useEffect(() => {
    setPickedAssignee((prev) =>
      assigneeOptions.some((opt) => opt.id === prev) ? prev : defaultAssignee,
    );
  }, [task.gatewayId, task.boardSlug, task.id, assigneeOptions, defaultAssignee]);

  const detail =
    detailState.status === 'ready' &&
    detailState.data?.task.id === task.id &&
    detailState.data?.task.gatewayId === task.gatewayId &&
    detailState.data?.task.boardSlug === task.boardSlug
      ? detailState.data
      : null;
  const activeTask = detail?.task ?? task;
  const assigneeLabel = assigneeProfile?.displayName || activeTask.assignee || '';
  const parents = detail?.parents ?? [];
  const children = detail?.children ?? [];
  const childResults = detail?.childResults ?? [];
  const childResultById = React.useMemo(
    () => new Map(childResults.map((cr) => [cr.id, cr])),
    [childResults],
  );
  const boardTaskById = React.useMemo(() => {
    const map = new Map<string, KanbanTaskItem>();
    for (const item of allTasks ?? []) {
      if (item.gatewayId === activeTask.gatewayId && item.boardSlug === activeTask.boardSlug) {
        map.set(item.id, item);
      }
    }
    return map;
  }, [allTasks, activeTask.gatewayId, activeTask.boardSlug]);
  const attachments: readonly KanbanAttachmentItem[] = detail?.attachments ?? [];
  const runs = detail?.runs ?? [];
  const comments = detail?.comments ?? [];
  const doneCount = children.filter((c) => c.status === 'done' || c.status === 'archived').length;
  const hasUnfinishedParent = parents.some((p) => p.status !== 'done' && p.status !== 'archived');

  React.useEffect(() => {
    if (activeTask.status !== 'running' || !activeTask.startedAt) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [activeTask.status, activeTask.startedAt]);

  const latestRunSummary = React.useMemo(() => {
    for (let i = runs.length - 1; i >= 0; i -= 1) {
      const s = runs[i]?.summary?.trim();
      if (s && !/^status changed to \w+ \(dashboard\/direct\)$/i.test(s)) return s;
    }
    return '';
  }, [runs]);

  const resultMarkdown = (detail?.result || activeTask.latestSummary || latestRunSummary || '').trim();
  const showResultSection =
    Boolean(resultMarkdown) ||
    activeTask.status === 'done' ||
    activeTask.status === 'review' ||
    activeTask.status === 'archived';

  const resultFiles = React.useMemo(
    () => extractKanbanResultFilePaths(resultMarkdown, attachments),
    [resultMarkdown, attachments],
  );

  const extraDeliverableFiles = React.useMemo(() => {
    const attKeys = new Set<string>();
    for (const att of attachments) {
      if (att.storedPath) attKeys.add(att.storedPath.trim());
      if (att.filename) attKeys.add(att.filename.trim());
    }
    return resultFiles.filter((p) => !attKeys.has(p));
  }, [attachments, resultFiles]);

  const hasDeliverables = attachments.length > 0 || extraDeliverableFiles.length > 0;

  const logContent =
    logState.status === 'ready' && logState.data?.content ? logState.data.content : '';
  const logLines =
    detail !== null && logContent
      ? logContent.split(/\r?\n/).filter(Boolean).length
      : logContent && !detailState.status.includes('loading')
        ? logContent.split(/\r?\n/).filter(Boolean).length
        : 0;
  const updatedText = formatKanbanRelativeTime(activeTask.updatedAt);

  React.useEffect(() => {
    if (activeTask.status !== 'running' || !tailFollow) return;
    const el = liveLogRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [activeTask.status, tailFollow, logContent]);

  const handleLiveLogScroll = (): void => {
    const el = liveLogRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
    if (!nearBottom && tailFollow) setTailFollow(false);
    else if (nearBottom && !tailFollow) setTailFollow(true);
  };

  const handleSendSteer = async (): Promise<void> => {
    const text = steerDraft.trim();
    if (!text || offline || pending) return;
    const res = await actions.onAddComment(activeTask, text);
    if (res.ok) setSteerDraft('');
  };

  const handleConfirmAbort = async (): Promise<void> => {
    if (offline || pending || !actions.onAbortTask) return;
    const res = await actions.onAbortTask(activeTask, 'Aborted by user');
    if (res.ok) setAbortConfirmOpen(false);
  };

  const latestActivityMs = React.useMemo(() => {
    let ts = activeTask.updatedAt ?? 0;
    for (const run of runs) {
      if (run.endedAt && run.endedAt > ts) ts = run.endedAt;
      else if (run.startedAt && run.startedAt > ts) ts = run.startedAt;
    }
    return ts;
  }, [activeTask.updatedAt, runs]);

  const decomposeUnsupported = capabilities?.decompose === 'unsupported';

  const boundOpenFile = React.useMemo(
    () =>
      actions.onOpenFile
        ? (filePath: string, previewUrl?: string) => {
            void actions.onOpenFile?.(activeTask, filePath, previewUrl);
          }
        : undefined,
    [actions.onOpenFile, activeTask],
  );

  const boundResolveMediaUrl = React.useMemo(
    () =>
      actions.resolveMediaUrl
        ? (pathOrUrl: string) => actions.resolveMediaUrl!(activeTask.gatewayId, pathOrUrl)
        : undefined,
    [actions.resolveMediaUrl, activeTask.gatewayId],
  );

  const handleToggleLogs = (): void => {
    const next = !logsExpanded;
    setLogsExpanded(next);
    if (next) {
      void actions.onLoadLog(activeTask);
    }
  };

  const toggleStepExpand = (id: string): void => {
    setExpandedStepIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleSendComment = async (): Promise<void> => {
    const text = commentDraft.trim();
    if (!text || offline || pending) return;
    const res = await actions.onAddComment(activeTask, text);
    if (res.ok) {
      setCommentDraft('');
    }
  };

  const handleSubmitFeedback = async (): Promise<void> => {
    if (offline || pending) return;
    const res = await actions.onRequestChanges(activeTask, feedbackDraft.trim());
    if (res.ok) {
      onChangeFeedbackMode(false);
      onChangeFeedbackDraft('');
    }
  };

  const reviewBannerSummary =
    activeTask.latestSummary && activeTask.latestSummary.trim() !== resultMarkdown
      ? activeTask.latestSummary.trim()
      : t('kanban.reviewFallbackDesc');

  return (
    <div className="kanban-detail" data-testid="kanban-task-detail">
      <div className="kanban-detail-hero">
        {parents.length > 0 ? (
          <div className="kanban-detail-meta">
            {parents.map((parent) => (
              <Button
                key={parent.id}
                type="button"
                density={density}
                variant="outline"
                size={density === 'mobile' ? 'sm' : 'xs'}
                className="kanban-parent-breadcrumb is-detail justify-start"
                data-testid="kanban-detail-parent-breadcrumb"
                onClick={() =>
                  actions.onSelectTask(
                    kanbanTaskKey({
                      gatewayId: activeTask.gatewayId,
                      boardSlug: activeTask.boardSlug,
                      id: parent.id,
                    }),
                  )
                }
              >
                <ArrowLeft size={12} aria-hidden="true" />
                <span>{t('kanban.parentBreadcrumb', { title: parent.title })}</span>
              </Button>
            ))}
            {hasUnfinishedParent ? (
              <Badge variant="warning" size="status" data-testid="kanban-upstream-dep-badge">
                {t('kanban.upstreamDepHint')}
              </Badge>
            ) : null}
          </div>
        ) : null}
        <div className="kanban-detail-meta">
          <Badge variant={statusBadgeVariant(activeTask.status)} size="status">
            <span
              className={cn(
                'kanban-badge-dot',
                activeTask.status === 'running' && 'kanban-pulse',
              )}
              aria-hidden="true"
            />
            {t(statusLabelKey(activeTask.status))}
          </Badge>
          {isDecomposing ? (
            <Badge variant="info" size="status" className="kanban-decomposing-pill" data-testid="kanban-detail-decomposing-badge">
              <Sparkles size={10} className="kanban-pulse" aria-hidden="true" />
              {t('kanban.decomposingHint')}
            </Badge>
          ) : null}
          {updatedText ? (
            <span className="tabular-nums">
              {offline ? `${t('kanban.offlineCache')} · ` : ''}
              {t('kanban.updatedAt', { time: updatedText })}
            </span>
          ) : null}
          {actions.onContinueInChat ? (
            <Button
              type="button"
              density={density}
              variant="ghost"
              size="xs"
              className="ml-auto shrink-0 whitespace-nowrap"
              data-testid="kanban-continue-in-chat-btn"
              onClick={() => void actions.onContinueInChat?.(activeTask, detail)}
            >
              <MessageSquare size={12} aria-hidden="true" />
              {t('kanban.continueInChat')}
            </Button>
          ) : null}
        </div>
        <h3 className="kanban-detail-title">{activeTask.title}</h3>
        <div className="kanban-detail-meta">
          <span className="kanban-meta-chip">
            {showDeviceMeta && deviceName ? (
              <>
                <Server size={12} aria-hidden="true" />
                {`${deviceName} · ${activeTask.boardName}`}
              </>
            ) : (
              <>
                <SquareCheckBig size={12} aria-hidden="true" />
                {activeTask.boardName}
              </>
            )}
          </span>
          <span className="kanban-meta-chip">
            {activeTask.assignee ? (
              <>
                <BotMiniAvatar
                  id={assigneeProfile?.id ?? activeTask.assignee}
                  label={assigneeLabel || activeTask.assignee}
                  avatar={assigneeProfile?.avatar}
                  size={16}
                />
                {assigneeLabel}
              </>
            ) : (
              <>
                <Bot size={12} aria-hidden="true" />
                {t('kanban.unassigned')}
              </>
            )}
          </span>
          {activeTask.branchName ? (
            <span className="kanban-meta-chip font-code">
              <GitBranch size={12} aria-hidden="true" />
              {activeTask.branchName}
            </span>
          ) : null}
          {activeTask.workspacePath ? (
            <span className="kanban-meta-chip font-code">
              <FolderOpen size={12} aria-hidden="true" />
              <span className="kanban-meta-path">{activeTask.workspacePath}</span>
              {actions.onCopyText ? (
                <Tooltip content={t('kanban.copyPath')} placement="top">
                  <Button
                    type="button"
                    density={density}
                    variant="ghost"
                    size={density === 'mobile' ? 'icon' : 'icon-xs'}
                    aria-label={t('kanban.copyPath')}
                    onClick={() => void actions.onCopyText?.(activeTask.workspacePath!)}
                  >
                    <Copy size={12} aria-hidden="true" />
                  </Button>
                </Tooltip>
              ) : null}
            </span>
          ) : null}
        </div>
      </div>

      {activeTask.status === 'running' ? (
        <section className="kanban-live-card" data-testid="kanban-live-execution-card">
          <div className="kanban-live-head">
            <div className="kanban-live-status">
              <span className="kanban-badge-dot kanban-pulse text-info" aria-hidden="true" />
              <strong>{t('kanban.liveRunningTitle')}</strong>
              <Badge variant="info" size="status" className="font-code tabular-nums" data-testid="kanban-live-elapsed">
                {t('kanban.liveElapsed', { duration: formatElapsedClock(activeTask.startedAt, nowMs) })}
              </Badge>
            </div>
            {!hideMobileFooterActions && actions.onAbortTask ? (
              <Button
                type="button"
                density={density}
                variant="destructive"
                size="xs"
                className="shrink-0 whitespace-nowrap"
                disabled={offline || pending}
                data-testid="kanban-abort-btn"
                onClick={() => setAbortConfirmOpen(true)}
              >
                <Square size={11} aria-hidden="true" />
                {t('kanban.abortRunning')}
              </Button>
            ) : null}
          </div>

          {abortConfirmOpen && actions.onAbortTask ? (
            <div className="kanban-abort-confirm" data-testid="kanban-abort-confirm">
              <p className="kanban-decision-desc">{t('kanban.abortConfirm')}</p>
              <div className="kanban-decision-actions">
                <Button
                  type="button"
                  density={density}
                  variant="destructive"
                  size="xs"
                  disabled={offline || pending}
                  data-testid="kanban-abort-confirm-btn"
                  onClick={() => void handleConfirmAbort()}
                >
                  {t('kanban.abortConfirmBtn')}
                </Button>
                <Button
                  type="button"
                  density={density}
                  variant="outline"
                  size="xs"
                  data-testid="kanban-abort-cancel-btn"
                  onClick={() => setAbortConfirmOpen(false)}
                >
                  {t('kanban.cancel')}
                </Button>
              </div>
            </div>
          ) : null}

          <div className="kanban-live-log-head">
            <span>{t('kanban.liveLogTail')}</span>
            <div className="kanban-section-tools">
              <Button
                type="button"
                density={density}
                variant="ghost"
                size="xs"
                data-testid="kanban-live-tail-toggle"
                onClick={() => setTailFollow((prev) => !prev)}
              >
                {tailFollow ? <Pause size={11} aria-hidden="true" /> : <Play size={11} aria-hidden="true" />}
                {t(tailFollow ? 'kanban.livePauseTail' : 'kanban.liveResumeTail')}
              </Button>
              {logContent && actions.onCopyText ? (
                <Button
                  type="button"
                  density={density}
                  variant="ghost"
                  size="xs"
                  onClick={() => void actions.onCopyText?.(logContent)}
                >
                  <Copy size={11} aria-hidden="true" />
                  {t('kanban.copyLog')}
                </Button>
              ) : null}
            </div>
          </div>
          <pre
            ref={liveLogRef}
            className="kanban-live-log"
            data-testid="kanban-live-log"
            onScroll={handleLiveLogScroll}
          >
            {logContent || (logState.status === 'loading' ? t('kanban.logsLoading') : t('kanban.logsEmpty'))}
          </pre>

          <div className="kanban-steer-bar">
            <span className="kanban-quick-ask-icon">
              <Zap size={13} aria-hidden="true" />
            </span>
            <div className="kanban-flex-input">
              <Input
                density={density}
                size={density === 'mobile' ? 'default' : 'sm'}
                value={steerDraft}
                disabled={offline || pending}
                placeholder={t('kanban.steerPlaceholder')}
                data-testid="kanban-steer-input"
                onChange={(e) => setSteerDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleSendSteer();
                  }
                }}
              />
            </div>
            <Button
              type="button"
              density={density}
              variant="default"
              size="sm"
              className="shrink-0 whitespace-nowrap"
              disabled={offline || pending || !steerDraft.trim()}
              data-testid="kanban-steer-send-btn"
              onClick={() => void handleSendSteer()}
            >
              <Send size={12} aria-hidden="true" />
              {t('kanban.steerSend')}
            </Button>
          </div>

          {comments.length > 0 ? (
            <div className="kanban-steer-list" data-testid="kanban-steer-list">
              {comments.slice(-3).map((cm) => {
                const delivered = Boolean(cm.createdAt && latestActivityMs > cm.createdAt);
                return (
                  <div key={cm.id} className="kanban-steer-item">
                    <span className="kanban-steer-text">{cm.body}</span>
                    <Badge variant={delivered ? 'success' : 'warning'} size="status" data-testid="kanban-steer-status">
                      {t(delivered ? 'kanban.steerDelivered' : 'kanban.steerPending')}
                    </Badge>
                  </div>
                );
              })}
            </div>
          ) : null}
        </section>
      ) : activeTask.status === 'review' ? (
        <div className="kanban-decision is-warning">
          <div className="kanban-decision-title">
            <AlertTriangle size={14} aria-hidden="true" />
            {t('kanban.reviewHeading')}
          </div>
          <p className="kanban-decision-desc">{reviewBannerSummary}</p>
          {feedbackMode ? (
            <>
              <Textarea
                size="sm"
                data-testid="kanban-feedback-input"
                value={feedbackDraft}
                placeholder={t('kanban.feedbackPlaceholder')}
                onChange={(e) => onChangeFeedbackDraft(e.target.value)}
              />
              {!hideMobileFooterActions ? (
                <div className="kanban-decision-actions">
                  <Button
                    density={density}
                    variant="default"
                    size="action"
                    disabled={pending || offline}
                    data-testid="kanban-submit-feedback-btn"
                    onClick={() => void handleSubmitFeedback()}
                  >
                    {t('kanban.actionSubmitFeedback')}
                  </Button>
                  <Button
                    density={density}
                    variant="outline"
                    size="action"
                    data-testid="kanban-cancel-feedback-btn"
                    onClick={() => onChangeFeedbackMode(false)}
                  >
                    {t('kanban.cancel')}
                  </Button>
                </div>
              ) : null}
            </>
          ) : !hideMobileFooterActions ? (
            <div className="kanban-decision-actions">
              <Button
                density={density}
                variant="default"
                size="action"
                disabled={pending || offline}
                data-testid="kanban-approve-btn"
                onClick={() => void actions.onApproveTask(activeTask)}
              >
                <Check size={14} aria-hidden="true" />
                {t('kanban.actionApprove')}
              </Button>
              <Button
                density={density}
                variant="outline"
                size="action"
                disabled={pending || offline}
                data-testid="kanban-request-changes-btn"
                onClick={() => onChangeFeedbackMode(true)}
              >
                {t('kanban.actionRequestChanges')}
              </Button>
            </div>
          ) : null}
        </div>
      ) : activeTask.status === 'blocked' ? (
        <div className="kanban-decision is-destructive">
          <div className="kanban-decision-title">
            <AlertTriangle size={14} aria-hidden="true" />
            {activeTask.consecutiveFailures
              ? t('kanban.blockedHeading', { count: activeTask.consecutiveFailures })
              : t('kanban.blockedHeadingPlain')}
          </div>
          <p className="kanban-decision-desc">
            {activeTask.lastFailureError || activeTask.latestSummary || t('kanban.blockedFallbackDesc')}
            {offline ? t('kanban.blockedOfflineSuffix') : ''}
          </p>
          {!hideMobileFooterActions ? (
            <div className="kanban-decision-actions">
              <Button
                density={density}
                variant="destructive"
                size="action"
                disabled={pending || offline}
                data-testid="kanban-retry-btn"
                onClick={() => void actions.onRetryBlockedTask(activeTask)}
              >
                <RotateCcw size={13} aria-hidden="true" />
                {t('kanban.actionRetry')}
              </Button>
            </div>
          ) : null}
        </div>
      ) : activeTask.status === 'backlog' ? (
        <div className="kanban-decision is-info">
          <div className="kanban-decision-title">{t('kanban.backlogHeading')}</div>
          <p className="kanban-decision-desc">{t('kanban.backlogDesc')}</p>
          {!hideMobileFooterActions ? (
            <div className="kanban-decision-actions">
              {actions.onDecomposeTask && !decomposeUnsupported ? (
                <Button
                  density={density}
                  variant="default"
                  size="action"
                  disabled={pending || offline || isDecomposing}
                  data-testid="kanban-decompose-btn"
                  onClick={() => void actions.onDecomposeTask?.(activeTask)}
                >
                  <Sparkles size={13} aria-hidden="true" />
                  {isDecomposing ? t('kanban.decomposingHint') : t('kanban.decomposeBtn')}
                </Button>
              ) : null}
              <Button
                density={density}
                variant={actions.onDecomposeTask && !decomposeUnsupported ? 'outline' : 'default'}
                size="action"
                disabled={pending || offline}
                data-testid="kanban-start-btn"
                onClick={() => void actions.onStartTask(activeTask)}
              >
                <Play size={12} aria-hidden="true" />
                {t('kanban.actionStart')}
              </Button>
              {onOpenOrchestration ? (
                <Button
                  type="button"
                  density={density}
                  variant="ghost"
                  size="action"
                  data-testid="kanban-backlog-orch-btn"
                  onClick={() => onOpenOrchestration(activeTask.gatewayId)}
                >
                  <Settings2 size={12} aria-hidden="true" />
                  {t('kanban.orchestrationSettings')}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : activeTask.status === 'ready' && !activeTask.assignee && actions.onAssignTask ? (
        <div className="kanban-decision is-info" data-testid="kanban-unassigned-callout">
          <div className="kanban-decision-title">{t('kanban.unassignedHeading')}</div>
          <p className="kanban-decision-desc">{t('kanban.unassignedDesc')}</p>
          <div className="kanban-assign-row">
            <BotSelector
              mode="single"
              variant="select"
              density={density}
              size="sm"
              includeAll={false}
              ariaLabel={t('kanban.agentLabel')}
              profiles={assigneeOptions}
              value={pickedAssignee}
              onChange={setPickedAssignee}
              selectTestId="kanban-detail-assignee-select"
              className="min-w-0 flex-1"
              contentClassName="w-64"
            />
            <Button
              density={density}
              variant="default"
              size="action"
              className="shrink-0 whitespace-nowrap"
              disabled={pending || offline || !pickedAssignee}
              data-testid="kanban-assign-start-btn"
              onClick={() => void actions.onAssignTask?.(activeTask, pickedAssignee)}
            >
              <Play size={12} aria-hidden="true" />
              {t('kanban.actionAssignAndStart')}
            </Button>
          </div>
        </div>
      ) : activeTask.status === 'done' && !hideMobileFooterActions ? (
        <div className="kanban-decision-actions">
          <Button
            density={density}
            variant="outline"
            size="xs"
            disabled={pending || offline}
            data-testid="kanban-archive-btn"
            onClick={() => void actions.onArchiveTask(activeTask)}
          >
            <Archive size={13} aria-hidden="true" />
            {t('kanban.actionArchive')}
          </Button>
        </div>
      ) : null}

      {showResultSection ? (
        <section className="kanban-detail-section" data-testid="kanban-result-section">
          <div className="kanban-section-head">
            <span>{t('kanban.resultHeading')}</span>
            <div className="kanban-section-tools">
              {resultMarkdown && actions.onCopyText ? (
                <Button
                  type="button"
                  density={density}
                  variant="ghost"
                  size="xs"
                  data-testid="kanban-copy-result-btn"
                  onClick={() => void actions.onCopyText?.(resultMarkdown)}
                >
                  <Copy size={12} aria-hidden="true" />
                  {t('kanban.copyResult')}
                </Button>
              ) : null}
              {isDockedDesktop ? (
                <Button
                  type="button"
                  density={density}
                  variant="ghost"
                  size="xs"
                  data-testid="kanban-read-fullscreen-btn"
                  onClick={actions.onToggleFullscreen}
                >
                  <Maximize2 size={12} aria-hidden="true" />
                  {t('kanban.readFullscreen')}
                </Button>
              ) : null}
            </div>
          </div>
          {resultMarkdown ? (
            <div className="kanban-result-card">
              <MarkdownBlock
                content={resultMarkdown}
                knownFiles={resultFiles}
                deliverableFiles={resultFiles}
                workspaceRoot={activeTask.workspacePath}
                resolveMediaUrl={boundResolveMediaUrl}
                onOpenFile={boundOpenFile}
                onOpenMediaLightbox={actions.onOpenMediaLightbox}
              />
            </div>
          ) : (
            <div className="kanban-muted-note">{t('kanban.resultEmpty')}</div>
          )}
        </section>
      ) : null}

      {hasDeliverables ? (
        <section className="kanban-detail-section" data-testid="kanban-attachments-section">
          <div className="kanban-section-head">
            <span>{t('kanban.attachmentsHeading')}</span>
            <span className="font-code tabular-nums">
              {attachments.length + extraDeliverableFiles.length}
            </span>
          </div>
          <div className="kanban-attachment-list">
            {attachments.map((att) => {
              const targetPath = att.storedPath || att.filename;
              const previewUrl = actions.buildAttachmentUrl?.(activeTask, att.id);
              const metaParts = [formatBytes(att.size), att.storedPath].filter(Boolean);
              return (
                <div key={`att-${att.id}`} className="kanban-attachment-row" data-testid="kanban-attachment-item">
                  <span className="kanban-attachment-icon">{renderDeliverableIcon(att.filename)}</span>
                  <div className="kanban-attachment-meta">
                    <span className="kanban-attachment-name">{att.filename}</span>
                    {metaParts.length > 0 ? (
                      <span className="kanban-attachment-sub font-code">{metaParts.join(' · ')}</span>
                    ) : null}
                  </div>
                  {boundOpenFile ? (
                    <Button
                      type="button"
                      density={density}
                      variant="outline"
                      size={density === 'mobile' ? 'sm' : 'xs'}
                      className="shrink-0 whitespace-nowrap"
                      data-testid="kanban-attachment-preview-btn"
                      onClick={() => boundOpenFile(targetPath, previewUrl)}
                    >
                      <ExternalLink size={12} aria-hidden="true" />
                      {t('kanban.openDeliverable')}
                    </Button>
                  ) : null}
                </div>
              );
            })}
            {extraDeliverableFiles.map((filePath) => {
              const name = basenameOf(filePath);
              return (
                <div key={`ref-${filePath}`} className="kanban-attachment-row" data-testid="kanban-attachment-item">
                  <span className="kanban-attachment-icon">{renderDeliverableIcon(name)}</span>
                  <div className="kanban-attachment-meta">
                    <span className="kanban-attachment-name">{name}</span>
                    <span className="kanban-attachment-sub font-code">{filePath}</span>
                  </div>
                  {boundOpenFile ? (
                    <Button
                      type="button"
                      density={density}
                      variant="outline"
                      size={density === 'mobile' ? 'sm' : 'xs'}
                      className="shrink-0 whitespace-nowrap"
                      data-testid="kanban-attachment-preview-btn"
                      onClick={() => boundOpenFile(filePath)}
                    >
                      <ExternalLink size={12} aria-hidden="true" />
                      {t('kanban.openDeliverable')}
                    </Button>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {activeTask.body ? (
        <section className="kanban-detail-section">
          <div className="kanban-section-head">
            <span>{t('kanban.descriptionHeading')}</span>
          </div>
          <div className="kanban-result-card">
            <MarkdownBlock
              content={activeTask.body}
              workspaceRoot={activeTask.workspacePath}
              resolveMediaUrl={boundResolveMediaUrl}
              onOpenFile={boundOpenFile}
              onOpenMediaLightbox={actions.onOpenMediaLightbox}
            />
          </div>
        </section>
      ) : null}

      {children.length > 0 ? (
        <section className="kanban-detail-section">
          <div className="kanban-section-head">
            <span>{t('kanban.stepsHeading')}</span>
            <span className="font-code tabular-nums">
              {doneCount}/{children.length}
            </span>
          </div>
          <div className="kanban-steps">
            {children.map((step, idx) => {
              const isDone = step.status === 'done' || step.status === 'archived';
              const cr = childResultById.get(step.id);
              const stepMarkdown = cr?.result || cr?.latestSummary || '';
              const expanded = expandedStepIds.includes(step.id);
              const childTask = boardTaskById.get(step.id);
              const childAssignee = childTask?.assignee;
              const childProf = childAssignee
                ? resolveAssigneeProfile?.(activeTask.gatewayId, childAssignee)
                : undefined;
              const childKey = kanbanTaskKey({
                gatewayId: activeTask.gatewayId,
                boardSlug: activeTask.boardSlug,
                id: step.id,
              });
              return (
                <div key={step.id} className={cn('kanban-step-wrap', isDone && 'is-done')}>
                  <div className="kanban-step">
                    <Button
                      type="button"
                      density={density}
                      variant="ghost"
                      className="kanban-step-open h-auto justify-start text-left font-normal"
                      data-testid={`kanban-step-open-${step.id}`}
                      onClick={() => actions.onSelectTask(childKey)}
                    >
                      <span className="kanban-step-icon">
                        {isDone ? <CheckCircle2 size={14} aria-hidden="true" /> : <Circle size={14} aria-hidden="true" />}
                      </span>
                      <span className="kanban-step-title">
                        {idx + 1}. {step.title}
                      </span>
                      {childAssignee ? (
                        <BotMiniAvatar
                          id={childProf?.id ?? childAssignee}
                          label={childProf?.displayName || childAssignee}
                          avatar={childProf?.avatar}
                          size={16}
                        />
                      ) : null}
                      <Badge variant={statusBadgeVariant(step.status)} size="status">
                        {t(statusLabelKey(step.status))}
                      </Badge>
                    </Button>
                    {stepMarkdown ? (
                      <Button
                        type="button"
                        density={density}
                        variant="ghost"
                        size={density === 'mobile' ? 'icon' : 'icon-xs'}
                        aria-label={t('kanban.resultHeading')}
                        aria-expanded={expanded}
                        onClick={() => toggleStepExpand(step.id)}
                      >
                        {expanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                      </Button>
                    ) : null}
                  </div>
                  {expanded && stepMarkdown ? (
                    <div className="kanban-step-result">
                      <MarkdownBlock
                        content={stepMarkdown}
                        workspaceRoot={activeTask.workspacePath}
                        resolveMediaUrl={boundResolveMediaUrl}
                        onOpenFile={boundOpenFile}
                        onOpenMediaLightbox={actions.onOpenMediaLightbox}
                      />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {runs.length > 0 ? (
        <section className="kanban-detail-section" data-testid="kanban-runs-section">
          <div className="kanban-section-head">
            <span>{t('kanban.runsHeading')}</span>
            <span className="font-code tabular-nums">{runs.length}</span>
          </div>
          <div className="kanban-run-list">
            {runs.map((run) => {
              const duration = formatRunDuration(run.startedAt, run.endedAt);
              const runVariant =
                run.status === 'failed' || run.outcome === 'failed'
                  ? 'destructive'
                  : run.status === 'completed' || run.outcome === 'success'
                    ? 'success'
                    : 'secondary';
              return (
                <div key={run.id} className="kanban-run-row">
                  <div className="kanban-run-head">
                    <div className="kanban-run-owner">
                      {run.profile ? (
                        <BotMiniAvatar id={run.profile} label={run.profile} size={16} />
                      ) : null}
                      <span>{run.profile || t('kanban.agentLabel')}</span>
                      <Badge variant={runVariant} size="status">
                        {localizeRunStatus(run.outcome || run.status)}
                      </Badge>
                    </div>
                    {duration ? (
                      <span className="font-code tabular-nums">{t('kanban.runDuration', { duration })}</span>
                    ) : null}
                  </div>
                  {run.error ? (
                    <p className="kanban-run-error">{run.error}</p>
                  ) : run.summary ? (
                    <p className="kanban-run-summary">{run.summary}</p>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      <section className="kanban-detail-section">
        <div className="kanban-section-head">
          <span>{t('kanban.commentsHeading')}</span>
          <span className="font-code tabular-nums">{comments.length}</span>
        </div>
        {comments.length > 0 ? (
          comments.map((cm) => (
            <div key={cm.id} className="kanban-comment" data-testid="kanban-comment-item">
              <div className="kanban-comment-head">
                <strong>{cm.author || t('kanban.agentLabel')}</strong>
                <span className="tabular-nums">{formatKanbanRelativeTime(cm.createdAt)}</span>
              </div>
              <div className="kanban-comment-body">
                <MarkdownBlock
                  content={cm.body}
                  workspaceRoot={activeTask.workspacePath}
                  resolveMediaUrl={boundResolveMediaUrl}
                  onOpenFile={boundOpenFile}
                  onOpenMediaLightbox={actions.onOpenMediaLightbox}
                />
              </div>
            </div>
          ))
        ) : (
          <div className="kanban-muted-note">{t('kanban.commentsEmpty')}</div>
        )}
        <div className="kanban-comment-compose">
          <div className="kanban-flex-input">
            <Input
              density={density}
              size={density === 'mobile' ? 'default' : 'sm'}
              value={commentDraft}
              disabled={offline || pending}
              data-testid="kanban-comment-input"
              placeholder={t('kanban.commentPlaceholder')}
              onChange={(e) => setCommentDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleSendComment();
                }
              }}
            />
          </div>
          <Button
            density={density}
            variant="outline"
            size="action"
            className="shrink-0 whitespace-nowrap"
            disabled={offline || pending || !commentDraft.trim()}
            data-testid="kanban-comment-send-btn"
            onClick={() => void handleSendComment()}
          >
            {t('kanban.send')}
          </Button>
        </div>
      </section>

      <section className="kanban-detail-section">
        <Button
          type="button"
          density={density}
          variant="outline"
          size={density === 'mobile' ? 'action' : 'sm'}
          fullWidth
          className="kanban-log-toggle justify-between"
          data-testid="kanban-log-toggle-btn"
          onClick={handleToggleLogs}
        >
          <span className="tabular-nums">{t('kanban.logsToggle', { count: logLines })}</span>
          {logsExpanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
        </Button>
        {logsExpanded ? (
          logState.status === 'loading' ? (
            <div className="kanban-muted-note" data-testid="kanban-log-loading">{t('kanban.logsLoading')}</div>
          ) : logState.status === 'error' ? (
            <div className="kanban-muted-note" data-testid="kanban-log-error">{logState.message || t('kanban.logsError')}</div>
          ) : logContent ? (
            <div className="kanban-log-wrap">
              <div className="kanban-section-tools">
                <Button
                  type="button"
                  density={density}
                  variant="ghost"
                  size="xs"
                  onClick={() => void actions.onLoadLog(activeTask)}
                >
                  <RefreshCw size={12} aria-hidden="true" />
                  {t('kanban.refreshLog')}
                </Button>
                {actions.onCopyText ? (
                  <Button
                    type="button"
                    density={density}
                    variant="ghost"
                    size="xs"
                    onClick={() => void actions.onCopyText?.(logContent)}
                  >
                    <Copy size={12} aria-hidden="true" />
                    {t('kanban.copyLog')}
                  </Button>
                ) : null}
              </div>
              <pre className="kanban-log-box" data-testid="kanban-log-content">{logContent}</pre>
            </div>
          ) : (
            <div className="kanban-muted-note" data-testid="kanban-log-empty">{t('kanban.logsEmpty')}</div>
          )
        ) : null}
      </section>
    </div>
  );
}
