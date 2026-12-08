import { Medal } from 'lucide-react';
import { useState } from 'react';
import { coin, when } from '../lib/format';
import { usePlayerName, useStore } from '../lib/store';
import type { Achievement } from '../lib/types';
import { Card, Empty, Section, cn } from '../ui/kit';
import { MatchDetail } from './MatchDetail';

const DEFS: Record<Achievement['kind'], { title: string; rule: string; reward: string; unit: (v: number) => string }> = {
  pair_goals: { title: 'Gol makinesi ikili', rule: 'Bir maçta en çok gol atan ikili', reward: 'İkisine 2500’er coin', unit: (v) => `${v} gol` },
  player_goals: { title: 'Tek kişilik ordu', rule: 'Bir maçta en çok gol atan oyuncu', reward: '2500 coin', unit: (v) => `${v} gol` },
  win_streak: { title: 'Seri', rule: 'Art arda en çok galibiyet. Seri her uzadığında yeniden ödenir', reward: '2500 coin', unit: (v) => `${v} maç üst üste` },
  pair_conceded: { title: 'Kilit', rule: 'Bir maçta en az gol yiyen ikili (süresi dolan maçlar)', reward: 'İkisine 2500’er, kaleciye ek 2500 coin', unit: (v) => `${v} gol yedi` },
  margin: { title: 'Fark attı', rule: 'En farklı galibiyet', reward: 'İkisine 2500’er coin', unit: (v) => `${v} gol fark` },
};
const ORDER: Achievement['kind'][] = ['player_goals', 'pair_goals', 'margin', 'pair_conceded', 'win_streak'];

export function AchievementsScreen() {
  const list = useStore((s) => s.achievements);
  const name = usePlayerName();
  const [sel, setSel] = useState<string | null>(null);
  const best = (k: Achievement['kind']) => list.find((a) => a.kind === k)?.value;
  const who = (a: Achievement) => a.players.map((p) => name(p) + (a.keeper === p ? ' (kaleci)' : '')).join(' & ');

  if (!list.length) return <Empty title="Henüz rekor yok">İlk onaylanan maçla rekorlar oluşur. Rekoru kıran coin kazanır.</Empty>;

  return (
    <div className="space-y-6 pt-4">
      <p className="px-1 text-sm leading-relaxed text-dim">
        Onaylanan bir maçta rekor kırılırsa ödül hemen hesaba geçer. Eşitlemek yetmez, geçmek gerekir. İlk 20 onaylı maçta kırılan rekorlar taban sayılır, ödül 21. maçtan itibaren başlar.
      </p>
      <div className="space-y-2">
        {ORDER.map((k) => {
          const d = DEFS[k];
          const rows = list.filter((a) => a.kind === k);
          const cur = rows[0];
          // aynı maçta birden fazla kişi aynı rekoru kırdıysa hepsi rekor sahibidir
          const holders = cur ? rows.filter((a) => a.value === cur.value) : [];
          return (
            <Card key={k} className="space-y-2.5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-display text-lg font-bold">{d.title}</div>
                  <div className="text-xs leading-snug text-dim">{d.rule}</div>
                </div>
                <span className="shrink-0 rounded-full bg-brass/15 px-2.5 py-1 text-xs font-semibold text-brass">{d.reward}</span>
              </div>
              {cur ? (
                <div className="flex items-end justify-between gap-3 rounded-xl bg-pitch px-3.5 py-3">
                  <div className="min-w-0">
                    {holders.map((h) => (
                      <div key={h.id} className="flex items-center gap-1.5 truncate font-semibold">
                        <Medal size={16} className="shrink-0 text-brass" /> {who(h)}
                      </div>
                    ))}
                    <button onClick={() => setSel(cur.match_id)} className="mt-0.5 text-xs text-chrome underline-offset-2 active:underline">
                      {when(cur.achieved_at)} · maçı gör
                    </button>
                  </div>
                  <div className="shrink-0 font-display text-2xl font-bold text-brass num">{d.unit(cur.value)}</div>
                </div>
              ) : (
                <div className="rounded-xl bg-pitch px-3.5 py-3 text-sm text-dim">Henüz kimse</div>
              )}
              {rows.length > holders.length && <div className="text-xs text-dim">Rekor {rows.length - 1} kez kırıldı</div>}
            </Card>
          );
        })}
      </div>

      <Section title="Rekor geçmişi">
        <div className="space-y-1.5">
          {list.map((a) => (
            <button key={a.id} onClick={() => setSel(a.match_id)} className="flex w-full items-center gap-3 rounded-xl bg-felt px-4 py-3 text-left active:bg-felt-2">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold">{who(a)}</div>
                <div className="truncate text-xs text-dim">
                  {DEFS[a.kind].title}: {DEFS[a.kind].unit(a.value)} · {when(a.achieved_at)}
                </div>
              </div>
              <span className={cn('shrink-0 text-sm font-semibold num', a.paid > 0 ? 'text-win' : 'text-dim')}>
                {a.paid > 0 ? `+${coin(a.paid)}` : a.value !== best(a.kind) ? 'geçildi' : a.baseline ? 'taban' : 'hesabı yok'}
              </span>
            </button>
          ))}
        </div>
        <p className="px-1 text-xs text-dim">
          Ligin ilk 20 onaylı maçındaki rekorlar taban kabul edilir, ödül verilmez. Bunları geçen ödülü alır. Hesabı olmayan oyuncuya coin gitmez.
        </p>
      </Section>
      <MatchDetail matchId={sel} onClose={() => setSel(null)} />
    </div>
  );
}
