import { useState } from 'react';
import { betNet, coin, signed } from '../lib/format';
import { useStore } from '../lib/store';
import { AllBetsByMatch, BetCard, totals } from '../ui/bets';
import { Empty, Segmented, cn } from '../ui/kit';
import { SportsCouponCard, sportsPayout } from './Football';

export function CouponsScreen() {
  const canSee = useStore((s) => s.canSeeEstate); // langırt maçlarını görebiliyor mu
  const [kind, setKind] = useState<'langirt' | 'futbol'>(canSee ? 'langirt' : 'futbol');
  return (
    <div className="space-y-4 pt-2">
      {canSee && <Segmented value={kind} onChange={setKind} items={[['langirt', 'Langırt'], ['futbol', 'Futbol']]} />}
      {kind === 'langirt' && canSee ? <LangirtCoupons /> : <FootballCoupons />}
    </div>
  );
}

function LangirtCoupons() {
  const bets = useStore((s) => s.myBets);
  const [tab, setTab] = useState<'open' | 'done' | 'all'>('open');
  const list = bets.filter((b) => (tab === 'open' ? b.status === 'open' : b.status !== 'open'));
  const t = totals(bets);

  return (
    <>
      <div className="grid grid-cols-3 gap-2">
        <Stat label="Açık kupon" value={String(bets.filter((b) => b.status === 'open').length)} sub={`${coin(t.open)} coin`} />
        <Stat label="İsabet" value={t.settled ? `${t.won}/${t.settled}` : '—'} />
        <Stat label="Net kazanç" value={signed(t.net)} tone={t.net > 0 ? 'win' : t.net < 0 ? 'loss' : undefined} />
      </div>
      <Segmented value={tab} onChange={setTab} items={[['open', 'Açık'], ['done', 'Sonuçlanan'], ['all', 'Herkes']]} />
      {tab === 'all' ? (
        <AllBetsByMatch />
      ) : list.length === 0 ? (
        <Empty title={tab === 'open' ? 'Açık kuponun yok' : 'Henüz sonuçlanan kupon yok'}>
          {tab === 'open'
            ? 'Bahis açık bir maç olduğunda Maç sekmesinden oran seçip kupon yapabilirsin. Aynı maça istediğin kadar kupon yapabilirsin.'
            : undefined}
        </Empty>
      ) : (
        <div className="space-y-2">
          {list.map((b) => (
            <BetCard key={b.id} b={b} />
          ))}
        </div>
      )}
    </>
  );
}

function FootballCoupons() {
  const uid = useStore((s) => s.uid);
  const all = useStore((s) => s.sportsCoupons);
  const mine = all.filter((c) => c.user_id === uid);
  const [tab, setTab] = useState<'open' | 'done' | 'all'>('open');
  const list = tab === 'all' ? all : mine.filter((c) => (tab === 'open' ? c.status === 'open' : c.status !== 'open'));
  const open = mine.filter((c) => c.status === 'open');
  const settled = mine.filter((c) => c.status === 'won' || c.status === 'lost');
  const net = mine.reduce((t, c) => t + (betNet({ status: c.status, stake: c.stake, payout: c.payout ?? 0 }) ?? 0), 0);
  const r2 = Math.round(net * 100) / 100;

  return (
    <>
      <div className="grid grid-cols-3 gap-2">
        <Stat label="Açık kupon" value={String(open.length)} sub={`${coin(open.reduce((t, c) => t + c.stake, 0))} coin`} />
        <Stat label="İsabet" value={settled.length ? `${settled.filter((c) => c.status === 'won').length}/${settled.length}` : '—'} />
        <Stat label="Net kazanç" value={signed(r2)} tone={r2 > 0 ? 'win' : r2 < 0 ? 'loss' : undefined} />
      </div>
      <Segmented value={tab} onChange={setTab} items={[['open', 'Açık'], ['done', 'Sonuçlanan'], ['all', 'Herkes']]} />
      {list.length === 0 ? (
        <Empty title={tab === 'open' ? 'Açık futbol kuponun yok' : tab === 'done' ? 'Henüz sonuçlanan kupon yok' : 'Henüz kimse futbol kuponu yapmadı'}>
          {tab === 'open' ? 'Futbol sekmesinden maç seçip kombine kupon yapabilirsin. Sonuçlar maçlar bittikten birkaç saat sonra işlenir.' : undefined}
        </Empty>
      ) : (
        <div className="space-y-2">
          {tab === 'all' && (
            <p className="px-1 text-sm text-dim">
              Toplam açık: {coin(all.filter((c) => c.status === 'open').reduce((t, c) => t + c.stake, 0))} coin, olası ödeme{' '}
              {coin(all.filter((c) => c.status === 'open').reduce((t, c) => t + sportsPayout(c.stake, c.odds), 0))} coin
            </p>
          )}
          {list.map((c) => (
            <SportsCouponCard key={c.id} c={c} showUser={tab === 'all'} />
          ))}
        </div>
      )}
    </>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'win' | 'loss' }) {
  return (
    <div className="rounded-2xl bg-felt px-3 py-3">
      <div className="text-xs text-dim">{label}</div>
      <div className={cn('font-display text-2xl font-bold num', tone === 'win' && 'text-win', tone === 'loss' && 'text-loss')}>{value}</div>
      {sub && <div className="text-xs text-dim num">{sub}</div>}
    </div>
  );
}
