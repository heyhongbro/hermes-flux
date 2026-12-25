/**
 * Cross-platform locale registry, normalization, and system-language matching.
 * Single source of truth aligned with upstream NousResearch/hermes-agent
 * bundled language list (17 locales).
 *
 * Pure TypeScript — zero DOM / Node / Electron imports.
 */

export const APP_LANGS = [
  'en',
  'zh',
  'zh-hant',
  'ja',
  'ko',
  'es',
  'fr',
  'de',
  'pt',
  'ru',
  'it',
  'tr',
  'uk',
  'ar',
  'hu',
  'af',
  'ga',
] as const;

export type AppLang = (typeof APP_LANGS)[number];

export type Bcp47Locale =
  | 'en-US'
  | 'zh-CN'
  | 'zh-TW'
  | 'ja-JP'
  | 'ko-KR'
  | 'es-ES'
  | 'fr-FR'
  | 'de-DE'
  | 'pt-BR'
  | 'ru-RU'
  | 'it-IT'
  | 'tr-TR'
  | 'uk-UA'
  | 'ar-SA'
  | 'hu-HU'
  | 'af-ZA'
  | 'ga-IE';

export interface SupportedLanguageMeta {
  readonly id: AppLang;
  readonly bcp47: Bcp47Locale;
  readonly endonym: string;
  readonly rtl: boolean;
}

export const SUPPORTED_LANGUAGES: readonly SupportedLanguageMeta[] = [
  { id: 'en', bcp47: 'en-US', endonym: 'English', rtl: false },
  { id: 'zh', bcp47: 'zh-CN', endonym: '简体中文', rtl: false },
  { id: 'zh-hant', bcp47: 'zh-TW', endonym: '繁體中文', rtl: false },
  { id: 'ja', bcp47: 'ja-JP', endonym: '日本語', rtl: false },
  { id: 'ko', bcp47: 'ko-KR', endonym: '한국어', rtl: false },
  { id: 'es', bcp47: 'es-ES', endonym: 'Español', rtl: false },
  { id: 'fr', bcp47: 'fr-FR', endonym: 'Français', rtl: false },
  { id: 'de', bcp47: 'de-DE', endonym: 'Deutsch', rtl: false },
  { id: 'pt', bcp47: 'pt-BR', endonym: 'Português', rtl: false },
  { id: 'ru', bcp47: 'ru-RU', endonym: 'Русский', rtl: false },
  { id: 'it', bcp47: 'it-IT', endonym: 'Italiano', rtl: false },
  { id: 'tr', bcp47: 'tr-TR', endonym: 'Türkçe', rtl: false },
  { id: 'uk', bcp47: 'uk-UA', endonym: 'Українська', rtl: false },
  { id: 'ar', bcp47: 'ar-SA', endonym: 'العربية', rtl: true },
  { id: 'hu', bcp47: 'hu-HU', endonym: 'Magyar', rtl: false },
  { id: 'af', bcp47: 'af-ZA', endonym: 'Afrikaans', rtl: false },
  { id: 'ga', bcp47: 'ga-IE', endonym: 'Gaeilge', rtl: false },
] as const;

export const LOCALE_ENDONYMS: Readonly<Record<AppLang, string>> = {
  en: 'English',
  zh: '简体中文',
  'zh-hant': '繁體中文',
  ja: '日本語',
  ko: '한국어',
  es: 'Español',
  fr: 'Français',
  de: 'Deutsch',
  pt: 'Português',
  ru: 'Русский',
  it: 'Italiano',
  tr: 'Türkçe',
  uk: 'Українська',
  ar: 'العربية',
  hu: 'Magyar',
  af: 'Afrikaans',
  ga: 'Gaeilge',
};

export const RTL_LOCALES: ReadonlySet<string> = new Set<string>(['ar', 'ar-SA']);

const LANG_META_BY_ID = new Map<AppLang, SupportedLanguageMeta>(
  SUPPORTED_LANGUAGES.map((meta) => [meta.id, meta]),
);

const APP_LANG_SET = new Set<string>(APP_LANGS);

const EXACT_ALIAS_MAP = new Map<string, AppLang>([
  // Exact BCP-47 tags (lowercased)
  ...SUPPORTED_LANGUAGES.map((meta): [string, AppLang] => [meta.bcp47.toLowerCase(), meta.id]),
  // English
  ['english', 'en'],
  // Chinese (Simplified vs Traditional)
  ['chinese', 'zh'],
  ['mandarin', 'zh'],
  ['zh-hans', 'zh'],
  ['zh-sg', 'zh'],
  ['zh-hans-cn', 'zh'],
  ['zh-hans-sg', 'zh'],
  ['zh-hans-hk', 'zh'],
  ['zh-hans-mo', 'zh'],
  ['traditional-chinese', 'zh-hant'],
  ['zh-hant', 'zh-hant'],
  ['zh-hk', 'zh-hant'],
  ['zh-mo', 'zh-hant'],
  ['zh-hant-tw', 'zh-hant'],
  ['zh-hant-hk', 'zh-hant'],
  ['zh-hant-mo', 'zh-hant'],
  // Japanese
  ['japanese', 'ja'],
  ['jp', 'ja'],
  // Korean
  ['korean', 'ko'],
  // Spanish
  ['spanish', 'es'],
  // French
  ['french', 'fr'],
  // German
  ['german', 'de'],
  // Portuguese
  ['portuguese', 'pt'],
  // Russian
  ['russian', 'ru'],
  // Italian
  ['italian', 'it'],
  // Turkish
  ['turkish', 'tr'],
  // Ukrainian
  ['ukrainian', 'uk'],
  ['ua', 'uk'],
  // Arabic
  ['arabic', 'ar'],
  // Hungarian
  ['hungarian', 'hu'],
  // Afrikaans
  ['afrikaans', 'af'],
  // Irish
  ['irish', 'ga'],
]);

