import { Check, RefreshCw, Trash2, X as XIcon } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import { couponOdds, LEAGUES, MAX_LEGS, MAX_ODDS, oddsOf, PICK_LABEL, type PickCode } from '../../supabase/functions/_shared/sports.ts';
import { errText, invoke, rpc } from '../lib/api';
import { betNet, coin, odds as fmtOdds, signed, when } from '../lib/format';
import { tap, thump } from '../lib/native';
import { useStore } from '../lib/store';
import { supabase } from '../lib/supabase';
import type { SportsCoupon, SportsEvent } from '../lib/types';
import { Button, Card, Coin, Empty, Sheet, cn, inputCls, toast } from '../ui/kit';

const MIN_STAKE = 2;

// ---------- Kupon taslağı (sekme değişse de kalsın) ----------
interface Leg { event: SportsEvent; pick: PickCode; odds: number }
const useSlip = create<{ legs: Leg[]; toggle: (e: SportsEvent, p: PickCode) => void; remove: (id: string) => void; clear: () => void; sync: (evs: SportsEvent[]) => string[] }>((set, get) => ({
  legs: [],
  toggle: (event, pick) => {
    const o = oddsOf(event, pick);
    if (!o) return;
    const legs = get().legs;
    const cur = legs.find((l) => l.event.id === event.id);
    if (cur?.pick === pick) return set({ legs: legs.filter((l) => l.event.id !== event.id) });
    if (!cur && legs.length >= MAX_LEGS) return toast(`Bir kuponda en fazla ${MAX_LEGS} maç olabilir`, 'error');
    set({ legs: cur ? legs.map((l) => (l.event.id === event.id ? { event, pick, odds: o } : l)) : [...legs, { event, pick, odds: o }] });
  },
  remove: (id) => set({ legs: get().legs.filter((l) => l.event.id !== id) }),
  clear: () => set({ legs: [] }),
  /** Bülten yenilenince kupondaki oranları güncelle, başlayan maçları çıkar. Değişenlerin adlarını döner. */
  sync: (evs) => {
    const changed: string[] = [];
    const legs: Leg[] = [];
    for (const l of get().legs) {
      const e = evs.find((x) => x.id === l.event.id);
      const o = e ? oddsOf(e, l.pick) : null;
      if (!e || !o) {
        changed.push(`${l.event.home} – ${l.event.away} çıkarıldı`);
        continue;
      }
      if (o !== l.odds) changed.push(`${e.home} – ${e.away}: ${fmtOdds(l.odds)} → ${fmtOdds(o)}`);
      legs.push({ event: e, pick: l.pick, odds: o });
    }
    set({ legs });
    return changed;
  },
}));

/** kuruş hassasiyetinde, sunucuyla aynı yarım-yukarı yuvarlama */
export const sportsPayout = (stake: number, o: number) => Math.floor((Math.round(stake * 100) * Math.round(o * 100) + 50) / 100) / 100;

let lastSync = 0;
interface SyncInfo { odds_at?: string; remaining?: number; last_error?: string | null }

