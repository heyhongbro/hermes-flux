/**
 * Unified 4-Way Capability-Unavailable Feedback Resolver
 * (packages/core/src/gateway/capabilityFeedback.ts)
 *
 * 【设计意图 (Why)】
 *   遵循「UI 功能入口照常显示，触发不支持能力时就地明确归因」原则，
 *   将能力不可用统一归约为 4 种互斥裁决，供 Desktop 与 Mobile 共享：
 *     1. `low-gateway-version`: 网关版本过低（附当前版本 + 最低要求版本 + 升级指引，保留草稿）
 *     2. `backend-disabled`: 网关版本支持，但当前 Profile/后端/SSH/策略已禁用（不甩锅版本过低）
 *     3. `relay-blocked`: Relay Sidecar 传输策略拦截（非网关版本缺陷）
 *     4. `auth-or-unknown`: 登录失效或状态未核验，引导刷新/重新认证
 */

import { coreT, type CoreMessageKey } from '../i18n/coreMessages.js';
import type { AppLang } from '../i18n/locales.js';
import {
  compareGatewaySemver,
  type CapabilityId,
  type CapabilityState,
  type GatewayCapabilityProfile,
} from './capabilities.js';

export type CapabilityUnavailableReason =
  | 'low-gateway-version'
  | 'backend-disabled'
  | 'relay-blocked'
  | 'auth-or-unknown';

export type CapabilityFeedbackActionKind =
  | 'upgrade-guide'
  | 'retry'
  | 'reauthenticate'
  | 'refresh-status'
  | 'switch-direct'
  | 'none';

export interface CapabilityFeedbackDescriptor {
  readonly capabilityId: CapabilityId;
  readonly gatewayId: string;
  readonly reason: CapabilityUnavailableReason;
  readonly currentVersion: string | null;
  readonly minRequiredVersion: string | null;
  readonly upgradeHint: string | null;
  readonly titleKey: CoreMessageKey;
  readonly bodyKey: CoreMessageKey;
  readonly actionKind: CapabilityFeedbackActionKind;
  readonly preserveDrafts: boolean;
  readonly detail?: string;
  readonly message: string;
}

export interface ResolveCapabilityFeedbackContext {
  readonly profileName?: string;
  readonly error?: {
    readonly status?: number;
    readonly rpcCode?: number;
    readonly source?: 'gateway' | 'relay';
    readonly code?: string;
    readonly detail?: string;
    readonly message?: string;
  };
  readonly lang?: AppLang;
}

export const DEFAULT_GATEWAY_UPGRADE_HINT = 'hermes update';

const RICH_STYLE_KEYWORDS = new Set([
  'bold',
  'dim',
  'italic',
  'underline',
  'strike',
  'reverse',
  'blink',
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'bright_black',
  'bright_red',
  'bright_green',
  'bright_yellow',
  'bright_blue',
  'bright_magenta',
  'bright_cyan',
  'bright_white',
  'on_black',
  'on_red',
  'on_green',
  'on_yellow',
  'on_blue',
  'on_magenta',
  'on_cyan',
  'on_white',
  'on_bright_black',
  'on_bright_red',
  'on_bright_green',
  'on_bright_yellow',
  'on_bright_blue',
  'on_bright_magenta',
  'on_bright_cyan',
  'on_bright_white',
]);

function isAllowlistedRichTagBody(inner: string): boolean {
  if (!inner) return false;
  let body = inner;
  if (body.startsWith('/')) {
    body = body.slice(1);
    if (!body) return true; // anonymous reset [/]
  }
  const tokens = body.split(/[ \t]+/);
  if (tokens.length === 0) return false;
  for (const tok of tokens) {
    if (!tok || !RICH_STYLE_KEYWORDS.has(tok.toLowerCase())) return false;
  }
  return true;
}

function findRichTagCloseIndex(input: string, openIdx: number): number {
  for (let j = openIdx + 1; j < input.length; j += 1) {
    const ch = input[j]!;
    if (ch === ']') return j;
    if (ch === '[' || ch === '\r' || ch === '\n') return -1;
  }
  return -1;
}

