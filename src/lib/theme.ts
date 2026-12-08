import { create } from 'zustand';
import { isNative } from './native';

export type ThemeMode = 'dark' | 'light' | 'system';
const KEY = 'langirt-theme';
const BG = { dark: '#0A2A21', light: '#EEF3EF' };

const read = (): ThemeMode => {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'system' ? v : 'dark';
  } catch {
    return 'dark';
  }
};
const resolve = (m: ThemeMode): 'dark' | 'light' =>
  m === 'system' ? (window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : m;

async function apply(m: ThemeMode) {
  const t = resolve(m);
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', BG[t]);
  if (isNative) {
    try {
      const { StatusBar, Style } = await import('@capacitor/status-bar');
      await StatusBar.setStyle({ style: t === 'light' ? Style.Light : Style.Dark });
      await StatusBar.setBackgroundColor({ color: BG[t] });
    } catch {
      /* eski APK: önemsiz */
    }
  }
}

/** Tema: koyu (varsayılan), aydınlık ya da telefonun ayarına göre. Bu cihazda saklanır. */
export const useTheme = create<{ mode: ThemeMode; set: (m: ThemeMode) => void }>((set) => ({
  mode: read(),
  set: (m) => {
    try {
      localStorage.setItem(KEY, m);
    } catch {
      /* önemsiz */
    }
    set({ mode: m });
    apply(m);
  },
}));

export function initTheme() {
  apply(useTheme.getState().mode);
  window.matchMedia?.('(prefers-color-scheme: light)').addEventListener?.('change', () => {
    if (useTheme.getState().mode === 'system') apply('system');
  });
}

/** Kişi renkleri (profil noktası) */
export const PERSON_COLORS = ['#3b82f6', '#ef4444', '#22c55e', '#f59e0b', '#a855f7', '#ec4899', '#14b8a6', '#f97316', '#84cc16', '#06b6d4', '#e11d48', '#8b5cf6'];

/** Rengi seçilmemiş kişiye isminden sabit bir renk */
export function personColor(id: string, color?: string | null) {
  if (color) return color;
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PERSON_COLORS[h % PERSON_COLORS.length];
}
