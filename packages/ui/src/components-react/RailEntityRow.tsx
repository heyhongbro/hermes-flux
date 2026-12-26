/**
 * 左轨共享实体行与身份展示组件 (RailEntityRow / Avatar / CollageAvatar / RowTime / RenameGroup)。
 *
 * 【设计意图 (Why)】
 *   经典双轨左轨（LeftRail）与单栏分组左轨（GroupedLeftRail）以及新建会话弹窗共用同一套
 *   实体行、头像、拼贴头像、紧凑时间与群聊行内重命名组件，彻底消灭同构 JSX 重复，确保全端尺寸、
 *   间距、字体与交互反馈 100% 同源。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 若双轨与分组模式各自维护一份实体行实现，很快会出现 active 底色、字重、时间右缘间距与骨架高度漂移；
 *   2. 圆形头像仅在明确传 `shape="circle"` 时启用（用于分组列表对标移动端首页质感与弹窗英雄区），
 *      经典双轨主工位卡保持既有 `'rounded'`（8px）形态不变，避免破坏既有回归基线。
 *
 * 【约束与规则 (Rules)】
 *   1. 尺寸与间距以普通会话为基准（min-h-12, px-2, py-1, gap-2）；
 *   2. 严格复用 primitives（Button / Input / Skeleton / ActivityIndicator），禁止自造样式轮子；
 *   3. 时间与摘要均为纯展示，禁止在渲染热路径引入 Intl。
 */

import * as React from 'react';
import { Check, RotateCcw, WifiOff } from 'lucide-react';
import { deriveGatewayTintIndex } from '@hermes-flux/core';
import { t } from '../i18n/index.js';
import { cn } from '../lib/utils.js';
import { renderBotAvatar, renderGroupCollageAvatar } from '../utils/botAvatar.js';
import { Button } from './primitives/Button.js';
import { Input } from './primitives/Input.js';
import { Skeleton } from './primitives/Skeleton.js';
import { Tooltip } from './primitives/Tooltip.js';
import { ActivityIndicator, type ActivityEntityKind } from './primitives/ActivityIndicator.js';
import type { ActivityIndicatorVariant } from '../tokens/activityIndicator.js';
import type { RailEntityGatewayBadge } from '../components/LeftRail/types.js';
import {
  formatLeftRailTime,
  type ActivityTransition,
  type LeftRailProfile,
  type LeftRailSession,
} from './leftRailModel.js';

/** 头像只复用既有资产管线（真实 <img> / 几何图腾 SVG），避免第二套身份渲染分叉。 */
export function Avatar({
  profile,
  size,
  shape = 'rounded',
}: {
  profile: Pick<LeftRailProfile, 'name' | 'displayName' | 'avatar'>;
  size: number | string;
  shape?: 'rounded' | 'circle';
}): React.ReactElement {
  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0"
      dangerouslySetInnerHTML={{
        __html: renderBotAvatar(profile.name, profile.displayName, profile.avatar, size, shape),
      }}
    />
  );
}

/**
 * 群聊拼图头像。
 * 【设计意图】群聊没有单一身份，多人拼贴是它唯一可辨识的视觉签名，必须与其它行区分开。
 * 【约束与规则】资产管线复用 botAvatar 的单一实现，组件内不自造第二套头像逻辑。
 */
export function CollageAvatar({
  members,
  profiles,
  size,
  gatewayId,
}: {
  members: string[];
  profiles: LeftRailProfile[];
  size: number;
  gatewayId?: string;
}): React.ReactElement {
  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0"
      dangerouslySetInnerHTML={{ __html: renderGroupCollageAvatar(members, profiles, size, gatewayId) }}
    />
  );
}

/**
 * 行内时间。
 * 【设计意图】优先展示上游已经格式化好的时间串（core 的 syncBotProfiles 产出 lastTime，
 *   壳层 fetchSessions 产出 time），只有在完全没有字符串时才用本地紧凑格式兜底。
 * 【约束与规则】时间是纯展示，禁止在这里做 Intl 或时区换算。
 */
