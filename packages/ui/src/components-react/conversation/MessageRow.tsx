/**
 * 单条消息行
 *
 * 设计意图(Why)：
 *   用户气泡与助手通栏共用一套外壳；思考、工具、正文、页脚按固定顺序挂载。
 *   页脚（时间 + 操作按钮）收敛到 ConversationMessageFooter 唯一实现，
 *   用户 / Bot 主工位 / 群聊只通过 role 与 mode 适配，不再各自拼一份。
 *
 * 约束与规则(Rules)：
 *   1. 正文使用现有 Markdown 渲染器，经 dangerouslySetInnerHTML 注入；
 *   2. 保留 #msg-content-* / #msg-thought-* / #msg-tools-* 锚点，流式直写仍然有效；
 *   3. 操作按钮保留 data-action 属性，复用宿主的事件委托，不新增回调通道；
 *   4. 流式进行中不渲染页脚，避免生成过程中暴露操作与时间；
 *   5. 空助手行（正文/思考/工具全空）只有「当前流式回合的末行」可以挂载：
 *      整行守卫必须同时排除 isStreaming，否则流式首帧的锚点不存在，正文直写全程空转；
 *      反过来，非末行与非流式行仍走原判空，不回潮 b22147c 消灭空占位块的历史修复。
 */

import * as React from 'react';
import { t } from '../../i18n/index.js';
import { MarkdownBlock } from './MarkdownBlock.js';
import { TurnTrace } from './ConversationTrace.js';
import { StreamRow } from './StreamRow.js';
import { ToolSection } from './ToolCapsule.js';
import { CompactTraceCapsule, type CompactTraceStep } from './CompactTraceCapsule.js';
import { MessageAttachments } from './MessageAttachments.js';
import { ConversationMessageFooter } from './MessageFooter.js';
import type { ConversationMode, ConversationMessageVM, ConversationToolVM } from './types.js';
import type { MediaLightboxItem } from './MediaLightbox.js';
import { sanitizeCompactedMessage, isTimelineKind } from '@hermes-flux/core';
import { renderBotAvatar } from '../../utils/botAvatar.js';

const STEER_ICON_11 = (
  <svg
    width="11"
    height="11"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
  </svg>
);

/**
 * 标注展开开关的键盘激活：role="button" 承诺 Enter 与 Space 可用。
 * Space 必须 preventDefault，否则会连带滚动会话流。
 */
function handleToggleKey(event: React.KeyboardEvent<HTMLElement>, toggle: () => void): void {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    toggle();
  }
}

export interface MessageRowProps {
  message: ConversationMessageVM;
  isFirstInTurn: boolean;
  isLastInTurn: boolean;
  mode: ConversationMode;
  /** 语言标识：参与 memo 浅比较，确保语言切换后已挂载行重新渲染。 */
  locale?: string;
  isStreaming: boolean;
  /** 会话内 Agent 真实读写过的文件（决定正文里的文件引用是否可点击） */
  knownFiles?: readonly string[];
  /** 当前回合成果物文件（命中引用原地替换为紧凑小卡片） */
  deliverableFiles?: readonly string[];
  /** 当前回合所有图片成果物（供行内图片小卡片点击后唤起灯箱翻页） */
  turnImages?: readonly MediaLightboxItem[];
  /** 仅挂在回合最后一条助手消息时间页脚正上方的隐式成果物区 */
  beforeFooterSlot?: React.ReactNode;
  readOnly?: boolean;
  onOpenSubagent?: (subagentId: string) => void;
  onCopyMessage?: (content: string) => void;
  compactTrace?: boolean;
  traceSteps?: readonly CompactTraceStep[];
  onOpenSubagentDetail?: (payload: { messageId: string; tools: ConversationToolVM[] }) => void;
  resolveMediaUrl?: (pathOrUrl: string) => Promise<string | null>;
  onOpenFile?: (filePath: string, previewUrl?: string) => void;
  workspaceRoot?: string;
  onOpenMediaLightbox?: (items: readonly MediaLightboxItem[], initialIndex: number) => void;
}

