/**
 * 移动端检查舱「子代理 / 群聊成员」首屏面板 (MobileInspectorSubagentsPane)
 *
 * 【设计意图 (Why)】
 *   将桌面 SubagentStore 与群聊 memberActivity 同源接入移动端检查舱首栏：
 *   - 非群聊：运行中/排队中子代理置顶，已结束子代理折叠保留；复用 SubagentRow(density="mobile")。
 *   - 群聊：优先渲染实时 memberActivity（含阻塞态徽标），缺省回退至静态 groupMembers 列表。
 */

import * as React from 'react';
import { ChevronDown, Users } from 'lucide-react';
import { isSyntheticSubagentId } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { ActivityIndicator } from '../primitives/ActivityIndicator.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { EmptyState } from '../patterns/EmptyState.js';
import { SubagentRow } from '../status/SubagentRow.js';
import {
  formatSubagentTaskSubtitle,
  groupActivityMeta,
  partitionSubagentTasks,
  statusMetaForLifecycle,
} from '../status/statusFormatters.js';
import type { RightPodSnapshot } from '../status/types.js';

export interface MobileInspectorSubagentsPaneProps {
  focusKey: string;
  isGroup: boolean;
  statusSnapshot?: RightPodSnapshot | null;
  groupMembers: Array<{ name: string; displayName: string; avatar?: string }>;
  onOpenSubagent?: (subagentId: string) => void;
  onInterruptSubagent?: (subagentId: string) => void;
}

