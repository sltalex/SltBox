import enUS from '../locales/en-US.json';

export type ShippedLocale =
  | 'zh-CN'
  | 'zh-TW'
  | 'en-US'
  | 'ja-JP'
  | 'ko-KR'
  | 'es-ES'
  | 'pt-BR'
  | 'ru-RU'
  | 'de-DE';
export type LanguageSetting = 'auto' | ShippedLocale;

export const SHIPPED_LOCALES: readonly ShippedLocale[] = [
  'zh-CN',
  'zh-TW',
  'en-US',
  'ja-JP',
  'ko-KR',
  'es-ES',
  'pt-BR',
  'ru-RU',
  'de-DE',
];

const LOCALE_LOADERS: Partial<
  Record<ShippedLocale, () => Promise<{ default: Record<string, unknown> }>>
> = {
  'zh-CN': () => import('../locales/zh-CN.json'),
  'zh-TW': () => import('../locales/zh-TW.json'),
  'ja-JP': () => import('../locales/ja-JP.json'),
  'ko-KR': () => import('../locales/ko-KR.json'),
  'es-ES': () => import('../locales/es-ES.json'),
  'pt-BR': () => import('../locales/pt-BR.json'),
  'ru-RU': () => import('../locales/ru-RU.json'),
  'de-DE': () => import('../locales/de-DE.json'),
};

const FLAT_CATALOGS: Partial<Record<ShippedLocale, Record<string, string>>> = {
  'en-US': {},
};

const inflightLoads = new Map<ShippedLocale, Promise<void>>();
const localeLoadedListeners = new Set<(locale: ShippedLocale) => void>();
const localeChangeListeners = new Set<(locale: ShippedLocale) => void>();

function notifyLocaleChange(locale: ShippedLocale): void {
  for (const cb of localeChangeListeners) {
    try {
      cb(locale);
    } catch {
      /* ignore listener error */
    }
  }
}

function flatten(prefix: string, obj: Record<string, unknown>, out: Record<string, string>): void {
  for (const [k, v] of Object.entries(obj)) {
    if (k === '_version') continue;
    const next = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') {
      out[next] = v;
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      flatten(next, v as Record<string, unknown>, out);
    }
  }
}

flatten('', enUS as Record<string, unknown>, FLAT_CATALOGS['en-US']!);

function pruneInactiveCatalogs(keep: ShippedLocale): void {
  for (const key of Object.keys(FLAT_CATALOGS) as ShippedLocale[]) {
    if (key !== 'en-US' && key !== keep) {
      delete FLAT_CATALOGS[key];
    }
  }
}

export function onLocaleLoaded(cb: (locale: ShippedLocale) => void): () => void {
  localeLoadedListeners.add(cb);
  return () => {
    localeLoadedListeners.delete(cb);
  };
}

export function onLocaleChange(cb: (locale: ShippedLocale) => void): () => void {
  localeChangeListeners.add(cb);
  return () => {
    localeChangeListeners.delete(cb);
  };
}

export function ensureLocaleLoaded(locale: ShippedLocale): Promise<void> {
  if (FLAT_CATALOGS[locale]) {
    pruneInactiveCatalogs(locale);
    return Promise.resolve();
  }
  const existing = inflightLoads.get(locale);
  if (existing) return existing;
  const loader = LOCALE_LOADERS[locale];
  if (!loader) return Promise.resolve();
  const promise = loader()
    .then((mod) => {
      const flat: Record<string, string> = {};
      flatten('', (mod.default ?? mod) as Record<string, unknown>, flat);
      FLAT_CATALOGS[locale] = flat;
      pruneInactiveCatalogs(activeLocale);
      if (activeLocale === locale) {
        for (const cb of localeLoadedListeners) {
          try {
            cb(locale);
          } catch {
            /* ignore listener error */
          }
        }
        notifyLocaleChange(locale);
      }
    })
    .catch(() => {
      /* keep en-US fallback */
    })
    .finally(() => {
      inflightLoads.delete(locale);
    });
  inflightLoads.set(locale, promise);
  return promise;
}

function isSimplifiedChinese(normalized: string): boolean {
  const parts = normalized.split('-');
  return !parts.some((p) => p === 'hant' || p === 'tw' || p === 'hk' || p === 'mo');
}

