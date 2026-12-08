import { BellRing } from 'lucide-react';
import { useEffect, useState } from 'react';
import { errText, rpc } from '../lib/api';
import { supabase } from '../lib/supabase';
import { enablePush, type PushState, pushState, sendTestPush } from '../lib/push';
import { isNative } from '../lib/native';
import { useStore } from '../lib/store';
import { Button, Card, cn, toast } from './kit';

const TEXT: Record<PushState, string> = {
  on: 'Açık. Hangi bildirimlerin geleceğini aşağıdan seçebilirsin.',
  off: 'Kapalı. Bahisler açılınca ve maç sonuçlanınca haber almak için açın.',
  denied: 'Telefon ayarlarında bu uygulamanın bildirimleri engellenmiş. Ayarlar → Uygulamalar → Langırt Ekonomi → Bildirimler bölümünden izin verin.',
  unsupported: 'Bu cihazda veya bu sürümde bildirim desteklenmiyor.',
  'ios-install': "iPhone'da bildirim için önce Safari'de Paylaş → Ana Ekrana Ekle yapın, uygulamayı ana ekrandaki ikondan açın.",
};

function usePushState() {
  const [st, setSt] = useState<PushState | null>(null);
  useEffect(() => {
    pushState().then(setSt).catch(() => setSt('unsupported'));
  }, []);
  return [st, setSt] as const;
}

async function turnOn(set: (s: PushState) => void) {
  try {
    const s = await enablePush();
    set(s);
    if (s === 'on') {
      const r = await sendTestPush().catch(() => null);
      toast(r && r.sent > 0 ? 'Bildirimler açıldı. Deneme bildirimi gönderildi.' : 'Bildirimler açıldı.');
    } else if (s === 'denied') toast('İzin verilmedi. Telefon ayarlarından açabilirsiniz.', 'error');
  } catch (e) {
    toast(`Bildirim açılamadı: ${errText(e)}`, 'error');
  }
}

export function NotificationsCard() {
  const [st, setSt] = usePushState();
  const canCreate = useStore((s) => s.canCreate);
  if (!canCreate) return null; // kısıtlı hesaplara bildirim gitmez
  if (!st || (st === 'unsupported' && !isNative)) return null; // web/iPhone sürümünde bildirim yok
  return (
    <Card className="space-y-3">
      <div className="flex items-center gap-2">
        <BellRing size={18} className={st === 'on' ? 'text-win' : 'text-chrome'} />
        <span className="font-semibold">Bildirimler</span>
      </div>
      <p className="text-sm leading-relaxed text-chrome">{TEXT[st]}</p>
      {st === 'off' && (
        <Button variant="brass" className="w-full" onClick={() => turnOn(setSt)}>
          Bildirimleri aç
        </Button>
      )}
      {st === 'on' && <PushPrefs />}
      {st === 'on' && (
        <Button className="w-full" onClick={async () => {
          const r = await sendTestPush();
          toast(r.sent > 0 ? 'Deneme bildirimi gönderildi' : 'Bildirim gönderilemedi', r.sent > 0 ? 'ok' : 'error');
        }}>
          Deneme bildirimi gönder
        </Button>
      )}
    </Card>
  );
}

const PREFS: [string, string, string][] = [
  ['match_open', 'Bahisler açıldı', 'Kura çekilip oranlar çıkınca'],
  ['match_result', 'Maç sonucu', 'Skor, kuponların ve maç ücretin'],
  ['transfer', 'Para geldi', 'Biri sana coin ya da dolar gönderince'],
  ['offer', 'Tapu teklifi', 'Biri sana mülk satmak isteyince'],
  ['stock_move', 'Hisse hareketi', 'Elindeki hisse bir günde %5 ve üstü oynayınca'],
  ['bulletin', 'Pazartesi bülteni', 'Enflasyon, faiz, vergin, Sosyal Fon payın, sıran'],
  ['bank', 'Banka uyarıları', 'Taksit ödenemeyince bankanın el koyması'],
];

/** Hangi bildirimlerin geleceğini seç (kayıt yoksa açık) */
function PushPrefs() {
  const [off, setOff] = useState<Set<string> | null>(null);
  useEffect(() => {
    supabase.from('push_prefs').select('key, enabled').then(({ data }) =>
      setOff(new Set((data ?? []).filter((x: { enabled: boolean }) => !x.enabled).map((x: { key: string }) => x.key))));
  }, []);
  if (!off) return null;
  return (
    <div className="divide-y divide-line/50 rounded-xl bg-pitch px-3">
      {PREFS.map(([k, t, d]) => {
        const on = !off.has(k);
        return (
          <label key={k} className="flex items-center gap-3 py-2.5">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold">{t}</div>
              <div className="text-xs text-dim">{d}</div>
            </div>
            <button
              role="switch"
              aria-checked={on}
              aria-label={t}
              onClick={async () => {
                const next = new Set(off);
                if (on) next.add(k);
                else next.delete(k);
                setOff(next);
                try {
                  await rpc('set_push_pref', { p_key: k, p_enabled: !on });
                } catch (e) {
                  setOff(off);
                  toast(errText(e), 'error');
                }
              }}
              className={cn('relative h-6 w-11 shrink-0 rounded-full transition-colors', on ? 'bg-win' : 'bg-line')}
            >
              <span className={cn('absolute top-0.5 size-5 rounded-full bg-white shadow transition-all', on ? 'left-[22px]' : 'left-0.5')} />
            </button>
          </label>
        );
      })}
    </div>
  );
}

const DISMISS = 'langirt-push-prompt-dismissed';

/** Maç ekranında bir kez: bildirimler kapalıysa açmayı önerir */
export function PushPrompt() {
  const [st, setSt] = usePushState();
  const canCreate = useStore((s) => s.canCreate);
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(DISMISS) === '1';
    } catch {
      return false;
    }
  });
  if (!canCreate || hidden || (st !== 'off' && st !== 'ios-install')) return null;
  return (
    <Card className={cn('space-y-3 border border-brass/30 bg-brass/10')}>
      <div className="flex items-center gap-2 font-semibold text-brass">
        <BellRing size={18} /> Bahisler açılınca haber al
      </div>
      <p className="text-sm text-chrome">{st === 'ios-install' ? TEXT['ios-install'] : 'Kura çekilip oranlar çıkınca ve maç sonuçlanınca telefonuna bildirim gelsin.'}</p>
      <div className="flex gap-2">
        <Button
          variant="quiet"
          className="flex-1"
          onClick={() => {
            try {
              localStorage.setItem(DISMISS, '1');
            } catch {
              /* önemsiz */
            }
            setHidden(true);
          }}
        >
          Şimdi değil
        </Button>
        {st === 'off' && (
          <Button variant="brass" className="flex-[1.6]" onClick={() => turnOn(setSt)}>
            Bildirimleri aç
          </Button>
        )}
      </div>
    </Card>
  );
}
