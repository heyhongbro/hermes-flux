/**
 * 状态列表单行实体组件（单一可复用组件）
 *
 * 【设计意图 (Why)】
 *   运行中子 Agent、已结束子 Agent、群聊成员活跃共用极简单行几何：
 *   左图标点位 + 中单行标题 + 右侧极淡状态文字（运行中悬停显示中性停止键）。
 */

import * as React from 'react';
import {
  CheckCircle2,
  ChevronRight,
  Circle,
  Clock,
  Loader2,
  User,
  XCircle,
} from 'lucide-react';
import { t } from '../../i18n/index.js';
import { Badge, type BadgeProps } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';

export type SubagentRowVariant = 'active' | 'terminal' | 'room_member';
export type SubagentRowTone = 'running' | 'queued' | 'success' | 'danger' | 'muted';

export interface SubagentRowProps {
  variant: SubagentRowVariant;
  density?: 'desktop' | 'mobile';
  subagentId?: string;
  title: string;
  statusLabel: string;
  tone: SubagentRowTone;
  subtitle?: string;
  interruptPending?: boolean;
  onInspect?: () => void;
  onInterrupt?: () => void;
}

function badgeVariantForTone(tone: SubagentRowTone): BadgeProps['variant'] {
  switch (tone) {
    case 'running':
      return 'info';
    case 'queued':
      return 'default';
    case 'success':
      return 'success';
    case 'danger':
      return 'destructive';
    case 'muted':
    default:
      return 'secondary';
  }
}

function renderStatusGlyph(variant: SubagentRowVariant, tone: SubagentRowTone): React.ReactElement {
  if (variant === 'room_member') {
    return <User size={13} strokeWidth={1.8} />;
  }
  switch (tone) {
    case 'success':
      return <CheckCircle2 size={14} strokeWidth={1.85} />;
    case 'running':
      return <Loader2 size={14} strokeWidth={1.85} />;
    case 'queued':
      return <Clock size={14} strokeWidth={1.85} />;
    case 'danger':
      return <XCircle size={14} strokeWidth={1.85} />;
    default:
      return <Circle size={13} strokeWidth={1.8} />;
  }
}

export function SubagentRow({
  variant,
  density = 'desktop',
  subagentId,
  title,
  statusLabel,
  tone,
  subtitle,
  interruptPending = false,
  onInspect,
  onInterrupt,
}: SubagentRowProps): React.ReactElement {
  const interactive = Boolean(onInspect) && variant !== 'room_member';
  const rowTooltip = subtitle ? `${title} · ${subtitle}` : title;
  const interruptLabel = interruptPending ? t('statusPod.interrupting') : t('statusPod.interrupt');

  if (density === 'mobile') {
    const mobileContent = (
      <>
        <span className="sp-agent-status-icon" data-tone={tone} aria-hidden="true">
          {renderStatusGlyph(variant, tone)}
        </span>
        <span className="sp-agent-mobile-body">
          <span className="sp-agent-mobile-head">
            <span className="sp-agent-mobile-title">{title}</span>
            <Badge size="status" variant={badgeVariantForTone(tone)} className="shrink-0 whitespace-nowrap">
              {statusLabel}
            </Badge>
          </span>
          {subtitle ? <span className="sp-agent-mobile-sub">{subtitle}</span> : null}
        </span>
        {interactive ? <ChevronRight className="status-row__chevron" size={16} aria-hidden="true" /> : null}
      </>
    );

    return (
      <div
        className="sp-agent-row sp-agent-row--mobile status-row"
        data-density="mobile"
        data-variant={variant}
        data-tone={tone}
        data-subagent-id={subagentId ?? ''}
      >
        {interactive ? (
          <Button
            type="button"
            variant="ghost"
            density="mobile"
            fullWidth
            className="status-row__main status-row__main--mobile h-auto justify-start rounded-none border-0 p-3 text-left font-normal tracking-normal"
            onClick={onInspect}
            title={rowTooltip}
          >
            {mobileContent}
          </Button>
        ) : (
          <div className="status-row__main status-row__main--mobile status-row__main--readonly" title={rowTooltip}>
            {mobileContent}
          </div>
        )}
        {variant === 'active' && onInterrupt ? (
          <div className="sp-agent-mobile-actions">
            <Button
              type="button"
              variant="outline"
              size="sm"
              density="mobile"
              className="shrink-0 whitespace-nowrap font-normal"
              disabled={interruptPending}
              data-testid="subagent-row-interrupt-btn"
              aria-label={interruptLabel}
              onClick={(event) => {
                event.stopPropagation();
                onInterrupt();
              }}
            >
              {interruptLabel}
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  const stateClass =
    tone === 'running' || tone === 'queued'
      ? 'sp-agent-state sp-agent-state--running'
      : 'sp-agent-state';

  const innerContent = (
    <>
      <span className="sp-agent-status-icon" data-tone={tone} aria-hidden="true">
        {renderStatusGlyph(variant, tone)}
      </span>
      <span className="sp-agent-text">
        <span className="sp-agent-goal">{title}</span>
        {subtitle ? <span className="sp-agent-sub">{subtitle}</span> : null}
      </span>
      <span className={stateClass} data-tone={tone}>
        {statusLabel}
      </span>
    </>
  );

  return (
    <div
      className="sp-agent-row status-row"
      data-variant={variant}
      data-tone={tone}
      data-subagent-id={subagentId ?? ''}
    >
      {interactive ? (
        <button
          type="button"
          className="status-row__main"
          onClick={onInspect}
          title={rowTooltip}
        >
          {innerContent}
          <ChevronRight className="status-row__chevron" size={14} aria-hidden="true" />
        </button>
      ) : (
        <div className="status-row__main status-row__main--readonly" title={rowTooltip}>
          {innerContent}
        </div>
      )}

      {variant === 'active' && onInterrupt ? (
        <button
          type="button"
          className="sp-stop-mini status-row__interrupt"
          disabled={interruptPending}
          onClick={(event) => {
            event.stopPropagation();
            onInterrupt();
          }}
          title={interruptPending ? t('statusPod.interrupting') : t('statusPod.interrupt')}
          aria-label={interruptPending ? t('statusPod.interrupting') : t('statusPod.interrupt')}
        >
          <span className="sp-stop-mini__glyph" aria-hidden="true">
            <svg width="7" height="7" viewBox="0 0 12 12" fill="currentColor">
              <rect x="2" y="2" width="8" height="8" rx="1.5" />
            </svg>
          </span>
        </button>
      ) : null}
    </div>
  );
}
