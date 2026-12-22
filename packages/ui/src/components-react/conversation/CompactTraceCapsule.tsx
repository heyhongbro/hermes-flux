/** Shared desktop and mobile conversation traces. Live anchors stay mounted even in closed details. */
import * as React from 'react';
import { ChevronRight } from 'lucide-react';
import { classifyToolName, isTimelineKind } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import type { ConversationMessageVM, ConversationToolVM } from './types.js';
import { MarkdownBlock } from './MarkdownBlock.js';
import { ToolSection } from './ToolCapsule.js';
import { TurnTrace } from './ConversationTrace.js';
import { StreamRow, TraceCount } from './StreamRow.js';
import { getCleanReasoningSummary } from '../../lib/middlePodHelpers.js';
import { ActivityIndicator } from '../primitives/ActivityIndicator.js';
import { parseSubagentToolArgs } from '../mobile/mobileShellModel.js';

const SUBAGENT_TOOL_RE = /(?:^|_|-)(?:delegate_task|subagent|invoke_subagent|spawn_agent|ask_side_agent)(?:$|_|-)/i;

export interface CompactTraceStep {
  id: string;
  thought?: string;
  thoughtDurationMs?: number;
  tools: ConversationToolVM[];
}

export interface ConsolidatedMobileTurnRow {
  message: ConversationMessageVM;
  traceSteps?: CompactTraceStep[];
}

/** Attach settled steps to the following reply without crossing timeline, attachment or live anchors. */
export function consolidateTurnTraces(
  messages: readonly ConversationMessageVM[],
  isStreaming: boolean,
): ConsolidatedMobileTurnRow[] {
  if (messages.length <= 1 || messages[0]?.role !== 'assistant') {
    return messages.map((message) => ({ message }));
  }

  const settledSource = isStreaming ? messages.slice(0, -1) : messages;
  const rows: ConsolidatedMobileTurnRow[] = [];
  let pendingSteps: CompactTraceStep[] = [];
  let firstPendingMsg: ConversationMessageVM | null = null;
  let lastPendingMsg: ConversationMessageVM | null = null;

  const flushPendingAsTraceRow = (): void => {
    if (pendingSteps.length === 0 || !lastPendingMsg) return;
    const carrier: ConversationMessageVM =
      lastPendingMsg.sender || (!firstPendingMsg?.sender && !firstPendingMsg?.senderAvatar)
        ? lastPendingMsg
        : {
            ...lastPendingMsg,
            sender: lastPendingMsg.sender ?? firstPendingMsg?.sender,
            senderAvatar: lastPendingMsg.senderAvatar ?? firstPendingMsg?.senderAvatar,
          };
    rows.push({
      message: carrier,
      traceSteps: pendingSteps,
    });
    pendingSteps = [];
    firstPendingMsg = null;
    lastPendingMsg = null;
  };

  for (const msg of settledSource) {
    const dk = msg.displayKind ?? 'user';
    const isBarrier =
      dk === 'compaction' ||
      isTimelineKind(dk) ||
      Boolean(msg.attachments && msg.attachments.length > 0);
    if (isBarrier) {
      flushPendingAsTraceRow();
      rows.push({ message: msg });
      continue;
    }

    const hasThought = Boolean(msg.thought && msg.thought.trim().length > 0);
    const hasTools = Boolean(msg.toolCalls && msg.toolCalls.length > 0);
    const hasContent = Boolean(msg.content && msg.content.trim().length > 0);

    if (hasThought || hasTools) {
      if (!firstPendingMsg) firstPendingMsg = msg;
      lastPendingMsg = msg;
      pendingSteps.push({
        id: msg.id,
        thought: hasThought ? msg.thought : undefined,
        thoughtDurationMs: msg.thoughtDurationMs,
        tools: msg.toolCalls ?? [],
      });
    }

    if (hasContent) {
      const carrier: ConversationMessageVM =
        pendingSteps.length > 0 && !msg.sender && (firstPendingMsg?.sender || firstPendingMsg?.senderAvatar)
          ? {
              ...msg,
              sender: msg.sender ?? firstPendingMsg?.sender,
              senderAvatar: msg.senderAvatar ?? firstPendingMsg?.senderAvatar,
            }
          : msg;
      rows.push({
        message: carrier,
        traceSteps: pendingSteps.length > 0 ? pendingSteps : undefined,
      });
      pendingSteps = [];
      firstPendingMsg = null;
      lastPendingMsg = null;
    }
  }

  flushPendingAsTraceRow();

  if (isStreaming) {
    rows.push({ message: messages[messages.length - 1] });
  } else if (rows.length === 0) {
    rows.push({ message: messages[messages.length - 1] });
  }

  return rows;
}