export const MessageRow = React.memo(function MessageRow({
  message,
  isFirstInTurn,
  isLastInTurn,
  mode,
  locale,
  isStreaming,
  knownFiles,
  deliverableFiles,
  turnImages,
  beforeFooterSlot,
  readOnly = false,
  onOpenSubagent,
  onCopyMessage,
  compactTrace,
  traceSteps,
  onOpenSubagentDetail,
  resolveMediaUrl,
  onOpenFile,
  workspaceRoot,
  onOpenMediaLightbox,
}: MessageRowProps): React.ReactElement | null {
  const isUser = message.role === 'user';
  const displayKind = message.displayKind ?? 'user';
  const thoughtSummary = message.thought ? message.thought.replace(/\s+/g, ' ').trim().slice(0, 60) : '';

  // 动态投影：剥离 [CONTEXT COMPACTION] 机器技术总结，气泡只展示人类提问。
  // 【规则】display_kind 已判定的行不再走文本兜底，避免两套判别互相覆盖。
  const compactedInfo = React.useMemo(() => {
    return isUser && displayKind === 'user' ? sanitizeCompactedMessage(message.content || '') : null;
  }, [isUser, displayKind, message.content]);

  const [isCompactedOpen, setIsCompactedOpen] = React.useState(false);
  const [isEventDetailOpen, setIsEventDetailOpen] = React.useState(false);

  // 时间线事件：网关自注入的换模型 / 后台回执 / 续跑提示，只画单行标记，不画气泡。
  // 【规则】标签一律走 i18n，网关的英文 display_text 只进可展开详情，避免中文界面出现英文句子。
  const timelineLabel = React.useMemo(() => {
    if (!isTimelineKind(displayKind)) return '';
    switch (displayKind) {
      case 'model_switch':
        return t('conversation.modelChanged');
      case 'process_complete':
        return t('conversation.backgroundFinished');
      case 'async_delegation_complete': {
        const count = message.displayMetadata?.task_count;
        return typeof count === 'number' && count > 0
          ? t('conversation.delegationFinishedCount', { count })
          : t('conversation.delegationFinished');
      }
      case 'auto_continue':
        return t('conversation.autoContinued');
      default:
        return t('conversation.systemNotice');
    }
  }, [displayKind, message.displayMetadata, locale]);

  if (displayKind === 'hidden') {
    return null;
  }

  if (displayKind === 'compaction') {
    const summaryText = message.content?.trim() || '';
    return (
      <div className="conv-compaction" data-role="compaction" data-msg-id={message.id}>
        <div
          className="conv-handoff-pill"
          role="button"
          tabIndex={0}
          onClick={() => setIsCompactedOpen((prev) => !prev)}
          onKeyDown={(event) => handleToggleKey(event, () => setIsCompactedOpen((prev) => !prev))}
        >
          <span className="conv-handoff-pill__dot" />
          <span>{t('statusPod.compactionSummary')}</span>
          {summaryText ? (
            <span className="conv-handoff-pill__action">
              {isCompactedOpen ? t('statusPod.hideCompaction') : t('statusPod.viewCompaction')}
            </span>
          ) : null}
        </div>
        {summaryText && isCompactedOpen ? (
          <div className="conv-raw-panel conv-handoff-panel">{summaryText}</div>
        ) : null}
      </div>
    );
  }

  if (isTimelineKind(displayKind)) {
    const displayText = message.displayMetadata?.display_text;
    const detail = [displayText, message.content?.trim()].filter(Boolean).join('\n\n');
    return (
      <div className="conv-event" data-role="event" data-msg-id={message.id} data-event-kind={displayKind}>
        <span className="conv-event__dot" />
        <span className="conv-event__label">{timelineLabel}</span>
        {detail ? (
          <span
            className="conv-annot-toggle"
            role="button"
            tabIndex={0}
            onClick={() => setIsEventDetailOpen((prev) => !prev)}
            onKeyDown={(event) => handleToggleKey(event, () => setIsEventDetailOpen((prev) => !prev))}
          >
            {isEventDetailOpen ? t('conversation.hideEventDetail') : t('conversation.viewEventDetail')}
          </span>
        ) : null}
        {detail && isEventDetailOpen ? <div className="conv-raw-panel conv-event__detail">{detail}</div> : null}
      </div>
    );
  }

  // 【消除空白占位 Bug 2 根因】：如果助手行既无正文、又无思考、且无工具调用，直接返回 null，严禁渲染空占位 DOM
  // 【流式锚点契约】但"流式目标行"必须例外：空助手行正是流式首帧的必经状态，
  // 此时整行返回 null 会让 #msg-content-* 锚点无处可生，tokenStreamWriter 的直写全部空转。
  // isStreaming 的真实语义是「当前流式回合的最后一行」（ConversationMessageList → TurnGroup 双重收窄），
  // 历史回合恒为 false，因此不会回潮本守卫要消灭的空占位块。
  const hasContent = Boolean(message.content && message.content.trim());
  const hasThought = Boolean(message.thought && message.thought.trim());
  const hasTools = Boolean(message.toolCalls && message.toolCalls.length > 0);
  const hasTraceSteps = Boolean(traceSteps && traceSteps.length > 0);
  const hasBeforeFooter = Boolean(isLastInTurn && beforeFooterSlot);
  if (!isUser && !hasContent && !hasThought && !hasBeforeFooter && !hasTools && !hasTraceSteps && !isStreaming) {
    return null;
  }

  if (isUser) {
    const displayContent = compactedInfo?.isHandoffCompaction
      ? compactedInfo.displayContent
      : message.content;

    return (
      <div
        className="conv-message conv-message--user"
        data-role="user"
        data-msg-id={message.id}
        data-row-id={message.rowId ?? ''}
      >
        {compactedInfo?.isHandoffCompaction && compactedInfo.compactedSummary ? (
          <div>
            <div
              className="conv-handoff-pill"
              role="button"
              tabIndex={0}
              onClick={() => setIsCompactedOpen((prev) => !prev)}
              onKeyDown={(event) => handleToggleKey(event, () => setIsCompactedOpen((prev) => !prev))}
            >
              <span className="conv-handoff-pill__dot" />
              <span>{t('conversation.contextCompacted')}</span>
              <span className="conv-handoff-pill__action">
                {isCompactedOpen ? t('conversation.hideCompactedContext') : t('conversation.viewCompactedContext')}
              </span>
            </div>
            {isCompactedOpen ? (
              <div className="conv-raw-panel conv-handoff-panel">{compactedInfo.compactedSummary}</div>
            ) : null}
          </div>
        ) : null}

        {message.attachments && message.attachments.length > 0 ? (
          <MessageAttachments
            attachments={message.attachments}
            variant="bubble"
            onOpenMediaLightbox={onOpenMediaLightbox}
          />
        ) : null}

        {displayKind === 'steer' ? (
          <span className="conv-steer-badge" data-testid="msg-steer-badge">
            {STEER_ICON_11}
            <span>{t('conversation.steerBadge')}</span>
          </span>
        ) : null}

        {displayContent ? (
          <div className="conv-message__bubble">{displayContent}</div>
        ) : null}

        <ConversationMessageFooter
          message={message}
          mode={mode}
          role="user"
          isStreaming={isStreaming}
          readOnly={readOnly}
          compactActions={Boolean(compactTrace)}
          onCopyMessage={onCopyMessage}
        />
      </div>
    );
  }

  const hasGroupSender = Boolean(message.sender);
  const assistantBody = (
    <>
      {compactTrace ? (
        <CompactTraceCapsule
          messageId={message.id}
          thought={message.thought}
          thoughtDurationMs={message.thoughtDurationMs}
          tools={message.toolCalls ?? []}
          steps={traceSteps}
          isStreaming={isStreaming}
          readOnly={readOnly}
          knownFiles={knownFiles}
          onOpenSubagentDetail={onOpenSubagentDetail}
        />
      ) : (
        <TurnTrace>
          {message.thought ? (
            <StreamRow
              kind="thought"
              label={t('conversation.thought')}
              target={thoughtSummary || undefined}
              meta={message.thoughtDurationMs ? `${(message.thoughtDurationMs / 1000).toFixed(1)}s` : undefined}
              expandable
              title={thoughtSummary}
            >
              <MarkdownBlock
                content={message.thought}
                anchorId={readOnly ? undefined : `msg-thought-${message.id}`}
                className="conv-row__thought"
                knownFiles={knownFiles}
              />
            </StreamRow>
          ) : null}

          <ToolSection
            messageId={message.id}
            tools={message.toolCalls ?? []}
            isStreaming={isStreaming}
            readOnly={readOnly}
            actionEnabled={!readOnly}
            onOpenSubagent={onOpenSubagent}
          />
        </TurnTrace>
      )}

      <MarkdownBlock
        content={message.content}
        anchorId={readOnly ? undefined : `msg-content-${message.id}`}
        className="conv-message__body"
        knownFiles={knownFiles}
        deliverableFiles={deliverableFiles}
        turnImages={turnImages}
        resolveMediaUrl={resolveMediaUrl}
        onOpenFile={onOpenFile}
        workspaceRoot={workspaceRoot}
        onOpenMediaLightbox={onOpenMediaLightbox}
      />

      {isLastInTurn && beforeFooterSlot ? beforeFooterSlot : null}

      {isLastInTurn && !isStreaming ? (
        <ConversationMessageFooter
          message={message}
          mode={mode}
          role="assistant"
          readOnly={readOnly}
          compactActions={Boolean(compactTrace)}
          onCopyMessage={onCopyMessage}
          meta={
            <>
              {message.model ? <span className="conv-message__model model-tag">{message.model}</span> : null}
              {message.durationMs ? (
                <span className="duration-tag">{(message.durationMs / 1000).toFixed(1)}s</span>
              ) : null}
            </>
          }
        />
      ) : null}
    </>
  );

  if (hasGroupSender) {
    const senderDisplay = message.sender || 'Agent';
    const senderProfile = message.senderProfile || senderDisplay;
    const avatarHtml = renderBotAvatar(senderProfile, senderDisplay, message.senderAvatar, 34, 'rounded');
    return (
      <div
        className="conv-message conv-message--assistant conv-message--group-im"
        data-role={message.role}
        data-msg-id={message.id}
        data-conv-status={message.status}
      >
        <div className="conv-message__gutter" aria-hidden="true">
          {isFirstInTurn ? (
            <span
              className="conv-message__avatar"
              dangerouslySetInnerHTML={{ __html: avatarHtml }}
            />
          ) : null}
        </div>
        <div className="conv-message__main">
          {isFirstInTurn ? (
            <div className="conv-message__header message-sender-badge">
              <span className="conv-message__sender">{senderDisplay}</span>
              {message.timestamp ? <span className="conv-message__time">{message.timestamp}</span> : null}
            </div>
          ) : null}
          {assistantBody}
        </div>
      </div>
    );
  }

  return (
    <div
      className="conv-message conv-message--assistant"
      data-role={message.role}
      data-msg-id={message.id}
      data-conv-status={message.status}
    >
      {assistantBody}
    </div>
  );
});