export function FootballScreen() {
  const events = useStore((s) => s.sportsEvents);
  const refresh = useStore((s) => s.refresh);
  const me = useStore((s) => s.me)!;
  const legs = useSlip((s) => s.legs);
  const [league, setLeague] = useState<string>('all');
  const [loading, setLoading] = useState(events.length === 0);
  const [configured, setConfigured] = useState(true);
  const [slipOpen, setSlipOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      await refresh('sports');
      if (alive) setLoading(false);
      // sunucu kendi kendini kısar; burada da 10 dakikada bir tetikle
      if (Date.now() - lastSync > 10 * 60_000) {
        lastSync = Date.now();
        const r = await invoke<{ configured: boolean; odds: number; settled: number }>('sports-sync', {}).catch(() => null);
        if (!alive) return;
        if (r && !r.configured) setConfigured(false);
        if (r?.odds || r?.settled) await refresh('sports', 'sportsCoupons', 'me');
      }
    })();
    return () => {
      alive = false;
    };
  }, [refresh]);

  // bülten değişince kuponu tazele
  useEffect(() => {
    if (!events.length) return;
    const ch = useSlip.getState().sync(events);
    if (ch.length) toast(`Kupon güncellendi: ${ch[0]}${ch.length > 1 ? ` (+${ch.length - 1})` : ''}`);
  }, [events]);

  const leagues = useMemo(() => [...new Set(events.map((e) => e.sport_key))], [events]);
  const shown = events.filter((e) => (league === 'all' || e.sport_key === league) && (e.odds_home || e.odds_over));
  const days = useMemo(() => {
    const m = new Map<string, SportsEvent[]>();
    for (const e of shown) {
      const k = new Date(e.commence_time).toDateString();
      m.set(k, [...(m.get(k) ?? []), e]);
    }
    return [...m.entries()];
  }, [shown]);

  const total = couponOdds(legs.map((l) => l.odds));

  return (
    <div className="space-y-4 pt-2">
      <p className="px-1 text-sm leading-relaxed text-dim">
        Gerçek maçlar, bahis sitelerinin ortalama oranlarıyla. Bir maçtan bir seçim yap, istediğin kadar maçı tek kupona ekle; kupon maçların hepsi tutarsa kazanır.
      </p>

      {leagues.length > 1 && (
        <div className="no-scrollbar -mx-4 flex gap-1.5 overflow-x-auto px-4">
          {['all', ...leagues].map((k) => (
            <button
              key={k}
              onClick={() => {
                tap();
                setLeague(k);
              }}
              className={cn('h-9 shrink-0 rounded-full px-3.5 text-sm font-semibold', league === k ? 'bg-chalk text-pitch' : 'bg-felt text-chrome')}
            >
              {k === 'all' ? 'Tümü' : (LEAGUES[k] ?? k)}
            </button>
          ))}
        </div>
      )}

      {loading ? (
        <Empty title="Bülten yükleniyor" />
      ) : !configured && events.length === 0 ? (
        <Empty title="Futbol bülteni henüz açılmadı">
          {me.is_admin ? 'Oran servisi anahtarı (ODDS_API_KEY) GitHub secret olarak eklenip uygulama yeniden yüklenince maçlar gelir.' : 'Admin oran servisini bağlayınca maçlar burada görünecek.'}
        </Empty>
      ) : days.length === 0 ? (
        <Empty title="Önümüzdeki günlerde maç yok">Bülten günde bir güncellenir. Seçili liglerde yeni maçlar açıklanınca burada görünür.</Empty>
      ) : (
        days.map(([k, list]) => (
          <section key={k} className="space-y-1.5">
            <h2 className="px-1 font-display text-lg font-bold">{dayLabel(list[0].commence_time)}</h2>
            {list.map((e) => (
              <EventRow key={e.id} e={e} showLeague={league === 'all'} />
            ))}
          </section>
        ))
      )}

      {me.is_admin && <SportsAdmin />}

      {legs.length > 0 && (
        <div className="sticky bottom-3 z-10">
          <button
            onClick={() => {
              tap();
              setSlipOpen(true);
            }}
            className="flex w-full items-center justify-between rounded-2xl bg-brass px-4 py-3.5 text-pitch shadow-lg shadow-black/40"
          >
            <span className="font-semibold">
              {legs.length} maç · Kuponu aç
            </span>
            <span className="font-display text-xl font-bold num">{fmtOdds(total)}</span>
          </button>
        </div>
      )}

      <SlipSheet open={slipOpen && legs.length > 0} onClose={() => setSlipOpen(false)} />
    </div>
  );
}

function dayLabel(iso: string) {
  const d = new Date(iso);
  const t = new Date();
  const tm = new Date(t);
  tm.setDate(t.getDate() + 1);
  if (d.toDateString() === t.toDateString()) return 'Bugün';
  if (d.toDateString() === tm.toDateString()) return 'Yarın';
  return d.toLocaleDateString('tr-TR', { weekday: 'long', day: 'numeric', month: 'long' });
}
const hm = (iso: string) => new Date(iso).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });

function EventRow({ e, showLeague }: { e: SportsEvent; showLeague: boolean }) {
  const leg = useSlip((s) => s.legs.find((l) => l.event.id === e.id));
  const toggle = useSlip((s) => s.toggle);
  const cell = (p: PickCode, label: string) => {
    const o = oddsOf(e, p);
    const on = leg?.pick === p;
    return (
      <button
        key={p}
        disabled={!o}
        onClick={() => {
          tap();
          toggle(e, p);
        }}
        className={cn(
          'flex h-12 flex-col items-center justify-center rounded-lg text-center transition-colors disabled:opacity-30',
          on ? 'bg-brass text-pitch' : 'bg-pitch active:bg-felt-2',
        )}
      >
        <span className={cn('text-[10px] font-semibold leading-none', on ? 'text-pitch/70' : 'text-dim')}>{label}</span>
        <span className="mt-1 font-display text-[15px] font-bold leading-none num">{o ? fmtOdds(o) : '—'}</span>
      </button>
    );
  };
  return (
    <div className="rounded-2xl bg-felt p-3">
      <div className="mb-2.5 flex items-baseline gap-2 px-0.5">
        <span className="shrink-0 text-sm font-semibold text-chrome num">{hm(e.commence_time)}</span>
        <span className="min-w-0 flex-1 truncate font-semibold">
          {e.home} <span className="text-dim">–</span> {e.away}
        </span>
        {showLeague && <span className="shrink-0 text-xs text-dim">{e.league}</span>}
      </div>
      <div className="grid grid-cols-[1fr_1fr_1fr_8px_1fr_1fr] gap-1">
        {cell('1', '1')}
        {cell('X', 'X')}
        {cell('2', '2')}
        <span />
        {cell('U', '2,5 Alt')}
        {cell('O', '2,5 Üst')}
      </div>
    </div>
  );
}

function SlipSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const me = useStore((s) => s.me)!;
  const refresh = useStore((s) => s.refresh);
  const { legs, remove, clear } = useSlip();
  const [raw, setRaw] = useState('');
  const [err, setErr] = useState('');
  const total = couponOdds(legs.map((l) => l.odds));
  const parsed = Number(raw.replace(',', '.'));
  const twoDecimals = Number.isFinite(parsed) && Math.abs(parsed * 100 - Math.round(parsed * 100)) < 1e-6;
  const stake = twoDecimals ? Math.round(parsed * 100) / 100 : parsed;
  const tooHigh = total > MAX_ODDS;
  const valid = raw !== '' && twoDecimals && stake >= MIN_STAKE && stake <= me.balance && !tooHigh;
  const add = (n: number) => setRaw(String(Math.min(me.balance, Math.round(((Number(raw.replace(',', '.')) || 0) + n) * 100) / 100)).replace('.', ','));

  const place = async () => {
    setErr('');
    try {
      await rpc('place_sports_coupon', { p_stake: stake, p_legs: legs.map((l) => ({ event_id: l.event.id, pick: l.pick, odds: l.odds })) });
      await refresh('me', 'sportsCoupons');
      thump();
      toast(`Kupon alındı: ${coin(stake)} × ${fmtOdds(total)}`);
      clear();
      setRaw('');
      onClose();
    } catch (e) {
      const msg = errText(e);
      setErr(msg);
      if (/Oranlar güncellendi|başladı/.test(msg)) {
        await refresh('sports');
        useSlip.getState().sync(useStore.getState().sportsEvents);
      }
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title="Futbol kuponu">
      <div className="space-y-4">
        <div className="divide-y divide-line/50 rounded-2xl bg-pitch">
          {legs.map((l) => (
            <div key={l.event.id} className="flex items-center gap-3 px-3.5 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold">
                  {l.event.home} – {l.event.away}
                </div>
                <div className="text-xs text-dim">
                  {PICK_LABEL[l.pick]} · {dayLabel(l.event.commence_time)} {hm(l.event.commence_time)}
                </div>
              </div>
              <span className="font-display text-lg font-bold num">{fmtOdds(l.odds)}</span>
              <button aria-label="Kupondan çıkar" onClick={() => remove(l.event.id)} className="-mr-1 p-1.5 text-dim active:text-loss">
                <XIcon size={18} />
              </button>
            </div>
          ))}
        </div>
        <div className="flex items-center justify-between px-1">
          <button onClick={clear} className="flex items-center gap-1.5 text-sm font-semibold text-dim active:text-loss">
            <Trash2 size={15} /> Kuponu temizle
          </button>
          <span className="text-chrome">
            Toplam oran <span className="font-display text-2xl font-bold text-brass num">{fmtOdds(total)}</span>
          </span>
        </div>
        <div>
          <div className="relative">
            <input
              inputMode="decimal"
              className={cn(inputCls, 'h-14 pr-24 font-display text-2xl font-bold')}
              placeholder="Tutar"
              value={raw}
              onChange={(e) => setRaw(e.target.value.replace(/[^0-9.,]/g, ''))}
            />
            <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-sm text-dim">coin</span>
          </div>
          <div className="mt-2 grid grid-cols-4 gap-1.5">
            {[10, 50, 100].map((n) => (
              <button key={n} onClick={() => add(n)} className="h-10 rounded-lg bg-felt-2 text-sm font-semibold active:bg-line">
                +{n}
              </button>
            ))}
            <button onClick={() => setRaw(String(me.balance).replace('.', ','))} className="h-10 rounded-lg bg-felt-2 text-sm font-semibold active:bg-line">
              Tümü
            </button>
          </div>
        </div>
        <div className="flex items-center justify-between rounded-xl bg-pitch px-4 py-3">
          <span className="text-chrome">Hepsi tutarsa</span>
          <Coin value={valid ? coin(sportsPayout(stake, total)) : '—'} className="text-xl text-brass" />
        </div>
        <div className="text-sm text-dim">
          Bakiye {coin(me.balance)} · En az {MIN_STAKE} coin. Ertelenen maç oran 1 sayılır.
        </div>
        {tooHigh && <p className="text-sm text-loss">Toplam oran en fazla {coin(MAX_ODDS)} olabilir. Birkaç maç çıkar.</p>}
        {raw !== '' && !valid && !tooHigh && (
          <p className="text-sm text-loss">
            {stake > me.balance ? 'Bakiyen yetmiyor.' : stake < MIN_STAKE ? `En az ${MIN_STAKE} coin yatırabilirsin.` : 'Geçerli bir tutar gir.'}
          </p>
        )}
        {err && <p className="rounded-xl bg-loss/15 px-3.5 py-3 text-sm text-loss">{err}</p>}
        <Button variant="brass" size="lg" className="w-full" disabled={!valid} onClick={place}>
          Kuponu onayla
        </Button>
      </div>
    </Sheet>
  );
}