export function RowTime({
  timestamp,
  fallback,
}: {
  timestamp?: number;
  fallback?: string;
}): React.ReactElement | null {
  const formatted = formatLeftRailTime(timestamp);
  const value = formatted || (fallback || '').trim();
  if (!value) return null;
  let iso: string | undefined;
  if (typeof timestamp === 'number' && Number.isFinite(timestamp) && timestamp !== 0) {
    const ms = timestamp > 1e11 ? timestamp : timestamp * 1000;
    const parsed = new Date(ms);
    if (Number.isFinite(parsed.getTime())) {
      iso = parsed.toISOString();
    }
  }
  return (
    <time className="shrink-0 font-code text-caption text-muted-foreground tabular-nums" dateTime={iso}>
      {value}
    </time>
  );
}

export interface RailRowHoverAction {
  label: string;
  ariaLabel: string;
  icon: 'done' | 'restore';
  onAction: () => void;
}

export interface RailEntityRowProps {
  className?: string;
  active: boolean;
  compact?: boolean;
  /** 单行清爽模式：隐藏第二行副标题并将行高收敛为 40px（`min-h-10`）；已完成行（`compact`）仍维持 32px（`min-h-8`）。 */
  hideSubtitle?: boolean;
  avatar?: React.ReactNode;
  title: string;
  subtitle?: string;
  timestamp?: number;
  timeFallback?: string;
  activityState?: LeftRailSession['activityState'];
  waitingReason?: LeftRailSession['waitingReason'];
  activityTransition?: ActivityTransition;
  activityTransitionToken?: number;
  entityKind?: ActivityEntityKind;
  activityVariant?: ActivityIndicatorVariant;
  titleAttr?: string;
  /** 多网关次级来源短标签（仅多网关模式且开启显示开关时传入；非紧凑行落在 Row 2 右缘）。 */
  gatewayBadge?: RailEntityGatewayBadge;
  /** 网关离线状态（即使隐藏网关来源徽标，离线行仍保持柔和降透明）。 */
  gatewayOffline?: boolean;
  /** 骨架占位行：loading 时禁用点击、不渲染时间与活动点，仅保留头像槽位与两条占位条。 */
  loading?: boolean;
  /** 骨架行的 data-skeleton 标记（仅 loading 时输出），供探针区分会话行与主工位卡。 */
  skeletonSlot?: string;
  hoverAction?: RailRowHoverAction;
  onClick?: () => void;
  onContextMenu?: (event: React.MouseEvent) => void;
  dataAttributes?: Record<string, string>;
}

/**
 * 网关标识六档色的消费面（静态字面量，禁止模板拼接）。
 *
 * 【设计意图 (Why)】`var(--flux-gw-tint-${n})` 动态拼接会让 ghost-token 门禁把变量名
 *   截断成 `var(--flux-gw-tint-` 而无法核对"引用面 ⊆ 定义面"，只能报偏差登记；
 *   写成六个完整字面量后门禁可逐个解析，引用面与 styles.css 定义面一一对应可审计。
 * 【约束与规则 (Rules)】下标必须与 core 的 deriveGatewayTintIndex 返回值 +1 对齐；
 *   色值真值唯一面在 styles.css 的 --flux-gw-tint-1..6，本数组只准引用、不准定义色值。
 */
const GATEWAY_TINT_COLORS = [
  'var(--flux-gw-tint-1)',
  'var(--flux-gw-tint-2)',
  'var(--flux-gw-tint-3)',
  'var(--flux-gw-tint-4)',
  'var(--flux-gw-tint-5)',
  'var(--flux-gw-tint-6)',
] as const;

/**
 * 统一实体来源短标签微标：桌面侧栏与移动端实体行共用。
 *
 * 默认使用彩点与名称。新建会话的名称旁标共用同一网关色，用浅底区分网关与 Agent 名。
 * 【约束与规则 (Rules)】
 *   1. 网关色只经 GATEWAY_TINT_COLORS 引用，标签文字随主题前景色调整对比度；
 *   2. `data-gateway-badge` 属性必须保留——测试与探针按它定位徽标；
 *   3. 离线仍用 WifiOff 图标 + 行级 opacity-60 表达，禁止拼接 "(离线)" 文案。
 */
