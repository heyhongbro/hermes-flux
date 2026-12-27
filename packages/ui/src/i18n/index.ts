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

import {
  APP_LANGS,
  SUPPORTED_LANGUAGES,
  LOCALE_ENDONYMS,
  RTL_LOCALES,
  normalizeLocaleToken,
  parsePosixLocaleEnv,
  resolveSupportedLang,
  matchSystemLocale,
  resolveInitialLang,
  setCoreLocale,
  toBcp47Locale,
  localeToAppLang,
  getLanguageEndonym,
  isRtlLocale,
  toUpdateLocale,
  type AppLang,
  type Bcp47Locale,
  type SupportedLanguageMeta,
} from '@hermes-flux/core';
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
import { zhKanban, enKanban } from './messages/kanban.js';
import { dict as zhHantDict } from './messages/locales/zh-hant/index.js';
import { dict as jaDict } from './messages/locales/ja/index.js';
import { dict as koDict } from './messages/locales/ko/index.js';
import { dict as esDict } from './messages/locales/es/index.js';
import { dict as frDict } from './messages/locales/fr/index.js';
import { dict as deDict } from './messages/locales/de/index.js';
import { dict as ptDict } from './messages/locales/pt/index.js';
import { dict as ruDict } from './messages/locales/ru/index.js';
import { dict as itDict } from './messages/locales/it/index.js';
import { dict as trDict } from './messages/locales/tr/index.js';
import { dict as ukDict } from './messages/locales/uk/index.js';
import { dict as arDict } from './messages/locales/ar/index.js';
import { dict as huDict } from './messages/locales/hu/index.js';
import { dict as afDict } from './messages/locales/af/index.js';
import { dict as gaDict } from './messages/locales/ga/index.js';

export {
  APP_LANGS,
  SUPPORTED_LANGUAGES,
  LOCALE_ENDONYMS,
  RTL_LOCALES,
  normalizeLocaleToken,
  parsePosixLocaleEnv,
  resolveSupportedLang,
  matchSystemLocale,
  resolveInitialLang,
  toBcp47Locale,
  localeToAppLang,
  getLanguageEndonym,
  isRtlLocale,
  toUpdateLocale,
  type AppLang,
  type Bcp47Locale,
  type SupportedLanguageMeta,
};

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
  ...zhKanban,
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
  ...enKanban,
};
export type Locale = Bcp47Locale;
export const DICTIONARIES: Record<Locale, Record<I18nKey, string>> = {
  'en-US': enDict,
  'zh-CN': zhDict,
  'zh-TW': zhHantDict,
  'ja-JP': jaDict,
  'ko-KR': koDict,
  'es-ES': esDict,
  'fr-FR': frDict,
  'de-DE': deDict,
  'pt-BR': ptDict,
  'ru-RU': ruDict,
  'it-IT': itDict,
  'tr-TR': trDict,
  'uk-UA': ukDict,
  'ar-SA': arDict,
  'hu-HU': huDict,
  'af-ZA': afDict,
  'ga-IE': gaDict,
};
export const LANGUAGE_SELECT_GROUPS = [
  {
    label: '',
    options: SUPPORTED_LANGUAGES.map((item) => ({
      value: item.id,
      label: item.endonym,
    })),
  },
] as const;
let currentLocale: Locale = 'zh-CN';
export function setLocale(locale: Locale | AppLang): void {
  currentLocale = toBcp47Locale(locale);
  setCoreLocale(localeToAppLang(currentLocale));
  if (typeof document !== 'undefined') {
    document.documentElement.lang = currentLocale;
    document.documentElement.dir = isRtlLocale(currentLocale) ? 'rtl' : 'ltr';
  }
}
export function getLocale(): Locale {
  return currentLocale;
}
export function t(key: I18nKey, params?: Record<string, string | number>): string {
  const dict = DICTIONARIES[currentLocale] || enDict;
  const text: string = dict[key] ?? enDict[key] ?? zhDict[key] ?? key;
  if (!params) return text;
  return text.replace(/\{([\w.-]+)\}/g, (token, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : token);
}
