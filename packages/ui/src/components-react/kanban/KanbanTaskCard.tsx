import * as React from 'react';
import { Bot, ChevronDown, ChevronRight, CornerDownRight, Server, Sparkles } from 'lucide-react';
import { kanbanTaskKey, type KanbanColumnId, type KanbanTaskItem } from '@hermes-flux/core';
import { t, type I18nKey } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { BotMiniAvatar } from '../patterns/BotSelector.js';
import { Badge, type BadgeProps } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';

export function statusLabelKey(status: KanbanColumnId): I18nKey {
  switch (status) {
    case 'backlog':
      return 'kanban.statusBacklog';
    case 'ready':
      return 'kanban.statusReady';
    case 'running':
      return 'kanban.statusRunning';
    case 'review':
      return 'kanban.statusReview';
    case 'blocked':
      return 'kanban.statusBlocked';
    case 'done':
      return 'kanban.statusDone';
    case 'archived':
      return 'kanban.statusArchived';
  }
}

export function statusBadgeVariant(status: KanbanColumnId): BadgeProps['variant'] {
  switch (status) {
    case 'ready':
    case 'running':
      return 'info';
    case 'blocked':
      return 'destructive';
    case 'done':
      return 'success';
    case 'backlog':
    case 'archived':
      return 'secondary';
    case 'review':
      return 'warning';
    default:
      return 'default';
  }
}

