import { Check, Lock, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { errText, rpc } from '../lib/api';
import { coin, usd } from '../lib/format';
import { thump } from '../lib/native';
import { useStore } from '../lib/store';
import { supabase } from '../lib/supabase';
import { Button, Card, Coin, Empty, Section, Sheet, cn, confirm, inputCls, toast } from '../ui/kit';
import { CandleChart, WorthChart, type Candle } from '../ui/candles';
import { BankScreen } from './Bank';
import { EstateScreen } from './Estate';

type View = 'summary' | 'rich' | 'feed' | 'stocks' | 'fx' | 'estate' | 'bank' | 'quests';
const VIEWS: [View, string][] = [
  ['summary', 'Özet'], ['rich', 'Zenginler'], ['feed', 'Akış'], ['stocks', 'Borsa'], ['fx', 'Döviz'], ['estate', 'Emlak'], ['bank', 'Banka'], ['quests', 'Görevler'],
];

const pctTxt = (x: number, d = 1) => `%${(x * 100).toLocaleString('tr-TR', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const signPct = (x: number) => (x > 0 ? '+' : x < 0 ? '−' : '') + pctTxt(Math.abs(x));

function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await fn());
      setErr(null);
    } catch (e) {
      setErr(errText(e));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    load();
  }, [load]);
  return { data, err, load };
}

/** Ekonomi sekmesi: özet, borsa, döviz, emlak, banka, görevler */
export function EconomyScreen() {
  const [v, setV] = useState<View>('summary');
  return (
    <div className="pt-2">
      <div className="no-scrollbar -mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1">
        {VIEWS.map(([k, label]) => (
          <button
            key={k}
            onClick={() => setV(k)}
            className={cn('h-9 shrink-0 rounded-full px-4 text-sm font-semibold transition-colors', v === k ? 'bg-chalk text-pitch' : 'bg-felt text-chrome')}
          >
            {label}
          </button>
        ))}
      </div>
      {v === 'summary' && <SummaryView go={setV} />}
      {v === 'rich' && <RichView />}
      {v === 'feed' && <FeedView />}
      {v === 'stocks' && <StocksView />}
      {v === 'fx' && <FxView />}
      {v === 'estate' && <EstateScreen />}
      {v === 'bank' && <BankScreen />}
      {v === 'quests' && <QuestsView />}
    </div>
  );
}

// ---------------- Özet ----------------
type Summary = {
  kur: number; tufe: number; gini: number; money_supply: number; printed: number; inflation: number; policy_rate: number;
  loan_rate: number; deposit_rate: number; social_fund: number; next_week: string; my_net_worth: number; my_tax: number;
  brackets: [number | null, number][];
  last_week: null | { week: string; tax_total: number; social_total: number; kasa_sweep: number; bank_sweep: number; gini_before: number; gini_after: number };
  accounts: Record<string, { name: string; balance: number; usd: number }>;
};
type Snap = { day: string; kur: number; tufe: number; money_supply: number; gini: number };

function SummaryView({ go }: { go: (v: View) => void }) {
  const { data: s, err, load } = useLoad(() => rpc<Summary>('economy_summary'));
  const { data: snaps } = useLoad(async () => {
    const { data } = await supabase.from('economy_snapshots').select('day,kur,tufe,money_supply,gini').order('day', { ascending: false }).limit(30);
    return ((data ?? []) as Snap[]).reverse().map((x) => ({ ...x, kur: Number(x.kur), tufe: Number(x.tufe), money_supply: Number(x.money_supply), gini: Number(x.gini) }));
  });
  if (err) return <Empty title="Ekonomi verisi alınamadı">{err}</Empty>;
  if (!s) return <Empty title="Yükleniyor" />;
  const n = (x: unknown) => Number(x);
  const nextMon = new Date(s.next_week).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long' });
  const lw = s.last_week;
  return (
    <div className="space-y-6 pt-4">
      <Card className="space-y-4">
        <div className="flex items-start justify-between">
          <div>
            <div className="text-sm text-dim">Net varlığın</div>
            <Coin value={coin(Math.round(n(s.my_net_worth)))} className="font-display text-3xl text-brass" />
          </div>
          <button onClick={load} aria-label="Yenile" className="rounded-full p-2 text-dim active:text-chalk">
            <RefreshCw size={18} />
          </button>
        </div>
        <MyWorthChart />
        <p className="text-sm text-chrome">
          {n(s.my_tax) > 0
            ? <>Bu varlıkla {nextMon} pazartesi <b className="text-chalk">{coin(n(s.my_tax))} coin</b> servet vergisi ödersin.</>
            : <>Servet vergisi ödemiyorsun; pazartesi Sosyal Fon'dan pay alırsın.</>}
        </p>
      </Card>

      <Bulletin />

      <div className="grid grid-cols-2 gap-2">
        <Stat label="Dolar kuru" value={coin(n(s.kur))} sub={<Spark data={snaps?.map((x) => x.kur)} />} onClick={() => go('fx')} />
        <Stat label="TÜFE" value={coin(n(s.tufe))} sub={<Spark data={snaps?.map((x) => x.tufe)} />} />
        <Stat label="Haftalık enflasyon" value={lw ? signPct(n(s.inflation)) : '—'} tone={n(s.inflation) > 0.02 ? 'loss' : undefined} sub={lw ? undefined : <span className="text-xs text-dim">ilk pazartesi ölçülür</span>} />
        <Stat label="Politika faizi" value={lw ? pctTxt(n(s.policy_rate)) : '—'} sub={<span className="text-xs text-dim">{lw ? 'haftalık' : 'ilk pazartesi belirlenir'}</span>} />
        <Stat label="Kredi faizi" value={pctTxt(n(s.loan_rate), 2)} sub={<span className="text-xs text-dim">maç başı</span>} onClick={() => go('bank')} />
        <Stat label="Mevduat faizi" value={pctTxt(n(s.deposit_rate), 2)} sub={<span className="text-xs text-dim">maç başı</span>} onClick={() => go('bank')} />
        <Stat label="Piyasadaki para" value={coin(Math.round(n(s.money_supply)))} sub={<Spark data={snaps?.map((x) => x.money_supply)} />} />
        <Stat label="Gelir eşitsizliği" value={n(s.gini).toFixed(2).replace('.', ',')} sub={<span className="text-xs text-dim">Gini: 0 eşit, 1 tek kişide</span>} />
      </div>

      <Section title="Sosyal Fon">
        <Card className="space-y-3">
          <div className="flex items-baseline justify-between">
            <span className="text-sm text-dim">Fonda biriken</span>
            <Coin value={coin(n(s.social_fund))} className="font-display text-xl text-brass" />
          </div>
          <p className="text-sm leading-relaxed text-chrome">
            Vergiler ve iddaa kasasının kârının yarısı buraya girer. Her pazartesi yarısı herkese eşit, yarısı net varlığı ortalamanın (medyanın) altında kalanlara dağıtılır.
          </p>
          {lw && (
            <div className="grid grid-cols-2 gap-2 border-t border-line/60 pt-3 text-sm">
              <div><div className="text-dim">Geçen hafta vergi</div><div className="font-semibold num">{coin(n(lw.tax_total))}</div></div>
              <div><div className="text-dim">Dağıtılan</div><div className="font-semibold num">{coin(n(lw.social_total))}</div></div>
              <div><div className="text-dim">Kasa kârı</div><div className="font-semibold num">{coin(n(lw.kasa_sweep))}</div></div>
              <div><div className="text-dim">Gini değişimi</div><div className="font-semibold num">{n(lw.gini_before).toFixed(2)} → {n(lw.gini_after).toFixed(2)}</div></div>
            </div>
          )}
        </Card>
      </Section>

      <Section title="Vergi dilimleri">
        <Card className="space-y-1.5 text-sm">
          {s.brackets.map(([top, rate], i) => {
            const from = i === 0 ? 0 : (s.brackets[i - 1][0] as number);
            return (
              <div key={i} className="flex justify-between">
                <span className="text-chrome num">{top === null ? `${coin(from)} üstü` : `${coin(from)} – ${coin(top)}`}</span>
                <span className="font-semibold num">{pctTxt(rate, 0)}</span>
              </div>
            );
          })}
          <p className="pt-1.5 text-xs leading-relaxed text-dim">
            Haftalık, net varlık üzerinden (coin + mevduat + dolar ve mülkler × kur + hisseler − kredi borcu). Kazanan kupon kârından, kiradan ve hisse satış kârından ayrıca %10 stopaj kesilir.
          </p>
        </Card>
      </Section>

      <Section title="Kurumlar">
        <Card className="divide-y divide-line/50 py-1">
          {Object.entries(s.accounts)
            .filter(([k]) => k !== 'merkez')
            .map(([k, a]) => (
              <div key={k} className="flex items-center justify-between py-2.5 text-sm">
                <span className="text-chrome">{a.name}</span>
                <span className="text-right num">
                  {coin(Math.round(n(a.balance)))}
                  {n(a.usd) > 0 && <span className="ml-2 text-dim">{usd(n(a.usd))}</span>}
                </span>
              </div>
            ))}
          <div className="flex items-center justify-between py-2.5 text-sm">
            <span className="text-chrome">Merkez Bankası'nın bastığı toplam</span>
            <span className="num">{coin(Math.round(n(s.printed)))}</span>
          </div>
        </Card>
        <p className="px-1 text-xs leading-relaxed text-dim">
          Para sadece Merkez Bankası basınca artar: Hazine'nin ödediği maç ücretleri, kira ve görev ödülleri gelirini aşarsa açık basılan parayla kapanır ve enflasyon yükselir. İddaa kasası ve banka zarar edemez; oranlar ve faizler buna göre ayarlanır.
        </p>
      </Section>
    </div>
  );
}

function Stat({ label, value, sub, tone, onClick }: { label: string; value: string; sub?: React.ReactNode; tone?: 'loss' | 'win'; onClick?: () => void }) {
  return (
    <Card onClick={onClick} className="space-y-1 p-3.5">
      <div className="text-xs text-dim">{label}</div>
      <div className={cn('font-display text-xl font-bold num', tone === 'loss' && 'text-loss', tone === 'win' && 'text-win')}>{value}</div>
      {sub}
    </Card>
  );
}

/** Küçük çizgi grafik (son 30 gün) */
function Spark({ data }: { data?: number[] }) {
  if (!data || data.length < 2) return <div className="h-6" />;
  const min = Math.min(...data), max = Math.max(...data), span = max - min || 1;
  const pts = data.map((y, i) => `${(i / (data.length - 1)) * 100},${22 - ((y - min) / span) * 20}`).join(' ');
  const up = data[data.length - 1] >= data[0];
  return (
    <svg viewBox="0 0 100 24" preserveAspectRatio="none" className="h-6 w-full">
      <polyline points={pts} fill="none" stroke={up ? '#4ade80' : '#f87171'} strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

// ---------------- Borsa ----------------
type Stock = {
  id: string; kind: 'company' | 'player'; name: string; sector: string; player_id: string | null; price: number; held: number;
  change_1d: number | null; halted: boolean; my_shares: number; my_cost: number; description: string;
};
/** Pozisyon: lot, ortalama maliyet (lot başı, komisyon dahil), piyasa değeri, kâr/zarar */
const position = (s: Stock) => {
  const value = s.my_shares * s.price;
  const avg = s.my_shares ? s.my_cost / s.my_shares : 0;
  const pl = value - s.my_cost;
  return { value, avg, pl, plPct: s.my_cost > 0 ? pl / s.my_cost : 0 };
};
const money = (n: number) => n.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = (n: number) => (n > 0 ? '+' : n < 0 ? '−' : '') + money(Math.abs(n));
const tone = (n: number) => (n > 0.004 ? 'text-[#26a69a]' : n < -0.004 ? 'text-[#ef5350]' : 'text-chrome');

function StocksView() {
  const cash = useStore((s) => s.me?.balance ?? 0);
  const { data, err, load } = useLoad(async () =>
    (await rpc<Stock[]>('stock_board')).map((s) => ({ ...s, price: Number(s.price), my_cost: Number(s.my_cost), change_1d: s.change_1d === null ? null : Number(s.change_1d) })),
  );
  const [open, setOpen] = useState<string | null>(null);
  const [filter, setFilter] = useState<'company' | 'player'>('company');
  if (err) return <Empty title="Borsa açılamadı">{err}</Empty>;
  if (!data) return <Empty title="Yükleniyor" />;
  const sel = data.find((s) => s.id === open) ?? null;
  const mine = data.filter((s) => s.my_shares > 0);
  const value = mine.reduce((t, s) => t + s.my_shares * s.price, 0);
  const cost = mine.reduce((t, s) => t + s.my_cost, 0);
  const today = mine.reduce((t, s) => t + (s.change_1d === null ? 0 : s.my_shares * (s.price - s.price / (1 + s.change_1d))), 0);
  const list = data.filter((s) => s.kind === filter);
  return (
    <div className="space-y-5 pt-4">
      <Card className="space-y-3">
        <div className="flex items-end justify-between gap-3">
          <div>
            <div className="text-xs text-dim">Portföy değeri</div>
            <div className="font-display text-3xl font-bold num">{money(value)}</div>
          </div>
          <div className="text-right text-sm num">
            <div className={cn('font-semibold', tone(value - cost))}>{signed(value - cost)} {cost > 0 && `(%${money(Math.abs(((value - cost) / cost) * 100))})`}</div>
            <div className="text-xs text-dim">toplam K/Z</div>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-2 border-t border-line/60 pt-3 text-xs">
          <div><div className="text-dim">Maliyet</div><div className="font-semibold num text-chalk">{money(cost)}</div></div>
          <div><div className="text-dim">Bugün</div><div className={cn('font-semibold num', tone(today))}>{signed(today)}</div></div>
          <div className="text-right"><div className="text-dim">Nakit</div><div className="font-semibold num text-chalk">{money(cash)}</div></div>
        </div>
      </Card>

      {mine.length > 0 && (
        <Section title="Pozisyonlarım">
          <div className="overflow-hidden rounded-xl bg-felt">
            <div className="grid grid-cols-[1fr_auto_auto] gap-x-3 border-b border-line/60 px-4 py-2 text-[11px] text-dim">
              <span>Hisse · lot</span><span className="text-right">Ort. / Son</span><span className="w-20 text-right">K/Z</span>
            </div>
            {mine.map((s) => {
              const p = position(s);
              return (
                <button key={s.id} onClick={() => setOpen(s.id)} className="grid w-full grid-cols-[1fr_auto_auto] items-center gap-x-3 border-b border-line/30 px-4 py-2.5 text-left last:border-0 active:bg-felt-2">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold">{s.name}</div>
                    <div className="text-xs text-dim num">{s.my_shares} lot · {money(p.value)}</div>
                  </div>
                  <div className="text-right text-xs num">
                    <div className="text-dim">{money(p.avg)}</div>
                    <div className="font-semibold text-chalk">{money(s.price)}</div>
                  </div>
                  <div className={cn('w-20 text-right text-xs font-semibold num', tone(p.pl))}>
                    <div>%{p.plPct >= 0 ? '' : '−'}{money(Math.abs(p.plPct * 100))}</div>
                    <div className="font-normal">{signed(p.pl)}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </Section>
      )}

      <Section title="Piyasa">
        <div className="flex gap-1.5">
          {([['company', 'Şirketler'], ['player', 'Oyuncular']] as const).map(([k, l]) => (
            <button key={k} onClick={() => setFilter(k)} className={cn('rounded-lg px-3 py-1.5 text-xs font-semibold', filter === k ? 'bg-felt-2 text-chalk' : 'text-dim')}>{l}</button>
          ))}
        </div>
        <div className="overflow-hidden rounded-xl bg-felt">
          {list.map((s) => (
            <button key={s.id} onClick={() => setOpen(s.id)} className="flex w-full items-center gap-3 border-b border-line/30 px-4 py-3 text-left last:border-0 active:bg-felt-2">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-sm font-semibold">
                  <span className="truncate">{s.name}</span>
                  {s.halted && <Lock size={12} className="shrink-0 text-brass" aria-label="İşleme kapalı" />}
                </div>
                <div className="text-xs text-dim">{s.kind === 'player' ? 'Oyuncu hissesi' : `${s.id} · ${s.sector}`}</div>
              </div>
              <div className="text-right">
                <div className="text-sm font-semibold num">{money(s.price)}</div>
                <ChangePill x={s.change_1d} />
              </div>
            </button>
          ))}
          {list.length === 0 && <Empty title="Burada hisse yok" />}
        </div>
      </Section>
      <p className="px-1 text-xs leading-relaxed text-dim">
        Her hissede 1.000 lot var; alım fiyatı yükseltir, satış düşürür. Oyuncu hisseleri galibiyet ve golle değer kazanır, oyuncu maçtayken işleme kapanır. Bir hissenin en fazla %20'si senin olabilir. Komisyon %1, satış kârına %10 stopaj. Şirketler her pazartesi temettü öder. Ortalama maliyete komisyon dahildir.
      </p>
      <StockSheet stock={sel} onClose={() => setOpen(null)} onDone={load} />
    </div>
  );
}

function ChangePill({ x }: { x: number | null }) {
  const v = x ?? 0;
  return (
    <span className={cn('mt-0.5 inline-block min-w-[58px] rounded px-1.5 py-0.5 text-center text-[11px] font-semibold num',
      Math.abs(v) < 0.0005 ? 'bg-felt-2 text-dim' : v > 0 ? 'bg-[#26a69a]/20 text-[#26a69a]' : 'bg-[#ef5350]/20 text-[#ef5350]')}>
      {Math.abs(v) < 0.0005 ? '%0,00' : `${v > 0 ? '+' : '−'}%${money(Math.abs(v * 100))}`}
    </span>
  );
}

function StockSheet({ stock, onClose, onDone }: { stock: Stock | null; onClose: () => void; onDone: () => Promise<void> }) {
  const me = useStore((s) => s.me)!;
  const refresh = useStore((s) => s.refresh);
  const [candles, setCandles] = useState<Candle[] | null>(null);
  const [news, setNews] = useState<{ day: string; text: string; change: number }[]>([]);
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [lots, setLots] = useState('10');
  const [quote, setQuote] = useState<{ buy: number | null; sell: number | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const n = Math.max(0, Math.floor(Number(lots) || 0));

  useEffect(() => {
    if (!stock) return;
    setCandles(null);
    rpc<Candle[]>('stock_candles_daily', { p_stock: stock.id, p_days: 365 }).then((c) =>
      setCandles(c.map((x) => ({ t: String(x.t).slice(0, 10), o: Number(x.o), h: Number(x.h), l: Number(x.l), c: Number(x.c), volume: Number(x.volume), matches: x.matches }))),
    );
  }, [stock?.id, stock?.price]);
  useEffect(() => {
    if (!stock) return;
    setSide(stock.my_shares > 0 ? side : 'buy');
    if (stock.kind !== 'company') return setNews([]);
    supabase.from('stock_news').select('day,text,change').eq('stock_id', stock.id).order('day', { ascending: false }).limit(5)
      .then(({ data }) => setNews((data ?? []).map((x) => ({ ...x, change: Number(x.change) }))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stock?.id]);
  useEffect(() => {
    if (!stock || n < 1) return setQuote(null);
    const t = setTimeout(() => {
      rpc<{ buy: number | null; sell: number | null }>('stock_quote', { p_stock: stock.id, p_shares: n }).then((q) =>
        setQuote({ buy: q.buy === null ? null : Number(q.buy), sell: q.sell === null ? null : Number(q.sell) }),
      );
    }, 200);
    return () => clearTimeout(t);
  }, [stock?.id, n, stock?.price]);

  if (!stock) return <Sheet open={false} onClose={onClose}>{null}</Sheet>;
  const pos = position(stock);
  const total = side === 'buy' ? quote?.buy : quote?.sell;
  const maxBuy = Math.min(200 - stock.my_shares, 1000 - stock.held);
  const tooMany = side === 'buy' ? n > maxBuy : n > stock.my_shares;
  const cantPay = side === 'buy' && total != null && me.balance < total;
  const sellPl = side === 'sell' && total != null && stock.my_shares > 0 ? total - (stock.my_cost * n) / stock.my_shares : null;
  const trade = async () => {
    if (total == null) return;
    const ok = await confirm(
      side === 'buy' ? `${n} lot ${stock.name} alınsın mı?` : `${n} lot ${stock.name} satılsın mı?`,
      side === 'buy' ? `En fazla ${money(total)} coin ödersin (komisyon dahil).` : `En az ${money(total)} coin alırsın; kâr varsa %10 stopaj kesilir.`,
      side === 'buy' ? 'Al' : 'Sat',
    );
    if (!ok) return;
    setBusy(true);
    try {
      if (side === 'buy') await rpc('buy_stock', { p_stock: stock.id, p_shares: n, p_max_cost: total });
      else await rpc('sell_stock', { p_stock: stock.id, p_shares: n, p_min_amount: total });
      thump();
      toast(side === 'buy' ? `${n} lot alındı` : `${n} lot satıldı`);
      await Promise.all([onDone(), refresh('me')]);
    } catch (e) {
      toast(errText(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  const step = (d: number) => setLots(String(Math.max(1, n + d)));
  return (
    <Sheet open onClose={onClose} title={stock.name}>
      <div className="space-y-4">
        <div className="flex items-end justify-between">
          <div>
            <div className="font-display text-3xl font-bold num">{money(stock.price)}</div>
            <div className="text-xs text-dim">{stock.kind === 'player' ? 'Oyuncu hissesi' : `${stock.id} · ${stock.sector}`} · {stock.held} lot halkta</div>
          </div>
          <ChangePill x={stock.change_1d} />
        </div>

        <div className="h-72 overflow-hidden rounded-xl bg-[#0b2019]">
          {candles ? <CandleChart data={candles} /> : <div className="grid h-full place-items-center text-sm text-dim">Yükleniyor</div>}
        </div>

        {stock.my_shares > 0 && (
          <div className="grid grid-cols-3 gap-px overflow-hidden rounded-xl bg-line/40 text-center text-xs">
            {[
              ['Lot', String(stock.my_shares)],
              ['Ort. maliyet', money(pos.avg)],
              ['Son fiyat', money(stock.price)],
              ['Maliyet', money(stock.my_cost)],
              ['Piyasa değeri', money(pos.value)],
            ].map(([l, v]) => (
              <div key={l} className="bg-felt-2 py-2"><div className="text-dim">{l}</div><div className="font-semibold num">{v}</div></div>
            ))}
            <div className="bg-felt-2 py-2">
              <div className="text-dim">K/Z</div>
              <div className={cn('font-semibold num', tone(pos.pl))}>%{pos.plPct < 0 ? '−' : ''}{money(Math.abs(pos.plPct * 100))}</div>
            </div>
          </div>
        )}

        {news.length > 0 && (
          <div className="space-y-1">
            {news.map((x) => (
              <div key={x.day} className="flex justify-between gap-3 text-sm">
                <span className="text-chrome">{x.text}</span>
                <span className={cn('shrink-0 num', tone(x.change))}>{signPct(x.change)}</span>
              </div>
            ))}
          </div>
        )}

        {stock.halted ? (
          <p className="rounded-xl bg-brass/15 px-4 py-3 text-sm text-brass">Oyuncu maçta. Hisse maç onaylanınca yeniden işleme açılır.</p>
        ) : (
          <div className="space-y-3 rounded-xl bg-pitch p-3">
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-felt p-1">
              {(['buy', 'sell'] as const).map((k) => (
                <button key={k} disabled={k === 'sell' && stock.my_shares === 0} onClick={() => setSide(k)}
                  className={cn('h-9 rounded-md text-sm font-bold disabled:opacity-40', side === k ? (k === 'buy' ? 'bg-[#26a69a] text-white' : 'bg-[#ef5350] text-white') : 'text-dim')}>
                  {k === 'buy' ? 'Al' : 'Sat'}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <button onClick={() => step(-1)} className="size-11 rounded-lg bg-felt text-xl text-chrome" aria-label="Azalt">−</button>
              <input inputMode="numeric" enterKeyHint="done" className={cn(inputCls, 'h-11 flex-1 text-center text-lg font-semibold')} value={lots}
                onChange={(e) => setLots(e.target.value.replace(/\D/g, '').slice(0, 4))} aria-label="Lot" />
              <button onClick={() => step(1)} className="size-11 rounded-lg bg-felt text-xl text-chrome" aria-label="Artır">+</button>
            </div>
            <div className="flex gap-1">
              {(side === 'sell' ? [0.25, 0.5, 1] : [1, 10, 50]).map((x) => (
                <button key={x} onClick={() => setLots(String(side === 'sell' ? Math.max(1, Math.floor(stock.my_shares * x)) : x))}
                  className="flex-1 rounded-md bg-felt py-1.5 text-xs font-semibold text-chrome">
                  {side === 'sell' ? (x === 1 ? 'Tümü' : `%${x * 100}`) : `${x} lot`}
                </button>
              ))}
            </div>
            <div className="space-y-1 text-sm num">
              <div className="flex justify-between text-dim"><span>Ort. işlem fiyatı</span><span>{total != null && n > 0 ? money(total / n) : '—'}</span></div>
              <div className="flex justify-between text-dim"><span>Komisyon (%1)</span><span>dahil</span></div>
              {sellPl !== null && (
                <div className="flex justify-between text-dim"><span>Tahmini K/Z</span><span className={tone(sellPl)}>{signed(sellPl)}</span></div>
              )}
              <div className="flex justify-between font-semibold"><span>{side === 'buy' ? 'Toplam ödeme' : 'Eline geçecek'}</span><span>{total != null ? money(total) : '—'}</span></div>
            </div>
            {tooMany && <p className="text-xs text-loss">{side === 'buy' ? `En fazla ${Math.max(maxBuy, 0)} lot alabilirsin.` : `Elinde ${stock.my_shares} lot var.`}</p>}
            {cantPay && <p className="text-xs text-loss">Bakiyen yetmiyor ({money(me.balance)}).</p>}
            <Button className={cn('w-full', side === 'buy' ? '!bg-[#26a69a] !text-white' : '!bg-[#ef5350] !text-white')} busy={busy}
              disabled={total == null || n < 1 || tooMany || cantPay} onClick={trade}>
              {n} lot {side === 'buy' ? 'al' : 'sat'}
            </Button>
          </div>
        )}
      </div>
    </Sheet>
  );
}

// ---------------- Döviz ----------------
type FxQuote = { kur: number; buy: number; sell: number; pool_usd: number; pool_coin: number; fee: number };

function FxView() {
  const me = useStore((s) => s.me)!;
  const refresh = useStore((s) => s.refresh);
  const [raw, setRaw] = useState('10');
  const amount = Math.round((Number(raw.replace(',', '.')) || 0) * 100) / 100;
  const { data: q, load } = useLoad(() => rpc<FxQuote>('fx_quote', { p_usd: Math.max(amount, 0.01) }), [amount]);
  const { data: candles, load: loadC } = useLoad(async () =>
    (await rpc<Candle[]>('fx_candles_daily', { p_days: 365 })).map((x) => ({ t: String(x.t).slice(0, 10), o: Number(x.o), h: Number(x.h), l: Number(x.l), c: Number(x.c), volume: Number(x.volume) })),
  );
  const [busy, setBusy] = useState(false);
  const act = async (side: 'buy' | 'sell') => {
    if (!q) return;
    const coins = Number(side === 'buy' ? q.buy : q.sell);
    const ok = await confirm(
      side === 'buy' ? `${usd(amount)} alınsın mı?` : `${usd(amount)} satılsın mı?`,
      side === 'buy' ? `En fazla ${coin(coins)} coin ödersin.` : `En az ${coin(coins)} coin alırsın.`,
      side === 'buy' ? 'Al' : 'Sat',
    );
    if (!ok) return;
    setBusy(true);
    try {
      if (side === 'buy') await rpc('fx_buy', { p_usd: amount, p_max_coin: coins });
      else await rpc('fx_sell', { p_usd: amount, p_min_coin: coins });
      thump();
      toast(side === 'buy' ? `${usd(amount)} alındı` : `${usd(amount)} satıldı`);
      await Promise.all([load(), loadC(), refresh('me', 'estate')]);
    } catch (e) {
      toast(errText(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-5 pt-4">
      <Card className="space-y-1">
        <div className="text-sm text-dim">Dolar kuru</div>
        <div className="font-display text-3xl font-bold num">{q ? coin(Number(q.kur)) : '…'} <span className="text-base font-normal text-dim">coin</span></div>
        <div className="text-sm text-chrome">Elindeki: <b className="text-chalk num">{usd(me.usd)}</b> · <span className="num">{coin(me.balance)}</span> coin</div>
      </Card>
      <div className="h-72 overflow-hidden rounded-xl bg-[#0b2019]">{candles ? <CandleChart data={candles} volumeUnit="$" /> : null}</div>
      <Card className="space-y-3">
        <div className="flex items-center gap-2">
          <span className="text-lg font-semibold text-dim">$</span>
          <input inputMode="decimal" className={cn(inputCls, 'flex-1')} value={raw} onChange={(e) => setRaw(e.target.value.replace(/[^0-9.,]/g, ''))} aria-label="Dolar miktarı" />
        </div>
        <div className="flex gap-1">
          {[10, 50, 100, 250].map((x) => (
            <button key={x} onClick={() => setRaw(String(x))} className="flex-1 rounded-md bg-felt-2 py-1.5 text-xs font-semibold text-chrome">${x}</button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Button variant="brass" busy={busy} disabled={!q || amount < 0.01 || me.balance < Number(q?.buy ?? Infinity)} onClick={() => act('buy')}>
            Al · {q ? coin(Number(q.buy)) : '…'}
          </Button>
          <Button variant="ghost" busy={busy} disabled={!q || amount < 0.01 || me.usd < amount} onClick={() => act('sell')}>
            Sat · {q ? coin(Number(q.sell)) : '…'}
          </Button>
        </div>
        <p className="text-xs leading-relaxed text-dim">
          Döviz bürosunda toplam $10.000 var ve hiç artmaz. Dolar alındıkça kur yükselir, satıldıkça düşer. Her işlemde %1 komisyon Hazine'ye gider. Mülkler dolarla alınır; kira kurla birlikte artar.
        </p>
      </Card>
      {q && (
        <p className="px-1 text-xs text-dim num">
          Büro: {usd(Number(q.pool_usd))} · {coin(Math.round(Number(q.pool_coin)))} coin
        </p>
      )}
    </div>
  );
}

// ---------------- Görevler ----------------
type Quest = { id: string; title: string; target: number; progress: number; reward: number; claimed: boolean };

function QuestsView() {
  const refresh = useStore((s) => s.refresh);
  const { data, err, load } = useLoad(() => rpc<Quest[]>('my_quests'));
  if (err) return <Empty title="Görevler açılamadı">{err}</Empty>;
  if (!data) return <Empty title="Yükleniyor" />;
  return (
    <div className="space-y-4 pt-4">
      <p className="px-1 text-sm text-chrome">Her gün 3 görev. Ödüller Hazine'den ödenir ve enflasyonla birlikte artar. Gece yarısı yenilenir.</p>
      {data.map((q) => {
        const done = q.progress >= q.target;
        return (
          <Card key={q.id} className="space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="font-semibold">{q.title}</div>
              <Coin value={coin(Number(q.reward))} className="shrink-0 text-brass" />
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-pitch">
              <div className="h-full rounded-full bg-win transition-all" style={{ width: `${(q.progress / q.target) * 100}%` }} />
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm text-dim num">{q.progress}/{q.target}</span>
              {q.claimed ? (
                <span className="flex items-center gap-1 text-sm font-semibold text-win"><Check size={15} /> Alındı</span>
              ) : (
                <Button
                  size="sm"
                  variant={done ? 'brass' : 'ghost'}
                  disabled={!done}
                  onClick={async () => {
                    try {
                      await rpc('claim_quest', { p_quest: q.id });
                      thump();
                      toast(`${coin(Number(q.reward))} coin aldın`);
                      await Promise.all([load(), refresh('me')]);
                    } catch (e) {
                      toast(errText(e), 'error');
                    }
                  }}
                >
                  Ödülü al
                </Button>
              )}
            </div>
          </Card>
        );
      })}
    </div>
  );
}


// ---------------- Piyasa akışı ----------------
type FeedRow = {
  at: string; user_id: string; name: string; kind: 'stock' | 'fx' | 'bank' | 'estate' | 'transfer'; action: string; subject: string | null;
  qty: number | null; price: number | null; amount: number; unit: 'coin' | 'usd'; note: string | null;
};
type Position = { user_id: string; name: string; loan: number; deposit: number; usd: number; stocks: { name: string; shares: number }[] };
const KINDS: [FeedRow['kind'] | 'all', string][] = [['all', 'Tümü'], ['stock', 'Borsa'], ['fx', 'Döviz'], ['bank', 'Banka'], ['estate', 'Emlak'], ['transfer', 'Gönderim']];

function feedText(r: FeedRow): { title: string; sub: string } {
  const n = (x: number | null) => Number(x ?? 0);
  switch (r.kind) {
    case 'stock':
      return { title: `${r.subject}: ${n(r.qty)} lot ${r.action === 'buy' ? 'aldı' : 'sattı'}`, sub: `lot başı ${coin(n(r.price))}` };
    case 'fx':
      return { title: `${usd(n(r.qty))} ${r.action === 'buy' ? 'aldı' : 'sattı'}`, sub: `kur ${coin(n(r.price))}` };
    case 'bank': {
      const t: Record<string, string> = { loan: 'Kredi çekti', seize: 'Banka el koydu', closed: 'Kredisini kapattı', deposit: 'Mevduata yatırdı', withdraw: 'Mevduattan çekti' };
      return { title: t[r.action] ?? r.action, sub: r.action === 'loan' || r.action === 'seize' ? (r.note ?? '') : '' };
    }
    case 'transfer':
      return { title: `${r.subject} adlı kişiye ${r.unit === 'usd' ? 'dolar' : 'coin'} gönderdi`, sub: r.note ? `“${r.note}”` : '' };
    case 'estate':
      if (r.action === 'deed') return { title: `${r.subject} tapusunu aldı`, sub: `${r.note} sattı` };
      return {
        title: (r.note ?? 'Emlak')
          .replace(/^Mülk alındı: (.+)$/, '$1 mülkünü aldı')
          .replace(/^Mülk bankaya satıldı: (.+)$/, '$1 mülkünü bankaya sattı')
          .replace(/^(.+) geliştirildi: (.+)$/, '$1 için $2 kurdu'),
        sub: '',
      };
  }
}

function FeedView() {
  const profiles = useStore((s) => s.profiles).filter((p) => p.status === 'active');
  const [kind, setKind] = useState<FeedRow['kind'] | 'all'>('all');
  const [who, setWho] = useState('');
  const [rows, setRows] = useState<FeedRow[] | null>(null);
  const [more, setMore] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [showPos, setShowPos] = useState(false);
  const fetchPage = useCallback(
    async (before: string | null) =>
      (await rpc<FeedRow[]>('market_feed', { p_kind: kind === 'all' ? null : kind, p_user: who || null, p_before: before, p_limit: 60 })).map((r) => ({
        ...r, qty: r.qty === null ? null : Number(r.qty), price: r.price === null ? null : Number(r.price), amount: Number(r.amount),
      })),
    [kind, who],
  );
  useEffect(() => {
    setRows(null);
    fetchPage(null).then((r) => { setRows(r); setMore(r.length === 60); setErr(null); }).catch((e) => setErr(errText(e)));
  }, [fetchPage]);
  const { data: pos } = useLoad(async () => (await rpc<Position[]>('market_positions')).map((p) => ({ ...p, loan: Number(p.loan), deposit: Number(p.deposit), usd: Number(p.usd) })), [showPos]);

  if (err) return <Empty title="Akış açılamadı">{err}</Empty>;
  const day = (iso: string) => new Date(iso).toLocaleDateString('tr-TR', { weekday: 'long', day: 'numeric', month: 'long' });
  let lastDay = '';
  return (
    <div className="space-y-4 pt-4">
      <div className="flex gap-1.5 overflow-x-auto no-scrollbar">
        {KINDS.map(([k, l]) => (
          <button key={k} onClick={() => setKind(k)} className={cn('shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold', kind === k ? 'bg-felt-2 text-chalk' : 'text-dim')}>
            {l}
          </button>
        ))}
      </div>
      <div className="flex gap-2">
        <select className={cn(inputCls, 'h-10 flex-1 text-sm')} value={who} onChange={(e) => setWho(e.target.value)} aria-label="Kişi">
          <option value="">Herkes</option>
          {profiles.map((p) => <option key={p.id} value={p.id}>{p.display_name}</option>)}
        </select>
        <Button size="sm" variant={showPos ? 'brass' : 'ghost'} onClick={() => setShowPos(!showPos)}>Kimde ne var</Button>
      </div>

      {showPos && pos && (
        <Card className="divide-y divide-line/50 py-1">
          {pos.filter((p) => !who || p.user_id === who).map((p) => (
            <div key={p.user_id} className="space-y-1 py-2.5 text-sm">
              <div className="flex justify-between">
                <span className="font-semibold">{p.name}</span>
                <span className="text-chrome num">{usd(p.usd)}</span>
              </div>
              <div className="flex flex-wrap gap-x-3 text-xs text-dim num">
                {p.loan > 0 && <span className="text-loss">Kredi borcu {coin(Math.round(p.loan))}</span>}
                {p.deposit > 0 && <span>Mevduat {coin(Math.round(p.deposit))}</span>}
                {p.stocks.map((s) => <span key={s.name}>{s.name} {s.shares} lot</span>)}
                {p.loan <= 0 && p.deposit <= 0 && p.stocks.length === 0 && <span>Yatırımı yok</span>}
              </div>
            </div>
          ))}
        </Card>
      )}

      {!rows ? <Empty title="Yükleniyor" /> : rows.length === 0 ? <Empty title="Henüz işlem yok" /> : (
        <div className="space-y-1.5">
          {rows.map((r, i) => {
            const d = day(r.at);
            const head = d !== lastDay;
            lastDay = d;
            const t = feedText(r);
            return (
              <div key={i}>
                {head && <div className="px-1 pb-1.5 pt-3 text-xs font-semibold text-dim first:pt-0">{d}</div>}
                <div className="flex items-center gap-3 rounded-xl bg-felt px-4 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm"><b className="font-semibold">{r.name}</b> <span className="text-chrome">{t.title}</span></div>
                    <div className="text-xs text-dim num">
                      {new Date(r.at).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })}{t.sub ? ` · ${t.sub}` : ''}
                    </div>
                  </div>
                  <div className={cn('shrink-0 text-right text-sm font-semibold num', r.amount >= 0 ? 'text-win' : 'text-chrome')}>
                    {r.amount >= 0 ? '+' : '−'}{r.unit === 'usd' ? usd(Math.abs(r.amount)) : coin(Math.abs(Math.round(r.amount * 100) / 100))}
                  </div>
                </div>
              </div>
            );
          })}
          {more && (
            <Button
              variant="ghost"
              className="w-full"
              onClick={async () => {
                const next = await fetchPage(rows[rows.length - 1].at);
                setRows([...rows, ...next]);
                setMore(next.length === 60);
              }}
            >
              Daha eski
            </Button>
          )}
        </div>
      )}
      <p className="px-1 text-xs leading-relaxed text-dim">Herkesin borsa, döviz, banka, emlak işlemleri ve birbirine gönderdiği coin ve dolar. Kuponlar maç bitince Kuponlar sekmesinde görünür.</p>
    </div>
  );
}

// ---------------- Net varlık, bülten, zenginler ----------------
const useWorthHistory = (userId: string | undefined) =>
  useLoad(async () => (userId ? (await rpc<{ day: string; worth: number }[]>('net_worth_history', { p_user: userId, p_days: 180 })).map((x) => ({ t: String(x.day).slice(0, 10), v: Number(x.worth) })) : []), [userId]);

function MyWorthChart() {
  const me = useStore((s) => s.me);
  const { data } = useWorthHistory(me?.id);
  if (!data || data.length < 2) return <p className="text-xs text-dim">Net varlık grafiğin her gün bir nokta ekleyerek oluşacak.</p>;
  return <WorthChart data={data} height={120} />;
}

type BulletinData = {
  week: string; inflation: number; policy_rate: number; kur: number; tax: number; social: number; dividend: number;
  worth: number; worth_prev: number | null; rank: number; users: number; star: string | null; star_change: number | null;
};

function Bulletin() {
  const { data: b } = useLoad(() => rpc<BulletinData | null>('my_week_bulletin'));
  if (!b) return null;
  const n = (x: unknown) => Number(x ?? 0);
  const chg = b.worth_prev && n(b.worth_prev) > 0 ? n(b.worth) / n(b.worth_prev) - 1 : null;
  const day = new Date(String(b.week).slice(0, 10) + 'T12:00:00').toLocaleDateString('tr-TR', { day: 'numeric', month: 'long' });
  return (
    <Section title={`Pazartesi bülteni · ${day}`}>
      <Card className="space-y-3 text-sm">
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="rounded-lg bg-pitch py-2"><div className="text-xs text-dim">Enflasyon</div><div className="font-semibold num">{signPct(n(b.inflation))}</div></div>
          <div className="rounded-lg bg-pitch py-2"><div className="text-xs text-dim">Faiz</div><div className="font-semibold num">{pctTxt(n(b.policy_rate), 2)}</div></div>
          <div className="rounded-lg bg-pitch py-2"><div className="text-xs text-dim">Dolar</div><div className="font-semibold num">{coin(n(b.kur))}</div></div>
        </div>
        <div className="space-y-1.5">
          {n(b.tax) > 0 && <Line l="Ödediğin servet vergisi" v={`−${coin(n(b.tax))}`} tone="loss" />}
          {n(b.social) > 0 && <Line l="Sosyal Fon payın" v={`+${coin(n(b.social))}`} tone="win" />}
          {n(b.dividend) > 0 && <Line l="Temettü" v={`+${coin(n(b.dividend))}`} tone="win" />}
          <Line l="Net varlığın" v={`${coin(Math.round(n(b.worth)))}${chg === null ? '' : ` (${signPct(chg)})`}`} tone={chg === null ? undefined : chg >= 0 ? 'win' : 'loss'} />
          <Line l="Zenginler listesinde" v={`${b.rank}. / ${b.users}`} />
          {b.star && <Line l="Haftanın yıldızı" v={`${b.star}${b.star_change === null ? '' : ` ${signPct(n(b.star_change))}`}`} />}
        </div>
      </Card>
    </Section>
  );
}

function Line({ l, v, tone }: { l: string; v: string; tone?: 'win' | 'loss' }) {
  return (
    <div className="flex justify-between gap-3">
      <span className="text-chrome">{l}</span>
      <span className={cn('font-semibold num', tone === 'win' && 'text-[#26a69a]', tone === 'loss' && 'text-[#ef5350]')}>{v}</span>
    </div>
  );
}

type RichRow = {
  rank: number; user_id: string; name: string; worth: number; coin: number; deposit: number; usd_value: number;
  property_value: number; stocks_value: number; loans: number; change_7d: number | null;
};
const PARTS: [keyof RichRow, string, string][] = [
  ['coin', 'Coin', '#e6c35c'], ['deposit', 'Mevduat', '#6fb3e0'], ['usd_value', 'Dolar', '#26a69a'],
  ['property_value', 'Emlak', '#c08bd6'], ['stocks_value', 'Hisse', '#f08a5d'],
];

function RichView() {
  const me = useStore((s) => s.me);
  const { data, err } = useLoad(async () =>
    (await rpc<RichRow[]>('rich_list')).map((r) => ({
      ...r, worth: Number(r.worth), coin: Number(r.coin), deposit: Number(r.deposit), usd_value: Number(r.usd_value),
      property_value: Number(r.property_value), stocks_value: Number(r.stocks_value), loans: Number(r.loans),
      change_7d: r.change_7d === null ? null : Number(r.change_7d),
    })),
  );
  const [open, setOpen] = useState<string | null>(null);
  if (err) return <Empty title="Liste açılamadı">{err}</Empty>;
  if (!data) return <Empty title="Yükleniyor" />;
  const total = data.reduce((t, r) => t + Math.max(r.worth, 0), 0);
  return (
    <div className="space-y-3 pt-4">
      <p className="px-1 text-xs leading-relaxed text-dim">
        Net varlık: coin + mevduat + dolar ve mülkler (bugünkü kurla) + hisseler (son fiyatla) − kredi borcu. Değişim son 7 güne göre.
      </p>
      {data.map((r) => {
        const mine = r.user_id === me?.id;
        const share = total > 0 ? Math.max(r.worth, 0) / total : 0;
        const gross = PARTS.reduce((t, [k]) => t + Math.max(Number(r[k]), 0), 0) || 1;
        return (
          <div key={r.user_id} className={cn('overflow-hidden rounded-xl bg-felt', mine && 'ring-1 ring-brass/60')}>
            <button onClick={() => setOpen(open === r.user_id ? null : r.user_id)} className="flex w-full items-center gap-3 px-4 py-3 text-left active:bg-felt-2">
              <span className={cn('w-7 shrink-0 text-center font-display text-lg font-bold num', r.rank === 1 ? 'text-brass' : r.rank <= 3 ? 'text-chalk' : 'text-dim')}>
                {r.rank}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold">{r.name}{mine && <span className="ml-1.5 text-xs font-normal text-brass">sen</span>}</div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-pitch">
                  <div className="h-full rounded-full bg-brass/70" style={{ width: `${Math.max(share * 100, 1)}%` }} />
                </div>
              </div>
              <div className="shrink-0 text-right">
                <div className="font-semibold num">{coin(Math.round(r.worth))}</div>
                {r.change_7d === null ? <div className="text-[11px] text-dim">yeni</div> : <ChangePill x={r.change_7d} />}
              </div>
            </button>
            {open === r.user_id && (
              <div className="space-y-3 border-t border-line/50 px-4 pb-4 pt-3">
                <div className="flex h-2.5 overflow-hidden rounded-full bg-pitch">
                  {PARTS.map(([k, , c]) => <div key={k} style={{ width: `${(Math.max(Number(r[k]), 0) / gross) * 100}%`, background: c }} />)}
                </div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
                  {PARTS.map(([k, l, c]) => (
                    <div key={k} className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 text-chrome"><i className="size-2 rounded-full" style={{ background: c }} />{l}</span>
                      <span className="num">{coin(Math.round(Number(r[k])))}</span>
                    </div>
                  ))}
                  {r.loans > 0 && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-chrome">Kredi borcu</span><span className="text-[#ef5350] num">−{coin(Math.round(r.loans))}</span>
                    </div>
                  )}
                </div>
                <PersonWorth userId={r.user_id} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function PersonWorth({ userId }: { userId: string }) {
  const { data } = useWorthHistory(userId);
  if (!data) return null;
  if (data.length < 2) return <p className="text-xs text-dim">Grafik her gün bir nokta ekleyerek oluşacak.</p>;
  return <WorthChart data={data} height={140} />;
}
