/**
 * 中间对话舱骨架与画布 React 宿主挂载辅助模块 (MiddlePodDomHelper)
 *
 * 【设计意图 (Why)】
 *   与 `inspectorDomHelper.ts` 对称，收敛中间对话舱的外壳骨架 HTML、
 *   `MiddlePodProps` 映射以及 `#conversation-stream` 持久 React 根同步逻辑，
 *   保持 `renderCoordinator.ts` 精简清晰且不超 1500 行上限。
 */
import { mountConversationCanvas, type MiddlePodProps } from '@hermes-flux/ui';
import type { AppState } from './state/appState.js';

export function renderMiddlePodShellHtml(dockHtml: string): string {
  return `
    <main class="flux-middle-pod conversation-pod" data-conv-layer="stage">
      <div id="conversation-stream" class="messages-stream-area conv-stream" data-conv-layer="stream"></div>
      <div id="react-conv-presence-host"></div>
      <div id="react-conv-connection-host" data-flux-island="true"></div>
      <div id="react-interactive-top-pill-host" data-flux-island="true"></div>
      <div id="react-prompt-navigator-host"></div>
      <div class="top-scrim-fade conv-top-scrim" data-conv-layer="top-scrim"></div>
      <div class="dock-scrim-fade conv-dock-scrim" data-conv-layer="scrim"></div>
      <div id="react-interactive-prompt-host" data-flux-island="true"></div>
      <div id="react-input-dock-host" data-flux-island="true" style="display: contents;">${dockHtml}</div>
    </main>
  `;
}

export function buildConversationCanvasProps(
  state: AppState,
  preserveStage: boolean,
  isStreaming: boolean,
): MiddlePodProps {
  return {
    gatewayConnected: state.gatewayConnected,
    gatewayConnecting: state.gatewayConnecting,
    connectionPhase: state.connectionPhase,
    preserveStage,
    gatewayUrl: state.gatewayUrl,
    username: state.username,
    password: state.password,
    profileName: state.profileName,
    messages: state.messages,
    messagesPhase: state.messagesPhase,
    testStatus: state.testStatus,
    hasOlderMessages: state.hasOlderMessages,
    isLoadingOlder: state.isLoadingOlder,
    isStreaming,
    sideAgentCapsules: state.sideAgentCapsules,
  };
}

export function createConversationCanvasSync(): (streamEl: HTMLElement | null, props: MiddlePodProps) => void {
  let mountedCanvasHost: HTMLElement | null = null;
  let updateConversationCanvas: (() => void) | null = null;
  let latestCanvasProps: MiddlePodProps | null = null;

  return (streamEl: HTMLElement | null, props: MiddlePodProps): void => {
    latestCanvasProps = props;
    if (!streamEl || !streamEl.isConnected || typeof streamEl.addEventListener !== 'function') return;
    if (mountedCanvasHost && (mountedCanvasHost !== streamEl || !mountedCanvasHost.isConnected)) {
      updateConversationCanvas = null;
      mountedCanvasHost = null;
    }
    if (!updateConversationCanvas) {
      updateConversationCanvas = mountConversationCanvas(streamEl, () => latestCanvasProps as MiddlePodProps);
      mountedCanvasHost = streamEl;
    } else {
      updateConversationCanvas();
    }
  };
}