export function EntityGatewayBadgePill({
  badge,
  className,
  variant = 'dot',
}: {
  badge: RailEntityGatewayBadge;
  className?: string;
  variant?: 'dot' | 'tag';
}): React.ReactElement {
  const tint = GATEWAY_TINT_COLORS[deriveGatewayTintIndex(badge.label)];
  const tag = variant === 'tag';
  return (
    <span
      data-gateway-badge={badge.label}
      title={tag ? badge.label : undefined}
      className={cn('inline-flex shrink-0 items-center gap-1', tag
        ? 'max-w-2/5 rounded-card px-2 text-caption font-medium leading-5'
        : 'max-w-28 text-micro text-muted-foreground', className)}
      style={tag ? {
        backgroundColor: `color-mix(in srgb, ${tint} 10%, transparent)`,
        color: `color-mix(in srgb, ${tint} 75%, var(--foreground))`,
      } : undefined}
    >
      {badge.offline ? (
        <WifiOff size={10} strokeWidth={2} className="shrink-0 text-muted-foreground" aria-hidden="true" />
      ) : tag ? null : (
        <span
          className="shrink-0 rounded-full"
          style={{ width: '6px', height: '6px', backgroundColor: tint }}
          aria-hidden="true"
        />
      )}
      <span className="truncate">{badge.label}</span>
    </span>
  );
}

/**
 * 左侧实体行通用组件 (RailEntityRow)。
 * 【设计意图】普通会话、群聊会话与 Agent 主工位卡片（双轨/分组双模式）共用唯一行容器，
 *   消除同构代码与尺寸/间距漂移。
 */
