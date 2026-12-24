/**
 * 审批与二次确认停靠卡片 (ApprovalCard)
 *
 * 【设计意图 (Why)】
 *   同一停靠卡同时承接：
 *   1. 命令行/文件编辑审批 (`approval`，复用 DiffBody 呈现 diff，标出 `smart_denied` 提示)；
 *   2. 多 Agent 群聊阻塞动作 (`group_action`，严格按 `prompt.choices` 暴露 once/deny，支持 retry 与卡片内联丢弃二次确认)；
 *   3. 高成本模型切换等同步确认 (`rpc_confirm`)。
 */

import * as React from 'react';
import { AlertTriangle, Check, Clock3, MessagesSquare, FolderClosed, Infinity as Permanent, FileCode2 } from 'lucide-react';
import type {
  ApprovalPrompt,
  GroupActionPrompt,
  InteractiveReplyPayload,
  RpcConfirmPrompt,
} from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Select } from '../primitives/Select.js';
import { DiffBody } from '../conversation/ToolOutput.js';
import { extractEditPreview } from './interactiveModel.js';
import { CodePreviewBox, PromptCardFrame, type DockSurfaceMode } from './PromptCardFrame.js';

export type ApprovalLikePrompt = ApprovalPrompt | GroupActionPrompt | RpcConfirmPrompt;

export interface ApprovalCardProps {
  surface: DockSurfaceMode;
  prompt: ApprovalLikePrompt;
  queueIndex: number;
  queueLength: number;
  collapsed: boolean;
  submitting: boolean;
  localError: string | null;
  onToggleCollapse: () => void;
  onSelectQueueIndex?: (idx: number) => void;
  onSubmit: (payload: InteractiveReplyPayload) => Promise<boolean | void>;
}

function approvalChoiceLabel(choice: string): string {
  switch (choice) {
    case 'once':
      return t('interactive.approval.choiceOnce');
    case 'session':
      return t('interactive.approval.choiceSession');
    case 'workspace_session':
      return t('interactive.approval.choiceWorkspaceSession');
    case 'always':
      return t('interactive.approval.permanent');
    case 'deny':
      return t('interactive.approval.choiceDeny');
    default:
      return choice;
  }
}

const scopes = {
  once: [Clock3, 'interactive.approval.onceHint'],
  session: [MessagesSquare, 'interactive.approval.sessionHint'],
  workspace_session: [FolderClosed, 'interactive.approval.workspaceHint'],
  always: [Permanent, 'interactive.approval.alwaysHint'],
} as const;
type Scope = keyof typeof scopes;
const isScope = (choice: string): choice is Scope => Object.hasOwn(scopes, choice);

function scopeContent(choice: string, detailed: boolean): React.ReactNode {
  if (!isScope(choice)) return null;
  const [Icon, hint] = scopes[choice];
  return <>
    <Icon size={16} className="shrink-0" aria-hidden="true" />
    <span className="min-w-0 flex-1">
      {approvalChoiceLabel(choice)}
      {detailed ? <span className="block text-aux text-muted-foreground">{t(hint)}</span> : null}
    </span>
    {detailed && choice === 'always' ? <AlertTriangle size={14} className="shrink-0 text-warning" aria-hidden="true" /> : null}
  </>;
}

export function ApprovalCard(props: ApprovalCardProps): React.ReactElement {
  const { prompt, collapsed } = props;
  // A refreshed prompt can reuse its canonical key. Never carry permission or discard consent across requests.
  const identity = JSON.stringify([
    prompt.kind, prompt.canonicalKey, prompt.createdAtMs, prompt.rpcId, prompt.socketGeneration,
    prompt.executionGeneration, collapsed,
    prompt.kind === 'group_action' && [prompt.roomId, prompt.memberId, prompt.taskId, prompt.actionKind, prompt.errorDetail],
    prompt.kind === 'approval' && [prompt.edit, prompt.smartDenied],
    prompt.kind !== 'rpc_confirm' && [prompt.choices, prompt.command, prompt.description, prompt.toolName],
  ]);
  return <ApprovalRequest key={identity} {...props} />;
}

