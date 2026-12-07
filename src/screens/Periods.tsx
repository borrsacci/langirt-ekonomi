import { ChevronLeft, ChevronRight, Medal } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { rpc } from '../lib/api';
import { coin, dec } from '../lib/format';
import { usePlayerName } from '../lib/store';
import { Card, Empty, Segmented, cn } from '../ui/kit';

type Kind = 'week' | 'month';
type Cat = 'winrate' | 'scorer' | 'keeper';
interface Row { player_id: string; value: number | null; eligible: boolean; matches: number; wins: number; goals: number; ms: number; keeper_ms: number; conceded: number }
interface Award { category: Cat; rank: number; player_id: string; amount: number; paid: boolean }
interface Standings {
  kind: Kind;
  start: string;
  current: string;
  first: string;
  started: boolean;
  ended: boolean;
  done: boolean;
  settings: { week_min_matches: number; month_min_matches: number; week_keeper_min: number; month_keeper_min: number };
  categories: Record<Cat, Row[]>;
  awards: Award[];
}

const PRIZES: Record<Kind, Record<Cat, number[]>> = {
  week: { winrate: [1000, 500, 250], scorer: [500, 250, 150], keeper: [500, 250, 150] },
  month: { winrate: [3000, 2000, 1000], scorer: [1500, 1000, 500], keeper: [1500, 1000, 500] },
};
const TITLES: Record<Cat, string> = { winrate: 'Kazanma yüzdesi', scorer: 'Dakika başı gol', keeper: 'Kalede dakika başı en az gol' };

const day = (iso: string) => new Date(iso + 'T12:00:00');
const addDays = (iso: string, n: number) => {
  const d = day(iso);
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
};
const addMonths = (iso: string, n: number) => {
  const d = day(iso);
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  return d.toISOString().slice(0, 10);
};
function label(kind: Kind, start: string) {
  const d = day(start);
  if (kind === 'month') return d.toLocaleDateString('tr-TR', { month: 'long', year: 'numeric' });
  const e = day(addDays(start, 4));
  return `${d.getDate()} ${d.getMonth() === e.getMonth() ? '' : d.toLocaleDateString('tr-TR', { month: 'long' }) + ' '}– ${e.toLocaleDateString('tr-TR', { day: 'numeric', month: 'long' })}`.replace('  ', ' ');
}
const mins = (ms: number) => Math.round(ms / 60000);