export function formatKanbanRelativeTime(timestampMs?: number): string {
  if (!timestampMs || !Number.isFinite(timestampMs)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (diffSec < 60) return t('kanban.timeJustNow');
  if (diffSec < 3600) return t('kanban.timeMinutesAgo', { count: Math.floor(diffSec / 60) });
  if (diffSec < 86400) return t('kanban.timeHoursAgo', { count: Math.floor(diffSec / 3600) });
  return t('kanban.timeDaysAgo', { count: Math.floor(diffSec / 86400) });
}

export interface KanbanTaskCardProps {
  readonly task: KanbanTaskItem;
  readonly density: 'desktop' | 'mobile';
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
  readonly childTasks?: readonly KanbanTaskItem[];
  readonly parentTask?: KanbanTaskItem;
  readonly isDecomposing?: boolean;
  readonly showDeviceMeta?: boolean;
  readonly offline?: boolean;
  readonly selected?: boolean;
  readonly pending?: boolean;
  readonly onOpen: () => void;
  readonly onSelectTask?: (taskKey: string) => void;
  readonly onStart?: () => void;
}

export function KanbanTaskCard({
  task,
  density,
  deviceName,
  assigneeProfile,
  resolveAssigneeProfile,
  childTasks,
  parentTask,
  isDecomposing = false,
  showDeviceMeta = false,
  offline = false,
  selected = false,
  pending = false,
  onOpen,
  onSelectTask,
  onStart,
}: KanbanTaskCardProps): React.ReactElement {
  const [childrenExpanded, setChildrenExpanded] = React.useState(false);
  const isMobile = density === 'mobile';
  const assigneeLabel = assigneeProfile?.displayName || task.assignee || '';
  const hasChildren = Boolean(childTasks && childTasks.length > 0);
  const childDoneCount = hasChildren
    ? childTasks!.filter((c) => c.status === 'done' || c.status === 'archived').length
    : 0;
  const progress = hasChildren
    ? { done: childDoneCount, total: childTasks!.length }
    : task.progress;
  const pct = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;
  const summary = task.latestSummary || task.body || '';
  const timeText = offline ? t('kanban.offlineCache') : formatKanbanRelativeTime(task.updatedAt);

  const actionNode =
    task.status === 'review' ? (
      <Button
        density={density}
        variant="default"
        size={isMobile ? 'sm' : 'xs'}
        className="shrink-0 whitespace-nowrap"
        disabled={pending}
        data-testid="kanban-card-review-btn"
        onClick={onOpen}
      >
        {t('kanban.actionReview')}
      </Button>
    ) : task.status === 'blocked' ? (
      <Button
        density={density}
        variant="destructive"
        size={isMobile ? 'sm' : 'xs'}
        className="shrink-0 whitespace-nowrap"
        disabled={pending}
        data-testid="kanban-card-reason-btn"
        onClick={onOpen}
      >
        {t('kanban.actionViewReason')}
      </Button>
    ) : task.status === 'backlog' && onStart ? (
      <Button
        density={density}
        variant="outline"
        size={isMobile ? 'sm' : 'xs'}
        className="shrink-0 whitespace-nowrap"
        disabled={pending || offline}
        data-testid="kanban-card-start-btn"
        onClick={onStart}
      >
        {t('kanban.actionStart')}
      </Button>
    ) : null;

  return (
    <article
      className={cn(
        'kanban-card',
        selected && 'is-selected',
        task.status === 'review' && 'is-review',
        task.status === 'blocked' && 'is-blocked',
        offline && 'is-offline',
      )}
      data-testid={`kanban-task-card-${kanbanTaskKey(task)}`}
      data-status={task.status}
    >
      <Button
        type="button"
        variant="ghost"
        className="kanban-card-open h-auto w-full flex-col items-stretch justify-start p-0 text-left font-normal"
        data-testid="kanban-card-open-btn"
        onClick={onOpen}
      >
        <div className="kanban-card-meta-top">
          <div className="kanban-card-badges">
            <Badge
              variant={statusBadgeVariant(task.status)}
              size="status"
              data-testid="kanban-card-badge"
            >
              <span
                className={cn(
                  'kanban-badge-dot',
                  task.status === 'running' && 'kanban-pulse',
                )}
                aria-hidden="true"
              />
              {t(statusLabelKey(task.status))}
            </Badge>
            {isDecomposing ? (
              <Badge variant="info" size="status" className="kanban-decomposing-pill" data-testid="kanban-decomposing-badge">
                <Sparkles size={10} className="kanban-pulse" aria-hidden="true" />
                {t('kanban.decomposingHint')}
              </Badge>
            ) : null}
          </div>
          {timeText ? <span className="kanban-card-time tabular-nums" data-testid="kanban-card-time">{timeText}</span> : null}
        </div>
        <div className="kanban-card-title">{task.title}</div>
        {summary ? <p className="kanban-card-summary">{summary}</p> : null}
        {progress ? (
          <div className="kanban-progress" data-testid="kanban-card-progress">
            <div className="kanban-progress-head">
              <span>{hasChildren ? t('kanban.subtasksCount', { count: progress.total }) : t('kanban.progressLabel')}</span>
              <span className="font-code tabular-nums">
                {progress.done}/{progress.total}
              </span>
            </div>
            <div className="kanban-progress-track">
              <div
                className={cn(
                  'kanban-progress-fill',
                  task.status === 'done' && 'is-done',
                  task.status === 'blocked' && 'is-blocked',
                  task.status === 'review' && 'is-review',
                )}
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        ) : null}
      </Button>
      {parentTask ? (
        <Button
          type="button"
          density={density}
          variant="outline"
          size={isMobile ? 'sm' : 'xs'}
          className="kanban-parent-breadcrumb justify-start"
          data-testid="kanban-card-parent-breadcrumb"
          onClick={() => onSelectTask?.(kanbanTaskKey(parentTask))}
        >
          <CornerDownRight size={12} aria-hidden="true" />
          <span>{t('kanban.parentBreadcrumb', { title: parentTask.title })}</span>
        </Button>
      ) : null}
      {hasChildren ? (
        <div className="kanban-card-children" data-testid="kanban-card-children">
          <Button
            type="button"
            density={density}
            variant="ghost"
            size={isMobile ? 'sm' : 'xs'}
            fullWidth
            className="kanban-card-children-toggle justify-between"
            aria-expanded={childrenExpanded}
            data-testid="kanban-card-children-toggle"
            onClick={() => setChildrenExpanded((prev) => !prev)}
          >
            <span className="tabular-nums">
              {childrenExpanded
                ? t('kanban.collapseSubtasks')
                : `${t('kanban.expandSubtasks')} (${childTasks!.length})`}
            </span>
            {childrenExpanded ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
          </Button>
          {childrenExpanded ? (
            <div className="kanban-card-children-list">
              {childTasks!.map((child) => {
                const cKey = kanbanTaskKey(child);
                const cProf = resolveAssigneeProfile?.(child.gatewayId, child.assignee);
                const cName = cProf?.displayName || child.assignee;
                return (
                  <Button
                    key={cKey}
                    type="button"
                    density={density}
                    variant="outline"
                    size={isMobile ? 'sm' : 'xs'}
                    fullWidth
                    className="kanban-child-mini-row justify-start"
                    data-testid={`kanban-child-mini-${child.id}`}
                    onClick={() => onSelectTask?.(cKey)}
                  >
                    <span
                      className={cn(
                        'kanban-child-dot',
                        child.status === 'done' && 'is-done',
                        child.status === 'running' && 'is-running kanban-pulse',
                        child.status === 'review' && 'is-review',
                        child.status === 'blocked' && 'is-blocked',
                      )}
                      aria-hidden="true"
                    />
                    <span className="kanban-child-mini-title">{child.title}</span>
                    {child.assignee ? (
                      <BotMiniAvatar
                        id={cProf?.id ?? child.assignee}
                        label={cName || child.assignee}
                        avatar={cProf?.avatar}
                        size={14}
                      />
                    ) : null}
                  </Button>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="kanban-card-foot">
        <div className="kanban-owner">
          {showDeviceMeta && deviceName ? (
            <span data-testid="kanban-card-device-meta">
              <Server size={12} className="shrink-0" aria-hidden="true" />
              <span className="min-w-0 truncate">{deviceName}</span>
            </span>
          ) : null}
          <span>
            {task.assignee ? (
              <>
                <BotMiniAvatar
                  id={assigneeProfile?.id ?? task.assignee}
                  label={assigneeLabel || task.assignee}
                  avatar={assigneeProfile?.avatar}
                  size={16}
                />
                <span className="min-w-0 truncate">{assigneeLabel}</span>
              </>
            ) : (
              <>
                <Bot size={12} className="shrink-0" aria-hidden="true" />
                <span className="min-w-0 truncate">{t('kanban.unassigned')}</span>
              </>
            )}
          </span>
        </div>
        {actionNode}
      </div>
    </article>
  );
}
