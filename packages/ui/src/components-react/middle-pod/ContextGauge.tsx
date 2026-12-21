import * as React from 'react';
import { t } from '../../i18n/index.js';
import type { ContextGaugeUsage } from '../../lib/middlePodHelpers.js';

export interface ContextGaugeProps {
  usage?: ContextGaugeUsage;
}

/**
 * 上下文窗口水位监控计（<70% 暗银灰，70–90% 琥珀暖金，>=90% 高对比高亮）。
 */
export function ContextGauge({ usage }: ContextGaugeProps): React.ReactElement | null {
  if (!usage || !usage.max || usage.max <= 0) return null;
  const percent = Math.min(100, Math.max(0, Math.round(usage.percent ?? (usage.used / usage.max) * 100)));
  const formatTokens = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(0)}k` : `${n}`);

  let colorVar = 'var(--muted-foreground)';
  let bgVar = 'var(--panel)';
  if (percent >= 90) {
    colorVar = 'var(--foreground)';
    bgVar = 'var(--card-active)';
  } else if (percent >= 70) {
    colorVar = 'var(--warning)';
    bgVar = 'var(--primary-subtle)';
  }

  return (
    <div
      className="context-gauge-badge"
      title={`${t('chat.contextGauge')}: ${usage.used} / ${usage.max} (${percent}%)`}
      style={{
        position: 'absolute',
        top: 10,
        right: 18,
        zIndex: 10,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: '3px 9px',
        background: bgVar,
        border: '1px solid var(--border-subtle)',
        borderRadius: 12,
        fontSize: 'var(--fs-caption)',
        fontFamily: 'var(--font-mono)',
        color: colorVar,
        userSelect: 'none',
        backdropFilter: 'blur(8px)',
        boxShadow: 'var(--shadow-card)',
      }}
    >
      <span
        style={{
          display: 'inline-block',
          width: 6,
          height: 6,
          borderRadius: '50%',
          background: colorVar,
        }}
      />
      <span>{`${formatTokens(usage.used)} / ${formatTokens(usage.max)}`}</span>
      <span style={{ opacity: 0.8 }}>{`(${percent}%)`}</span>
    </div>
  );
}