const IGNORED_POSIX_TOKENS = new Set(['c', 'posix']);

/**
 * Strip POSIX encoding/modifier suffixes (e.g. `.UTF-8`, `@euro`), lowercase,
 * and convert underscores to hyphens. Returns `''` for empty or C/POSIX tokens.
 */
export function normalizeLocaleToken(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '';
  let token = raw.trim();
  if (!token) return '';
  const atIdx = token.indexOf('@');
  if (atIdx !== -1) token = token.slice(0, atIdx);
  const dotIdx = token.indexOf('.');
  if (dotIdx !== -1) token = token.slice(0, dotIdx);
  const normalized = token.trim().replace(/_/g, '-').toLowerCase();
  if (!normalized || IGNORED_POSIX_TOKENS.has(normalized)) return '';
  return normalized;
}

/**
 * Extract ordered locale candidates from POSIX environment variables
 * (`LC_ALL` -> `LC_MESSAGES` -> colon-delimited `LANGUAGE` -> `LANG`).
 */
export function parsePosixLocaleEnv(
  env: Readonly<Record<string, string | undefined>> | undefined,
): string[] {
  if (!env) return [];
  const rawList: string[] = [];
  if (env.LC_ALL) rawList.push(env.LC_ALL);
  if (env.LC_MESSAGES) rawList.push(env.LC_MESSAGES);
  if (env.LANGUAGE) {
    for (const part of env.LANGUAGE.split(':')) {
      if (part.trim()) rawList.push(part.trim());
    }
  }
  if (env.LANG) rawList.push(env.LANG);
  return rawList.filter((item) => normalizeLocaleToken(item).length > 0);
}

/**
 * Resolve any user-supplied locale tag, BCP-47 string, POSIX tag, or alias
 * into a canonical supported `AppLang`, or `null` if unsupported.
 */
export function resolveSupportedLang(raw: string | null | undefined): AppLang | null {
  const token = normalizeLocaleToken(raw);
  if (!token) return null;

  if (APP_LANG_SET.has(token)) {
    return token as AppLang;
  }

  const exact = EXACT_ALIAS_MAP.get(token);
  if (exact) return exact;

  // Traditional Chinese disambiguation for extended subtags (e.g. zh-hant-xyz, zh-tw-u-...)
  if (token.startsWith('zh-hant') || token.startsWith('zh-tw') || token.startsWith('zh-hk') || token.startsWith('zh-mo')) {
    return 'zh-hant';
  }
  if (token.startsWith('zh-hans') || token.startsWith('zh-cn') || token.startsWith('zh-sg')) {
    return 'zh';
  }

  const base = token.split('-', 1)[0];
  if (base && APP_LANG_SET.has(base)) {
    return base as AppLang;
  }
  return base ? (EXACT_ALIAS_MAP.get(base) ?? null) : null;
}

/**
 * Pick the first supported `AppLang` from system/browser locale candidates,
 * falling back to `'en'` when none match.
 */
export function matchSystemLocale(
  candidates: readonly string[] | string | null | undefined,
): AppLang {
  const list = Array.isArray(candidates)
    ? candidates
    : typeof candidates === 'string'
      ? [candidates]
      : [];
  for (const candidate of list) {
    const resolved = resolveSupportedLang(candidate);
    if (resolved) return resolved;
  }
  return 'en';
}

/**
 * Resolve initial UI language:
 *   1. Valid saved user preference (`hermes_flux_lang`)
 *   2. First supported locale in `systemLocales`
 *   3. Fallback `'en'`
 */
export function resolveInitialLang(
  savedLang: string | null | undefined,
  systemLocales?: readonly string[] | string | null,
): AppLang {
  const saved = resolveSupportedLang(savedLang);
  if (saved) return saved;
  return matchSystemLocale(systemLocales);
}

/** Map any `AppLang` or BCP-47 locale tag to its canonical `Bcp47Locale` (`'en-US'` fallback). */
export function toBcp47Locale(langOrLocale: string | null | undefined): Bcp47Locale {
  const id = resolveSupportedLang(langOrLocale) ?? 'en';
  return LANG_META_BY_ID.get(id)?.bcp47 ?? 'en-US';
}

/** Map any BCP-47 locale tag or `AppLang` to its canonical `AppLang` (`'en'` fallback). */
export function localeToAppLang(langOrLocale: string | null | undefined): AppLang {
  return resolveSupportedLang(langOrLocale) ?? 'en';
}

/** Return the native endonym display label for a language (`'English'` fallback). */
export function getLanguageEndonym(langOrLocale: string | null | undefined): string {
  const id = resolveSupportedLang(langOrLocale) ?? 'en';
  return LANG_META_BY_ID.get(id)?.endonym ?? 'English';
}

/** Whether a language flows right-to-left (currently only `'ar'` / `'ar-SA'`). */
export function isRtlLocale(langOrLocale: string | null | undefined): boolean {
  const id = resolveSupportedLang(langOrLocale);
  return id !== null && (LANG_META_BY_ID.get(id)?.rtl ?? false);
}

/** Collapse any `AppLang` / BCP-47 locale to the update manifest's bilingual `'zh' | 'en'` key. */
export function toUpdateLocale(langOrLocale: string | null | undefined): 'zh' | 'en' {
  const id = resolveSupportedLang(langOrLocale);
  return id === 'zh' || id === 'zh-hant' ? 'zh' : 'en';
}
