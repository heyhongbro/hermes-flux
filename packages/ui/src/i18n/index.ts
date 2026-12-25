/**
 * Hermes Flux Standardized i18n Architecture (OpenChamber Parity)
 * Flat key dictionary with compile-time parity validation.
 *
 * 设计意图 (Why)：词条按功能域拆入 ./messages/*，本文件只做合并、类型收口与查表。
 * 约束与规则 (Rules)：
 *   1. messages/* 片段禁止任何类型注解，否则该域 key 会从 I18nKey 中消失（TS2345/TS2344）；
 *   2. enDict 保留 Record<I18nKey, string> 注解，缺 key 会在编译期报 TS2741；
 *   3. 中英文占位符保持一致，参数仅替换一次，保留用户输入中的美元符和花括号。
 */

import { zhChrome, enChrome } from './messages/chrome.js';
import { zhSettings, enSettings } from './messages/settings.js';
import { zhGatewayDetails, enGatewayDetails } from './messages/gatewayDetails.js';
import { zhRelayAccess, enRelayAccess } from './messages/relayAccess.js';
import { zhSlash, enSlash } from './messages/slash.js';
import { zhBot, enBot } from './messages/bot.js';
import { zhConversation, enConversation } from './messages/conversation.js';
import { zhDock, enDock } from './messages/dock.js';
import { zhInspector, enInspector } from './messages/inspector.js';
import { zhAgents, enAgents } from './messages/agents.js';
import { zhGallery, enGallery } from './messages/gallery.js';
import { zhStatusPod, enStatusPod } from './messages/statusPod.js';
import { zhMobile, enMobile } from './messages/mobile.js';
import { zhInteractive, enInteractive } from './messages/interactive.js';
import { zhAutomation, enAutomation } from './messages/automation.js';

export const zhDict = {
  ...zhChrome,
  ...zhSettings,
  ...zhGatewayDetails,
  ...zhRelayAccess,
  ...zhSlash,
  ...zhBot,
  ...zhConversation,
  ...zhDock,
  ...zhInspector,
  ...zhAgents,
  ...zhGallery,
  ...zhStatusPod,
  ...zhMobile,
  ...zhInteractive,
  ...zhAutomation,
} as const;

export type I18nKey = keyof typeof zhDict;

export const enDict: Record<I18nKey, string> = {
  ...enChrome,
  ...enSettings,
  ...enGatewayDetails,
  ...enRelayAccess,
  ...enSlash,
  ...enBot,
  ...enConversation,
  ...enDock,
  ...enInspector,
  ...enAgents,
  ...enGallery,
  ...enStatusPod,
  ...enMobile,
  ...enInteractive,
  ...enAutomation,
};
export type Locale = 'zh-CN' | 'en-US';
export const DICTIONARIES: Record<Locale, Record<I18nKey, string>> = {
  'zh-CN': zhDict,
  'en-US': enDict,
};
let currentLocale: Locale = 'zh-CN';
export function setLocale(locale: Locale): void {
  currentLocale = locale;
  if (typeof document !== 'undefined') {
    document.documentElement.lang = locale;
  }
}
export function getLocale(): Locale {
  return currentLocale;
}
export function t(key: I18nKey, params?: Record<string, string | number>): string {
  const dict = DICTIONARIES[currentLocale] || zhDict;
  const text: string = dict[key] ?? zhDict[key] ?? key;
  if (!params) return text;
  return text.replace(/\{([\w.-]+)\}/g, (token, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : token);
}
