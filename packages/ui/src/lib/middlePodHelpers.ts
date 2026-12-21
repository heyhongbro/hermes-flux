/**
 * MiddlePod 纯数据契约与 Markdown / 工具槽辅助函数。
 *
 * 【设计意图 (Why)】
 *   将与舞台骨架无关的 ViewModel 类型、纯文本/路径/URL 判定、Markdown/语法高亮转发以及
 *   流式工具槽静态渲染函数从原 `components/MiddlePod/MiddlePod.ts` 抽离到 `lib/`，
 *   彻底切断 `MarkdownBlock` / `inspectorViewHelpers` 对舞台组件的循环依赖。
 */
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  type GatewayConnectionPhase,
  type MessageAttachmentItem,
  type MessageDisplayKind,
  type MessageDisplayMetadata,
} from '@hermes-flux/core';
import { ToolBlocks } from '../components-react/conversation/ToolCapsule.js';
import type { DataPhase } from '../components-react/loadPhase.js';
import {
  formatInlineCodeOrLink as formatInlineCodeOrLinkLib,
  highlightCodeSyntax as highlightCodeSyntaxLib,
  renderMarkdownCore,
  type RenderMarkdownOptions,
} from './markdown.js';
import { escapeHtml } from '../utils/html.js';

export interface MessageViewModel {
  id: string;
  sessionId?: string;
  gatewayId?: string;
  rowId?: number;
  role: 'user' | 'assistant' | 'system';
  content: string;
  sender?: string;
  senderProfile?: string;
  senderAvatar?: string;
  model?: string;
  thought?: string;
  thoughtDurationMs?: number;
  durationMs?: number;
  ttftMs?: number;
  toolCalls?: {
    id: string;
    name: string;
    status: 'running' | 'completed' | 'failed';
    args: string;
    rawArgs?: unknown;
    output?: string;
    durationMs?: number;
    startTime?: number;
    subagentId?: string;
    delegationId?: string;
    imagePath?: string;
    inlineDiff?: string;
    riskInfo?: {
      risk: string;
      findings: string[];
      redacted: boolean;
    };
  }[];
  timestamp: string;
  rawTimestamp?: number;
  isGroupRoom?: boolean;
  isBotRoom?: boolean;
  /** 网关显示类型；缺失即 'user'。判别逻辑见 core/session/displayKind.ts。 */
  displayKind?: MessageDisplayKind;
  /** 窄化后的展示元数据，仅时间线类事件使用。 */
  displayMetadata?: MessageDisplayMetadata;
  /** 随消息附带的图片/文件附件。 */
  attachments?: MessageAttachmentItem[];
}

export interface ContextGaugeUsage {
  used: number;
  max: number;
  percent: number;
}

/** @Agent 旁路呼叫胶囊：BTW 只读外援与子代理委派共用的独立渲染域，严禁混入主消息流 */
export interface SideAgentCapsuleView {
  id: string;
  kind: 'btw' | 'delegation';
  profile: string;
  question: string;
  answer?: string;
  status: 'pending' | 'done' | 'failed' | 'expired';
  notice?: string;
}

export interface MiddlePodProps {
  gatewayConnected: boolean;
  gatewayConnecting?: boolean;
  connectionPhase?: GatewayConnectionPhase;
  /** 重连/瞬态断连期保留既有对话流画布（不切回 gateway onboarding 白屏卡片） */
  preserveStage?: boolean;
  gatewayUrl?: string;
  username?: string;
  password?: string;
  profileName?: string;
  messages: MessageViewModel[];
  /** 当前会话历史的到达相位；loading 时画布交还 React 宿主渲染骨架，不输出欢迎空态。 */
  messagesPhase?: DataPhase;
  testStatus?: { ok?: boolean; message?: string; latency?: number };
  dockHtml?: string;
  hasOlderMessages?: boolean;
  isLoadingOlder?: boolean;
  contextUsage?: ContextGaugeUsage;
  isStreaming?: boolean;
  sideAgentCapsules?: SideAgentCapsuleView[];
}

function extractToolsFromContent(content: string): { cleanContent: string; extractedTools: MessageViewModel['toolCalls'] } {
  if (!content) return { cleanContent: '', extractedTools: [] };
  const trimmed = content.trim();

  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (
        parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        ('output' in parsed || 'stdout' in parsed || 'exit_code' in parsed || ('diff' in parsed && 'resolved_path' in parsed))
      ) {
        let toolName = 'Shell Command';
        let cleanArgs = '';
        if ('diff' in parsed) {
          toolName = 'Edit File';
          cleanArgs = typeof parsed.resolved_path === 'string' ? parsed.resolved_path : '';
        }

        let out = parsed.output ?? parsed.stdout ?? parsed.diff ?? trimmed;
        if (typeof out !== 'string') out = JSON.stringify(out, null, 2);

        return {
          cleanContent: '',
          extractedTools: [
            {
              id: `tc-extracted-${Date.now()}`,
              name: toolName,
              status: 'completed',
              args: cleanArgs,
              output: out,
            },
          ],
        };
      }
      // gate-degrade: 工具参数解析失败时保留原始文本展示，不影响消息渲染
    } catch {}
  }

  return { cleanContent: content, extractedTools: [] };
}

