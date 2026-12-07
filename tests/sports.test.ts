import { describe, expect, it } from 'vitest';
import { avgOdds, couponOdds, finalScore, toEventRow } from '../supabase/functions/_shared/sports.ts';

describe('futbol bülteni çevirileri', () => {
  it('bahis sitelerinin ortalaması, eksik siteler ortalamayı bozmaz', () => {
    const r = toEventRow({
      id: 'x', sport_key: 'soccer_turkey_super_league', commence_time: '2026-12-05T17:00:00Z', home_team: 'Galatasaray', away_team: 'Fenerbahçe',
      bookmakers: [
        { key: 'a', markets: [
          { key: 'h2h', outcomes: [{ name: 'Galatasaray', price: 2.1 }, { name: 'Fenerbahçe', price: 3.3 }, { name: 'Draw', price: 3.5 }] },
          { key: 'totals', outcomes: [{ name: 'Over', price: 1.75, point: 2.5 }, { name: 'Under', price: 2.05, point: 2.5 }] },
        ] },
        { key: 'b', markets: [
          { key: 'h2h', outcomes: [{ name: 'Galatasaray', price: 2.0 }, { name: 'Fenerbahçe', price: 3.45 }, { name: 'Draw', price: 3.4 }] },
          // farklı çizgi: alınmaz
          { key: 'totals', outcomes: [{ name: 'Over', price: 1.4, point: 1.5 }, { name: 'Under', price: 2.9, point: 1.5 }] },
        ] },
        // eksik h2h (beraberlik yok): alınmaz
        { key: 'c', markets: [{ key: 'h2h', outcomes: [{ name: 'Galatasaray', price: 5 }, { name: 'Fenerbahçe', price: 5 }] }] },
      ],
    });
    expect(r).toMatchObject({ league: 'Süper Lig', odds_home: 2.05, odds_draw: 3.45, odds_away: 3.37, odds_over: 1.75, odds_under: 2.05, bookmakers: 2 });
  });
  it('oran yoksa kapalı', () => {
    expect(avgOdds([])).toBeNull();
    expect(avgOdds([1.005])).toBeNull();
    expect(avgOdds([1.333, 1.334])).toBe(1.33);
  });
  it('skor eşleştirme ev/deplasman isimleriyle', () => {
    expect(finalScore({ id: 'x', completed: true, home_team: 'A', away_team: 'B', scores: [{ name: 'B', score: '3' }, { name: 'A', score: '1' }] })).toEqual([1, 3]);
    expect(finalScore({ id: 'x', completed: false, home_team: 'A', away_team: 'B', scores: [{ name: 'A', score: '1' }, { name: 'B', score: '0' }] })).toBeNull();
    expect(finalScore({ id: 'x', completed: true, home_team: 'A', away_team: 'B', scores: null })).toBeNull();
  });
  it('kupon oranı tam çarpım', () => {
    expect(couponOdds([1.85, 1.45, 3.4])).toBe(9.12); // 9.1205
    expect(couponOdds([1.5])).toBe(1.5);
    expect(couponOdds([2.05, 2.05])).toBe(4.2); // 4.2025
  });
});