export function PeriodsScreen() {
  const [kind, setKind] = useState<Kind>('week');
  const [start, setStart] = useState<string | null>(null);
  const [data, setData] = useState<Standings | null>(null);
  const [err, setErr] = useState('');
  const name = usePlayerName();

  const load = useCallback(async (k: Kind, s: string | null) => {
    setErr('');
    try {
      await rpc('finalize_periods').catch(() => null); // biten dönemin ödülleri ödenmediyse şimdi öder
      setData(await rpc<Standings>('period_standings', { p_kind: k, p_start: s }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    load(kind, start);
  }, [kind, start, load]);

  const s = data?.kind === kind ? data : null;
  const step = (n: number) => s && setStart(kind === 'week' ? addDays(s.start, 7 * n) : addMonths(s.start, n));
  const minM = s ? (kind === 'week' ? s.settings.week_min_matches : s.settings.month_min_matches) : 0;
  const minK = s ? (kind === 'week' ? s.settings.week_keeper_min : s.settings.month_keeper_min) : 0;

  return (
    <div className="space-y-4 pt-4">
      <Segmented
        value={kind}
        onChange={(v) => {
          setKind(v);
          setStart(null);
        }}
        items={[['week', 'Haftalık'], ['month', 'Aylık']]}
      />
      {err && <Empty title="Yüklenemedi">{err}</Empty>}
      {s && (
        <>
          <div className="flex items-center justify-between">
            <button aria-label="Önceki" disabled={s.start <= s.first} onClick={() => step(-1)} className="p-2 text-chrome disabled:opacity-25">
              <ChevronLeft />
            </button>
            <div className="text-center">
              <div className="font-display text-xl font-bold">{label(kind, s.start)}</div>
              <div className="text-xs text-dim">
                {!s.started
                  ? `${day(s.start).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long' })} günü başlıyor`
                  : s.done
                    ? 'Bitti, ödüller verildi'
                    : s.ended
                      ? 'Bitti; onay bekleyen maçlar sonuçlanınca ödüller verilir'
                      : kind === 'week'
                        ? 'Devam ediyor · pazartesi–cuma maçları sayılır'
                        : 'Devam ediyor'}
              </div>
            </div>
            <button aria-label="Sonraki" disabled={s.start >= s.current} onClick={() => step(1)} className="p-2 text-chrome disabled:opacity-25">
              <ChevronRight />
            </button>
          </div>

          {(['winrate', 'scorer', 'keeper'] as Cat[]).map((c) => {
            const rows = s.categories[c] ?? [];
            const prizes = PRIZES[kind][c];
            let shown = 0;
            return (
              <Card key={c} className="space-y-2.5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="font-display text-lg font-bold">{TITLES[c]}</div>
                    <div className="text-xs text-dim">
                      {c === 'keeper' ? `Kalede en az ${minK} dk duranlar arasında` : `En az ${minM} maç oynayanlar arasında`}
                    </div>
                  </div>
                  <div className="shrink-0 text-right text-xs font-semibold text-brass num">{prizes.map((p) => coin(p)).join(' · ')}</div>
                </div>
                {rows.length === 0 ? (
                  <p className="py-2 text-sm text-dim">{s.started ? 'Bu dönemde henüz onaylı maç yok.' : 'Dönem başlayınca burada sıralama görünecek.'}</p>
                ) : (
                  <div className="divide-y divide-line/40">
                    {rows.map((r) => {
                      const rank = r.eligible ? ++shown : null;
                      const aw = s.awards.find((a) => a.category === c && a.player_id === r.player_id);
                      const v = r.value ?? 0;
                      const main = c === 'winrate' ? `%${dec(v * 100, 0)}` : `${dec(v, 2)} gol/dk`;
                      const sub =
                        c === 'winrate' ? `${r.wins}/${r.matches} maç` : c === 'scorer' ? `${r.goals} gol · ${mins(r.ms)} dk` : `${r.conceded} gol yedi · kalede ${mins(r.keeper_ms)} dk`;
                      return (
                        <div key={r.player_id} className={cn('flex items-center gap-3 py-2', !r.eligible && 'opacity-45')}>
                          <span className={cn('w-6 text-center font-display font-bold', rank && rank <= 3 ? 'text-brass' : 'text-dim')}>
                            {rank && rank <= 3 ? <Medal size={18} className="mx-auto" /> : (rank ?? '–')}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-semibold">{name(r.player_id)}</div>
                            <div className="truncate text-xs text-dim">
                              {sub}
                              {!r.eligible && (c === 'keeper' ? ` · en az ${minK} dk gerekli` : ` · en az ${minM} maç gerekli`)}
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="font-display text-lg font-bold num">{main}</div>
                            {aw ? (
                              <div className={cn('text-xs font-semibold num', aw.paid ? 'text-win' : 'text-dim')}>{aw.paid ? `+${coin(aw.amount)}` : 'hesabı yok'}</div>
                            ) : rank && rank <= 3 && !s.done ? (
                              <div className="text-xs text-dim num">{coin(prizes[rank - 1])}</div>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </Card>
            );
          })}
          <p className="px-1 text-xs leading-relaxed text-dim">
            Sadece onaylanan maçlar sayılır. Dakikalar, maçta sahada geçen süredir (mevki değişimi dahil). Eşitlikte sırasıyla daha çok galibiyet / gol /
            kalede süre, sonra daha çok maç öne geçer. Hesabı olmayan oyuncunun ödülü verilmez.
          </p>
        </>
      )}
    </div>
  );
}
