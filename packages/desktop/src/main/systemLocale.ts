import {
  parsePosixLocaleEnv,
  resolveInitialLang,
  resolveSupportedLang,
  type AppLang,
} from '@hermes-flux/core';

export interface DesktopNativeStrings {
  readonly showApp: string;
  readonly quit: string;
  readonly cut: string;
  readonly copy: string;
  readonly paste: string;
  readonly selectAll: string;
  readonly securityVerifyTitle: string;
  readonly saveFileTitle: string;
  readonly selectSaveDirTitle: string;
}

export const DESKTOP_NATIVE_STRINGS: Readonly<Record<AppLang, DesktopNativeStrings>> = {
  en: {
    showApp: 'Show Hermes Flux',
    quit: 'Quit',
    cut: 'Cut',
    copy: 'Copy',
    paste: 'Paste',
    selectAll: 'Select All',
    securityVerifyTitle: 'Security Verification · Hermes Flux',
    saveFileTitle: 'Save File',
    selectSaveDirTitle: 'Select Save Directory',
  },
  zh: {
    showApp: '显示 Hermes Flux',
    quit: '退出',
    cut: '剪切',
    copy: '复制',
    paste: '粘贴',
    selectAll: '全选',
    securityVerifyTitle: '安全验证 · Hermes Flux',
    saveFileTitle: '保存文件',
    selectSaveDirTitle: '选择保存目录',
  },
  'zh-hant': {
    showApp: '顯示 Hermes Flux',
    quit: '結束',
    cut: '剪下',
    copy: '複製',
    paste: '貼上',
    selectAll: '全選',
    securityVerifyTitle: '安全驗證 · Hermes Flux',
    saveFileTitle: '儲存檔案',
    selectSaveDirTitle: '選擇儲存目錄',
  },
  ja: {
    showApp: 'Hermes Flux を表示',
    quit: '終了',
    cut: '切り取り',
    copy: 'コピー',
    paste: '貼り付け',
    selectAll: 'すべて選択',
    securityVerifyTitle: 'セキュリティ確認 · Hermes Flux',
    saveFileTitle: 'ファイルを保存',
    selectSaveDirTitle: '保存先フォルダを選択',
  },
  ko: {
    showApp: 'Hermes Flux 표시',
    quit: '종료',
    cut: '잘라내기',
    copy: '복사',
    paste: '붙여넣기',
    selectAll: '모두 선택',
    securityVerifyTitle: '보안 확인 · Hermes Flux',
    saveFileTitle: '파일 저장',
    selectSaveDirTitle: '저장 폴더 선택',
  },
  es: {
    showApp: 'Mostrar Hermes Flux',
    quit: 'Salir',
    cut: 'Cortar',
    copy: 'Copiar',
    paste: 'Pegar',
    selectAll: 'Seleccionar todo',
    securityVerifyTitle: 'Verificación de seguridad · Hermes Flux',
    saveFileTitle: 'Guardar archivo',
    selectSaveDirTitle: 'Seleccionar carpeta de guardado',
  },
  fr: {
    showApp: 'Afficher Hermes Flux',
    quit: 'Quitter',
    cut: 'Couper',
    copy: 'Copier',
    paste: 'Coller',
    selectAll: 'Tout sélectionner',
    securityVerifyTitle: 'Vérification de sécurité · Hermes Flux',
    saveFileTitle: 'Enregistrer le fichier',
    selectSaveDirTitle: 'Choisir le dossier de destination',
  },
  de: {
    showApp: 'Hermes Flux anzeigen',
    quit: 'Beenden',
    cut: 'Ausschneiden',
    copy: 'Kopieren',
    paste: 'Einfügen',
    selectAll: 'Alles auswählen',
    securityVerifyTitle: 'Sicherheitsprüfung · Hermes Flux',
    saveFileTitle: 'Datei speichern',
    selectSaveDirTitle: 'Speicherordner auswählen',
  },
  pt: {
    showApp: 'Mostrar Hermes Flux',
    quit: 'Sair',
    cut: 'Recortar',
    copy: 'Copiar',
    paste: 'Colar',
    selectAll: 'Selecionar tudo',
    securityVerifyTitle: 'Verificação de segurança · Hermes Flux',
    saveFileTitle: 'Salvar arquivo',
    selectSaveDirTitle: 'Selecionar pasta de destino',
  },
  ru: {
    showApp: 'Показать Hermes Flux',
    quit: 'Выход',
    cut: 'Вырезать',
    copy: 'Копировать',
    paste: 'Вставить',
    selectAll: 'Выделить всё',
    securityVerifyTitle: 'Проверка безопасности · Hermes Flux',
    saveFileTitle: 'Сохранить файл',
    selectSaveDirTitle: 'Выберите папку сохранения',
  },
  it: {
    showApp: 'Mostra Hermes Flux',
    quit: 'Esci',
    cut: 'Taglia',
    copy: 'Copia',
    paste: 'Incolla',
    selectAll: 'Seleziona tutto',
    securityVerifyTitle: 'Verifica di sicurezza · Hermes Flux',
    saveFileTitle: 'Salva file',
    selectSaveDirTitle: 'Seleziona cartella di destinazione',
  },
  tr: {
    showApp: 'Hermes Flux’ı Göster',
    quit: 'Çıkış',
    cut: 'Kes',
    copy: 'Kopyala',
    paste: 'Yapıştır',
    selectAll: 'Tümünü Seç',
    securityVerifyTitle: 'Güvenlik Doğrulaması · Hermes Flux',
    saveFileTitle: 'Dosyayı Kaydet',
    selectSaveDirTitle: 'Kayıt Klasörünü Seç',
  },
  uk: {
    showApp: 'Показати Hermes Flux',
    quit: 'Вийти',
    cut: 'Вирізати',
    copy: 'Копіювати',
    paste: 'Вставити',
    selectAll: 'Виділити все',
    securityVerifyTitle: 'Перевірка безпеки · Hermes Flux',
    saveFileTitle: 'Зберегти файл',
    selectSaveDirTitle: 'Вибрати теку збереження',
  },
  ar: {
    showApp: 'إظهار Hermes Flux',
    quit: 'خروج',
    cut: 'قص',
    copy: 'نسخ',
    paste: 'لصق',
    selectAll: 'تحديد الكل',
    securityVerifyTitle: 'التحقق الأمني · Hermes Flux',
    saveFileTitle: 'حفظ الملف',
    selectSaveDirTitle: 'اختر مجلد الحفظ',
  },
  hu: {
    showApp: 'Hermes Flux megjelenítése',
    quit: 'Kilépés',
    cut: 'Kivágás',
    copy: 'Másolás',
    paste: 'Beillesztés',
    selectAll: 'Összes kijelölése',
    securityVerifyTitle: 'Biztonsági ellenőrzés · Hermes Flux',
    saveFileTitle: 'Fájl mentése',
    selectSaveDirTitle: 'Mentési mappa kiválasztása',
  },
  af: {
    showApp: 'Wys Hermes Flux',
    quit: 'Sluit af',
    cut: 'Knip',
    copy: 'Kopieer',
    paste: 'Plak',
    selectAll: 'Kies alles',
    securityVerifyTitle: 'Sekuriteitsverifikasie · Hermes Flux',
    saveFileTitle: 'Stoor lêer',
    selectSaveDirTitle: 'Kies stoorgids',
  },
  ga: {
    showApp: 'Taispeáin Hermes Flux',
    quit: 'Scoir',
    cut: 'Gearr',
    copy: 'Cóipeáil',
    paste: 'Greamaigh',
    selectAll: 'Roghnaigh uile',
    securityVerifyTitle: 'Fíorú slándála · Hermes Flux',
    saveFileTitle: 'Sábháil comhad',
    selectSaveDirTitle: 'Roghnaigh fillteán sábhála',
  },
};

