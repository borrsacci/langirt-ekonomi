import { ArrowDownRight, ArrowUpRight, Check, Lock, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { errText, rpc } from '../lib/api';
import { coin, usd } from '../lib/format';
import { thump } from '../lib/native';
import { useStore } from '../lib/store';
import { supabase } from '../lib/supabase';
import { Button, Card, Coin, Empty, Section, Sheet, cn, confirm, inputCls, toast } from '../ui/kit';
import { CandleChart, type Candle } from '../ui/candles';
import { BankScreen } from './Bank';
import { EstateScreen } from './Estate';

type View = 'summary' | 'feed' | 'stocks' | 'fx' | 'estate' | 'bank' | 'quests';
const VIEWS: [View, string][] = [
  ['summary', 'Özet'], ['feed', 'Akış'], ['stocks', 'Borsa'], ['fx', 'Döviz'], ['estate', 'Emlak'], ['bank', 'Banka'], ['quests', 'Görevler'],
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
        <p className="text-sm text-chrome">
          {n(s.my_tax) > 0
            ? <>Bu varlıkla {nextMon} pazartesi <b className="text-chalk">{coin(n(s.my_tax))} coin</b> servet vergisi ödersin.</>
            : <>Servet vergisi ödemiyorsun; pazartesi Sosyal Fon'dan pay alırsın.</>}
        </p>
      </Card>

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

function StocksView() {
  const { data, err, load } = useLoad(async () =>
    (await rpc<Stock[]>('stock_board')).map((s) => ({ ...s, price: Number(s.price), my_cost: Number(s.my_cost), change_1d: s.change_1d === null ? null : Number(s.change_1d) })),
  );
  const [open, setOpen] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'company' | 'player' | 'mine'>('all');
  if (err) return <Empty title="Borsa açılamadı">{err}</Empty>;
  if (!data) return <Empty title="Yükleniyor" />;
  const sel = data.find((s) => s.id === open) ?? null;
  const mine = data.filter((s) => s.my_shares > 0);
  const portfolio = mine.reduce((t, s) => t + s.my_shares * s.price, 0);
  const cost = mine.reduce((t, s) => t + s.my_cost, 0);
  const list = data.filter((s) => (filter === 'all' ? true : filter === 'mine' ? s.my_shares > 0 : s.kind === filter));
  return (
    <div className="space-y-5 pt-4">
      {mine.length > 0 && (
        <Card className="flex items-end justify-between">
          <div>
            <div className="text-sm text-dim">Portföyün</div>
            <Coin value={coin(Math.round(portfolio))} className="font-display text-2xl text-brass" />
          </div>
          <div className={cn('text-right font-semibold num', portfolio >= cost ? 'text-win' : 'text-loss')}>
            {portfolio >= cost ? '+' : '−'}{coin(Math.abs(Math.round(portfolio - cost)))}
            <div className="text-xs font-normal text-dim">maliyete göre</div>
          </div>
        </Card>
      )}
      <div className="flex gap-1.5">
        {([['all', 'Tümü'], ['company', 'Şirketler'], ['player', 'Oyuncular'], ['mine', 'Elimdekiler']] as const).map(([k, l]) => (
          <button key={k} onClick={() => setFilter(k)} className={cn('rounded-lg px-3 py-1.5 text-xs font-semibold', filter === k ? 'bg-felt-2 text-chalk' : 'text-dim')}>
            {l}
          </button>
        ))}
      </div>
      <div className="space-y-1.5">
        {list.map((s) => (
          <button key={s.id} onClick={() => setOpen(s.id)} className="flex w-full items-center gap-3 rounded-xl bg-felt px-4 py-3 text-left active:bg-felt-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 font-semibold">
                <span className="truncate">{s.name}</span>
                {s.halted && <Lock size={13} className="shrink-0 text-brass" aria-label="İşleme kapalı" />}
              </div>
              <div className="text-xs text-dim">
                {s.kind === 'player' ? 'Oyuncu' : `${s.id} · ${s.sector}`}
                {s.my_shares > 0 && <span className="text-chrome"> · {s.my_shares} lot sende</span>}
              </div>
            </div>
            <div className="text-right">
              <div className="font-semibold num">{coin(s.price)}</div>
              <Change x={s.change_1d} />
            </div>
          </button>
        ))}
        {list.length === 0 && <Empty title="Burada hisse yok" />}
      </div>
      <p className="px-1 text-xs leading-relaxed text-dim">
        Her hissede 1.000 lot var. Alım fiyatı yükseltir, satış düşürür. Oyuncu hisseleri galibiyet ve golle değer kazanır, maçtayken işleme kapanır. Bir hissenin en fazla %20'sine sahip olabilirsin. Komisyon %1, satış kârına %10 stopaj. Şirketler her pazartesi temettü öder.
      </p>
      <StockSheet stock={sel} onClose={() => setOpen(null)} onDone={load} />
    </div>
  );
}

function Change({ x }: { x: number | null }) {
  if (x === null || Math.abs(x) < 0.0005) return <div className="text-xs text-dim num">—</div>;
  const up = x > 0;
  return (
    <div className={cn('flex items-center justify-end gap-0.5 text-xs font-semibold num', up ? 'text-win' : 'text-loss')}>
      {up ? <ArrowUpRight size={13} /> : <ArrowDownRight size={13} />}
      {pctTxt(Math.abs(x))}
    </div>
  );
}

function StockSheet({ stock, onClose, onDone }: { stock: Stock | null; onClose: () => void; onDone: () => Promise<void> }) {
  const me = useStore((s) => s.me)!;
  const refresh = useStore((s) => s.refresh);
  const [bucket, setBucket] = useState<'15m' | 'hour' | 'day'>('hour');
  const [candles, setCandles] = useState<Candle[] | null>(null);
  const [news, setNews] = useState<{ day: string; text: string; change: number }[]>([]);
  const [lots, setLots] = useState('10');
  const [quote, setQuote] = useState<{ buy: number | null; sell: number | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const n = Math.max(0, Math.floor(Number(lots) || 0));

  useEffect(() => {
    if (!stock) return;
    setCandles(null);
    rpc<Candle[]>('stock_candles', { p_stock: stock.id, p_bucket: bucket, p_limit: 120 }).then((c) =>
      setCandles(c.map((x) => ({ t: x.t, o: Number(x.o), h: Number(x.h), l: Number(x.l), c: Number(x.c), matches: x.matches }))),
    );
  }, [stock?.id, bucket, stock?.price]);
  useEffect(() => {
    if (!stock || stock.kind !== 'company') return setNews([]);
    supabase.from('stock_news').select('day,text,change').eq('stock_id', stock.id).order('day', { ascending: false }).limit(5)
      .then(({ data }) => setNews((data ?? []).map((x) => ({ ...x, change: Number(x.change) }))));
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
  const trade = async (side: 'buy' | 'sell') => {
    if (!quote) return;
    const amount = side === 'buy' ? quote.buy : quote.sell;
    if (amount === null) return;
    const ok = await confirm(
      side === 'buy' ? `${n} lot ${stock.name} alınsın mı?` : `${n} lot ${stock.name} satılsın mı?`,
      side === 'buy' ? `En fazla ${coin(amount)} coin ödersin (komisyon dahil).` : `Yaklaşık ${coin(amount)} coin alırsın; kâr varsa %10 stopaj kesilir.`,
      side === 'buy' ? 'Al' : 'Sat',
    );
    if (!ok) return;
    setBusy(true);
    try {
      if (side === 'buy') await rpc('buy_stock', { p_stock: stock.id, p_shares: n, p_max_cost: amount });
      else await rpc('sell_stock', { p_stock: stock.id, p_shares: n, p_min_amount: amount });
      thump();
      toast(side === 'buy' ? `${n} lot alındı` : `${n} lot satıldı`);
      await Promise.all([onDone(), refresh('me')]);
    } catch (e) {
      toast(errText(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet open onClose={onClose} title={stock.name}>
      <div className="space-y-4">
        <div className="flex items-end justify-between">
          <div>
            <div className="font-display text-3xl font-bold num">{coin(stock.price)}</div>
            <div className="text-xs text-dim">{stock.description}</div>
          </div>
          <Change x={stock.change_1d} />
        </div>
        <div className="flex gap-1">
          {([['15m', '15 dk'], ['hour', 'Saat'], ['day', 'Gün']] as const).map(([k, l]) => (
            <button key={k} onClick={() => setBucket(k)} className={cn('rounded-md px-2.5 py-1 text-xs font-semibold', bucket === k ? 'bg-felt-2 text-chalk' : 'text-dim')}>
              {l}
            </button>
          ))}
          {stock.kind === 'player' && <span className="ml-auto self-center text-[11px] text-dim">● maç işareti</span>}
        </div>
        <div className="h-56 overflow-hidden rounded-xl bg-pitch">{candles ? <CandleChart data={candles} /> : null}</div>
        {news.length > 0 && (
          <div className="space-y-1">
            {news.map((x) => (
              <div key={x.day} className="flex justify-between gap-3 text-sm">
                <span className="text-chrome">{x.text}</span>
                <span className={cn('shrink-0 num', x.change >= 0 ? 'text-win' : 'text-loss')}>{signPct(x.change)}</span>
              </div>
            ))}
          </div>
        )}
        <div className="grid grid-cols-3 gap-2 text-center text-sm">
          <div className="rounded-xl bg-pitch py-2"><div className="font-semibold num">{stock.held}</div><div className="text-xs text-dim">lot halkta</div></div>
          <div className="rounded-xl bg-pitch py-2"><div className="font-semibold num">{stock.my_shares}</div><div className="text-xs text-dim">lot sende</div></div>
          <div className="rounded-xl bg-pitch py-2"><div className="font-semibold num">{stock.my_shares ? coin(Math.round(stock.my_cost)) : '—'}</div><div className="text-xs text-dim">maliyetin</div></div>
        </div>
        {stock.halted ? (
          <p className="rounded-xl bg-brass/15 px-4 py-3 text-sm text-brass">Oyuncu maçta. Hisse maç onaylanınca yeniden işleme açılır.</p>
        ) : (
          <>
            <div className="flex items-center gap-2">
              <input inputMode="numeric" className={cn(inputCls, 'w-24 text-center')} value={lots} onChange={(e) => setLots(e.target.value.replace(/\D/g, '').slice(0, 3))} aria-label="Lot" />
              <span className="text-sm text-dim">lot</span>
              <div className="ml-auto flex gap-1">
                {[1, 10, 50].map((x) => (
                  <button key={x} onClick={() => setLots(String(x))} className="rounded-md bg-felt-2 px-2.5 py-1 text-xs font-semibold text-chrome">{x}</button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Button variant="brass" busy={busy} disabled={!quote?.buy || n < 1 || me.balance < (quote?.buy ?? Infinity)} onClick={() => trade('buy')}>
                Al {quote?.buy ? `· ${coin(quote.buy)}` : ''}
              </Button>
              <Button variant="ghost" busy={busy} disabled={!quote?.sell || n < 1 || n > stock.my_shares} onClick={() => trade('sell')}>
                Sat {quote?.sell && n <= stock.my_shares ? `· ${coin(quote.sell)}` : ''}
              </Button>
            </div>
          </>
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
  const { data: candles, load: loadC } = useLoad(async () => {
    const { data } = await supabase.from('fx_rates').select('rate,created_at').order('created_at', { ascending: false }).limit(2000);
    return bucketize(((data ?? []) as { rate: number; created_at: string }[]).reverse());
  });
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
      <div className="h-52 overflow-hidden rounded-xl bg-felt">{candles && candles.length > 0 ? <CandleChart data={candles} /> : <Empty title="Henüz işlem yok" />}</div>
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

/** Kur işlemlerini saatlik mumlara çevir */
function bucketize(rows: { rate: number; created_at: string }[]): Candle[] {
  const out: Candle[] = [];
  for (const r of rows) {
    const d = new Date(r.created_at);
    d.setMinutes(0, 0, 0);
    const t = d.toISOString();
    const v = Number(r.rate);
    const last = out[out.length - 1];
    if (last && last.t === t) {
      last.h = Math.max(last.h, v);
      last.l = Math.min(last.l, v);
      last.c = v;
    } else out.push({ t, o: last ? last.c : v, h: Math.max(v, last?.c ?? v), l: Math.min(v, last?.c ?? v), c: v, matches: 0 });
  }
  return out;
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