export function resolveLocaleTag(raw?: string | null): ShippedLocale {
  const clean = (raw || '').trim().split('.')[0].split('@')[0];
  if (!clean) return 'en-US';
  const normalized = clean.replace(/_/g, '-').toLowerCase();
  const primary = normalized.split('-')[0];
  if (primary === 'zh') {
    return isSimplifiedChinese(normalized) ? 'zh-CN' : 'zh-TW';
  }
  if (primary === 'ja') return 'ja-JP';
  if (primary === 'ko') return 'ko-KR';
  if (primary === 'es') return 'es-ES';
  if (primary === 'pt') return 'pt-BR';
  if (primary === 'ru') return 'ru-RU';
  if (primary === 'de') return 'de-DE';
  if (primary === 'en') return 'en-US';
  return 'en-US';
}

export function detectBrowserLocale(): ShippedLocale {
  const navLang =
    (typeof navigator !== 'undefined' && (navigator.languages?.[0] || navigator.language)) ||
    'zh-CN';
  return resolveLocaleTag(navLang);
}

export function normalizeLanguageSetting(raw?: string | null): LanguageSetting {
  const clean = (raw || '').trim();
  if (!clean || clean.toLowerCase() === 'auto') return 'auto';
  return resolveLocaleTag(clean);
}

let activeLocale: ShippedLocale = detectBrowserLocale();
void ensureLocaleLoaded(activeLocale);

export function isMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent);
}

export function isWindowsPlatform(): boolean {
  return typeof navigator !== 'undefined' && /Win/i.test(navigator.platform || navigator.userAgent);
}

export function setActiveLocale(setting?: string | null, backendResolved?: string | null): ShippedLocale {
  const prevLocale = activeLocale;
  const norm = normalizeLanguageSetting(setting);
  if (norm === 'auto') {
    activeLocale = backendResolved ? resolveLocaleTag(backendResolved) : detectBrowserLocale();
  } else {
    activeLocale = norm;
  }
  if (typeof document !== 'undefined') {
    document.documentElement.lang = activeLocale;
  }
  void ensureLocaleLoaded(activeLocale);
  if (activeLocale !== prevLocale) {
    notifyLocaleChange(activeLocale);
  }
  return activeLocale;
}

export async function setActiveLocaleAsync(
  setting?: string | null,
  backendResolved?: string | null,
): Promise<ShippedLocale> {
  const loc = setActiveLocale(setting, backendResolved);
  await ensureLocaleLoaded(loc);
  return loc;
}

export function getActiveLocale(): ShippedLocale {
  return activeLocale;
}

export function t(key: string, vars?: Record<string, string | number>): string {
  const raw =
    FLAT_CATALOGS[activeLocale]?.[key] ??
    FLAT_CATALOGS['en-US']?.[key] ??
    key;
  if (!vars) return raw;
  let out = raw;
  for (const [k, v] of Object.entries(vars)) {
    out = out.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
  }
  return out;
}

export function localizeBreedName(id: string, fallbackName: string, builtin?: boolean): string {
  if (builtin !== false) {
    const key = `breeds.${id}`;
    const localized = FLAT_CATALOGS[activeLocale]?.[key];
    if (localized) return localized;
  }
  return fallbackName;
}

export function applyDomTranslations(root: Document | HTMLElement = document): void {
  const isMac = isMacPlatform();
  const resolveKey = (rawKey: string) => {
    if (rawKey === 'menu.toggle_lock') {
      return isMac ? 'menu.toggle_lock_macos' : 'menu.toggle_lock_windows';
    }
    if (rawKey === 'menu.hover_fade_ctrl') {
      return isMac ? 'menu.hover_fade_ctrl_macos' : 'menu.hover_fade_ctrl_windows';
    }
    if (rawKey === 'menu.hover_fade_ctrl_title') {
      return isMac ? 'menu.hover_fade_ctrl_title_macos' : 'menu.hover_fade_ctrl_title_windows';
    }
    if (rawKey === 'menu.hover_fade_locked_title') {
      return isMac ? 'menu.hover_fade_locked_title_macos' : 'menu.hover_fade_locked_title_windows';
    }
    return rawKey;
  };

  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    const rawKey = el.dataset.i18n;
    if (!rawKey) return;
    el.textContent = t(resolveKey(rawKey));
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-title]').forEach((el) => {
    const rawKey = el.dataset.i18nTitle;
    if (!rawKey) return;
    el.title = t(resolveKey(rawKey));
  });
  root.querySelectorAll<HTMLInputElement>('[data-i18n-placeholder]').forEach((el) => {
    const rawKey = el.dataset.i18nPlaceholder;
    if (!rawKey) return;
    el.placeholder = t(resolveKey(rawKey));
  });
}