let activeDesktopLang: AppLang | null = null;
const langListeners = new Set<(lang: AppLang) => void>();

export function getDesktopActiveLang(fallbackLocales?: readonly string[]): AppLang {
  if (activeDesktopLang) return activeDesktopLang;
  return resolveInitialLang(null, fallbackLocales ?? resolveDesktopSystemLocales({}).locales);
}

export function setDesktopActiveLang(raw: string | null | undefined): AppLang {
  const resolved = resolveSupportedLang(raw);
  if (!resolved) return getDesktopActiveLang();
  if (resolved !== activeDesktopLang) {
    activeDesktopLang = resolved;
    for (const listener of langListeners) listener(resolved);
  }
  return activeDesktopLang;
}

export function onDesktopActiveLangChange(listener: (lang: AppLang) => void): () => void {
  langListeners.add(listener);
  return () => {
    langListeners.delete(listener);
  };
}

export function getDesktopNativeStrings(lang?: AppLang): DesktopNativeStrings {
  return DESKTOP_NATIVE_STRINGS[lang ?? getDesktopActiveLang()] ?? DESKTOP_NATIVE_STRINGS.en;
}

export interface DesktopSystemLocaleInfo {
  readonly explicitArg: boolean;
  readonly locales: string[];
}

export interface SystemLocaleAppLike {
  readonly argv?: readonly string[];
  readonly platform?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly getPreferredSystemLanguages?: () => readonly string[];
  readonly getLocale?: () => string;
}

function readExplicitLangArg(argv: readonly string[]): string {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg.startsWith('--lang=')) {
      const value = arg.slice('--lang='.length).trim();
      if (value) return value;
    } else if (arg === '--lang' && i + 1 < argv.length) {
      const value = (argv[i + 1] ?? '').trim();
      if (value) return value;
    }
  }
  return '';
}

function dedupeNonEmpty(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const val = typeof raw === 'string' ? raw.trim() : '';
    if (!val || seen.has(val)) continue;
    seen.add(val);
    out.push(val);
  }
  return out;
}

/**
 * Resolve OS preferred language tags for Windows, macOS, and Linux.
 * When Chromium/Electron is launched with an explicit `--lang=<tag>` switch
 * (e.g. CLI override or cross-OS locale E2E), honor that tag exclusively so
 * host OS preferences never shadow it.
 */
export function resolveDesktopSystemLocales(
  input: SystemLocaleAppLike,
): DesktopSystemLocaleInfo {
  const argv = input.argv ?? process.argv;
  const explicit = readExplicitLangArg(argv);
  if (explicit) {
    return { explicitArg: true, locales: [explicit] };
  }

  const platform = input.platform ?? process.platform;
  const env = input.env ?? process.env;

  if (platform === 'linux') {
    const posix = dedupeNonEmpty(parsePosixLocaleEnv(env));
    if (posix.length > 0) {
      return { explicitArg: false, locales: posix };
    }
  }

  try {
    const preferred = input.getPreferredSystemLanguages?.();
    if (Array.isArray(preferred)) {
      const cleanedPreferred = dedupeNonEmpty(preferred);
      if (cleanedPreferred.length > 0) {
        return { explicitArg: false, locales: cleanedPreferred };
      }
    }
  // gate-degrade: older Electron stubs or test hosts may not implement getPreferredSystemLanguages
  } catch {}

  try {
    const primary = input.getLocale?.();
    if (typeof primary === 'string' && primary.trim()) {
      return { explicitArg: false, locales: [primary.trim()] };
    }
  // gate-degrade: fallback gracefully when app.getLocale is unavailable before ready
  } catch {}

  return { explicitArg: false, locales: [] };
}