// ---------- Kupon kartı (Kuponlar sekmesinde de kullanılır) ----------
const ST: Record<SportsCoupon['status'], [string, string]> = {
  open: ['Bekliyor', 'bg-felt-2 text-chrome'],
  won: ['Kazandı', 'bg-win/15 text-win'],
  lost: ['Kaybetti', 'bg-loss/15 text-loss'],
  void: ['İade', 'bg-felt-2 text-chrome'],
};

export function SportsCouponCard({ c, showUser }: { c: SportsCoupon; showUser?: boolean }) {
  const profiles = useStore((s) => s.profiles);
  const [label, cls] = ST[c.status];
  const net = betNet({ status: c.status, stake: c.stake, payout: c.payout ?? 0 });
  const legs = [...c.legs].sort((a, b) => (a.event?.commence_time ?? '').localeCompare(b.event?.commence_time ?? ''));
  return (
    <Card className="space-y-2.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          {showUser && <div className="text-sm font-semibold text-brass">{profiles.find((p) => p.id === c.user_id)?.display_name ?? '?'}</div>}
          <div className="font-semibold">{c.legs.length === 1 ? 'Tek maç' : `${c.legs.length} maçlık kombine`}</div>
        </div>
        <span className={cn('shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold', cls)}>{label}</span>
      </div>
      <div className="space-y-1.5">
        {legs.map((l) => {
          const e = l.event;
          return (
            <div key={l.event_id} className="flex items-center gap-2.5 text-sm">
              <span
                className={cn(
                  'flex size-5 shrink-0 items-center justify-center rounded-full',
                  l.result === 'won' && 'bg-win/20 text-win',
                  l.result === 'lost' && 'bg-loss/20 text-loss',
                  (l.result === 'pending' || l.result === 'void') && 'bg-felt-2 text-dim',
                )}
              >
                {l.result === 'won' ? <Check size={13} strokeWidth={3} /> : l.result === 'lost' ? <XIcon size={13} strokeWidth={3} /> : null}
              </span>
              <span className="min-w-0 flex-1 truncate">
                {e ? `${e.home} – ${e.away}` : '?'}
                {e?.status === 'finished' && <span className="ml-1.5 font-semibold text-chrome num">{e.home_score}-{e.away_score}</span>}
                {l.result === 'void' && <span className="ml-1.5 text-dim">ertelendi</span>}
              </span>
              <span className="shrink-0 text-chrome">{PICK_LABEL[l.pick]}</span>
              <span className="w-10 shrink-0 text-right font-semibold num">{fmtOdds(l.odds)}</span>
            </div>
          );
        })}
      </div>
      <div className="flex items-end justify-between border-t border-line/50 pt-2.5 text-sm">
        <div className="text-dim">{when(c.created_at)}</div>
        <div className="text-right num">
          <div className="text-chrome">
            {coin(c.stake)} × {fmtOdds(c.odds)}
          </div>
          <div className={cn('font-display text-xl font-bold', net === null ? 'text-brass' : net > 0 ? 'text-win' : net < 0 ? 'text-loss' : 'text-chrome')}>
            {net === null ? `${coin(sportsPayout(c.stake, c.odds))} olası` : net === 0 ? 'İade' : signed(net)}
          </div>
        </div>
      </div>
    </Card>
  );
}