export const consolidateMobileTurnTraces = consolidateTurnTraces;

export function isSubagentTool(tool: ConversationToolVM): boolean {
  if (SUBAGENT_TOOL_RE.test(tool.name || '')) return true;
  return classifyToolName(tool.name || '').kind === 'agent';
}

export function partitionMobileTools(tools: readonly ConversationToolVM[]): {
  standardTools: ConversationToolVM[];
  subagentTools: ConversationToolVM[];
} {
  const standardTools: ConversationToolVM[] = [];
  const subagentTools: ConversationToolVM[] = [];
  for (const tool of tools) {
    if (isSubagentTool(tool)) {
      subagentTools.push(tool);
    } else {
      standardTools.push(tool);
    }
  }
  return { standardTools, subagentTools };
}

function summarizeSubagentTarget(tool: ConversationToolVM): string {
  return parseSubagentToolArgs(tool.name, tool.args, t('tool.agent')).summary;
}

export interface CompactTraceCapsuleProps {
  messageId: string;
  thought?: string;
  thoughtDurationMs?: number;
  tools: ConversationToolVM[];
  mobile?: boolean;
  onOpenSubagent?: (subagentId: string) => void;
  steps?: readonly CompactTraceStep[];
  isStreaming: boolean;
  readOnly?: boolean;
  knownFiles?: readonly string[];
  onOpenSubagentDetail?: (payload: { messageId: string; tools: ConversationToolVM[] }) => void;
}

function ThoughtRun({ steps, readOnly, knownFiles, live }: {
  steps: CompactTraceStep[];
  readOnly: boolean;
  knownFiles?: readonly string[];
  live?: boolean;
}) {
  const multiple = steps.length > 1;
  const total = steps.reduce((sum, { thoughtDurationMs: ms }) =>
    ms && ms > 0 && Number.isFinite(ms) ? sum + ms : sum, 0);
  const duration = total ? (total / 1000).toFixed(1) + 's' : undefined;
  const label = t(live ? 'flux.thinking' : 'conversation.thought');
  const rows = steps.map((step, index) => {
    const text = step.thought ?? '';
    // Only promote a short, plain first paragraph. Keep Markdown and code intact.
    const heading = multiple && /^([\p{L}\p{N} ,.:，。：、！？!?-]{1,80})\r?\n\r?\n(?=\S)/u.exec(text);
    const preview = heading ? heading[1] : getCleanReasoningSummary(text);
    const body = heading ? text.slice(heading[0].length) : text;
    return (
      <StreamRow key={step.id} kind="thought" expandable disclosureId={'thought:' + step.id}
        label={multiple ? null : label} meta={multiple ? undefined : duration}
        iconOverride={multiple ? String(index + 1).padStart(2, '0') : undefined}
        target={multiple && !heading
          ? <><span className="conv-thought-preview">{preview}</span><span className="conv-thought-open">{label}</span></>
          : preview || (live ? ' ' : undefined)}>
        <MarkdownBlock content={body} anchorId={readOnly ? undefined : 'msg-thought-' + step.id}
          className="conv-row__thought" knownFiles={knownFiles} />
      </StreamRow>
    );
  });
  if (!multiple) return rows[0];
  return (
    <StreamRow kind="thought" expandable disclosureId={'thought-group:' + steps[0].id}
      label={<>{label} <TraceCount count={steps.length} /></>} meta={duration}
      target={getCleanReasoningSummary(steps[steps.length - 1].thought ?? '')}>
      <div className="conv-package__body conv-thought-list">{rows}</div>
    </StreamRow>
  );
}

