/**
 * 移动端输入舱斜杠命令、技能与 @ 文件引用联动辅助模块 (MobileComposerCompletion)
 *
 * 【设计意图 (Why)】
 *   复用桌面端同一套 `inputCompletion` 通道与 `parseMentionToken` 协议语义，
 *   将移动端输入草稿的 `/` 与 `@` 联想触发、Agent/文件候选合并、芯片徽章增删及清理逻辑
 *   独立抽离，避免 `mobileShellCoordinator.ts` 逼近 1500 行门禁上限并保证纯函数可单测。
 */

import {
  t,
  type ComposerBadgeItem,
  type MentionReferenceOption,
  type SlashCommandOption,
} from '@hermes-flux/ui';
import { parseMentionToken } from '../mentionToken.js';
import type { AppState } from '../state/appState.js';

export interface MobileComposerCompletionDeps {
  getState: () => AppState;
  render: () => void;
  requestSlashCompletion?: (prefix: string) => void;
  requestPathCompletion?: (query: string, agentItems: MentionReferenceOption[]) => void;
  cancelPendingCompletions?: () => void;
  nextId?: () => string;
}

export interface MobileComposerCompletionHandlers {
  onComposerDraftChange: (text: string, caret: number) => void;
  onSelectComposerSlashItem: (cmd: SlashCommandOption) => void;
  onSelectComposerMentionItem: (item: MentionReferenceOption) => void;
  onRemoveComposerBadge: (badgeId: string) => void;
  onDismissComposerPoppers: () => void;
  clearOnSend: () => void;
}

export function createMobileComposerCompletionHandlers(
  deps: MobileComposerCompletionDeps,
): MobileComposerCompletionHandlers {
  const genId = (): string =>
    deps.nextId ? deps.nextId() : `mbadge-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  const collectAgentMentionItems = (state: AppState): MentionReferenceOption[] => {
    const items: MentionReferenceOption[] = [];
    const focusedGw = state.activeFocus?.gatewayId || state.activeGatewayId;
    const allowCrossGw = !focusedGw || (state.gatewayCount ?? 1) < 2;
    if (state.activeFocus.type === 'group') {
      items.push({ type: 'agent', name: 'all', detail: t('mention.allDetail') });
      const activeRoomId = state.activeFocus.roomId;
      const room =
        state.groupRooms.find(
          (r) => r.roomId === activeRoomId && (!focusedGw || !r.gatewayId || r.gatewayId === focusedGw),
        ) ?? (allowCrossGw ? state.groupRooms.find((r) => r.roomId === activeRoomId) : undefined);
      if (room) {
        for (const member of room.members) {
          items.push({ type: 'agent', name: member, detail: t('mention.groupMember') });
        }
      }
      return items;
    }
    const selfName = state.activeFocus.type === 'bot' ? state.activeFocus.botName : null;
    for (const p of state.profiles) {
      if (!allowCrossGw && p.gatewayId && p.gatewayId !== focusedGw) continue;
      if (selfName && (p.name === selfName || p.displayName === selfName)) continue;
      items.push({ type: 'agent', name: p.displayName || p.name, detail: p.name });
    }
    return items;
  };

  const onComposerDraftChange = (text: string, caret: number): void => {
    const state = deps.getState();
    const safeCaret = Math.max(0, Math.min(text.length, caret));
    const textBeforeCursor = text.slice(0, safeCaret);

    const slashMatch = /(?:^|\s)\/([a-zA-Z0-9_-]*)$/.exec(textBeforeCursor);
    if (slashMatch) {
      state.mentionPopperOpen = false;
      deps.requestSlashCompletion?.(slashMatch[1]);
      return;
    }
    if (state.slashPopperOpen) {
      state.slashPopperOpen = false;
      deps.render();
    }

    const mentionToken = parseMentionToken(textBeforeCursor);
    if (mentionToken) {
      const query = mentionToken.query;
      const agentItems = mentionToken.isPath ? [] : collectAgentMentionItems(state);
      const filteredAgents = agentItems.filter((m) => m.name.toLowerCase().includes(query.toLowerCase()));
      state.mentionItems = filteredAgents;
      state.mentionPopperOpen = filteredAgents.length > 0;
      state.slashPopperOpen = false;
      deps.render();
      deps.requestPathCompletion?.(query, agentItems);
      return;
    }
    deps.cancelPendingCompletions?.();
    if (state.mentionPopperOpen) {
      state.mentionPopperOpen = false;
      deps.render();
    }
  };

  const onSelectComposerSlashItem = (cmd: SlashCommandOption): void => {
    const state = deps.getState();
    const rawCmd = (cmd.name || '').trim();
    if (!rawCmd) return;
    const normalized = rawCmd.startsWith('/') ? rawCmd : `/${rawCmd}`;
    const existing = state.composerBadges || [];
    if (cmd.isSkill) {
      const badge: ComposerBadgeItem = {
        id: genId(),
        type: 'skill',
        name: normalized.replace(/^\//, ''),
        rawText: normalized,
      };
      state.composerBadges = [...existing, badge];
    } else {
      const badge: ComposerBadgeItem = {
        id: genId(),
        type: 'command',
        name: normalized,
        rawText: normalized,
      };
      state.composerBadges = [badge, ...existing.filter((b) => b.type !== 'command')];
    }
    state.slashPopperOpen = false;
    deps.cancelPendingCompletions?.();
    deps.render();
  };

  const onSelectComposerMentionItem = (item: MentionReferenceOption): void => {
    const state = deps.getState();
    const mention = (item.name || '').trim();
    if (!mention) return;
    const isFile = item.type === 'file';
    const basename = isFile ? (mention.split(/[/\\]/).pop() || mention) : mention;
    const badge: ComposerBadgeItem = {
      id: genId(),
      type: isFile ? 'file' : 'agent',
      name: basename,
      path: isFile ? mention : undefined,
      rawText: `@${mention}`,
    };
    state.composerBadges = [...(state.composerBadges || []), badge];
    state.mentionPopperOpen = false;
    deps.cancelPendingCompletions?.();
    if (!isFile) {
      state.pickedMention = { profile: mention, token: `@${mention}` };
    }
    deps.render();
  };

  const onRemoveComposerBadge = (badgeId: string): void => {
    const state = deps.getState();
    state.composerBadges = (state.composerBadges || []).filter((b) => b.id !== badgeId);
    deps.render();
  };

  const onDismissComposerPoppers = (): void => {
    deps.cancelPendingCompletions?.();
    const state = deps.getState();
    if (!state.slashPopperOpen && !state.mentionPopperOpen) return;
    state.slashPopperOpen = false;
    state.mentionPopperOpen = false;
    deps.render();
  };

  const clearOnSend = (): void => {
    deps.cancelPendingCompletions?.();
    const state = deps.getState();
    const hadState =
      (state.composerBadges?.length ?? 0) > 0 || state.slashPopperOpen || state.mentionPopperOpen;
    state.composerBadges = [];
    state.slashPopperOpen = false;
    state.mentionPopperOpen = false;
    if (hadState) deps.render();
  };

  return {
    onComposerDraftChange,
    onSelectComposerSlashItem,
    onSelectComposerMentionItem,
    onRemoveComposerBadge,
    onDismissComposerPoppers,
    clearOnSend,
  };
}