export function getCleanReasoningSummary(text: string): string {
  if (!text) return '';
  const flat = text
    .replace(/```[\w]*\n?([\s\S]*?)```/g, (_, inner: string) => inner.trim())
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*{1,3}([^*]+)\*{1,3}/g, '$1')
    .replace(/_{1,3}([^_]+)_{1,3}/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^>\s?/gm, '')
    .replace(/^[-*_]{3,}\s*$/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (flat.length <= 80) return flat;
  const cut = flat.lastIndexOf(' ', 80);
  const end = cut > 0 ? cut : 80;
  return `${flat.substring(0, end).trimEnd()}…`;
}

/**
 * 工具胶囊增量插槽渲染器（供流式期间局部 DOM 直写复用）。
 * 直接复用 ToolBlocks 组件做服务端静态渲染，与全量 React 路径完全同构。
 */
export function renderToolCapsuleSlot(m: MessageViewModel): string {
  const { extractedTools } = extractToolsFromContent(m.content);
  const combined = [...(m.toolCalls || []), ...(extractedTools || [])];
  if (combined.length === 0) return '';
  const tools = combined.map((tool) => ({
    id: tool.id,
    name: tool.name,
    status: tool.status,
    args: tool.args,
    rawArgs: tool.rawArgs,
    output: tool.output,
    durationMs: tool.durationMs,
    startedAt: tool.startTime,
    subagentId: tool.subagentId,
    delegationId: tool.delegationId,
  }));
  return renderToStaticMarkup(React.createElement(ToolBlocks, { tools, actionEnabled: true }));
}

export { escapeHtml };

const COMMON_FILE_EXTENSIONS = new Set([
  'html', 'htm', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp',
  'md', 'markdown', 'txt', 'log', 'pdf', 'csv',
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'yaml', 'yml', 'toml', 'xml',
  'py', 'rs', 'go', 'java', 'c', 'cpp', 'h', 'hpp', 'cs', 'sh', 'bash', 'zsh', 'ps1',
  'css', 'scss', 'sass', 'less', 'sql', 'diff', 'patch', 'env', 'dockerfile', 'lock',
]);

/** 校验目标字符串是否具备文件路径特征。 */
export function isLikelyFilePath(str: string): boolean {
  if (!str || typeof str !== 'string') return false;
  const trimmed = str.trim();
  if (trimmed.length < 2 || trimmed.length > 500 || /\s/.test(trimmed)) return false;
  if (trimmed.startsWith('-')) return false;

  if (
    trimmed.startsWith('/') &&
    !trimmed.startsWith('//') &&
    (trimmed.includes('/', 1) || COMMON_FILE_EXTENSIONS.has((trimmed.split('.').pop() || '').toLowerCase()))
  ) {
    return true;
  }
  if (/^[a-zA-Z]:[\\/]/.test(trimmed)) {
    return true;
  }
  if (
    trimmed.startsWith('./') ||
    trimmed.startsWith('../') ||
    trimmed.startsWith('.\\') ||
    trimmed.startsWith('..\\')
  ) {
    return true;
  }
  const extMatch = trimmed.match(/\.([a-zA-Z0-9_-]+)$/);
  if (extMatch) {
    const ext = extMatch[1].toLowerCase();
    if (COMMON_FILE_EXTENSIONS.has(ext)) {
      return true;
    }
  }
  if (/^(src|docs|packages|app|lib|components|utils|tests?|scripts)\//.test(trimmed)) {
    return true;
  }
  return false;
}

/** 校验目标字符串是否为完整的 HTTP/HTTPS 链接。 */
export function isLikelyHttpUrl(str: string): boolean {
  if (!str || typeof str !== 'string') return false;
  const trimmed = str.trim();
  return /^https?:\/\/[^\s"'`<>]+$/i.test(trimmed);
}

export function formatInlineCodeOrLink(escapedContent: string): string {
  return formatInlineCodeOrLinkLib(escapedContent);
}

export function highlightCodeSyntax(code: string): string {
  return highlightCodeSyntaxLib(code);
}

export function renderMarkdown(md: string, options?: RenderMarkdownOptions): string {
  return renderMarkdownCore(md, options);
}
