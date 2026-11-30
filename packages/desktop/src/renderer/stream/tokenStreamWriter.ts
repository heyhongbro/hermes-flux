/**
 * Hermes Flux 流式 Token 写入与合流渲染器 (Token Stream Writer)
 *
 * 【设计意图 (Why)】
 * 统管 TokenCoalescer 120 FPS 高频下行流的 DOM 局部增量直写（contentEl.innerHTML = renderMarkdown）、
 * 思维链详情折叠（Thought Details 折叠面板与展开摘要更新）、
 * 后台未激活会话的内存缓存增量累加（sessionMessagesCache）、
 * 以及视口贴底跟随不变量判定。
 * 将高频流式热路径与 index.ts 主入口解耦，使流式写入具备纯 Node 确定性单测覆盖能力。
 *
 * 【防范的历史坑 (Pitfall)】
 * 1. 贴底判定必须在内容变动前测量（follow-or-not is decided BEFORE content mutates），
 *    读者向上回溯阅读时，绝不能被新涌入的 token 强制拖拽回底部；
 * 2. 正文容器初始为 display:none 隐形锚点，首写时须切回 display:block（与 .conv-markdown 默认块级布局一致），
 *    严禁改写为 flex/flexDirection，避免流式结束 React 清理内联样式时触发 flex→block 边距折叠导致高度突变；
 * 3. 后台会话的流式块必须持续回填至 sessionMessagesCache，切会话时才不会丢失最新内容。
 *
 * 【约束与规则 (Rules)】
 * - 纯单向依赖，严禁反向 import index.ts；
 * - 0 as any，保持全栈严格类型推导；
 * - 遵循三要素中文注释规范。
 */

import { renderMarkdown, getCleanReasoningSummary, type MessageViewModel } from '@hermes-flux/ui';
import { resolveScopedEntityRuntimeKey, type AppState } from '../state/appState.js';

export interface FlushedTokenEntry {
  content?: string;
  thought?: string;
}

export interface TokenStreamWriterDeps {
  getState: () => AppState;
  sessionMessagesCache: Map<string, MessageViewModel[]>;
  botActivityStore: {
    updateLatestActivity: (botName: string, content: string, ts: number, gatewayId?: string) => void;
  };
  getActiveStreamingStoredSessionId: () => string | null;
  resolveSessionIdForMessage?: (messageId: string) => string | null;
  resolveSessionOwnerForMessage?: (messageId: string) => { sessionId: string; gatewayId?: string } | null;
  resolveBotNameForSession?: (storedSessionId: string, gatewayId?: string) => string | null;
  isStreamNearBottom: (stream: HTMLElement | null) => boolean;
  markProgrammaticScroll: (stream: HTMLElement) => void;
  /**
   * 贴底跟随入口（可选）。提供时由视口管理器负责「写入 + 收口窗口内吸收后续布局增长」；
   * 缺省时退回旧的单次 scrollTop 写入，保持单测与旧装配语义。
   */
  followStreamToBottom?: (reason: string) => void;
  logStream?: { trace: (msg: string, meta?: unknown) => void };
}

export interface TokenStreamWriter {
  writeFlushedTokens(flushedMap: Map<string, FlushedTokenEntry>): void;
}

