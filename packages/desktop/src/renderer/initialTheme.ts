import { isRtlLocale, resolveInitialLang, toBcp47Locale } from '@hermes-flux/core';
import { resolveSkinId } from '@hermes-flux/ui/skins';

// Capacitor sets data-appearance before this script. Preserve its system preference.
const root = document.documentElement;
if (!root.dataset.appearance) {
  try {
    root.dataset.theme = resolveSkinId(localStorage.getItem('hermes_flux_theme') || localStorage.getItem('hermes_aura_theme'));
  // gate-degrade: a blocked storage partition leaves the safe HTML default in place.
  } catch {
    root.dataset.theme = 'obsidian-gold';
  }
}

// Sync <html lang> and <html dir> before first paint to avoid RTL/LTR and locale flash.
let savedLang: string | null = null;
try {
  savedLang = localStorage.getItem('hermes_flux_lang') || localStorage.getItem('hermes_aura_lang');
// gate-degrade: blocked storage falls back to OS/browser preferred languages.
} catch {}
const candidates: string[] = [];
const pushNonEmpty = (items: unknown): void => {
  if (!Array.isArray(items)) return;
  for (const item of items) {
    if (typeof item === 'string' && item.trim()) candidates.push(item.trim());
  }
};
try {
  const win = typeof window !== 'undefined'
    ? (window as {
      hermesDesktop?: { getSystemLocaleInfo?: () => { explicitArg?: boolean; locales?: readonly string[] } };
      __hermesNativeSystemLocales?: readonly string[];
    })
    : undefined;
  const info = win?.hermesDesktop?.getSystemLocaleInfo?.();
  if (Array.isArray(info?.locales) && info.locales.length > 0) {
    pushNonEmpty(info.locales);
  } else {
    pushNonEmpty(win?.__hermesNativeSystemLocales);
  }
  if (candidates.length === 0 && typeof navigator !== 'undefined') {
    const uaMatch = /HermesLocales\/([^\s]+)/.exec(navigator.userAgent || '');
    if (uaMatch) {
      try {
        pushNonEmpty(decodeURIComponent(uaMatch[1]).split(','));
      // gate-degrade: malformed UA locale token falls back to navigator.languages
      } catch {}
    }
  }
  if (candidates.length === 0 && typeof navigator !== 'undefined') {
    if (Array.isArray(navigator.languages) && navigator.languages.length > 0) {
      pushNonEmpty(navigator.languages);
    } else if (navigator.language) {
      pushNonEmpty([navigator.language]);
    }
  }
// gate-degrade: missing preload bridge falls back to default English.
} catch {}
const bcp47 = toBcp47Locale(resolveInitialLang(savedLang, candidates));
root.lang = bcp47;
root.dir = isRtlLocale(bcp47) ? 'rtl' : 'ltr';
