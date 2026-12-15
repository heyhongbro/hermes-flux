/**
 * 群聊消息发言人展示解析（唯一实现）。
 *
 * 【设计意图 (Why)】
 *   网关 `groups.log` 返回的 `actor` 常仅含 profile ID（如 `flux-probe-bot`、`default`）
 *   而无 `display_name`。若直接把 `entry.senderProfile` 渲染为发言人名称与头像键，
 *   会出现「对话内显示 ID 而非昵称」以及「跨网关同名 Profile 串用头像」的问题。
 *   本纯函数统一按当前网关作用域从 `profiles` 解析 `displayName`、`profileKey` 与 `senderAvatar`。
 */

import type { AgentProfile } from '@hermes-flux/core';

export interface GroupSenderPresentation {
  role: 'user' | 'assistant';
  sender: string;
  senderProfile: string;
  senderAvatar: string;
}

export function resolveGroupSenderPresentation(params: {
  rawSenderProfile?: string;
  actorKind?: string;
  profiles: readonly AgentProfile[];
  gatewayId?: string;
  gatewayCount?: number;
  resolveAgentAvatar: (name: string, gatewayId?: string) => string;
}): GroupSenderPresentation {
  const rawSender = (params.rawSenderProfile || '').trim();
  const isUser = params.actorKind === 'user' || rawSender === 'user';
  if (isUser) {
    return {
      role: 'user',
      sender: 'user',
      senderProfile: 'user',
      senderAvatar: '',
    };
  }

  const lower = rawSender.toLowerCase();
  const targetGw = params.gatewayId || undefined;
  const allowUnscoped = (params.gatewayCount ?? 1) < 2 || !targetGw;

  let matched: AgentProfile | undefined;
  if (lower) {
    if (targetGw) {
      matched = params.profiles.find(
        (p) =>
          p.gatewayId === targetGw &&
          (p.name.toLowerCase() === lower || p.displayName?.toLowerCase() === lower),
      );
    }
    if (!matched && allowUnscoped) {
      matched = params.profiles.find(
        (p) =>
          (!targetGw || !p.gatewayId) &&
          (p.name.toLowerCase() === lower || p.displayName?.toLowerCase() === lower),
      );
    }
  }

  const profileKey = matched?.name || rawSender || 'Agent';
  const sender = matched?.displayName?.trim() || matched?.name || rawSender || 'Agent';
  const senderAvatar =
    matched?.avatar ||
    params.resolveAgentAvatar(profileKey, targetGw) ||
    (sender !== profileKey ? params.resolveAgentAvatar(sender, targetGw) : '');

  return {
    role: 'assistant',
    sender,
    senderProfile: profileKey,
    senderAvatar,
  };
}
