import * as React from 'react';
import type { MiddlePodProps } from '../../lib/middlePodHelpers.js';
import { ConversationCanvas } from './ConversationCanvas.js';

/**
 * 中间对话舱壳组件（`data-conv-layer="stage"`）。
 * 保持 `#react-prompt-navigator-host` 等 7 个 React 岛宿主位于 `#conversation-stream` 之外，防滚动流重建销毁。
 */
export function MiddlePod(props: MiddlePodProps): React.ReactElement {
  return (
    <main className="flux-middle-pod conversation-pod" data-conv-layer="stage">
      <div id="conversation-stream" className="messages-stream-area conv-stream" data-conv-layer="stream">
        <ConversationCanvas {...props} />
      </div>
      <div id="react-conv-presence-host" />
      <div id="react-conv-connection-host" data-flux-island="true" />
      <div id="react-interactive-top-pill-host" data-flux-island="true" />
      <div id="react-prompt-navigator-host" />
      <div className="top-scrim-fade conv-top-scrim" data-conv-layer="top-scrim" />
      <div className="dock-scrim-fade conv-dock-scrim" data-conv-layer="scrim" />
      <div id="react-interactive-prompt-host" data-flux-island="true" />
      <div
        id="react-input-dock-host"
        data-flux-island="true"
        style={{ display: 'contents' }}
        dangerouslySetInnerHTML={props.dockHtml ? { __html: props.dockHtml } : undefined}
      />
    </main>
  );
}