function ApprovalRequest({
  surface,
  prompt,
  queueIndex,
  queueLength,
  collapsed,
  submitting,
  localError,
  onToggleCollapse,
  onSelectQueueIndex,
  onSubmit,
}: ApprovalCardProps): React.ReactElement {
  const [discardArmed, setDiscardArmed] = React.useState(false);
  const density = surface === 'mobile-dock' ? 'mobile' : 'desktop';

  if (prompt.kind === 'rpc_confirm') {
    const actionsNode = (
      <>
        <Button
          type="button"
          variant="ghost"
          size="action" density={density}
          disabled={submitting}
          data-testid="interactive-confirm-cancel"
          onClick={() => void onSubmit({ kind: 'rpc_confirm', outcome: 'cancel' })}
        >
          {prompt.cancelLabel || t('interactive.confirm.cancelBtn')}
        </Button>
        {prompt.secondaryConfirmLabel ? (
          <Button
            type="button"
            variant="secondary"
            size="action" density={density}
            disabled={submitting}
            data-testid="interactive-confirm-always"
            onClick={() => void onSubmit({ kind: 'rpc_confirm', outcome: 'confirm_always' })}
          >
            {prompt.secondaryConfirmLabel}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="default"
          size="action" density={density}
          disabled={submitting}
          data-testid="interactive-confirm-accept"
          onClick={() => void onSubmit({ kind: 'rpc_confirm', outcome: 'confirm' })}
        >
          {prompt.confirmLabel || t('interactive.confirm.confirmBtn')}
        </Button>
      </>
    );

    return (
      <PromptCardFrame
        surface={surface}
        prompt={prompt}
        queueIndex={queueIndex}
        queueLength={queueLength}
        collapsed={collapsed}
        errorMessage={localError}
        actions={actionsNode}
        onToggleCollapse={onToggleCollapse}
        onSelectQueueIndex={onSelectQueueIndex}
      >
        <p className="flux-interact__question-text">{prompt.message}</p>
      </PromptCardFrame>
    );
  }

  if (prompt.kind === 'group_action' && prompt.actionKind !== 'approval') {
    const actionsNode = discardArmed ? (
      <>
        <span className="flux-interact__inline-warn">{t('interactive.group.discardConfirmTitle')}</span>
        <Button
          type="button"
          variant="ghost"
          size="action" density={density}
          disabled={submitting}
          onClick={() => setDiscardArmed(false)}
        >
          {t('interactive.group.discardCancelBtn')}
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="action" density={density}
          disabled={submitting}
          data-testid="interactive-group-discard-confirm"
          onClick={() => void onSubmit({ kind: 'group_action', action: 'discard' })}
        >
          {t('interactive.group.discardConfirmBtn')}
        </Button>
      </>
    ) : (
      <>
        <Button
          type="button"
          variant="destructive"
          size="action" density={density}
          disabled={submitting}
          data-testid="interactive-group-discard-arm"
          onClick={() => setDiscardArmed(true)}
        >
          {t('interactive.group.discardBtn')}
        </Button>
        <Button
          type="button"
          variant="default"
          size="action" density={density}
          disabled={submitting}
          data-testid="interactive-group-retry"
          onClick={() => void onSubmit({ kind: 'group_action', action: 'retry' })}
        >
          {t('interactive.group.retryBtn')}
        </Button>
      </>
    );

    return (
      <PromptCardFrame
        surface={surface}
        prompt={prompt}
        queueIndex={queueIndex}
        queueLength={queueLength}
        collapsed={collapsed}
        headerSubtitle={t('interactive.group.memberTask', { member: prompt.memberId, task: prompt.taskId })}
        headerExtra={
          <>
            <Badge variant="outline">{prompt.memberId}</Badge>
            {prompt.toolName ? <Badge variant="secondary">{prompt.toolName}</Badge> : null}
          </>
        }
        errorMessage={localError}
        actions={actionsNode}
        onToggleCollapse={onToggleCollapse}
        onSelectQueueIndex={onSelectQueueIndex}
      >
        <h3 className="flux-interact__question-text">{t('interactive.group.failed')}</h3>
        {prompt.description ? <p className="flux-interact__desc">{prompt.description}</p> : null}
        {prompt.command ? (
          <CodePreviewBox surface={surface} ariaLabel={t('interactive.approval.commandLabel')} code={prompt.command} />
        ) : null}
        {prompt.errorDetail ? <p className="flux-interact__desc">{prompt.errorDetail}</p> : null}
      </PromptCardFrame>
    );
  }

  return <ExecutionApproval
    {...{ surface, prompt, queueIndex, queueLength, collapsed, submitting, localError, onToggleCollapse, onSelectQueueIndex, onSubmit }}
  />;
}

function ExecutionApproval({ prompt, submitting, onSubmit, localError, ...frame }: ApprovalCardProps & { prompt: ApprovalPrompt | GroupActionPrompt }): React.ReactElement {
  const density = frame.surface === 'mobile-dock' ? 'mobile' : 'desktop';
  const group = prompt.kind === 'group_action';
  const prefix = group ? 'interactive-group-approve-' : 'interactive-approval-';
  const choices = group
    ? prompt.choices.filter(value => ['once', 'session', 'always', 'deny'].includes(value))
    : prompt.choices;
  const available = (Object.keys(scopes) as Scope[]).filter(choice => choices.includes(choice));
  const [choice, setChoice] = React.useState<Scope | undefined>(available[0]);
  const [confirming, setConfirming] = React.useState(false);
  const preview = extractEditPreview(group ? undefined : prompt.edit);
  const lines = (preview.diff || '').split('\n');
  const submit = (decision: string) => {
    if (submitting || !choices.includes(decision)) return;
    if (!group) {
      void onSubmit({ kind: 'approval', choice: decision });
    } else if (decision === 'once' || decision === 'session' || decision === 'always' || decision === 'deny') {
      void onSubmit({ kind: 'group_action', action: 'approve', choice: decision });
    }
  };
  const actions = confirming ? <>
    <Button variant="outline" size="action" density={density} disabled={submitting} data-testid="interactive-always-back"
      onClick={() => setConfirming(false)}>{t('interactive.group.discardCancelBtn')}</Button>
    <Button variant="destructive" size="action" density={density} disabled={submitting} data-testid="interactive-always-confirm"
      onClick={() => submit('always')}>{t('interactive.approval.confirmPermanent')}</Button>
  </> : <>
    {choice && available.length > 1 ? (
      <div className="flux-interact__scope">
        <Select data-testid="interactive-scope" value={choice} variant="ghost" size="sm" fit="auto"
          density={density} disabled={submitting}
          ariaLabel={[t('interactive.approval.scope'), approvalChoiceLabel(choice)].join(' · ')} contentClassName="w-72 max-h-80"
          groups={[{label: t('interactive.approval.scope'), options: available.map(value => ({value, label: approvalChoiceLabel(value)}))}]}
          renderValue={value => scopeContent(value, false)}
          renderOption={option => <span className="flex w-full items-center gap-3" data-testid={`interactive-range-${option.value}`}>{scopeContent(option.value, true)}</span>}
          onChange={value => { if (isScope(value) && available.includes(value)) setChoice(value); }}
        />
      </div>
    ) : null}
    <div className="flux-interact__decisions">
      {choices.filter(item => !isScope(item)).map(item => (
        <Button key={item} variant="outline" size="action" density={density} disabled={submitting}
          data-testid={`${prefix}${item}`} onClick={() => submit(item)}>{approvalChoiceLabel(item)}</Button>
      ))}
      {choice ? <Button variant="default" size="action" density={density} disabled={submitting}
        data-testid={`${prefix}${choice}`}
        onClick={() => choice === 'always' ? setConfirming(true) : submit(choice)}>
        <Check size={14} aria-hidden="true" />
        {choice === 'once' ? t('interactive.approval.allowOnce') : choice === 'always' || available.length === 1
          ? approvalChoiceLabel(choice) : t('interactive.approval.allow')}
      </Button> : null}
    </div>
  </>;

  return (
    <PromptCardFrame {...frame} prompt={prompt} headerSubtitle={group
        ? t('interactive.group.memberTask', { member: prompt.memberId, task: prompt.taskId })
        : prompt.toolName}
      headerExtra={group && prompt.toolName ? <Badge variant="secondary">{prompt.toolName}</Badge> : null}
      errorMessage={localError} actions={actions}>
      <h3 className="flux-interact__question-text">{confirming ? t('interactive.approval.permanentTitle')
        : !group && prompt.edit ? t('interactive.approval.change') : prompt.command ? t('interactive.approval.run') : t('interactive.approval.request')}</h3>
      {choice && choice !== 'once' ? <p className="flux-interact__hint">
        {confirming ? t('interactive.approval.permanentHint') : t(scopes[choice][1])}
      </p> : null}
      {!group && prompt.smartDenied ? (
        <div className="flux-interact__notice-banner">
          <AlertTriangle size={14} className="shrink-0 text-warning" aria-hidden="true" />
          <span>{t('interactive.approval.smartDeniedHint')}</span>
        </div>
      ) : null}
      {prompt.description ? <p className="flux-interact__desc">{prompt.description}</p> : null}
      {prompt.command ? <CodePreviewBox surface={frame.surface} ariaLabel={t('interactive.approval.commandLabel')} code={prompt.command} /> : null}
      {group && prompt.errorDetail ? <p className="flux-interact__desc">{prompt.errorDetail}</p> : null}
      {preview.diff ? (
        <div className="flux-interact__diff-wrap">
          <div className="flux-interact__field-label">
            <FileCode2 size={14} className="shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1">{preview.filePath || t('interactive.approval.diffLabel')}</span>
            <span className="text-success">+{lines.filter(line => /^\+(?!\+\+ )/.test(line)).length}</span>
            <span className="text-destructive">−{lines.filter(line => /^-(?!-- )/.test(line)).length}</span>
          </div>
          <div className="flux-interact__diff-scroll"><DiffBody diff={preview.diff} /></div>
        </div>
      ) : null}
    </PromptCardFrame>
  );
}