// ---------- Admin: kalan kredi, yenileme, lig seçimi ----------
function SportsAdmin() {
  const refresh = useStore((s) => s.refresh);
  const [info, setInfo] = useState<SyncInfo | null>(null);
  const [sel, setSel] = useState<string[] | null>(null);
  const load = async () => {
    const { data } = await supabase.from('app_settings').select('key,value').in('key', ['sports_sync', 'sports_leagues']);
    setInfo((data?.find((x) => x.key === 'sports_sync')?.value as SyncInfo) ?? {});
    const l = data?.find((x) => x.key === 'sports_leagues')?.value;
    setSel(Array.isArray(l) ? (l as string[]) : []);
  };
  useEffect(() => {
    load();
  }, []);
  if (!info || !sel) return null;
  return (
    <Card className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="font-semibold">Bülten ayarları (admin)</div>
          <div className="text-sm text-dim">
            {info.odds_at ? `Son güncelleme ${when(info.odds_at)}` : 'Henüz güncellenmedi'}
            {info.remaining != null && ` · Bu ay kalan ${info.remaining} kredi`}
          </div>
        </div>
        <Button
          size="sm"
          onClick={async () => {
            const r = await invoke<{ configured: boolean; odds: number; settled: number; errors: string[] }>('sports-sync', { force: true });
            if (!r.configured) return toast('ODDS_API_KEY tanımlı değil', 'error');
            await refresh('sports', 'sportsCoupons', 'me');
            await load();
            toast(r.errors.length ? r.errors[0] : `${r.odds} maç güncellendi`, r.errors.length ? 'error' : 'ok');
          }}
        >
          <RefreshCw size={15} /> Şimdi yenile
        </Button>
      </div>
      {info.last_error && <p className="rounded-xl bg-loss/15 px-3 py-2 text-sm text-loss">{info.last_error}</p>}
      <p className="text-sm text-dim">
        Ücretsiz pakette ayda 500 kredi var. Her lig günde 2 kredi harcar; sonucu bekleyen kupon olan ligin skoru 2 kredi. 5 lig rahat yeter.
      </p>
      <div className="grid grid-cols-2 gap-1.5">
        {Object.entries(LEAGUES).map(([k, name]) => {
          const on = sel.includes(k);
          return (
            <button
              key={k}
              onClick={async () => {
                const next = on ? sel.filter((x) => x !== k) : [...sel, k];
                if (next.length > 8) return toast('En fazla 8 lig seçilebilir', 'error');
                setSel(next);
                try {
                  await rpc('admin_set_sports_leagues', { p_leagues: next });
                } catch (e) {
                  setSel(sel);
                  toast(errText(e), 'error');
                }
              }}
              className={cn('flex h-10 items-center gap-2 rounded-lg px-3 text-left text-sm font-medium', on ? 'bg-felt-2 text-chalk' : 'bg-pitch text-dim')}
            >
              <span className={cn('flex size-4 shrink-0 items-center justify-center rounded border', on ? 'border-brass bg-brass text-pitch' : 'border-line')}>
                {on && <Check size={12} strokeWidth={3} />}
              </span>
              {name}
            </button>
          );
        })}
      </div>
    </Card>
  );
}
