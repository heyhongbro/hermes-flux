import * as React from 'react';
import { t, type I18nKey } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import type { ActivityState, ActivityTransition, WaitingPromptReason } from '../../components/LeftRail/types.js';
import {
  DEFAULT_ACTIVITY_INDICATOR_VARIANT,
  POINT_CLOUD_SPECS,
  getPointCloudSpec,
  type ActivityIndicatorVariant,
} from '../../tokens/activityIndicator.js';

export type ActivityIndicatorPlacement = 'inline' | 'corner';

export type ActivityEntityKind = 'session' | 'bot' | 'group';

export interface ActivityIndicatorProps {
  state?: ActivityState;
  waitingReason?: WaitingPromptReason;
  transition?: ActivityTransition;
  transitionToken?: number;
  placement?: ActivityIndicatorPlacement;
  entityKind?: ActivityEntityKind;
  variant?: ActivityIndicatorVariant;
  className?: string;
  title?: string;
}

const RUNNING_STATUS_KEY_BY_KIND: Readonly<Record<ActivityEntityKind, I18nKey>> = {
  session: 'rail.activityStatusRunning',
  bot: 'rail.activityStatusThinking',
  group: 'rail.activityStatusCollaborating',
};

const WAITING_STATUS_KEY_BY_REASON: Readonly<Record<WaitingPromptReason, I18nKey>> = {
  clarify: 'rail.activityStatusWaitingReply',
  approval: 'rail.activityStatusWaitingApproval',
  credential: 'rail.activityStatusWaitingCredential',
  connection: 'rail.activityStatusWaitingConnection',
  confirm: 'rail.activityStatusWaitingConfirm',
};

const CORNER_DOT_BASE_CLASS = 'absolute right-0 top-0 inline-flex size-2 items-center justify-center rounded-full ring-2 ring-sidebar';

/**
 * 统一三态活动指示器原语 (ActivityIndicator)。
 *
 * 设计意图 (Why)：
 *   微轨头像角标（corner）保持高对比圆点（深色亮白 / 浅色蓝），抽屉列表行（inline）
 *   采用 3 套 30×16 旗舰极细星尘 3D 透视点云装置（极光绸浪 / 霍普夫星环 / 莫比乌斯星带，
 *   预烘焙关键帧驱动），同时匹配轻盈 11px 状态词。
 *
 * 防范的历史坑 (Pitfall)：
 *   1. 抽屉重挂载时静态 unread 不可播放跃迁动画，必须由 `transition === 'just-completed'` 门控；
 *   2. 普通会话行强制零 `<svg>`，所有粒子均由语义 `<span>` / `<i>` + GPU `transform/opacity` 实现；
 *   3. 聚焦实体收敛到 `read` 时，仅 `just-completed` 窗口渲染独立 `.activity-settle-fade` 节点。
 *
 * 约束与规则 (Rules)：
 *   - 静态/普通 `read` 态与 `undefined` 严格返回 `null`；
 *   - 禁止出现硬编码色值、原生调色板类名或硬编码中文文案；
 *   - 外层画布类名（.flux-pc-canvas / .flux-motif-*）与 tailwind-entry.css 预览 zoom 契约同源。
 */
