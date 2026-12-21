import * as React from 'react';
import { t } from '../../i18n/index.js';
import { BrandSwiftMark } from '../../icons/BrandMark.js';
import type { MiddlePodProps } from '../../lib/middlePodHelpers.js';
import { ContextGauge } from './ContextGauge.js';
import { SideAgentCapsule } from './SideAgentCapsule.js';

function WelcomeEmptyState(): React.ReactElement {
  return (
    <div
      style={{
        maxWidth: 560,
        margin: '80px auto 0',
        textAlign: 'center',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 16,
        color: 'var(--muted-foreground)',
      }}
    >
      <BrandSwiftMark variant="badge" motion="glide" size={76} idPrefix="flux-welcome" />
      <h3
        style={{
          fontSize: 'var(--fs-title)',
          fontWeight: 700,
          color: 'var(--foreground)',
          margin: 0,
          letterSpacing: '-0.01em',
        }}
      >
        {t('chat.welcomeTitle')}
      </h3>
      <p
        style={{
          fontSize: 'var(--fs-body)',
          color: 'var(--secondary-foreground)',
          lineHeight: 1.6,
          margin: 0,
          maxWidth: 480,
        }}
      >
        {t('chat.welcomeSub')}
      </p>
    </div>
  );
}

/**
 * 中间对话画布骨架（严格维持既有 8 分支优先级与 `#react-message-list-host` 稳定 key）。
 */
export function ConversationCanvas(props: MiddlePodProps): React.ReactElement {
  const allHidden = props.messages.every((m) => (m.displayKind ?? 'user') === 'hidden');
  const capsules = props.sideAgentCapsules || [];

  const renderMessageHost = (): React.ReactElement => (
    <React.Fragment>
      <div key="react-message-list-host" id="react-message-list-host" style={{ display: 'contents' }} />
      {capsules.map((capsule) => (
        <SideAgentCapsule key={capsule.id} capsule={capsule} />
      ))}
    </React.Fragment>
  );

  let body: React.ReactNode;
  if (props.messagesPhase === 'loading' && props.messages.length === 0) {
    body = (
      <React.Fragment>
        <div key="react-message-list-host" id="react-message-list-host" style={{ display: 'contents' }} />
      </React.Fragment>
    );
  } else if (props.preserveStage && props.messages.length > 0 && !allHidden) {
    body = renderMessageHost();
  } else if (props.preserveStage && !props.gatewayConnected) {
    body = <WelcomeEmptyState />;
  } else if (props.gatewayConnecting) {
    body = (
      <div
        style={{
          maxWidth: 480,
          margin: '120px auto 0',
          textAlign: 'center',
          color: 'var(--muted-foreground)',
          fontSize: 'var(--chat-text-meta)',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 12,
        }}
      >
        <BrandSwiftMark variant="mark" motion="fly" size={64} idPrefix="flux-conn" />
        <span>{t('conversation.connecting')}</span>
      </div>
    );
  } else if (props.connectionPhase === 'disabled' && !props.gatewayConnected) {
    body = <WelcomeEmptyState />;
  } else if (!props.gatewayConnected) {
    body = (
      <div className="gateway-onboarding-card">
        <div id="react-onboarding-host" />
      </div>
    );
  } else if (props.messages.length === 0 || allHidden) {
    body = <WelcomeEmptyState />;
  } else {
    body = renderMessageHost();
  }

  return (
    <div className="content-fluid-canvas conv-canvas" data-conv-layer="canvas">
      <ContextGauge usage={props.contextUsage} />
      {body}
    </div>
  );
}
