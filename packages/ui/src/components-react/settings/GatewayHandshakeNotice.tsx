import * as React from 'react';
import { AlertTriangle, ShieldAlert } from 'lucide-react';
import type { WsHandshakeRejectionDecision } from '@hermes-flux/core';
import { formatWsHandshakeRejection } from '../../i18n/gatewayFeedback.js';
import { cn } from '../../lib/utils.js';
import { Surface } from '../primitives/Surface.js';

/**
 * 网关 WebSocket 握手拒连本地化诊断提示卡片（Flux Design System 2.0）。
 *
 * 【设计意图 (Why)】
 *   将 `GatewayConnectionPool` 产出的结构化 `WsHandshakeRejectionDecision`
 *   渲染为本地化恢复指引，严禁向用户暴露原始 `WS_*` 错误码或主机 URL，
 *   确保 Origin 拒连不诱导粘贴凭证、回环缺启动凭证不诱导密码登录，并保留草稿。
 */
export interface GatewayHandshakeNoticeProps {
  readonly gatewayId: string;
  readonly decision: WsHandshakeRejectionDecision;
  readonly compact?: boolean;
  readonly embedded?: boolean;
  readonly className?: string;
}

export function GatewayHandshakeNotice({
  gatewayId,
  decision,
  compact = false,
  embedded = false,
  className,
}: GatewayHandshakeNoticeProps): React.ReactElement | null {
  const copy = formatWsHandshakeRejection(decision);
  if (!copy) return null;
  const isOrigin = decision.cause === 'origin-rejected';
  const iconEl = isOrigin ? (
    <ShieldAlert size={15} aria-hidden="true" className="mt-1 shrink-0 text-warning" />
  ) : (
    <AlertTriangle size={15} aria-hidden="true" className="mt-1 shrink-0 text-warning" />
  );
  const bodyEl = (
    <>
      {iconEl}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-caption font-medium text-foreground">{copy.title}</span>
        <p className="text-caption leading-relaxed text-secondary-foreground break-words">
          {copy.hint}
        </p>
      </div>
    </>
  );

  if (embedded) {
    return (
      <div
        role="alert"
        data-testid={`gateway-handshake-notice-${gatewayId}`}
        data-handshake-cause={decision.cause}
        data-embedded="true"
        className={cn(
          'flex items-start gap-2 border-t border-border-subtle',
          compact ? 'px-4 py-3' : 'py-3',
          className,
        )}
      >
        {bodyEl}
      </div>
    );
  }

  return (
    <Surface
      level="card"
      padding="none"
      bordered
      specular={false}
      role="alert"
      data-testid={`gateway-handshake-notice-${gatewayId}`}
      data-handshake-cause={decision.cause}
      className={cn(
        'flex items-start gap-2',
        compact ? 'px-2 py-2' : 'px-3 py-3',
        className,
      )}
    >
      {bodyEl}
    </Surface>
  );
}