export function RailEntityRow({
  className = '',
  active,
  compact,
  hideSubtitle = false,
  avatar,
  title,
  subtitle,
  timestamp,
  timeFallback,
  activityState,
  waitingReason,
  activityTransition,
  activityTransitionToken,
  entityKind,
  activityVariant,
  titleAttr,
  gatewayBadge,
  gatewayOffline,
  loading = false,
  skeletonSlot = 'session',
  hoverAction,
  onClick,
  onContextMenu,
  dataAttributes,
}: RailEntityRowProps): React.ReactElement {
  const isOffline = Boolean(gatewayOffline || gatewayBadge?.offline);
  const badgePill = gatewayBadge ? <EntityGatewayBadgePill badge={gatewayBadge} /> : null;
  const singleLine = Boolean(compact || hideSubtitle);
  const hasSecondRow = !singleLine && Boolean(badgePill || subtitle);
  const hasHoverAction = Boolean(hoverAction) && !loading;
  const hoverPositionClass = hasSecondRow ? 'top-1' : 'top-1/2 -translate-y-1/2';
  const rowMinHeightClass = compact ? 'min-h-8' : hideSubtitle ? 'min-h-10' : 'min-h-12';
  // Why: 行尾只留一个信息——有活动状态时状态独占右缘、时间让位，避免"状态在时间左边"的挤叠。
  //       会话、群聊与 Bot 行（含主工位卡）统一遵守，已读行仍显示时间。
  const hideTimeForActivity = Boolean(activityState) && (activityState !== 'read' || activityTransition === 'just-completed');
  const activityIndicator = (
    <ActivityIndicator
      state={activityState}
      waitingReason={waitingReason}
      transition={activityTransition}
      transitionToken={activityTransitionToken}
      placement="inline"
      entityKind={entityKind}
      variant={activityVariant}
    />
  );

  const mainButton = (
    <button
      type="button"
      disabled={loading}
      aria-busy={loading}
      className={`${className} ${hasHoverAction ? '' : 'group '}relative flex w-full items-center gap-2 rounded-card px-2 py-1 text-left transition-colors duration-150 ${rowMinHeightClass} ${
        loading
          ? ''
          : active
            ? 'active bg-card-active text-foreground'
            : hasHoverAction
              ? 'group-hover:bg-card-hover/80 text-secondary-foreground group-hover:text-foreground'
              : 'hover:bg-card-hover/80 text-secondary-foreground hover:text-foreground'
      }${!loading && isOffline ? ' opacity-60' : ''}`}
      title={titleAttr}
      onClick={loading ? undefined : onClick}
      onContextMenu={loading ? undefined : onContextMenu}
      {...(hideSubtitle && !compact ? { 'data-single-line': 'true' } : {})}
      {...(loading
        ? { 'data-skeleton': skeletonSlot }
        : {
            'data-entity-row': entityKind || 'entity',
            ...(isOffline ? { 'data-gateway-offline': 'true' } : {}),
            ...(dataAttributes || {}),
          })}
    >
      {avatar && <span aria-hidden="true" className="shrink-0 flex items-center justify-center">{avatar}</span>}
      {loading ? (
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          {/* h-5 / h-4 对齐真实行的 text-body(20px) 与 text-aux(18px) 行盒，骨架→真实行不跳动。 */}
          <Skeleton className="h-5 w-2/3 rounded-full" />
          {!singleLine ? <Skeleton className="h-4 w-1/2 rounded-full" /> : null}
        </span>
      ) : (
        <span className="flux-rail-entity-col flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1">
              <span className="truncate text-body font-medium text-foreground">{title}</span>
            </span>
            <span className="ml-auto flex shrink-0 items-center gap-1">
              {hideTimeForActivity && hoverAction ? (
                <span className="group-hover:invisible group-focus-within:invisible">{activityIndicator}</span>
              ) : (
                activityIndicator
              )}
              {hideTimeForActivity ? null : hoverAction ? (
                <span className="group-hover:invisible group-focus-within:invisible">
                  <RowTime timestamp={timestamp} fallback={timeFallback} />
                </span>
              ) : (
                <RowTime timestamp={timestamp} fallback={timeFallback} />
              )}
              {/* 单行/紧凑行无 Row 2，网关徽标回落到 Row 1 行尾（时间/状态右侧），与双行行"徽标贴右缘"语义一致。 */}
              {singleLine && badgePill ? (
                hoverAction ? (
                  <span className="group-hover:invisible group-focus-within:invisible">{badgePill}</span>
                ) : (
                  badgePill
                )
              ) : null}
            </span>
          </span>
          {!singleLine && (badgePill || subtitle) && (
            <span className="flex min-w-0 items-center gap-1">
              {subtitle ? (
                <span className="min-w-0 flex-1 truncate text-aux font-normal text-muted-foreground/90">
                  {subtitle}
                </span>
              ) : null}
              {/* 顶部 size-6 图标仅锚定在 Row 1 右缘，不会遮挡 Row 2 副标题与多网关徽标。 */}
              {badgePill}
            </span>
          )}
        </span>
      )}
    </button>
  );

  if (loading || !hoverAction) {
    return mainButton;
  }

  return (
    <div className="group relative flex w-full items-center" data-entity-row={entityKind || 'entity'}>
      {mainButton}
      <Tooltip content={hoverAction.label} placement="top">
        <button
          type="button"
          data-row-hover-action={hoverAction.icon}
          aria-label={hoverAction.ariaLabel}
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          onClick={(event) => {
            event.stopPropagation();
            hoverAction.onAction();
          }}
          className={`flux-row-hover-action pointer-events-none absolute right-2 ${hoverPositionClass} z-10 inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-card text-muted-foreground opacity-0 transition-opacity duration-150 hover:bg-interactive-active hover:text-foreground group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring after:absolute after:-inset-1 after:content-['']`}
        >
          {hoverAction.icon === 'done' ? (
            <Check size={14} strokeWidth={2.2} aria-hidden="true" />
          ) : (
            <RotateCcw size={13} strokeWidth={2.2} aria-hidden="true" />
          )}
        </button>
      </Tooltip>
    </div>
  );
}

/** 群聊行内重命名受控表单（双轨与分组模式复用同一交互与 ID 契约）。 */
export function RenameGroup({
  initialName,
  roomId,
  onConfirm,
  onCancel,
}: {
  initialName: string;
  roomId: string;
  onConfirm: (name: string) => void;
  onCancel: () => void;
}): React.ReactElement {
  const [value, setValue] = React.useState(initialName);
  return (
    <form
      className="flex min-w-0 flex-1 items-center gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        onConfirm(value.trim());
      }}
    >
      <Input
        id={`rail-group-rename-input-${roomId}`}
        size="xs"
        className="rail-group-rename-input min-w-0 flex-1 rounded-inner border-primary bg-panel"
        value={value}
        onChange={(event) => setValue(event.currentTarget.value)}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            onCancel();
          }
        }}
        autoFocus
      />
      <Button
        type="submit"
        size="xs"
        className="btn-confirm-group-rename rounded-inner"
        title={t('common.confirm')}
      >
        {t('common.confirm')}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="btn-cancel-group-rename rounded-inner text-muted-foreground"
        title={t('common.cancel')}
        onClick={onCancel}
      >
        {t('common.cancel')}
      </Button>
    </form>
  );
}
