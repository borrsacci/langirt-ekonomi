// Oyuncu kariyer sayfası ve kafa kafaya karşılaştırma. Hepsi onaylı maçlardan (olay kaydı) türetilir.
import { Award, Medal, Swords, Trophy } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { roleImpact } from '../../supabase/functions/_shared/model.ts';
import { deriveFacts, winnerOf } from '../../supabase/functions/_shared/game.ts';
import { minutes, pct } from '../lib/format';
import { type PlayerStat, concededPerHalf, goalsPerHalfF, modelOf, topOf, winRate } from '../lib/stats';
import { useStore, usePlayerName } from '../lib/store';
import { supabase } from '../lib/supabase';
import type { HistoryMatch } from '../lib/types';
import { WorthChart } from '../ui/candles';
import { Button, Empty, Sheet, cn, inputCls } from '../ui/kit';
import { MatchSummaryLine } from '../ui/match';
import { Avatar, useColorOf } from '../ui/person';
import { MatchDetail } from './MatchDetail';

const dec = (x: number | null, d = 1) => (x === null || !Number.isFinite(x) ? '—' : x.toFixed(d).replace('.', ','));
const dayOf = (iso: string) => new Date(new Date(iso).getTime() + 3 * 3600_000).toISOString().slice(0, 10); // İstanbul günü
const dateTr = (iso: string) => new Date(iso).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric' });

type Res = 'G' | 'B' | 'M';
type Row = { m: HistoryMatch; team: 'A' | 'B'; mate: string; opp: [string, string]; res: Res; gf: number; ga: number; goals: number };

/** Oyuncunun maç maç geçmişi (eskiden yeniye) */
function careerRows(history: HistoryMatch[], id: string): Row[] {
  return [...history]
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .flatMap((m) => {
      const team = [m.a_f, m.a_k].includes(id) ? 'A' : [m.b_f, m.b_k].includes(id) ? 'B' : null;
      if (!team) return [];
      const f = deriveFacts(m.events);
      const w = winnerOf(f);
      const mine = team === 'A' ? [m.a_f, m.a_k] : [m.b_f, m.b_k];
      const opp = (team === 'A' ? [m.b_f, m.b_k] : [m.a_f, m.a_k]) as [string, string];
      return [{
        m, team, opp,
        mate: mine.find((x) => x !== id)!,
        res: (w === 'D' ? 'B' : w === team ? 'G' : 'M') as Res,
        gf: team === 'A' ? f.goalsA : f.goalsB,
        ga: team === 'A' ? f.goalsB : f.goalsA,
        goals: m.events.filter((e) => e.kind === 'goal' && e.player_id === id).length,
      }];
    });
}

type Tally = { id: string; n: number; g: number; b: number; m: number; gf: number; ga: number };
function tally(rows: Row[], key: (r: Row) => string[]): Tally[] {
  const t = new Map<string, Tally>();
  for (const r of rows)
    for (const k of key(r)) {
      const x = t.get(k) ?? { id: k, n: 0, g: 0, b: 0, m: 0, gf: 0, ga: 0 };
      x.n++;
      x[r.res === 'G' ? 'g' : r.res === 'B' ? 'b' : 'm']++;
      x.gf += r.gf;
      x.ga += r.ga;
      t.set(k, x);
    }
  return [...t.values()].sort((a, b) => b.n - a.n || b.g / b.n - a.g / a.n);
}
const rate = (t: Tally) => (t.n ? t.g / t.n : 0);

type Badge = { icon: 'trophy' | 'medal' | 'award'; title: string; sub: string };
const PERIOD_CAT: Record<string, string> = { winrate: 'kazanma yüzdesi', scorer: 'dakika başı gol', keeper: 'en az gol yiyen kaleci' };
const REC: Record<string, string> = {
  pair_goals: 'Bir maçta en çok gol atan ikili', player_goals: 'Bir maçta en çok gol', win_streak: 'En uzun galibiyet serisi',
  pair_conceded: 'Bir maçta en az gol yiyen ikili', margin: 'En farklı galibiyet',
};

