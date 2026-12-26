import * as React from 'react';
import { ChevronRight, Layers } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { extractToolTarget } from '../../lib/text.js';
import { hasToolOutput, normalizeToolOutput } from '../../lib/toolOutput.js';
import type { FluxDensity } from '../../tokens/flux.js';
import type { CompactTraceStep } from './CompactTraceCapsule.js';
import { StreamRow } from './StreamRow.js';
import { classifyTool } from './ToolCapsule.js';
import { ToolOutput } from './ToolOutput.js';
import type { ConversationToolVM } from './types.js';

/** The host owns its stream anchors. Only group their visual presentation here. */
export function TurnTrace({ children }: React.PropsWithChildren): React.ReactElement {
  return <div className="flux-turn-trace">{children}</div>;
}

/** React-owned turn snapshots only. The existing live DOM patch hosts keep their own anchors. */
export interface TraceStep extends Omit<CompactTraceStep, 'tools'> {
  thinking?: boolean;
  tools: readonly ConversationToolVM[];
}

export interface ConversationTraceProps {
  gatewayId: string;
  sessionId: string;
  turnId: string;
  steps: readonly TraceStep[];
  density?: FluxDensity;
}

function elapsed(ms?: number) {
  return ms === undefined ? undefined : (ms / 1000).toFixed(1) + 's';
}

export function ThoughtBlock({ step }: { step: TraceStep }): React.ReactElement | null {
  const text = step.thought?.trim();
  if (!text) return null;
  return (
    <StreamRow presentation="trace" kind="thought" expandable label={t(step.thinking ? 'flux.thinking' : 'flux.thought')}
      status={step.thinking ? 'running' : 'completed'} meta={elapsed(step.thoughtDurationMs)}
      target={text.split('\n', 1)[0]}>
      <div className="flux-trace-body">{text}</div>
    </StreamRow>
  );
}

function prepare(tool: ConversationToolVM) {
  const hidden = tool.riskInfo?.redacted;
  const view = normalizeToolOutput(hidden ? undefined : tool.output);
  const nonzero = view.exitCode !== undefined && view.exitCode !== 0;
  const failed = nonzero || !!view.error || tool.status === 'failed';
  return { tool, view, hidden, nonzero, status: failed ? 'failed' as const : tool.status };
}

function CallDetail({ item }: { item: ReturnType<typeof prepare> }) {
  const { tool, view, hidden, nonzero, status } = item;
  const { kind, label } = classifyTool(tool.name);
  const state = status === 'running' ? 'flux.active' : status === 'failed' ? 'flux.error' : 'flux.done';
  return (
    <div data-call={tool.id}>
      <StreamRow presentation="trace" kind={kind} expandable label={label} status={status}
        target={hidden ? t('flux.risk') : extractToolTarget(tool.args) || tool.name}
        meta={elapsed(tool.durationMs)}
        trailing={<>{tool.riskInfo && <span className="flux-trace-risk">{tool.riskInfo.risk} · </span>}{nonzero && <span>{t('flux.exitCode', { code: String(view.exitCode) })} · </span>}{t(state)}</>}>
        <div className="flux-trace-body">
          {hidden ? t('flux.risk') : <>
            {tool.args && <><strong>{t('flux.inputs')}</strong><pre>{tool.args}</pre></>}
            <strong>{t('flux.result')}</strong>
            <ToolOutput view={view} riskInfo={tool.riskInfo} />
            {!hasToolOutput(view) && <p>{t(status === 'running' ? 'flux.active' : 'flux.empty')}</p>}
          </>}
        </div>
      </StreamRow>
    </div>
  );
}

/** Keep a stable parent when a single call grows into a group. Native details retain each call's open state. */
export function ToolCallGroup({ tools }: { tools: readonly ConversationToolVM[] }): React.ReactElement | null {
  const items = React.useMemo(() => tools.map(prepare), [tools]);
  const [expanded, setExpanded] = React.useState(tools.length === 1);
  if (!items.length) return null;
  const grouped = items.length > 1;
  const failures = items.filter(item => item.status === 'failed').length;
  const running = items.filter(item => item.status === 'running').length;
  return (
    <details className="flux-trace-tools" data-trace-group={grouped} open={!grouped || expanded}
      onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary hidden={!grouped}>
        <ChevronRight size={14} aria-hidden="true" /><Layers size={16} aria-hidden="true" />
        <span>{t('flux.calls', { count: items.length })}</span>
        <span className="flux-trace-count">
          {failures > 0 && <span data-state="failed">{t('flux.failed', { count: failures })}</span>}
          {running > 0 && <span data-state="running">{t('flux.running', { count: running })}</span>}
          {!failures && !running && t('flux.done')}
        </span>
      </summary>
      <div className="flux-trace-items">
        {items.map(item => <CallDetail key={item.tool.id} item={item} />)}
      </div>
    </details>
  );
}

export function ConversationTrace({ gatewayId, sessionId, turnId, steps, density = 'desktop' }: ConversationTraceProps) {
  if (!steps.some(s => s.thought?.trim() || s.tools.length)) return null;
  return (
    <div key={JSON.stringify([gatewayId,sessionId,turnId])} className="flux-trace" data-density={density}>
      {steps.map(step => (
        <TurnTrace key={step.id}>
          <ThoughtBlock step={step} />
          <ToolCallGroup tools={step.tools} />
        </TurnTrace>
      ))}
    </div>
  );
}