export function MobileInspectorSubagentsPane({
  focusKey,
  isGroup,
  statusSnapshot = null,
  groupMembers,
  onOpenSubagent,
  onInterruptSubagent,
}: MobileInspectorSubagentsPaneProps): React.ReactElement {
  const [terminalOverride, setTerminalOverride] = React.useState<boolean | null>(null);

  React.useEffect(() => {
    setTerminalOverride(null);
  }, [focusKey]);

  const { active, terminal } = React.useMemo(
    () => partitionSubagentTasks(statusSnapshot?.subagents ?? []),
    [statusSnapshot?.subagents],
  );

  if (isGroup) {
    const scope = statusSnapshot?.scope ?? null;
    const memberActivity = scope?.groupState?.memberActivity ?? [];
    if (memberActivity.length > 0) {
      return (
        <div className="m-subagents-pane" data-testid="mobile-inspector-members-pane">
          <div className="m-subagents-summary">
            <span className="m-subagents-summary__label">{t('statusPod.groupMembersHeading')}</span>
            {scope?.groupState?.blocked ? (
              <Badge size="status" variant="destructive">
                {t('statusPod.groupBlocked')}
              </Badge>
            ) : null}
          </div>
          {scope?.groupError ? (
            <div className="status-inline-warn" data-testid="mobile-group-error">
              {scope.groupError}
            </div>
          ) : null}
          <div className="m-subagents-list">
            {memberActivity.map((member) => {
              const meta = groupActivityMeta(member.status);
              const subtitle = member.tool
                ? member.tool
                : member.roundIndex !== null
                ? t('statusPod.groupRound', { round: String(member.roundIndex) })
                : undefined;
              return (
                <SubagentRow
                  key={member.memberId}
                  density="mobile"
                  variant="room_member"
                  title={member.displayName}
                  statusLabel={meta.label}
                  tone={meta.tone}
                  subtitle={subtitle}
                />
              );
            })}
          </div>
        </div>
      );
    }

    if (groupMembers.length === 0) {
      return (
        <EmptyState
          size="compact"
          data-testid="mobile-inspector-members-empty"
          title={t('mobile.inspector.emptyMembers')}
        />
      );
    }

    return (
      <div className="m-subagents-pane" data-testid="mobile-inspector-members-pane">
        {scope?.groupError ? (
          <div className="status-inline-warn" data-testid="mobile-group-error">
            {scope.groupError}
          </div>
        ) : null}
        {scope?.groupState ? (
          <div className="m-subagents-empty-hint">{t('statusPod.groupMembersEmpty')}</div>
        ) : null}
        <div className="m-inspector__cards">
          {groupMembers.map((member) => (
            <div key={member.name} className="m-inspector-card m-inspector-card--static">
              <Users size={16} className="m-inspector-card__icon" aria-hidden="true" />
              <span className="m-inspector-card__body">
                <span className="m-inspector-card__title">{member.displayName}</span>
                <span className="m-inspector-card__meta">{member.name}</span>
              </span>
            </div>
          ))}
        </div>
      </div>
    );
  }

  const totalCount = active.length + terminal.length;
  const hasRunning = active.some((task) => task.lifecycleStatus === 'running');
  const terminalExpanded = terminalOverride ?? active.length === 0;

  if (totalCount === 0) {
    return (
      <div className="m-subagents-pane" data-testid="mobile-subagents-pane">
        {statusSnapshot?.listSyncError ? (
          <div className="status-inline-warn" data-testid="mobile-subagents-sync-error">
            {statusSnapshot.listSyncError}
          </div>
        ) : null}
        <EmptyState
          size="compact"
          data-testid="mobile-subagents-empty"
          title={t('statusPod.subagentsEmpty')}
          description={t('mobile.inspector.emptySubagentsHint')}
        />
      </div>
    );
  }

  return (
    <div className="m-subagents-pane" data-testid="mobile-subagents-pane">
      <div className="m-subagents-summary" data-testid="mobile-subagents-summary">
        <span className="m-subagents-summary__label">
          {hasRunning ? (
            <ActivityIndicator
              state="running"
              placement="inline"
              entityKind="bot"
              variant="surf-ribbon"
            />
          ) : null}
          <span>
            {active.length > 0
              ? t('statusPod.subagentsSummaryBadge', {
                  active: String(active.length),
                  total: String(totalCount),
                })
              : t('statusPod.subagentsTotalBadge', { total: String(totalCount) })}
          </span>
        </span>
      </div>

      {statusSnapshot?.listSyncError ? (
        <div className="status-inline-warn" data-testid="mobile-subagents-sync-error">
          {statusSnapshot.listSyncError}
        </div>
      ) : null}

      {active.length > 0 ? (
        <section className="m-subagents-section" data-testid="mobile-subagents-active-section">
          <div className="m-subagents-section__title">{t('mobile.inspector.subagentsRunningHeading')}</div>
          <div className="m-subagents-list">
            {active.map((task) => {
              const meta = statusMetaForLifecycle(task.lifecycleStatus);
              const subtitle = formatSubagentTaskSubtitle(task, task.currentActionText || task.lastTool);
              const canInterrupt = Boolean(onInterruptSubagent) && !isSyntheticSubagentId(task.subagentId);
              return (
                <SubagentRow
                  key={task.subagentId}
                  density="mobile"
                  variant="active"
                  subagentId={task.subagentId}
                  title={task.goal || task.taskTitle || task.subagentId}
                  statusLabel={meta.label}
                  tone={meta.tone}
                  subtitle={subtitle}
                  interruptPending={Boolean(task.interruptPending)}
                  onInspect={onOpenSubagent ? () => onOpenSubagent(task.subagentId) : undefined}
                  onInterrupt={canInterrupt ? () => onInterruptSubagent?.(task.subagentId) : undefined}
                />
              );
            })}
          </div>
        </section>
      ) : null}

      {terminal.length > 0 ? (
        <section className="m-subagents-section" data-testid="mobile-subagents-terminal-section">
          <Button
            type="button"
            variant="ghost"
            density="mobile"
            fullWidth
            className="m-subagents-toggle justify-between px-1 py-0 text-aux font-semibold"
            data-testid="mobile-subagents-terminal-toggle"
            aria-expanded={terminalExpanded}
            onClick={() => setTerminalOverride(!terminalExpanded)}
          >
            <span>{t('mobile.inspector.subagentsCompletedHeading', { count: String(terminal.length) })}</span>
            <ChevronDown
              size={16}
              className="m-subagents-toggle__chevron"
              data-expanded={terminalExpanded ? 'true' : 'false'}
              aria-hidden="true"
            />
          </Button>
          {terminalExpanded ? (
            <div className="m-subagents-list">
              {terminal.map((task) => {
                const meta = statusMetaForLifecycle(task.lifecycleStatus);
                const subtitle = formatSubagentTaskSubtitle(task, task.error || task.summary || task.lastTool);
                return (
                  <SubagentRow
                    key={task.subagentId}
                    density="mobile"
                    variant="terminal"
                    subagentId={task.subagentId}
                    title={task.goal || task.taskTitle || task.subagentId}
                    statusLabel={meta.label}
                    tone={meta.tone}
                    subtitle={subtitle}
                    onInspect={onOpenSubagent ? () => onOpenSubagent(task.subagentId) : undefined}
                  />
                );
              })}
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