/** Rozet duvarı: haftalık/aylık ödüller ve kırılan rekorlar */
function useBadges(playerId: string | null) {
  const achievements = useStore((s) => s.achievements);
  const refresh = useStore((s) => s.refresh);
  useEffect(() => {
    refresh('achievements');
  }, [refresh]);
  const [periods, setPeriods] = useState<{ kind: string; period_start: string; category: string; rank: number }[]>([]);
  useEffect(() => {
    if (!playerId) return;
    supabase.from('period_awards').select('kind, period_start, category, rank').eq('player_id', playerId).order('period_start', { ascending: false })
      .then(({ data }) => setPeriods(data ?? []));
  }, [playerId]);
  return useMemo<Badge[]>(() => {
    if (!playerId) return [];
    const out: Badge[] = periods.map((p) => ({
      icon: p.rank === 1 ? 'trophy' : 'medal',
      title: `${p.kind === 'week' ? 'Haftanın' : 'Ayın'} ${p.rank}.si: ${PERIOD_CAT[p.category] ?? p.category}`,
      sub: dateTr(p.period_start),
    }));
    for (const a of achievements.filter((x) => x.players.includes(playerId)))
      out.push({ icon: 'award', title: `Rekor: ${REC[a.kind] ?? a.kind} (${a.value})`, sub: `${dateTr(a.achieved_at)}${a.baseline ? ' · taban' : ''}` });
    return out;
  }, [achievements, periods, playerId]);
}

