/**
 * 状态栏与子 Agent 监控桌面端装配适配器 (Status Integration Adapter)
 *
 * 【设计意图 (Why)】
 *   把 `SessionStatusService` 的实例化、引用主对话输入框、顶栏/检查舱快捷动作路由
 *   以及跨服务回调收拢在本适配层，避免入口文件 `index.ts` 逼近 1500 行门禁上限，
 *   并维持严格的 `core -> ui -> desktop` 单向依赖方向。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. `statusIntegration` 构造早于部分后期控制器（`renderCoordinator`、`fileViewerService`、
 *      `inputDockController`），必须通过 getter 惰性读取并安全空保护。
 *   2. 引用子 Agent 摘要回主输入框时，除了改 `input.value` 还需调用 `syncComposerHeight`
 *      并恢复焦点，否则多行引用会被截断在单行高度。
 *
 * 【约束与规则 (Rules)】
 *   - 禁止反向 import `index.ts`；0 `as any`。
 */

import type {
  HermesGatewayClient,
  NormalizedGroupPendingAction,
  SessionHandleRegistry,
  SessionLiveInfo,
  TurnAction,
} from '@hermes-flux/core';
import type { I18nKey, MessageViewModel, RightPodActions, RightPodSnapshot } from '@hermes-flux/ui';
import type { AppState } from '../state/appState.js';
import { createSessionStatusService, type SessionStatusService } from './sessionStatusService.js';

export interface StatusIntegrationDeps {
  readonly getState: () => AppState;
  readonly getGatewayClient: () => HermesGatewayClient | null;
  readonly getClientForGateway?: (gatewayId?: string) => HermesGatewayClient | null;
  readonly getSessionHandleRegistry: () => SessionHandleRegistry;
  readonly getSessionHandleRegistryForGateway?: (gatewayId?: string) => SessionHandleRegistry;
  readonly getSessionMessagesCache: () => Map<string, MessageViewModel[]>;
  readonly isStreamingActiveForCurrentSession: () => boolean;
  readonly getActiveStreamingStoredSessionId: () => string | null;
  readonly getActiveStreamingMessageId: () => string | null;
  readonly formatTimestamp: (ts: number) => string;
  readonly scheduleToolPatch: (messageId: string) => void;
  readonly syncReactMessageList: (force?: boolean) => void;
  readonly syncRightPod: () => void;
  readonly syncTitlebar: () => void;
  readonly openFilePreview: (filePath: string) => Promise<void> | void;
  readonly syncComposerHeight: (input: HTMLTextAreaElement | null) => void;
  readonly setTimedDockNotice: (msg: string, durationMs?: number) => void;
  readonly render: () => void;
  readonly t: (key: I18nKey, params?: Record<string, string | number>) => string;
  readonly writeClipboardText?: (text: string) => Promise<void>;
  readonly onOpenConstellation?: (profileName: string) => void;
  readonly onGroupPendingActions?: (
    roomId: string,
    actions: readonly NormalizedGroupPendingAction[],
    gatewayId?: string,
  ) => void;
}

export interface StatusIntegration {
  readonly service: SessionStatusService;
  getRightPodSnapshot(): RightPodSnapshot;
  getRightPodActions(): RightPodActions;
  getRunningSubagentCount(): number;
  getActiveSubagentWrittenPaths(): string[];
  onToggleInspector(): void;
  onBackFromFiles(): void;
  onInspectorStateChange(): void;
  onOpenSubagent(subagentId: string): void;
  onConnected(gatewayId?: string): Promise<void>;
  onDisconnected(gatewayId?: string): void;
  onSessionActivated(storedSessionId: string, profile?: string, gatewayId?: string): void;
  onSessionMessagesLoaded(storedSessionId: string, gatewayId?: string): void;
  onLiveSessionReady(
    storedSessionId: string,
    liveSessionId: string,
    info?: Record<string, unknown> | null,
    profile?: string,
    gatewayId?: string,
  ): void;
  onGroupActivated(roomId: string, gatewayId?: string): void;
  refreshGroupStateNow(roomId: string, gatewayId?: string): Promise<void>;
  onSessionDeleted(storedSessionId: string, gatewayId?: string): void;
  onGatewayTurnAction(
    action: TurnAction,
    toStoredSessionId: (id?: string | null) => string | null,
    gatewayId?: string,
  ): void;
  dispose(): void;
}