function isWindowsDriveBackslash(input: string, backslashIdx: number): boolean {
  return (
    backslashIdx >= 2 &&
    input[backslashIdx - 1] === ':' &&
    /[A-Za-z]/.test(input[backslashIdx - 2]!) &&
    (backslashIdx === 2 || !isWordChar(input[backslashIdx - 3]))
  );
}

function startsWithWindowsDriveAt(input: string, start: number, limit: number): boolean {
  return (
    start + 2 < limit &&
    /[A-Za-z]/.test(input[start]!) &&
    input[start + 1] === ':' &&
    input[start + 2] === '\\'
  );
}

function startsWithUncRootAt(input: string, start: number, limit: number): boolean {
  if (
    start + 3 >= limit ||
    input[start] !== '\\' ||
    input[start + 1] !== '\\' ||
    input[start + 2] === '\\' ||
    input[start + 2] === '[' ||
    /\s/.test(input[start + 2]!)
  ) {
    return false;
  }
  for (let k = start + 3; k < limit; k += 1) {
    const c = input[k]!;
    if (c === '\\') return true;
    if (c === '/' || c === '[' || /\s/.test(c)) return false;
  }
  return false;
}

function isTokenBoundaryChar(ch: string): boolean {
  return /[\s"'`(=,;\]]/.test(ch);
}

/**
 * 线性时间 (`O(n)`) 剥离上游 Python Rich CLI 终端样式标签（如 `[bold red]`、`[/]`、`[/bold red]`）
 * 及单/多反斜杠转义后的白名单 Rich 字面量（`\[bold red]`、`\\[bold red]`、`\\[/]`，不残留反斜杠）：
 * 具名闭合标签与开启标签共用同一严格样式白名单，完整保留 `[custom-tag]...[/custom-tag]`、
 * IPv6 方括号 `[::1]` / `[fe80::1%eth0]`、安全版本标签 `[1.1.2]` 与 Windows 驱动器/UNC 路径。
 */
export function stripRichMarkupTags(input: string): string {
  if (!input) return '';
  let out = '';
  let i = 0;
  let tokenStart = 0;
  let activeQuote: string | null = null;
  let activeQuoteWinPath = false;

  while (i < input.length) {
    const ch = input[i]!;

    if (ch === '\r' || ch === '\n') {
      activeQuote = null;
      activeQuoteWinPath = false;
      out += ch;
      i += 1;
      tokenStart = i;
      continue;
    }

    if (ch === '"' || ch === '`' || (ch === "'" && !(isWordChar(input[i - 1]) && isWordChar(input[i + 1])))) {
      if (activeQuote === null) {
        if (ch !== "'" || !isWordChar(input[i - 1])) {
          activeQuote = ch;
          const nextIdx = i + 1;
          activeQuoteWinPath =
            startsWithWindowsDriveAt(input, nextIdx, input.length) ||
            startsWithUncRootAt(input, nextIdx, input.length);
        }
      } else if (activeQuote === ch) {
        activeQuote = null;
        activeQuoteWinPath = false;
      }
      out += ch;
      i += 1;
      tokenStart = i;
      continue;
    }

    if (ch === '\\') {
      let runEnd = i;
      while (runEnd < input.length && input[runEnd] === '\\') {
        runEnd += 1;
      }
      const closeIdx =
        runEnd < input.length && input[runEnd] === '['
          ? findRichTagCloseIndex(input, runEnd)
          : -1;
      const isAllowlistedTag =
        closeIdx !== -1 && isAllowlistedRichTagBody(input.slice(runEnd + 1, closeIdx));
      if (isAllowlistedTag) {
        const insideWinPath =
          isWindowsDriveBackslash(input, i) ||
          activeQuoteWinPath ||
          startsWithWindowsDriveAt(input, tokenStart, i) ||
          startsWithUncRootAt(input, tokenStart, i);
        if (insideWinPath) {
          out += input.slice(i, closeIdx + 1);
          i = closeIdx + 1;
          continue;
        }
        i = closeIdx + 1;
        continue;
      }
      out += input.slice(i, runEnd);
      i = runEnd;
      continue;
    }

    if (ch === '[') {
      const closeIdx = findRichTagCloseIndex(input, i);
      if (closeIdx !== -1 && isAllowlistedRichTagBody(input.slice(i + 1, closeIdx))) {
        i = closeIdx + 1;
        continue;
      }
    }

    out += ch;
    i += 1;
    if (isTokenBoundaryChar(ch)) {
      tokenStart = i;
    }
  }
  return out;
}

const CUSTOM_TAG_NAME_RE = /^[A-Za-z][A-Za-z0-9_.-]*$/;
const SHIELD_ESC = '\uE000';

/**
 * 线性时间 (`O(n)`) 定宽转义保护已配对的非 Rich 闭合标签（如 `[custom-tag]plan[/custom-tag]`）：
 * - 文本中的字面 `\uE000` 转义为固定 2 字符 `\uE000\uE000`；
 * - 仅当同标签名开启标签 `[tag]` 曾在前文打开且尚未闭合时，将闭合标签前缀 `[/` 替换为固定 2 字符 `\uE000C`；
 * - 中间字符串长度严格 `<= 2n`，彻底杜绝动态拉长哨兵造成的二次方时间退化，同时让孤立 `[/ClientPlans]` 与 `]` 后路径完整暴露给脱敏规则。
 */
function shieldMatchedNonRichClosingTags(input: string): {
  readonly text: string;
  readonly used: boolean;
} {
  const openCounts = new Map<string, number>();
  let out = '';
  let used = false;
  let i = 0;

  while (i < input.length) {
    const ch = input[i]!;
    if (ch === SHIELD_ESC) {
      out += `${SHIELD_ESC}${SHIELD_ESC}`;
      used = true;
      i += 1;
      continue;
    }
    if (ch === '[') {
      const closeIdx = findRichTagCloseIndex(input, i);
      if (closeIdx !== -1) {
        const inner = input.slice(i + 1, closeIdx);
        if (inner.startsWith('/')) {
          const tagName = inner.slice(1);
          if (CUSTOM_TAG_NAME_RE.test(tagName)) {
            const count = openCounts.get(tagName) ?? 0;
            if (count > 0) {
              openCounts.set(tagName, count - 1);
              out += `${SHIELD_ESC}C${tagName}]`;
              used = true;
              i = closeIdx + 1;
              continue;
            }
          }
        } else if (CUSTOM_TAG_NAME_RE.test(inner)) {
          openCounts.set(inner, (openCounts.get(inner) ?? 0) + 1);
          out += input.slice(i, closeIdx + 1);
          i = closeIdx + 1;
          continue;
        }
      }
    }
    out += ch;
    i += 1;
  }

  return { text: out, used };
}

function unshieldMatchedNonRichClosingTags(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === SHIELD_ESC && i + 1 < text.length) {
      const next = text[i + 1]!;
      if (next === 'C') {
        out += '[/';
        i += 2;
        continue;
      }
      if (next === SHIELD_ESC) {
        out += SHIELD_ESC;
        i += 2;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

const RAW_URL_RE = /\b(?:https?|wss?):\/\/\S+/gi;
const QUOTED_PATH_INDICATOR_RE =
  /[A-Za-z]:\\|\\\\[^\s\\]+\\|(?:^|[\s(\[\]=:：])\/[^\s/]+|(?<=^|[\s(\[\]=:：,;])[^\s\\(\[\]=:：,;]+\\[^\s\\]+|(?<=^|[\s(\[\]=:：,;])[^\s/(\[\]=:：,;]+(?:\/[^\s/]+){2,}/u;
const QUOTED_NET_INDICATOR_RE =
  /\b(?:https?|wss?):\/\/|\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b|\blocalhost(?::\d{1,5})?(?:\/\S*)?\b|\b[a-z][a-z0-9-]{0,62}:\d{2,5}(?:\/\S*)?\b/i;
const UNQUOTED_PATH_START_RE =
  /(?<![A-Za-z0-9_])[A-Za-z]:\\|\\\\[^\s\\]+\\|(?<=^|[\s(\[\]'"`=:：,;])\/[^\s/]+|(?<=^|[\s()[\],;'"`<>:=：])[^\s\\()[\],;'"`<>:=：]+(?:\\[^\s\\()[\],;'"`<>]+)+|(?<=^|[\s()[\],;'"`<>:=：])[^\s/()[\],;'"`<>:=：]+(?:\/[^\s/()[\],;'"`<>]+){2,}/u;
const RAW_IPV4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g;
const RAW_IPV6_RE =
  /\[[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7}(?:%[^\]]+)?\](?::\d{1,5})?|(?:\b[a-z_][a-z0-9_-]*:)?(?<![0-9a-f])(?:(?:[0-9a-f]{1,4}:){1,7}:[0-9a-f]{0,4}(?::[0-9a-f]{1,4}){0,5}|::[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6}|(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4})(?:%[a-z0-9._-]+)?(?![0-9a-f:])/gi;
const RAW_LOCALHOST_RE = /\blocalhost(?::\d{1,5})?(?:\/\S*)?\b/gi;
const RAW_SINGLE_HOST_PORT_RE = /\b[a-z][a-z0-9-]{0,62}:\d{2,5}(?:\/\S*)?\b/gi;
const RAW_HOST_RE = /\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+(?::\d+)?(?:\/\S*)?\b/gi;
const PAREN_SEMVER_RE =
  /(?<![/\\])[(（]\s*[vV]?([0-9][0-9A-Za-z.+-]*[0-9A-Za-z])\s*[)）](?![/\\])/gu;
const KEYWORD_SEMVER_RE =
  /(?:(?<![/\\A-Za-z0-9_])(?:requires?|needs?|min(?:imum)?|upgrade\s+to|version|ver\.?|gateway|>=)|(?<![/\\])(?:需要|需|要求|升级至|升级到|最低版本|版本))\s*[vV]?([0-9][0-9A-Za-z.+-]*[0-9A-Za-z])(?=$|[\s,.;:!?)）\]】。，；：！？、（【「」》”’"'`])/giu;
const STANDALONE_V_SEMVER_RE =
  /(?:^|[\s,;([（【，；：。])[vV]([0-9][0-9A-Za-z.+-]*[0-9A-Za-z])(?=$|[\s,.;:!?)）\]】。，；：！？、（【「」》”’"'`])/gu;

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_]/.test(ch);
}

function isBareSemverToken(token: string): boolean {
  return /^\d+(?:\.\d+){1,2}$/.test(token) || compareGatewaySemver(token, token) === 0;
}

function containsSensitiveQuotedContent(inner: string): boolean {
  if (QUOTED_PATH_INDICATOR_RE.test(inner) || QUOTED_NET_INDICATOR_RE.test(inner)) {
    return true;
  }
  RAW_IPV6_RE.lastIndex = 0;
  if (RAW_IPV6_RE.test(inner)) {
    return true;
  }
  RAW_HOST_RE.lastIndex = 0;
  let hostMatch: RegExpExecArray | null;
  while ((hostMatch = RAW_HOST_RE.exec(inner)) !== null) {
    if (!isBareSemverToken(hostMatch[0])) {
      return true;
    }
  }
  return false;
}

function findClosingQuoteIndex(text: string, openIdx: number, quote: string): number {
  for (let j = openIdx + 1; j < text.length; j += 1) {
    const c = text[j]!;
    if (c === '\r' || c === '\n') return -1;
    if (c === quote) {
      if (quote === "'" && isWordChar(text[j - 1]) && isWordChar(text[j + 1])) {
        continue;
      }
      return j;
    }
  }
  return -1;
}

/** 精确按同引号闭合扫描引号片段：命中路径/URL/主机/IP 时整段丢弃，否则保留安全引用文案。 */
function stripSensitiveQuotedSpans(input: string): string {
  let out = '';
  let i = 0;
  while (i < input.length) {
    const ch = input[i]!;
    const isQuote = ch === '"' || ch === "'" || ch === '`';
    if (!isQuote || (ch === "'" && isWordChar(input[i - 1]))) {
      out += ch;
      i += 1;
      continue;
    }
    const closeIdx = findClosingQuoteIndex(input, i, ch);
    if (closeIdx === -1) {
      out += ch;
      i += 1;
      continue;
    }
    const inner = input.slice(i + 1, closeIdx);
    out += containsSensitiveQuotedContent(inner) ? ' ' : input.slice(i, closeIdx + 1);
    i = closeIdx + 1;
  }
  return out;
}

function rescueStandaloneSemvers(discardedTail: string): {
  versions: string[];
  lastVersionEnd: number;
} {
  const versions: string[] = [];
  let lastVersionEnd = 0;
  for (const re of [PAREN_SEMVER_RE, KEYWORD_SEMVER_RE, STANDALONE_V_SEMVER_RE]) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(discardedTail)) !== null) {
      const candidate = m[1];
      if (!candidate) continue;
      const normalized = candidate.replace(/^[vV]/, '');
      if (compareGatewaySemver(normalized, normalized) !== 0) continue;
      lastVersionEnd = Math.max(lastVersionEnd, m.index + m[0].length);
      if (!versions.includes(normalized)) {
        versions.push(normalized);
      }
    }
  }
  return { versions, lastVersionEnd };
}

function rescuePostVersionSafeQuotes(postVersionTail: string): string[] {
  const nextPath = UNQUOTED_PATH_START_RE.exec(postVersionTail);
  const safeSlice = nextPath ? postVersionTail.slice(0, nextPath.index) : postVersionTail;
  const labels: string[] = [];
  let i = 0;
  while (i < safeSlice.length) {
    const ch = safeSlice[i]!;
    const isQuote = ch === '"' || ch === "'" || ch === '`';
    if (!isQuote || (ch === "'" && isWordChar(safeSlice[i - 1]))) {
      i += 1;
      continue;
    }
    const closeIdx = findClosingQuoteIndex(safeSlice, i, ch);
    if (closeIdx === -1) {
      i += 1;
      continue;
    }
    const prevCh = safeSlice[i - 1];
    const nextCh = safeSlice[closeIdx + 1];
    const inner = safeSlice.slice(i + 1, closeIdx);
    const full = safeSlice.slice(i, closeIdx + 1);
    if (
      prevCh !== '/' &&
      prevCh !== '\\' &&
      nextCh !== '/' &&
      nextCh !== '\\' &&
      inner.trim().length > 0 &&
      !containsSensitiveQuotedContent(inner) &&
      !labels.includes(full)
    ) {
      labels.push(full);
    }
    i = closeIdx + 1;
  }
  return labels;
}

function finalizeSanitizedPrefix(text: string): string {
  return text
    .replace(RAW_HOST_RE, (match) => (isBareSemverToken(match) ? match : ''))
    .replace(/\b(?:by|from|at|in|on|via)\s*(?=[,.;:!?)(\[\]]|$)/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim();
}

function stripTrailingUnclosedQuote(prefix: string): string {
  let openQuote: string | null = null;
  let openIdx = -1;
  for (let i = 0; i < prefix.length; i += 1) {
    const ch = prefix[i]!;
    if (openQuote === null) {
      if ((ch === '"' || ch === '`') || (ch === "'" && !isWordChar(prefix[i - 1]))) {
        openQuote = ch;
        openIdx = i;
      }
    } else if (ch === openQuote) {
      if (ch === "'" && isWordChar(prefix[i - 1]) && isWordChar(prefix[i + 1])) {
        continue;
      }
      openQuote = null;
      openIdx = -1;
    }
  }
  return openQuote !== null && openIdx >= 0 ? prefix.slice(0, openIdx) : prefix;
}

function stripTrailingUnclosedBracket(prefix: string): string {
  const lastOpen = prefix.lastIndexOf('[');
  if (lastOpen === -1) return prefix;
  const lastClose = prefix.lastIndexOf(']');
  return lastOpen > lastClose ? prefix.slice(0, lastOpen) : prefix;
}

/** 清洗能力提示可见文案中的原始 URL、IPv4/IPv6 地址、主机名与本地/远端绝对路径（遵循 DESIGN.md:47）。 */
export function sanitizeCapabilityNoticeText(raw: string | undefined): string {
  if (!raw) return '';
  const withoutRich = stripRichMarkupTags(raw);
  const shielded = shieldMatchedNonRichClosingTags(withoutRich);
  const restoreShielded = (text: string): string =>
    shielded.used ? unshieldMatchedNonRichClosingTags(text) : text;
  const afterQuotes = stripSensitiveQuotedSpans(shielded.text);
  const afterNetworkStrip = afterQuotes
    .replace(RAW_URL_RE, '')
    .replace(RAW_IPV4_RE, '')
    .replace(RAW_IPV6_RE, '')
    .replace(RAW_LOCALHOST_RE, '')
    .replace(RAW_SINGLE_HOST_PORT_RE, '');

  const pathMatch = UNQUOTED_PATH_START_RE.exec(afterNetworkStrip);
  if (pathMatch) {
    const rawPrefix = stripTrailingUnclosedBracket(
      stripTrailingUnclosedQuote(afterNetworkStrip.slice(0, pathMatch.index)),
    ).replace(/[(\[:：,;\s]+$/u, '');
    const discardedTail = afterNetworkStrip.slice(pathMatch.index);
    const cleanedPrefix = finalizeSanitizedPrefix(rawPrefix);
    const { versions, lastVersionEnd } = rescueStandaloneSemvers(discardedTail);
    const rescued = versions.filter((ver) => !cleanedPrefix.includes(ver));
    const postVersionLabels =
      versions.length > 0 && lastVersionEnd > 0
        ? rescuePostVersionSafeQuotes(discardedTail.slice(lastVersionEnd)).filter(
            (label) => !cleanedPrefix.includes(label),
          )
        : [];
    const parts: string[] = [];
    if (cleanedPrefix) parts.push(cleanedPrefix);
    if (rescued.length > 0) parts.push(`(${rescued.join(', ')})`);
    parts.push(...postVersionLabels);
    return restoreShielded(parts.join(' '));
  }

  return restoreShielded(finalizeSanitizedPrefix(afterNetworkStrip));
}

export const CAPABILITY_MIN_VERSIONS: Readonly<Record<CapabilityId, string | null>> = Object.freeze({
  inlineHeartbeat: '0.22.5',
  changeEvents: '0.22.5',
  foldedHello: '1.0.7',
  fsRename: '1.0.7',
  configUnset: '1.0.7',
  stagedFileUpload: '1.0.7',
  safePausedCronDraft: '1.0.7',
  promptSubmitReplyTo: '1.1.0',
  promptReplaceQueuedReplyTo: '1.1.0',
  promptCancelBatch: '1.1.0',
  providerAuthHealth: '1.1.0',
  approvalRuleSave: '1.1.0',
  recheckDetachedHold: '1.1.0',
  nativePkce: '1.1.0',
  sharedProjectAgents: '1.1.0',
  replayPaging: '1.1.2',
  fileVersionRollback: '1.1.2',
  pendingMemoryReview: '1.1.2',
  skillsManage: '0.21.6',
  skillsRevoked: '1.1.2',
  profileImport: '1.1.2',
  pluginWs: '1.0.7',
  automaticTurns: null,
  promptSendQueuedNext: null,
  groupWorkspace: null,
});

function readCapabilityState(
  profile: GatewayCapabilityProfile,
  capabilityId: CapabilityId,
): CapabilityState {
  switch (capabilityId) {
    case 'foldedHello':
      return profile.transport.foldedHello;
    case 'replayPaging':
      return profile.transport.replayPaging ? 'supported' : 'unknown';
    case 'inlineHeartbeat':
      return profile.transport.inlineHeartbeat ? 'supported' : 'unknown';
    case 'changeEvents':
      return profile.transport.changeEvents ? 'supported' : 'unknown';
    case 'automaticTurns':
      return profile.transport.automaticTurns ? 'supported' : 'unknown';
    case 'promptSubmitReplyTo':
      return profile.rpcFields.promptSubmitReplyTo;
    case 'promptReplaceQueuedReplyTo':
      return profile.rpcFields.promptReplaceQueuedReplyTo;
    case 'promptCancelBatch':
      return profile.rpcFields.promptCancelBatch;
    case 'promptSendQueuedNext':
      return profile.rpcFields.promptSendQueuedNext;
    case 'providerAuthHealth':
    case 'fileVersionRollback':
    case 'pendingMemoryReview':
    case 'approvalRuleSave':
    case 'safePausedCronDraft':
    case 'sharedProjectAgents':
    case 'groupWorkspace':
    case 'stagedFileUpload':
    case 'recheckDetachedHold':
    case 'profileImport':
      return profile.features[capabilityId];
    default:
      return 'unknown';
  }
}

export function resolveCapabilityFeedback(
  profile: GatewayCapabilityProfile,
  capabilityId: CapabilityId,
  context: ResolveCapabilityFeedbackContext = {},
): CapabilityFeedbackDescriptor {
  const lang = context.lang;
  const err = context.error;
  const detail = err?.detail || err?.message;
  const minRequiredVersion = CAPABILITY_MIN_VERSIONS[capabilityId] ?? null;
  const currentVersion = profile.rawVersion;

  // 1. Relay Sidecar policy block (highest precedence — never blame gateway version)
  const isRelayPolicyCapability =
    profile.transportKind === 'relay' &&
    ((capabilityId === 'nativePkce' && !profile.transport.relayAllowsNativeAuth) ||
      (capabilityId === 'pluginWs' && !profile.transport.relayAllowsPluginWs));
  const isRelayError =
    err?.source === 'relay' ||
    (profile.transportKind === 'relay' &&
      (err?.status === 502 || /relay sidecar|relay proxy|upstream redirect blocked/i.test(detail ?? '')));

  if (isRelayPolicyCapability || isRelayError) {
    return {
      capabilityId,
      gatewayId: profile.gatewayId,
      reason: 'relay-blocked',
      currentVersion,
      minRequiredVersion,
      upgradeHint: null,
      titleKey: 'capability.relayBlockedTitle',
      bodyKey: 'capability.relayBlockedBody',
      actionKind: 'switch-direct',
      preserveDrafts: true,
      ...(detail ? { detail } : {}),
      message: coreT('capability.relayBlockedBody', undefined, lang),
    };
  }

  // 2. Authentication / unverified errors take strict precedence over version checks
  const profileKey = context.profileName?.trim() || 'default';
  const profileCaps = profile.byProfile[profileKey];

  if (err?.status === 401 || err?.status === 403 || err?.code === 'FS_RENAME_UNKNOWN') {
    return {
      capabilityId,
      gatewayId: profile.gatewayId,
      reason: 'auth-or-unknown',
      currentVersion,
      minRequiredVersion,
      upgradeHint: null,
      titleKey: 'capability.authUnknownTitle',
      bodyKey: 'capability.authUnknownBody',
      actionKind: 'reauthenticate',
      preserveDrafts: true,
      ...(detail ? { detail } : {}),
      message: coreT('capability.authUnknownBody', undefined, lang),
    };
  }

  if (capabilityId === 'fsRename') {
    const fsState = profileCaps?.fsRename ?? 'unknown';
    if (fsState === 'denied' || err?.status === 501 || err?.code === 'FS_RENAME_DENIED') {
      return {
        capabilityId,
        gatewayId: profile.gatewayId,
        reason: 'backend-disabled',
        currentVersion,
        minRequiredVersion,
        upgradeHint: null,
        titleKey: 'capability.backendDisabledTitle',
        bodyKey: 'capability.fsRenameDeniedBody',
        actionKind: 'none',
        preserveDrafts: true,
        ...(detail ? { detail } : {}),
        message: coreT('capability.fsRenameDeniedBody', undefined, lang),
      };
    }
    if (fsState === 'pending' || err?.code === 'FS_RENAME_PENDING') {
      return {
        capabilityId,
        gatewayId: profile.gatewayId,
        reason: 'backend-disabled',
        currentVersion,
        minRequiredVersion,
        upgradeHint: null,
        titleKey: 'capability.backendDisabledTitle',
        bodyKey: 'capability.fsRenamePendingBody',
        actionKind: 'retry',
        preserveDrafts: true,
        ...(detail ? { detail } : {}),
        message: coreT('capability.fsRenamePendingBody', undefined, lang),
      };
    }
    if (fsState === 'unknown') {
      return {
        capabilityId,
        gatewayId: profile.gatewayId,
        reason: 'auth-or-unknown',
        currentVersion,
        minRequiredVersion,
        upgradeHint: null,
        titleKey: 'capability.authUnknownTitle',
        bodyKey: 'capability.authUnknownBody',
        actionKind: 'reauthenticate',
        preserveDrafts: true,
        ...(detail ? { detail } : {}),
        message: coreT('capability.authUnknownBody', undefined, lang),
      };
    }
  }

  // 3. Backend/policy disabled (HTTP 501, revoked skill 409, deprecated hub 400, managed config_unset=[])
  const isBackendPolicyError =
    err?.status === 501 ||
    err?.status === 409 ||
    err?.code === 'SKILL_REVOKED' ||
    err?.code === 'HUB_SOURCE_DEPRECATED' ||
    (capabilityId === 'configUnset' &&
      profileCaps?.statusVerified === true &&
      Array.isArray(profileCaps.configUnsetPaths) &&
      profileCaps.configUnsetPaths.length === 0);

  if (isBackendPolicyError) {
    const safeDetail = sanitizeCapabilityNoticeText(detail);
    return {
      capabilityId,
      gatewayId: profile.gatewayId,
      reason: 'backend-disabled',
      currentVersion,
      minRequiredVersion,
      upgradeHint: null,
      titleKey: 'capability.backendDisabledTitle',
      bodyKey: 'capability.backendDisabledBody',
      actionKind: 'none',
      preserveDrafts: true,
      ...(detail ? { detail } : {}),
      message: safeDetail || coreT('capability.backendDisabledBody', undefined, lang),
    };
  }

  // 4. Low gateway version: require substantiated released minRequiredVersion AND (current < min OR unknown current with explicit unsupported)
  const capState = readCapabilityState(profile, capabilityId);
  const versionCmp = compareGatewaySemver(currentVersion, minRequiredVersion);
  const hasSubstantiatedMin = minRequiredVersion !== null;
  const isGenuinelyLower = hasSubstantiatedMin && versionCmp !== null && versionCmp < 0;
  const isAlreadyAtOrAboveMin = hasSubstantiatedMin && versionCmp !== null && versionCmp >= 0;
  const isLegacyFsRename = capabilityId === 'fsRename' && profileCaps?.fsRename === 'legacy';
  const isLowVersion =
    hasSubstantiatedMin &&
    (isLegacyFsRename ||
      isGenuinelyLower ||
      (!isAlreadyAtOrAboveMin && (capState === 'unsupported' || err?.rpcCode === -32601)));

  if (isLowVersion && minRequiredVersion) {
    const bodyKey: CoreMessageKey = currentVersion
      ? 'capability.lowVersionBody'
      : 'capability.lowVersionBodyUnknownCurrent';
    const message = currentVersion
      ? coreT(
          'capability.lowVersionBody',
          {
            current: currentVersion,
            required: minRequiredVersion,
            hint: DEFAULT_GATEWAY_UPGRADE_HINT,
          },
          lang,
        )
      : coreT(
          'capability.lowVersionBodyUnknownCurrent',
          {
            required: minRequiredVersion,
            hint: DEFAULT_GATEWAY_UPGRADE_HINT,
          },
          lang,
        );
    return {
      capabilityId,
      gatewayId: profile.gatewayId,
      reason: 'low-gateway-version',
      currentVersion,
      minRequiredVersion,
      upgradeHint: DEFAULT_GATEWAY_UPGRADE_HINT,
      titleKey: 'capability.lowVersionTitle',
      bodyKey,
      actionKind: 'upgrade-guide',
      preserveDrafts: true,
      ...(detail ? { detail } : {}),
      message,
    };
  }

  // Unsupported on current release or unreleased main-only feature -> backend-disabled (never invent a release version)
  if (capState === 'unsupported' || err?.rpcCode === -32601) {
    return {
      capabilityId,
      gatewayId: profile.gatewayId,
      reason: 'backend-disabled',
      currentVersion,
      minRequiredVersion,
      upgradeHint: null,
      titleKey: 'capability.backendDisabledTitle',
      bodyKey: 'capability.backendDisabledBody',
      actionKind: 'none',
      preserveDrafts: true,
      ...(detail ? { detail } : {}),
      message: coreT('capability.backendDisabledBody', undefined, lang),
    };
  }

  // Fallback: unverified / unknown status
  return {
    capabilityId,
    gatewayId: profile.gatewayId,
    reason: 'auth-or-unknown',
    currentVersion,
    minRequiredVersion,
    upgradeHint: null,
    titleKey: 'capability.authUnknownTitle',
    bodyKey: 'capability.authUnknownBody',
    actionKind: profile.statusVerified ? 'refresh-status' : 'reauthenticate',
    preserveDrafts: true,
    ...(detail ? { detail } : {}),
    message: coreT('capability.authUnknownBody', undefined, lang),
  };
}