export function CareerSheet({ stat, onClose, onCompare }: { stat: PlayerStat | null; onClose: () => void; onCompare?: (id: string) => void }) {
  const name = usePlayerName();
  const colorOf = useColorOf();
  const history = useStore((s) => s.history);
  const profiles = useStore((s) => s.profiles);
  const model = useMemo(() => modelOf(history), [history]);
  const [tab, setTab] = useState<'ozet' | 'ortak' | 'rakip' | 'rozet' | 'mac'>('ozet');
  const [sel, setSel] = useState<string | null>(null);
  const id = stat?.id ?? null;
  const rows = useMemo(() => (id ? careerRows(history, id) : []), [history, id]);
  const badges = useBadges(id);
  const [price, setPrice] = useState<number | null>(null);
  useEffect(() => {
    setTab('ozet');
    setPrice(null);
    if (!id) return;
    supabase.rpc('stock_board').then(({ data }) => {
      const s = (data ?? []).find((x: { player_id: string | null }) => x.player_id === id);
      if (s) setPrice(Number(s.price));
    });
  }, [id]);

  if (!stat || !id) return <Sheet open={false} onClose={onClose}>{null}</Sheet>;
  const s = stat;
  const imp = roleImpact(model, s.id);
  const user = profiles.find((p) => p.player_id === id);
  // seriler
  let cur = 0, best = 0, run = 0;
  for (const r of rows) {
    run = r.res === 'G' ? run + 1 : 0;
    best = Math.max(best, run);
  }
  for (let i = rows.length - 1; i >= 0 && rows[i].res === rows[rows.length - 1].res; i--) cur++;
  const curRes = rows.length ? rows[rows.length - 1].res : null;
  // form grafiği: gün sonu kümülatif kazanma yüzdesi
  const byDay = new Map<string, { n: number; g: number }>();
  let n = 0, g = 0;
  for (const r of rows) {
    n++;
    if (r.res === 'G') g++;
    byDay.set(dayOf(r.m.created_at), { n, g });
  }
  const form = [...byDay].map(([t, x]) => ({ t, v: Math.round((x.g / x.n) * 1000) / 10 }));
  const mates = tally(rows, (r) => [r.mate]);
  const opps = tally(rows, (r) => r.opp);
  const qualified = mates.filter((t) => t.n >= 2);
  const bestMate = [...qualified].sort((a, b) => rate(b) - rate(a))[0];
  const worstMate = [...qualified].sort((a, b) => rate(a) - rate(b))[0];
  const victim = topOf(s.scoredAgainst);
  const nemesis = topOf(s.concededFrom);

  return (
    <Sheet open onClose={onClose} title="Oyuncu kariyeri">
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Avatar name={name(id)} color={colorOf({ playerId: id })} size={56} />
          <div className="min-w-0 flex-1">
            <div className="truncate font-display text-2xl font-bold">{name(id)}</div>
            <div className="text-xs text-dim">
              {user ? `@${user.username}` : 'hesabı yok'}
              {rows.length > 0 && ` · ilk maç ${dateTr(rows[0].m.created_at)}`}
            </div>
          </div>
          {price !== null && (
            <div className="text-right">
              <div className="text-[11px] text-dim">Hisse</div>
              <div className="font-semibold num">{price.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
            </div>
          )}
        </div>

        <div className="grid grid-cols-4 gap-1.5 text-center">
          {[
            ['Maç', String(s.played)], ['Kazanma', pct(winRate(s))], ['Gol', String(s.goals)],
            ['Seri', curRes ? `${cur} ${curRes === 'G' ? 'G' : curRes === 'B' ? 'B' : 'M'}` : '—'],
          ].map(([l, v]) => (
            <div key={l} className="rounded-xl bg-pitch py-2"><div className="text-[11px] text-dim">{l}</div><div className="font-display text-lg font-bold num">{v}</div></div>
          ))}
        </div>

        <div className="no-scrollbar -mx-1 flex gap-1 overflow-x-auto px-1">
          {([['ozet', 'Özet'], ['ortak', 'Ortaklar'], ['rakip', 'Rakipler'], ['rozet', `Rozetler${badges.length ? ` (${badges.length})` : ''}`], ['mac', 'Maçlar']] as const).map(([k, l]) => (
            <button key={k} onClick={() => setTab(k)} className={cn('shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold', tab === k ? 'bg-felt-2 text-chalk' : 'text-dim')}>{l}</button>
          ))}
        </div>

        {tab === 'ozet' && (
          <div className="space-y-4">
            {form.length >= 2 ? (
              <div>
                <div className="mb-1 text-xs text-dim">Kazanma yüzdesinin gelişimi</div>
                <div className="rounded-xl bg-pitch p-1"><WorthChart data={form} height={130} /></div>
              </div>
            ) : (
              <p className="text-xs text-dim">Form grafiği farklı günlerde oynanan maçlarla oluşur.</p>
            )}
            <Rows rows={[
              ['Galibiyet / beraberlik / mağlubiyet', `${s.won} / ${s.drawn} / ${s.lost}`],
              ['En uzun galibiyet serisi', String(best)],
              ['Maç başı gol', s.played ? dec(s.goals / s.played) : '—'],
              ['En iyi ortağı', bestMate ? `${name(bestMate.id)} (%${Math.round(rate(bestMate) * 100)}, ${bestMate.n} maç)` : '—'],
              ['En zorlandığı ortağı', worstMate && worstMate !== bestMate ? `${name(worstMate.id)} (%${Math.round(rate(worstMate) * 100)}, ${worstMate.n} maç)` : '—'],
              ['En çok gol attığı kaleci', victim ? `${name(victim[0])} (${victim[1]})` : '—'],
              ['En çok gol yediği oyuncu', nemesis ? `${name(nemesis[0])} (${nemesis[1]})` : '—'],
            ]} />
            <Rows title="Forvetken" rows={[
              ['Süre', minutes(s.msF)], ['Gol', String(s.goalsF)], ['Yarı başına gol', dec(goalsPerHalfF(s), 2)],
              ['Güç', s.msF ? (imp.F > 0 ? '+' : '') + dec(imp.F, 2) : '—'],
            ]} />
            <Rows title="Kaleciyken" rows={[
              ['Süre', minutes(s.msK)], ['Yediği gol', String(s.conceded)], ['Yarı başına yediği', dec(concededPerHalf(s), 2)],
              ['Güç', s.msK ? (imp.K > 0 ? '+' : '') + dec(imp.K, 2) : '—'],
            ]} />
            {onCompare && (
              <Button className="w-full" onClick={() => onCompare(id)}>
                <Swords size={17} /> Kafa kafaya karşılaştır
              </Button>
            )}
          </div>
        )}

        {tab === 'ortak' && <TallyList list={mates} label="birlikte" />}
        {tab === 'rakip' && <TallyList list={opps} label="karşı karşıya" />}

        {tab === 'rozet' && (
          badges.length === 0 ? <Empty title="Henüz rozet yok">Haftalık/aylık ödüller ve kırılan rekorlar burada toplanır.</Empty> : (
            <div className="grid grid-cols-2 gap-2">
              {badges.map((b, i) => (
                <div key={i} className="rounded-xl bg-pitch p-3">
                  {b.icon === 'trophy' ? <Trophy size={20} className="text-brass" /> : b.icon === 'medal' ? <Medal size={20} className="text-chrome" /> : <Award size={20} className="text-win" />}
                  <div className="mt-1.5 text-sm font-semibold leading-snug">{b.title}</div>
                  <div className="text-[11px] text-dim">{b.sub}</div>
                </div>
              ))}
            </div>
          )
        )}

        {tab === 'mac' && (
          <div className="space-y-1.5">
            {[...rows].reverse().map((r) => (
              <button key={r.m.id} onClick={() => setSel(r.m.id)} className="flex w-full items-center gap-2 rounded-xl bg-pitch px-3 py-2.5 text-left">
                <ResDot res={r.res} />
                <div className="min-w-0 flex-1"><MatchSummaryLine match={r.m} events={r.m.events} /></div>
              </button>
            ))}
          </div>
        )}
      </div>
      <MatchDetail matchId={sel} onClose={() => setSel(null)} />
    </Sheet>
  );
}

function ResDot({ res }: { res: Res }) {
  return (
    <span className={cn('flex size-6 shrink-0 items-center justify-center rounded-md text-[11px] font-bold text-white', res === 'G' ? 'bg-win' : res === 'B' ? 'bg-dim' : 'bg-loss')}>
      {res}
    </span>
  );
}

function Rows({ title, rows }: { title?: string; rows: [string, string][] }) {
  return (
    <div>
      {title && <div className="mb-1.5 font-display text-lg font-bold">{title}</div>}
      <div className="divide-y divide-line/50 rounded-xl bg-pitch px-3">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-3 py-2 text-sm">
            <span className="text-chrome">{k}</span>
            <span className="text-right font-semibold num">{v}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function TallyList({ list, label }: { list: Tally[]; label: string }) {
  const name = usePlayerName();
  const colorOf = useColorOf();
  if (!list.length) return <Empty title="Henüz maç yok" />;
  return (
    <div className="space-y-1.5">
      {list.map((t) => (
        <div key={t.id} className="flex items-center gap-3 rounded-xl bg-pitch px-3 py-2.5">
          <Avatar name={name(t.id)} color={colorOf({ playerId: t.id })} size={28} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold">{name(t.id)}</div>
            <div className="text-xs text-dim num">{t.n} maç {label} · {t.g}G {t.b}B {t.m}M · gol {t.gf}-{t.ga}</div>
          </div>
          <div className={cn('font-display text-lg font-bold num', rate(t) >= 0.5 ? 'text-win' : 'text-loss')}>%{Math.round(rate(t) * 100)}</div>
        </div>
      ))}
    </div>
  );
}

/** Kafa kafaya: iki oyuncu karşı karşıya ve aynı takımda */
export function HeadToHead({ initial }: { initial?: string | null }) {
  const name = usePlayerName();
  const colorOf = useColorOf();
  const history = useStore((s) => s.history);
  const players = useStore((s) => s.players);
  const played = useMemo(() => {
    const ids = new Set(history.flatMap((m) => [m.a_f, m.a_k, m.b_f, m.b_k]));
    return players.filter((p) => ids.has(p.id)).sort((a, b) => a.name.localeCompare(b.name, 'tr'));
  }, [history, players]);
  const [a, setA] = useState<string>(initial ?? played[0]?.id ?? '');
  const [b, setB] = useState<string>(played.find((p) => p.id !== (initial ?? played[0]?.id))?.id ?? '');
  const [sel, setSel] = useState<string | null>(null);
  useEffect(() => {
    if (initial) {
      setA(initial);
      if (b === initial) setB(played.find((p) => p.id !== initial)?.id ?? '');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial]);
  const rowsA = useMemo(() => (a ? careerRows(history, a) : []), [history, a]);
  if (played.length < 2) return <Empty title="Karşılaştırma için en az iki oyuncu maç oynamış olmalı" />;
  const vs = rowsA.filter((r) => r.opp.includes(b));
  const together = rowsA.filter((r) => r.mate === b);
  const goalsB = (r: Row) => r.m.events.filter((e) => e.kind === 'goal' && e.player_id === b).length;
  const w = vs.filter((r) => r.res === 'G').length, d = vs.filter((r) => r.res === 'B').length, l = vs.filter((r) => r.res === 'M').length;
  const ga = vs.reduce((t, r) => t + r.goals, 0), gb = vs.reduce((t, r) => t + goalsB(r), 0);
  const tw = together.filter((r) => r.res === 'G').length;
  const Pick = ({ v, set, other }: { v: string; set: (x: string) => void; other: string }) => (
    <select className={cn(inputCls, 'h-11 text-sm')} value={v} onChange={(e) => set(e.target.value)}>
      {played.filter((p) => p.id !== other).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
  );
  const side = (id: string, wins: number, goals: number) => (
    <div className="flex flex-col items-center gap-1.5">
      <Avatar name={name(id)} color={colorOf({ playerId: id })} size={48} />
      <div className="max-w-full truncate text-sm font-semibold">{name(id)}</div>
      <div className="font-display text-4xl font-bold num">{wins}</div>
      <div className="text-xs text-dim num">{goals} gol</div>
    </div>
  );
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2">
        <Pick v={a} set={setA} other={b} />
        <Pick v={b} set={setB} other={a} />
      </div>
      <div className="rounded-2xl bg-felt p-4">
        <div className="mb-2 text-center text-xs text-dim">Karşı karşıya · {vs.length} maç</div>
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
          {side(a, w, ga)}
          <div className="text-center"><div className="font-display text-2xl font-bold text-dim num">{d}</div><div className="text-[11px] text-dim">berabere</div></div>
          {side(b, l, gb)}
        </div>
        {vs.length > 0 && (
          <div className="mt-3 flex h-2 overflow-hidden rounded-full">
            <div style={{ width: `${(w / vs.length) * 100}%`, background: colorOf({ playerId: a }) }} />
            <div className="bg-line" style={{ width: `${(d / vs.length) * 100}%` }} />
            <div style={{ width: `${(l / vs.length) * 100}%`, background: colorOf({ playerId: b }) }} />
          </div>
        )}
      </div>
      <div className="flex items-center justify-between rounded-xl bg-felt px-4 py-3 text-sm">
        <span className="text-chrome">Aynı takımda</span>
        <span className="font-semibold num">{together.length ? `${together.length} maç · %${Math.round((tw / together.length) * 100)} galibiyet` : 'hiç oynamadılar'}</span>
      </div>
      {vs.length > 0 && (
        <div className="space-y-1.5">
          <div className="px-1 text-xs font-semibold text-dim">Son karşılaşmalar ({name(a)} açısından)</div>
          {[...vs].reverse().slice(0, 10).map((r) => (
            <button key={r.m.id} onClick={() => setSel(r.m.id)} className="flex w-full items-center gap-2 rounded-xl bg-felt px-3 py-2.5 text-left active:bg-felt-2">
              <ResDot res={r.res} />
              <div className="min-w-0 flex-1"><MatchSummaryLine match={r.m} events={r.m.events} /></div>
            </button>
          ))}
        </div>
      )}
      <MatchDetail matchId={sel} onClose={() => setSel(null)} />
    </div>
  );
}