export function CompactTraceCapsule({
  messageId, thought, thoughtDurationMs, tools, steps, isStreaming, mobile = true,
  readOnly = false, knownFiles, onOpenSubagent, onOpenSubagentDetail,
}: CompactTraceCapsuleProps): React.ReactElement | null {
  const current = { id: messageId, thought, thoughtDurationMs, tools };
  // History often alternates one thought and one call per step. The surrounding
  // reply already defines the boundary. Preserve order within each disclosure.
  const segment = steps?.length ? steps : [current];
  const thoughts = segment.filter(step => step.thought?.trim());
  const calls = segment.flatMap(step => step.tools);
  const { standardTools, subagentTools } = mobile
    ? partitionMobileTools(calls)
    : { standardTools: calls, subagentTools: [] };
  const hasRunningSubagent = subagentTools.some(tool => tool.status === 'running');
  const isStackEmpty = !thoughts.length && !calls.length;
  if (mobile && isStackEmpty && !isStreaming) return null;

  // Live writes always target the current message, including its empty first frame.
  const live = isStreaming && !readOnly;
  const toolSection = (
    <ToolSection messageId={messageId} tools={standardTools} isStreaming={live}
      readOnly={readOnly} onOpenSubagent={onOpenSubagent} />
  );
  const trace = (
    <>
      {live || thoughts.length > 0 ? (
        <TurnTrace>
          <ThoughtRun steps={live ? [current] : thoughts} live={live} readOnly={readOnly} knownFiles={knownFiles} />
        </TurnTrace>
      ) : null}
      {/* Desktop patches need an empty target, but a TurnTrace wrapper would add a visible gap. */}
      {live || standardTools.length > 0 ? <TurnTrace>{toolSection}</TurnTrace> : mobile ? null : toolSection}
    </>
  );
  if (!mobile) return <>{trace}</>;

  const subagentSummary = subagentTools.length === 0
    ? ''
    : hasRunningSubagent
      ? t('mobile.trace.subagentRunning')
      : subagentTools.length > 1
        ? t('mobile.trace.subagentMulti', { count: subagentTools.length })
        : t('mobile.trace.subagentSingle', { name: summarizeSubagentTarget(subagentTools[0]) });

  return (
    <div className="m-trace-stack" data-mobile-trace={messageId}
      data-mobile-trace-empty={isStackEmpty ? 'true' : 'false'}>
      {trace}
      {!live && !readOnly && subagentTools.length > 0 && !thoughts.length && !standardTools.length ? (
        <div className="m-hidden-anchor" aria-hidden="true">
          <div id={'msg-thought-' + messageId} className="conv-row__thought" />
          <div id={'msg-tools-' + messageId} className="conv-tools" />
        </div>
      ) : null}
      {subagentTools.length > 0 ? (
        <button
          type="button"
          className="m-subagent-bar"
          onClick={() => onOpenSubagentDetail?.({ messageId, tools: subagentTools })}
        >
          <span className="m-subagent-avatars" aria-hidden="true">
            {subagentTools.slice(0, 3).map((tool, index) => (
              <span key={tool.id || index} className="m-subagent-avatar-chip">
                {summarizeSubagentTarget(tool).slice(0, 1).toUpperCase()}
              </span>
            ))}
          </span>
          <span className="m-subagent-bar__label">{subagentSummary}</span>
          {hasRunningSubagent ? (
            <ActivityIndicator
              state="running"
              placement="inline"
              entityKind="bot"
              variant="surf-ribbon"
            />
          ) : (
            <ChevronRight size={14} className="m-subagent-bar__chevron" aria-hidden="true" />
          )}
        </button>
      ) : null}
    </div>
  );
}
