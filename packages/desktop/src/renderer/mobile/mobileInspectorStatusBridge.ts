/**
 * 移动端检查舱子代理与成果物辅助桥接器 (MobileInspectorStatusBridge)
 *
 * 【设计意图 (Why)】
 *   将移动端检查舱接入桌面同源 `StatusIntegration` 所需的只读快照、动作分发、
 *   引用草稿拼接以及成果物清单构建抽离到独立薄模块，避免 `mobileShellCoordinator.ts`
 *   与 `renderer/index.ts` 逼近 1500 行门禁上限，并维持单向依赖。
 */

import { extractSessionDeliverables, type DeliverableItem } from '@hermes-flux/core';
import {
  buildDeliverableListItems,
  type MobileInspectorArtifactItem,
  type RightPodSnapshot,
} from '@hermes-flux/ui';
import type { AppState } from '../state/appState.js';
import type { StatusIntegration } from '../services/statusIntegration.js';

export interface MobileInspectorStatusBridge {
  getSnapshot(): RightPodSnapshot;
  openSubagent(subagentId: string): void;
  closeSubagentDetail(): void;
  interruptSubagent(subagentId: string): void;
  steerSubagent(subagentId: string, instruction: string): Promise<boolean | void> | boolean | void;
  copyText(text: string): Promise<boolean | void> | boolean | void;
  refreshGroupActivity(roomId: string, gatewayId?: string): Promise<void>;
}

/**
 * 与桌面 `insertQuoteToComposer` 保持完全一致的 Markdown 引用草稿拼接规则。
 */
export function formatQuotedComposerDraft(existingDraft: string, quoteText: string): string {
  const trimmed = quoteText.trim();
  if (!trimmed) return '';
  const quoted = trimmed
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join('\n');
  const prefix = existingDraft ? `${existingDraft.replace(/\s+$/, '')}\n\n` : '';
  return `${prefix}${quoted}\n\n`;
}

export function buildMobileArtifactsList(
  state: AppState,
  opts: {
    getSessionDeliverables?: () => readonly DeliverableItem[];
    getVerifiedDeliverablePaths?: () => readonly string[];
    getSubagentWrittenPaths?: () => readonly string[];
  },
): MobileInspectorArtifactItem[] {
  const derived = opts.getSessionDeliverables
    ? opts.getSessionDeliverables()
    : extractSessionDeliverables(
        state.messages.map((m) => ({
          id: m.id,
          ...(m.gatewayId ? { gatewayId: m.gatewayId } : {}),
          role: m.role,
          content: m.content,
          ...(m.rawTimestamp !== undefined ? { rawTimestamp: m.rawTimestamp } : {}),
          ...(m.timestamp !== undefined ? { timestamp: m.timestamp } : {}),
          toolCalls: m.toolCalls?.map((tc) => ({
            id: tc.id,
            name: tc.name,
            status: tc.status,
            args: tc.args,
            rawArgs: tc.rawArgs,
            output: tc.output,
            imagePath: tc.imagePath,
            inlineDiff: tc.inlineDiff,
          })),
          attachments: m.attachments?.map((att) => ({
            id: att.id,
            name: att.name,
            type: att.type,
            previewUrl: att.previewUrl,
          })),
        })),
        {
          verifiedExistingPaths: opts.getVerifiedDeliverablePaths?.(),
          subagentWrittenPaths: opts.getSubagentWrittenPaths?.(),
        },
      );
  return buildDeliverableListItems(derived);
}

export function createMobileInspectorStatusBridge(
  statusIntegration: StatusIntegration,
): MobileInspectorStatusBridge {
  return {
    getSnapshot: () => statusIntegration.getRightPodSnapshot(),
    openSubagent: (subagentId: string) => statusIntegration.onOpenSubagent(subagentId),
    closeSubagentDetail: () => {
      if (statusIntegration.getRightPodSnapshot().rightPodMode.kind === 'subagent') {
        statusIntegration.service.applyRightPodAction({ type: 'back-from-subagent' });
      }
    },
    interruptSubagent: (subagentId: string) =>
      statusIntegration.getRightPodActions().onInterruptSubagent(subagentId),
    steerSubagent: (subagentId: string, instruction: string) =>
      statusIntegration.getRightPodActions().onSteerSubagent(subagentId, instruction),
    copyText: (text: string) => statusIntegration.getRightPodActions().onCopyText(text),
    refreshGroupActivity: (roomId: string, gatewayId?: string) =>
      statusIntegration.refreshGroupStateNow(roomId, gatewayId),
  };
}