export function createStatusIntegration(deps: StatusIntegrationDeps): StatusIntegration {
  const insertQuoteToComposer = (text: string): void => {
    const trimmed = text.trim();
    if (!trimmed || typeof document === 'undefined') return;
    const input = document.getElementById('dock-prompt-input') as HTMLTextAreaElement | null;
    if (!input) return;
    const quoted = trimmed
      .split(/\r?\n/)
      .map((line) => `> ${line}`)
      .join('\n');
    const prefix = input.value ? `${input.value.replace(/\s+$/, '')}\n\n` : '';
    input.value = `${prefix}${quoted}\n\n`;
    const pos = input.value.length;
    input.focus();
    input.setSelectionRange?.(pos, pos);
    deps.syncComposerHeight(input);
  };

  const service = createSessionStatusService({
    getState: deps.getState,
    getGatewayClient: deps.getGatewayClient,
    getClientForGateway: deps.getClientForGateway,
    getSessionHandleRegistry: deps.getSessionHandleRegistry,
    getSessionHandleRegistryForGateway: deps.getSessionHandleRegistryForGateway,
    getSessionMessagesCache: deps.getSessionMessagesCache,
    isStreamingActiveForCurrentSession: deps.isStreamingActiveForCurrentSession,
    getActiveStreamingStoredSessionId: deps.getActiveStreamingStoredSessionId,
    getActiveStreamingMessageId: deps.getActiveStreamingMessageId,
    formatTimestamp: deps.formatTimestamp,
    scheduleToolPatch: deps.scheduleToolPatch,
    syncReactMessageList: deps.syncReactMessageList,
    syncRightPod: deps.syncRightPod,
    syncTitlebar: deps.syncTitlebar,
    openFilePreview: deps.openFilePreview,
    insertQuoteToComposer,
    onOpenConstellation: deps.onOpenConstellation,
    writeClipboardText: deps.writeClipboardText,
    setTimedDockNotice: deps.setTimedDockNotice,
    onGroupPendingActions: deps.onGroupPendingActions,
    render: deps.render,
    t: deps.t,
  });

  return {
    service,
    getRightPodSnapshot: () => service.getRightPodSnapshot(),
    getRightPodActions: () => service.getRightPodActions(),
    getRunningSubagentCount: () => service.getRunningSubagentCount(),
    getActiveSubagentWrittenPaths: () => {
      const state = deps.getState();
      const sid = state.activeSessionId;
      if (!sid) return [];
      const gw = state.activeFocus?.gatewayId || state.activeGatewayId;
      const out = new Set<string>();
      for (const task of service.subagentStore.getTasksBySession(sid, gw)) {
        for (const p of task.filesWritten ?? []) {
          if (p) out.add(p);
        }
      }
      return Array.from(out);
    },
    onToggleInspector: () => service.applyRightPodAction({ type: 'toggle-status-bar' }),
    onBackFromFiles: () => service.applyRightPodAction({ type: 'back-from-files' }),
    onInspectorStateChange: () => {
      service.syncPollingForCurrentMode();
      deps.syncRightPod();
      deps.syncTitlebar();
    },
    onOpenSubagent: (subagentId: string) => service.openSubagent(subagentId),
    onConnected: (gatewayId?: string) => service.onConnected(gatewayId),
    onDisconnected: (gatewayId?: string) => service.onDisconnected(gatewayId),
    onSessionActivated: (storedSessionId: string, profile?: string, gatewayId?: string) =>
      service.onSessionActivated(storedSessionId, profile, gatewayId),
    onSessionMessagesLoaded: (storedSessionId: string, gatewayId?: string) =>
      service.onSessionMessagesLoaded(storedSessionId, gatewayId),
    onLiveSessionReady: (storedSessionId, liveSessionId, info, profile, gatewayId) =>
      service.onLiveSessionReady(
        storedSessionId,
        liveSessionId,
        (info ?? null) as SessionLiveInfo | null,
        profile,
        gatewayId,
      ),
    onGroupActivated: (roomId: string, gatewayId?: string) => service.onGroupActivated(roomId, gatewayId),
    refreshGroupStateNow: (roomId: string, gatewayId?: string) => service.refreshGroupStateNow(roomId, gatewayId),
    onSessionDeleted: (storedSessionId: string, gatewayId?: string) =>
      service.onSessionDeleted(storedSessionId, gatewayId),
    onGatewayTurnAction: (action, toStoredSessionId, gatewayId) =>
      service.onGatewayTurnAction(action, toStoredSessionId, gatewayId),
    dispose: () => service.dispose(),
  };
}