export function createTokenStreamWriter(deps: TokenStreamWriterDeps): TokenStreamWriter {
  const {
    getState,
    sessionMessagesCache,
    botActivityStore,
    getActiveStreamingStoredSessionId,
    isStreamNearBottom,
    markProgrammaticScroll,
    logStream,
  } = deps;

  function writeFlushedTokens(flushedMap: Map<string, FlushedTokenEntry>): void {
    const flushStartedAt = performance.now();
    const state = getState();
    const activeStreamingStoredSessionId = getActiveStreamingStoredSessionId();
    const activeGw = state.activeFocus?.gatewayId || state.activeGatewayId;

    const streamEl = typeof document !== 'undefined' ? document.getElementById('conversation-stream') : null;
    const followBottom = isStreamNearBottom(streamEl);
    let renderedChars = 0;
    // 【Failure Is Not Empty】直写只 patch 已存在锚点；锚点缺失时必须留痕，
    // 否则"正文一次性上屏"与"流式正常"在日志上完全无法区分（见 findings.md P1-1）。
    let anchorsMissing = 0;

    for (const [msgId, entry] of flushedMap.entries()) {
      const owner = deps.resolveSessionOwnerForMessage?.(msgId);
      const ownerSessionId = owner?.sessionId ?? deps.resolveSessionIdForMessage?.(msgId) ?? activeStreamingStoredSessionId;
      const ownerGatewayId = owner?.gatewayId ?? activeGw;
      const matchesActiveGw =
        (state.gatewayCount ?? 1) < 2 || !activeGw || !ownerGatewayId || activeGw === ownerGatewayId;
      const isCurrentSessionActive = Boolean(
        ownerSessionId && ownerSessionId === state.activeSessionId && matchesActiveGw,
      );
      const ownerCacheKey = ownerSessionId
        ? resolveScopedEntityRuntimeKey(ownerSessionId, ownerGatewayId, state.gatewayCount)
        : '';
      let targetMsg: MessageViewModel | undefined;
      let cachedTarget: MessageViewModel | undefined;

      if (ownerSessionId && ownerCacheKey) {
        let cached = sessionMessagesCache.get(ownerCacheKey);
        if (!cached) {
          cached = [];
          sessionMessagesCache.set(ownerCacheKey, cached);
        }
        cachedTarget = cached.find((m) => m.id === msgId);
        if (!cachedTarget) {
          const d = new Date();
          const timeStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
          cachedTarget = {
            id: msgId,
            ...(ownerGatewayId ? { gatewayId: ownerGatewayId } : {}),
            role: 'assistant',
            content: '',
            thought: '',
            timestamp: timeStr,
          };
          cached.push(cachedTarget);
        }
        if (entry.content) {
          cachedTarget.content += entry.content;
          const sess = state.sessions.find(
            (s) => s.id === ownerSessionId && (!ownerGatewayId || !s.gatewayId || s.gatewayId === ownerGatewayId),
          );
          if (sess) {
            sess.preview = cachedTarget.content;
            sess.timestamp = Date.now();
          }
          const curFocus = state.activeFocus;
          const foreverBotName =
            isCurrentSessionActive && curFocus.type === 'bot'
              ? curFocus.botName
              : deps.resolveBotNameForSession?.(ownerSessionId, ownerGatewayId);
          if (foreverBotName) {
            botActivityStore.updateLatestActivity(foreverBotName, cachedTarget.content, Date.now(), ownerGatewayId);
          }
        }
        if (entry.thought) cachedTarget.thought = (cachedTarget.thought || '') + entry.thought;
      }

      if (isCurrentSessionActive) {
        targetMsg = state.messages.find((m) => m.id === msgId);
        if (!targetMsg && ownerCacheKey) {
          const cached = sessionMessagesCache.get(ownerCacheKey);
          targetMsg = cached?.find((m) => m.id === msgId);
          if (targetMsg && !state.messages.some((m) => m.id === msgId)) {
            state.messages.push(targetMsg);
          }
        }
      }

      if (!targetMsg || targetMsg.role !== 'assistant') continue;

      if (entry.content && isCurrentSessionActive) {
        if (targetMsg !== cachedTarget) {
          targetMsg.content = (targetMsg.content || '') + entry.content;
        }
        renderedChars += entry.content.length;
        if (typeof document !== 'undefined') {
          const contentEl = document.getElementById(`msg-content-${targetMsg.id}`);
          if (!contentEl) {
            // 锚点缺失：内容已进 state，但 DOM 无处落地。可能原因见 findings.md：
            // 空助手行被整行判空 / MarkdownBlock 空正文返回 null / 渲染提交未落地。
            anchorsMissing += 1;
            logStream?.trace('stream-anchor-miss', { id: targetMsg.id });
          } else {
            if (contentEl.style.display === 'none') {
              contentEl.style.display = 'block';
            }
            contentEl.innerHTML = renderMarkdown(targetMsg.content);
          }
        }
      }

      if (entry.thought && isCurrentSessionActive) {
        if (targetMsg !== cachedTarget) {
          targetMsg.thought = (targetMsg.thought || '') + entry.thought;
        }
        if (typeof document !== 'undefined') {
          const thoughtEl = document.getElementById(`msg-thought-${targetMsg.id}`);
          if (thoughtEl) {
            thoughtEl.innerText = targetMsg.thought || '';
            if (thoughtEl.style && thoughtEl.style.display === 'none') {
              thoughtEl.style.display = 'block';
            }
            const fold = typeof thoughtEl.closest === 'function' ? thoughtEl.closest('details') : null;
            if (fold) {
              fold.style.display = 'block';
              if (!fold.open) fold.open = true;
              const summaryEl = fold.querySelector('summary span:last-child') as HTMLElement | null;
              if (summaryEl) {
                summaryEl.innerText = getCleanReasoningSummary(targetMsg.thought || '');
              }
            }
            const mobileCapsule = typeof thoughtEl.closest === 'function'
              ? thoughtEl.closest<HTMLElement>('.m-trace-capsule')
              : null;
            if (mobileCapsule) {
              mobileCapsule.setAttribute('data-mobile-trace-empty', 'false');
            }
            const mobileStack = typeof thoughtEl.closest === 'function'
              ? thoughtEl.closest<HTMLElement>('.m-trace-stack')
              : null;
            if (mobileStack) {
              mobileStack.setAttribute('data-mobile-trace-empty', 'false');
            }
          }
        }
      }
    }

    if (streamEl && followBottom) {
      if (deps.followStreamToBottom) {
        deps.followStreamToBottom('token flush');
      } else {
        streamEl.scrollTop = streamEl.scrollHeight;
        markProgrammaticScroll(streamEl);
      }
    }

    logStream?.trace('flush', {
      ms: Math.round((performance.now() - flushStartedAt) * 10) / 10,
      messages: flushedMap.size,
      chars: renderedChars,
      anchorsMissing,
      followBottom,
      scrollTop: streamEl ? Math.round(streamEl.scrollTop) : null,
    });
  }

  return {
    writeFlushedTokens,
  };
}
