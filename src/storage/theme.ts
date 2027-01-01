/**
 * Unified Theme Preference Manager (`light` | `dark` | `system`) for 작연(雀宴 · Mahjong Party).
 */

export type ThemePref = 'light' | 'dark' | 'system';

const THEME_STORAGE_KEY = 'mahjong_party_theme';
const listeners = new Set<(effective: 'light' | 'dark', pref: ThemePref) => void>();
let mediaBound = false;

export function getThemePref(): ThemePref {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    // ignore
  }
  return 'light';
}

export function resolveEffectiveTheme(pref: ThemePref = getThemePref()): 'light' | 'dark' {
  if (pref === 'light' || pref === 'dark') return pref;
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}

export function applyThemePref(pref: ThemePref, silent = false): 'light' | 'dark' {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, pref);
  } catch {
    // ignore
  }
  const eff = resolveEffectiveTheme(pref);
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.theme = eff;
  }
  bindSystemThemeWatcher();
  if (!silent) {
    for (const fn of listeners) {
      try {
        fn(eff, pref);
      } catch {
        // ignore
      }
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('mp-state-changed', { detail: { kind: 'theme', pref } }));
    }
  }
  return eff;
}

export function subscribeThemeChange(fn: (effective: 'light' | 'dark', pref: ThemePref) => void): () => void {
  bindSystemThemeWatcher();
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function bindSystemThemeWatcher(): void {
  if (mediaBound || typeof window === 'undefined' || !window.matchMedia) return;
  mediaBound = true;
  const mq = window.matchMedia('(prefers-color-scheme: light)');
  const onChange = () => {
    if (getThemePref() === 'system') {
      const eff = resolveEffectiveTheme('system');
      document.documentElement.dataset.theme = eff;
      for (const fn of listeners) {
        try {
          fn(eff, 'system');
        } catch {
          // ignore
        }
      }
    }
  };
  if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange);
}
