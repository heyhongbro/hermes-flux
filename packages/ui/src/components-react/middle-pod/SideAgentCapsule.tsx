import * as React from 'react';
import { t } from '../../i18n/index.js';
import { renderMarkdown, type SideAgentCapsuleView } from '../../lib/middlePodHelpers.js';

export interface SideAgentCapsuleProps {
  capsule: SideAgentCapsuleView;
}

/**
 * @Agent 旁路胶囊（BTW 只读外援 / 子代理委派）。
 * 胶囊内容绝不进入主消息流数据域，仅独立状态渲染，防上下文毒化。
 */
export function SideAgentCapsule({ capsule }: SideAgentCapsuleProps): React.ReactElement {
  const statusTone =
    capsule.status === 'done'
      ? 'var(--success)'
      : capsule.status === 'failed' || capsule.status === 'expired'
        ? 'var(--muted-foreground)'
        : 'var(--primary)';
  const statusText =
    capsule.status === 'pending'
      ? t('capsule.pending')
      : capsule.status === 'done'
        ? t('capsule.done')
        : capsule.status === 'failed'
          ? t('capsule.failed')
          : t('capsule.expired');

  return (
    <div
      className="side-agent-capsule"
      data-capsule-id={capsule.id}
      data-capsule-status={capsule.status}
      style={{
        alignSelf: 'flex-start',
        maxWidth: 560,
        marginTop: 6,
        padding: '8px 12px',
        background: 'var(--panel)',
        border: '1px solid var(--border)',
        borderLeft: `3px solid ${statusTone}`,
        borderRadius: 8,
        display: 'flex',
        flexDirection: 'column',
        gap: 5,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          fontSize: 'var(--fs-caption)',
          color: 'var(--muted-foreground)',
        }}
      >
        <strong style={{ color: 'var(--foreground)', fontSize: 'var(--fs-aux)' }}>{`@${capsule.profile}`}</strong>
        <span
          style={{
            padding: '1px 6px',
            background: 'var(--card)',
            borderRadius: 8,
            border: '1px solid var(--border-subtle)',
          }}
        >
          {capsule.kind === 'btw' ? t('capsule.btwTag') : t('capsule.delegationTag')}
        </span>
        <span style={{ marginLeft: 'auto', color: statusTone }}>{statusText}</span>
      </div>
      {capsule.question ? (
        <div style={{ fontSize: 'var(--fs-aux)', color: 'var(--muted-foreground)' }}>
          {`“${capsule.question}”`}
        </div>
      ) : null}
      {capsule.answer ? (
        <div
          className="capsule-answer prose-block"
          style={{ fontSize: 'var(--fs-body)', color: 'var(--foreground)' }}
          dangerouslySetInnerHTML={{ __html: renderMarkdown(capsule.answer) }}
        />
      ) : null}
      {capsule.notice ? (
        <div style={{ fontSize: 'var(--fs-caption)', color: 'var(--muted-foreground)' }}>
          {capsule.notice}
        </div>
      ) : null}
    </div>
  );
}
