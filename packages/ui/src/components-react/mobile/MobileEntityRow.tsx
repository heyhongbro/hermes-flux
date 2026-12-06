/**
 * 移动端统一会话/群聊/智能体列表行组件 (MobileEntityRow)
 *
 * 【设计意图 (Why)】
 *   严格遵守 UI 高度抽象与组件复用铁律：首屏智能体、群聊与普通会话全部共用单一列表行原语，
 *   确保高度、内边距、头像槽位、`surf-ribbon` 状态指示器与时间列排版 100% 一致。
 *   普通会话强制传入归属 Bot 头像（由 `mobileShellModel` 解析），群聊传入成员拼贴头像。
 *
 * 【约束与规则 (Rules)】
 *   - 无底部分割线、静息态纯平无背景框与发光边；
 *   - 右侧状态动画固定复用 `ActivityIndicator variant="surf-ribbon"`，运行态紧随状态文案；
 *   - 有活动状态时状态独占行尾，时间让位，避免“状态在时间左边”的挤叠。
 */

import * as React from 'react';
import { ActivityIndicator, type ActivityEntityKind } from '../primitives/ActivityIndicator.js';
import type { ActivityState, ActivityTransition, WaitingPromptReason } from '../leftRailModel.js';
import { EntityGatewayBadgePill } from '../RailEntityRow.js';
import type { RailEntityGatewayBadge } from '../../components/LeftRail/types.js';

export interface MobileEntityRowProps {
  kind: ActivityEntityKind;
  entityId: string;
  title: string;
  subtitle?: string;
  timeText?: string;
  avatarHtml: string;
  isActive: boolean;
  isPinned?: boolean;
  activityState: ActivityState;
  waitingReason?: WaitingPromptReason;
  activityTransition: ActivityTransition;
  activityTransitionToken?: number;
  gatewayBadge?: RailEntityGatewayBadge;
  gatewayOffline?: boolean;
  showRowSubtitle?: boolean;
  onSelect: () => void;
  onLongPress?: () => void;
}

const LONG_PRESS_MS = 480;
const MOVE_CANCEL_PX = 8;

export const MobileEntityRow = React.memo(function MobileEntityRow({
  kind,
  entityId,
  title,
  subtitle,
  timeText,
  avatarHtml,
  isActive,
  isPinned,
  activityState,
  waitingReason,
  activityTransition,
  activityTransitionToken,
  gatewayBadge,
  gatewayOffline,
  showRowSubtitle = true,
  onSelect,
  onLongPress,
}: MobileEntityRowProps): React.ReactElement {
  const isOffline = Boolean(gatewayOffline || gatewayBadge?.offline);
  const badgePill = gatewayBadge ? <EntityGatewayBadgePill badge={gatewayBadge} /> : null;
  const singleLine = !showRowSubtitle;
  // Why: 有活动状态时状态独占行尾，时间让位；已读行仍保留时间，与桌面 RailEntityRow 会话行同构。
  const hasActivityState = Boolean(activityState) && (activityState !== 'read' || activityTransition === 'just-completed');
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const startPosRef = React.useRef<{ x: number; y: number } | null>(null);
  const longPressedRef = React.useRef(false);

  const clearTimer = React.useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  React.useEffect(() => clearTimer, [clearTimer]);

  const handlePointerDown = (event: React.PointerEvent<HTMLButtonElement>): void => {
    if (!onLongPress) return;
    longPressedRef.current = false;
    startPosRef.current = { x: event.clientX, y: event.clientY };
    clearTimer();
    timerRef.current = setTimeout(() => {
      longPressedRef.current = true;
      timerRef.current = null;
      onLongPress();
    }, LONG_PRESS_MS);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLButtonElement>): void => {
    const start = startPosRef.current;
    if (!start || timerRef.current === null) return;
    const dx = Math.abs(event.clientX - start.x);
    const dy = Math.abs(event.clientY - start.y);
    if (dx > MOVE_CANCEL_PX || dy > MOVE_CANCEL_PX) {
      clearTimer();
    }
  };

  const handleClick = (): void => {
    if (longPressedRef.current) {
      longPressedRef.current = false;
      return;
    }
    onSelect();
  };

  const handleContextMenu = (event: React.MouseEvent<HTMLButtonElement>): void => {
    if (!onLongPress) return;
    event.preventDefault();
    clearTimer();
    onLongPress();
  };

  const rowClassName = [
    'm-entity-row',
    singleLine ? 'm-entity-row--single-line' : '',
    isOffline ? 'opacity-60' : '',
  ].filter(Boolean).join(' ');

  return (
    <button
      type="button"
      className={rowClassName}
      data-kind={kind}
      data-entity-id={entityId}
      data-active={isActive ? 'true' : 'false'}
      data-pinned={isPinned ? 'true' : 'false'}
      data-row-density={singleLine ? 'single-line' : 'detailed'}
      data-gateway-offline={isOffline ? 'true' : undefined}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={clearTimer}
      onPointerCancel={clearTimer}
      onContextMenu={handleContextMenu}
      onClick={handleClick}
    >
      <span
        className="m-entity-row__avatar"
        aria-hidden="true"
        dangerouslySetInnerHTML={{ __html: avatarHtml }}
      />
      <span className="m-entity-row__body">
        <span className="m-entity-row__top">
          <span className="m-entity-row__title">{title}</span>
          {singleLine && badgePill ? badgePill : null}
          <span className="m-entity-row__right">
            <ActivityIndicator
              state={activityState}
              waitingReason={waitingReason}
              transition={activityTransition}
              transitionToken={activityTransitionToken}
              placement="inline"
              entityKind={kind}
              variant="surf-ribbon"
              className="m-entity-row__indicator"
            />
            {timeText && !hasActivityState ? <time className="m-entity-row__time">{timeText}</time> : null}
          </span>
        </span>
        {!singleLine && (badgePill || subtitle) ? (
          <span className="flex min-w-0 items-center gap-1">
            {subtitle ? <span className="m-entity-row__subtitle min-w-0 flex-1">{subtitle}</span> : null}
            {/* 网关徽标贴 Row 2 右缘（与桌面 RailEntityRow 同构）：副标题 flex-1 占满左侧，徽标靠右。 */}
            {badgePill}
          </span>
        ) : null}
      </span>
    </button>
  );
});
