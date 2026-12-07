import { describe, expect, it } from 'vitest';
import { COMBO, comboOdds, comboProb, decodeDraws, encodeDraws, simulate } from '../supabase/functions/_shared/combo.ts';
import { drawTeams } from '../supabase/functions/_shared/draw.ts';
import { emptyParams, fitForLineup, slotRates } from '../supabase/functions/_shared/model.ts';
import { predictiveDraws, priceMatch } from '../supabase/functions/_shared/pricing.ts';
import type { Lineup } from '../supabase/functions/_shared/types.ts';
import { mulberry32, simulateMatch } from './sim.ts';

const names = (id: string) => id;

// Gerçekçi bir durum: az sayıda maçtan öğrenmiş, belirsizliği olan model
function fitted() {
  const truth = emptyParams();
  truth.players = {
    ace: { g: 0.25, aF: 0.35, aK: -0.1, dF: 0.05, dK: 0.0 },
    wall: { g: 0.15, aF: -0.1, aK: 0.1, dF: 0.0, dK: 0.4 },
    mid1: { g: 0, aF: 0, aK: 0, dF: 0, dK: 0 },
    mid2: { g: 0.05, aF: 0, aK: 0, dF: 0, dK: 0 },
    weak: { g: -0.3, aF: -0.2, aK: 0, dF: 0, dK: -0.2 },
    rook: { g: -0.15, aF: 0, aK: 0, dF: -0.1, dK: -0.1 },
  };
  const rng = mulberry32(11);
  const ids = Object.keys(truth.players);
  const recs = Array.from({ length: 40 }, () => simulateMatch(truth, drawTeams([...ids].sort(() => rng() - 0.5).slice(0, 4), {}, rng), rng));
  const l: Lineup = { AF: 'ace', AK: 'rook', BF: 'mid1', BK: 'wall' };
  const model = fitForLineup(recs, l);
  const draws = predictiveDraws(model, l, 2000) ?? [slotRates(model, l)];
  return { model, l, draws, pr: priceMatch(model, l, names) };
}

describe('kombine kupon', () => {
  const { l, draws, pr } = fitted();
  const sims = simulate(draws, l);

  it('simülasyon tekli oranların olasılıklarıyla tutarlı (aynı model)', () => {
    expect(draws.length).toBeGreaterThan(100); // belirsizlik örnekleri var
    let worst = 0;
    for (const m of pr.markets)
      for (const s of m.selections) {
        const p = comboProb(sims, [s.rule]);
        const se = Math.sqrt((s.prob * (1 - s.prob)) / COMBO.sims);
        worst = Math.max(worst, Math.abs(p - s.prob) / Math.max(se, 1e-4));
        expect(Math.abs(p - s.prob)).toBeLessThan(5 * se + 0.002);
      }
    expect(worst).toBeLessThan(5);
  });

  it('birbirini dışlayan seçimler kombine olamaz, bağlı seçimler çarpılmaz', () => {
    const ms = pr.markets.find((m) => m.code === 'ms')!;
    expect(comboProb(sims, [ms.selections[0].rule, ms.selections[2].rule])).toBe(0);
    expect(comboOdds(0)).toBeNull();
    // ace (Mavi forvet) gol atar + Mavi kazanır: pozitif bağlı → birlikte olasılık çarpımdan büyük
    const ace = { k: 'pg' as const, player: 'ace', yes: true };
    const winA = ms.selections[0].rule;
    const pJoint = comboProb(sims, [ace, winA]);
    expect(pJoint).toBeGreaterThan(comboProb(sims, [ace]) * comboProb(sims, [winA]));
    // ilk golü ace atar + ace hiç gol atmaz: imkânsız
    expect(comboProb(sims, [{ k: 'fg', player: 'ace' }, { k: 'pg', player: 'ace', yes: false }])).toBe(0);
  });

  it('oran: marj, sınırlar, 2 hane', () => {
    expect(comboOdds(0.5)).toBe(1.81); // 1/(0,5·1,1) = 1,818…
    expect(comboOdds(0.96)).toBeNull();
    expect(comboOdds(0.009)).toBeNull();
    expect(comboOdds(0.0101)).toBe(90);
    for (const p of [0.02, 0.137, 0.33, 0.71]) {
      const o = comboOdds(p)!;
      expect(o * p).toBeLessThan(1 / 1.1 + 1e-9); // beklenen değer < 1
      expect(Math.abs(o * 100 - Math.round(o * 100))).toBeLessThan(1e-6);
    }
  });

  it('tekrarlanabilir ve saklanan örneklerle aynı sonuç', () => {
    const back = decodeDraws(encodeDraws(draws));
    expect(back.length).toBe(draws.length);
    expect(back[7].AK).toBeCloseTo(draws[7].AK, 5);
    const rules = [pr.markets[0].selections[0].rule, pr.markets.find((m) => m.code.startsWith('ou_'))!.selections[1].rule];
    const p1 = comboProb(simulate(back, l), rules);
    const p2 = comboProb(simulate(back, l), rules);
    expect(p1).toBe(p2);
    expect(Math.abs(p1 - comboProb(sims, rules))).toBeLessThan(0.002); // float32 yuvarlaması önemsiz
  });
});
