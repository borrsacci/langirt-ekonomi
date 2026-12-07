// Yeni APK kontrolü: CI sadece uygulamanın yerel (Android) kısmı değişince yeni APK ve version.json yükler.
// Arayüz güncellemeleri APK'sız, kendiliğinden gelir (ota.ts).
import { App } from '@capacitor/app';
import { isNative } from './native';

export interface UpdateInfo {
  version: number;
  url: string;
}

export const currentVersion = Number(__APP_VERSION__) || 0;

/** Kurulu APK'dan yeni APK var mı. ignoreDismiss: "Sonra" denmiş olsa da göster (Profil'deki güncelleme kartı için) */
export async function checkUpdate(ignoreDismiss = false): Promise<UpdateInfo | null> {
  const base = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  if (!base || !currentVersion || !isNative) return null;
  try {
    const r = await fetch(`${base}/storage/v1/object/public/app/version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) return null;
    const j = (await r.json()) as UpdateInfo;
    // kurulu APK'nın numarası (otomatik güncellemeyle gelen arayüz sürümü değil)
    const native = Number((await App.getInfo()).build) || currentVersion;
    if (j.version <= native) return null;
    // "Sonra" denince şerit birkaç saat gizlenir; sonra tekrar çıkar. Profil'de her zaman görünür.
    if (!ignoreDismiss) {
      const d = parseDismiss(safeGet(DISMISS_KEY));
      if (d && d.version >= j.version && Date.now() < d.until) return null;
    }
    return j;
  } catch {
    return null;
  }
}

const DISMISS_KEY = 'langirt-update-snooze';
const SNOOZE_MS = 3 * 3600_000;
function parseDismiss(v: string | null): { version: number; until: number } | null {
  try {
    const j = v ? JSON.parse(v) : null;
    return j && typeof j.version === 'number' && typeof j.until === 'number' ? j : null;
  } catch {
    return null;
  }
}
function safeGet(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
export function dismissUpdate(version: number) {
  try {
    localStorage.setItem(DISMISS_KEY, JSON.stringify({ version, until: Date.now() + SNOOZE_MS }));
    localStorage.removeItem('langirt-update-dismissed'); // eski sürümün kalıcı "Sonra" kaydı
  } catch {
    /* depolama yoksa önemli değil */
  }
}