export function ActivityIndicator({
  state,
  waitingReason,
  transition = 'none',
  transitionToken,
  placement = 'inline',
  entityKind = 'session',
  variant = DEFAULT_ACTIVITY_INDICATOR_VARIANT,
  className,
  title,
}: ActivityIndicatorProps): React.ReactElement | null {
  if (!state || state === 'read') {
    if (state === 'read' && transition === 'just-completed') {
      if (placement === 'corner') {
        return (
          <span
            key={`settle-${transitionToken ?? 0}`}
            aria-hidden="true"
            className={cn(
              'activity-settle-fade flux-activity-dot flux-activity-dot--settle',
              CORNER_DOT_BASE_CLASS,
              className,
            )}
            data-status="read"
            data-transition="just-completed"
            data-placement="corner"
            data-variant={variant}
          />
        );
      }

      return (
        <span
          key={`settle-${transitionToken ?? 0}`}
          aria-hidden="true"
          className={cn('activity-settle-fade flux-cloud-settle', `flux-variant-${variant}`, className)}
          data-status="read"
          data-transition="just-completed"
          data-placement="inline"
          data-variant={variant}
        >
          <span className="flux-cloud-canvas flux-cloud-canvas--settle">
            <span className="flux-cloud-settle-stream flux-cloud-settle-stream--top" />
            <span className="flux-cloud-settle-stream flux-cloud-settle-stream--mid" />
            <span className="flux-cloud-settle-stream flux-cloud-settle-stream--low" />
          </span>
        </span>
      );
    }
    return null;
  }

  const isWaiting = state === 'waiting';
  const isRunning = state === 'running';
  const resolvedLabel = title ?? t(isWaiting ? 'rail.activityWaiting' : isRunning ? 'rail.activityRunning' : 'rail.activityUnread');
  const effectiveTransition: ActivityTransition = transition ?? 'none';

  if (placement === 'corner') {
    if (isWaiting) {
      return (
        <span
          className={cn(
            'activity-waiting-indicator flux-activity-dot flux-activity-dot--waiting',
            CORNER_DOT_BASE_CLASS,
            className,
          )}
          data-status="waiting"
          data-waiting-reason={waitingReason || ''}
          data-placement="corner"
          data-variant={variant}
          title={resolvedLabel}
          aria-label={resolvedLabel}
          role="status"
          aria-live="off"
        />
      );
    }

    if (isRunning) {
      return (
        <span
          className={cn(
            'activity-pulse-indicator flux-activity-dot flux-activity-dot--running',
            CORNER_DOT_BASE_CLASS,
            className,
          )}
          data-status="running"
          data-placement="corner"
          data-variant={variant}
          title={resolvedLabel}
          aria-label={resolvedLabel}
          role="status"
          aria-live="off"
        />
      );
    }

    return (
      <span
        key={effectiveTransition === 'just-completed' ? `unread-${transitionToken ?? 0}` : 'unread-static'}
        className={cn(
          'activity-unread-badge flux-activity-dot flux-activity-dot--unread',
          CORNER_DOT_BASE_CLASS,
          className,
        )}
        data-status="unread"
        data-transition={effectiveTransition}
        data-placement="corner"
        data-variant={variant}
        title={resolvedLabel}
        aria-label={resolvedLabel}
        role="status"
        aria-live="off"
      />
    );
  }

  const renderMotifContent = (running: boolean) => {
    const pcSpec = getPointCloudSpec(variant) ?? POINT_CLOUD_SPECS[0];
    if (running) {
      return (
        <span
          className={cn(`flux-motif-${pcSpec.id}`, 'flux-pc-canvas', 'flux-pc-canvas--wide')}
          aria-hidden="true"
        >
          {Array.from({ length: pcSpec.dotCount }, (_, idx) => (
            <i key={idx} className={`flux-pc-dot flux-pc-${pcSpec.code}-${idx}`} />
          ))}
        </span>
      );
    }
    return (
      <span className={`flux-motif-${pcSpec.id} flux-motif-${pcSpec.id}--done flux-pc-done`} aria-hidden="true">
        {effectiveTransition === 'just-completed' && <span className="flux-cloud-ripple" />}
        <span className="flux-pc-done-ring">
          <i className="flux-pc-done-tick" />
        </span>
        <i className="flux-pc-done-spark flux-pc-done-spark--a" />
        <i className="flux-pc-done-spark flux-pc-done-spark--b" />
        <i className="flux-pc-done-spark flux-pc-done-spark--c" />
      </span>
    );
  };

  if (isWaiting) {
    const waitKey: I18nKey = waitingReason
      ? WAITING_STATUS_KEY_BY_REASON[waitingReason]
      : 'rail.activityStatusWaiting';
    const waitWord = t(waitKey);
    return (
      <span
        className={cn(
          'activity-waiting-indicator flux-cloud-indicator flux-cloud-indicator--waiting inline-flex items-center gap-1 shrink-0 pointer-events-none',
          `flux-variant-${variant}`,
          className,
        )}
        data-status="waiting"
        data-waiting-reason={waitingReason || ''}
        data-placement="inline"
        data-variant={variant}
        title={resolvedLabel}
        aria-label={resolvedLabel}
        role="status"
        aria-live="off"
      >
        <span className="flux-waiting-glyph" aria-hidden="true" />
        <span className="flux-cloud-label flux-cloud-label--waiting">{waitWord}</span>
      </span>
    );
  }

  if (isRunning) {
    const statusWord = t(RUNNING_STATUS_KEY_BY_KIND[entityKind]);
    return (
      <span
        className={cn(
          'activity-pulse-indicator flux-cloud-indicator flux-cloud-indicator--running inline-flex items-center gap-1 shrink-0 pointer-events-none',
          `flux-variant-${variant}`,
          className,
        )}
        data-status="running"
        data-placement="inline"
        data-variant={variant}
        title={resolvedLabel}
        aria-label={resolvedLabel}
        role="status"
        aria-live="off"
      >
        {renderMotifContent(true)}
        <span className="flux-cloud-label flux-cloud-label--running">{statusWord}</span>
      </span>
    );
  }

  const unreadKey = effectiveTransition === 'just-completed'
    ? `unread-${transitionToken ?? 0}`
    : 'unread-static';

  return (
    <span
      key={unreadKey}
      className={cn(
        'activity-unread-badge flux-cloud-indicator flux-cloud-indicator--unread inline-flex items-center gap-1 shrink-0 pointer-events-none',
        `flux-variant-${variant}`,
        className,
      )}
      data-status="unread"
      data-transition={effectiveTransition}
      data-placement="inline"
      data-variant={variant}
      title={resolvedLabel}
      aria-label={resolvedLabel}
      role="status"
      aria-live="off"
    >
      {renderMotifContent(false)}
      <span className="flux-cloud-label flux-cloud-label--done">{t('rail.activityStatusDone')}</span>
    </span>
  );
}
