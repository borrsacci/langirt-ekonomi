// Otomatik güncelleme (APK yeniden kurulmadan). CI her yayında web paketini (zip) Supabase Storage'a
// koyar ve web.json'u günceller. Uygulama açılınca ve öne gelince kontrol eder, arka planda indirir;
// paket kullanıcı uygulamadan çıkınca (arka plana alınca) devreye girer. Açılışın ilk saniyelerinde
// inerse hemen uygulanır; Profil'den "Şimdi yükle" ile de geçilir. Paket bozuksa eklenti eski sürüme döner.
// Eklenti her paket için SHA-256 sağlama toplamı ister (web.json "checksum"); yoksa indirmeyi reddeder.
// Yeni paket daha yeni bir APK gerektiriyorsa (min_native) indirilmez; o zaman "Yeni sürüm" şeridi APK'yı önerir.
import { App } from '@capacitor/app';
import { CapacitorUpdater } from '@capgo/capacitor-updater';
import { create } from 'zustand';
import { isNative, onResume } from './native';
import { currentVersion } from './update';

interface WebInfo {
  version: number;
  url: string;
  checksum?: string;
  min_native: number;
}

export type OtaState =
  | { s: 'idle' }
  | { s: 'checking' }
  | { s: 'current'; latest: number }
  | { s: 'needs_apk'; latest: number; native: number; min: number }
  | { s: 'downloading'; version: number }
  | { s: 'ready'; version: number; id: string }
  | { s: 'error'; message: string };

export const useOta = create<{ state: OtaState; native: number | null; checkedAt: number | null }>(() => ({
  state: { s: 'idle' },
  native: null,
  checkedAt: null,
}));
const put = (state: OtaState) => useOta.setState({ state, checkedAt: Date.now() });

const startedAt = Date.now();
let busy = false;

export async function checkOta(manual = false) {
  if (!isNative) return;
  const base = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  if (!base || !currentVersion || busy) return;
  const cur = useOta.getState().state;
  if (cur.s === 'ready' && !manual) return;
  busy = true;
  put({ s: 'checking' });
  try {
    const native = Number((await App.getInfo()).build) || 0;
    useOta.setState({ native });
    const r = await fetch(`${base}/storage/v1/object/public/app/web.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`Sürüm bilgisi alınamadı (${r.status})`);
    const j = (await r.json()) as WebInfo;
    if (!(j.version > currentVersion)) return put({ s: 'current', latest: j.version });
    if (native < (j.min_native ?? 0)) return put({ s: 'needs_apk', latest: j.version, native, min: j.min_native });
    put({ s: 'downloading', version: j.version });
    const b = await CapacitorUpdater.download({ url: j.url, version: String(j.version), ...(j.checksum ? { checksum: j.checksum } : {}) });
    put({ s: 'ready', version: j.version, id: b.id });
    if (Date.now() - startedAt < 8000) await CapacitorUpdater.set({ id: b.id }); // daha yeni açıldı: hemen geç
    else await CapacitorUpdater.next({ id: b.id }); // kullanıcı uygulamadan çıkınca geçer
  } catch (e) {
    put({ s: 'error', message: e instanceof Error ? e.message : String(e) });
  } finally {
    busy = false;
  }
}

/** İndirilmiş güncellemeyi hemen uygula (uygulama yeniden yüklenir) */
export async function applyOta() {
  const st = useOta.getState().state;
  if (st.s === 'ready') await CapacitorUpdater.set({ id: st.id });
}

export function initOta() {
  if (!isNative) return;
  // bu paket sorunsuz açıldı (yoksa eklenti önceki sürüme döner)
  CapacitorUpdater.notifyAppReady().catch(() => {});
  checkOta();
  onResume(() => checkOta());
}
