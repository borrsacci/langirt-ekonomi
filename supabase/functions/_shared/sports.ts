// Futbol bülteni: The Odds API yanıtlarını kendi tablolarımıza çevirir. Saf fonksiyonlar (test edilebilir).

export const LEAGUES: Record<string, string> = {
  soccer_turkey_super_league: 'Süper Lig',
  soccer_epl: 'Premier Lig',
  soccer_spain_la_liga: 'La Liga',
  soccer_italy_serie_a: 'Serie A',
  soccer_germany_bundesliga: 'Bundesliga',
  soccer_france_ligue_one: 'Ligue 1',
  soccer_netherlands_eredivisie: 'Eredivisie',
  soccer_uefa_champs_league: 'Şampiyonlar Ligi',
  soccer_uefa_europa_league: 'Avrupa Ligi',
  soccer_uefa_europa_conference_league: 'Konferans Ligi',
};
export const DEFAULT_LEAGUES = [
  'soccer_turkey_super_league', 'soccer_epl', 'soccer_spain_la_liga', 'soccer_italy_serie_a', 'soccer_germany_bundesliga',
];
export const TOTAL_LINE = 2.5;
export const MAX_LEGS = 12;
export const MAX_ODDS = 5000;

export type PickCode = '1' | 'X' | '2' | 'O' | 'U';
export const PICK_LABEL: Record<PickCode, string> = { '1': 'MS 1', X: 'MS X', '2': 'MS 2', O: '2,5 Üst', U: '2,5 Alt' };

interface ApiOutcome { name: string; price: number; point?: number }
interface ApiMarket { key: string; outcomes: ApiOutcome[] }
interface ApiBookmaker { key: string; markets: ApiMarket[] }
export interface ApiEvent {
  id: string;
  sport_key: string;
  commence_time: string;
  home_team: string;
  away_team: string;
  bookmakers?: ApiBookmaker[];
}
export interface ApiScore {
  id: string;
  completed: boolean;
  home_team: string;
  away_team: string;
  scores: { name: string; score: string }[] | null;
}

export interface EventRow {
  id: string;
  sport_key: string;
  league: string;
  home: string;
  away: string;
  commence_time: string;
  odds_home: number | null;
  odds_draw: number | null;
  odds_away: number | null;
  odds_over: number | null;
  odds_under: number | null;
  bookmakers: number;
}

/** Ortalama oran, aşağı yuvarlanmış 2 ondalık. 1,01'in altı veya hiç fiyat yoksa kapalı (null). */
export function avgOdds(prices: number[]): number | null {
  const ok = prices.filter((p) => Number.isFinite(p) && p > 1);
  if (!ok.length) return null;
  const v = Math.floor(Number(((ok.reduce((a, b) => a + b, 0) / ok.length) * 100).toPrecision(12))) / 100;
  return v >= 1.01 ? v : null;
}

/** Bir etkinliği bahis sitelerinin ortalama oranlarıyla satıra çevirir */
export function toEventRow(e: ApiEvent): EventRow {
  const h: number[] = [], d: number[] = [], a: number[] = [], o: number[] = [], u: number[] = [];
  let books = 0;
  for (const b of e.bookmakers ?? []) {
    let used = false;
    const h2h = b.markets.find((m) => m.key === 'h2h');
    if (h2h) {
      const ph = h2h.outcomes.find((x) => x.name === e.home_team)?.price;
      const pa = h2h.outcomes.find((x) => x.name === e.away_team)?.price;
      const pd = h2h.outcomes.find((x) => x.name === 'Draw')?.price;
      // üç sonucu birden veren siteler (yarım veri ortalamayı bozmasın)
      if (ph && pa && pd) {
        h.push(ph);
        a.push(pa);
        d.push(pd);
        used = true;
      }
    }
    const tot = b.markets.find((m) => m.key === 'totals');
    if (tot) {
      const po = tot.outcomes.find((x) => x.name === 'Over' && x.point === TOTAL_LINE)?.price;
      const pu = tot.outcomes.find((x) => x.name === 'Under' && x.point === TOTAL_LINE)?.price;
      if (po && pu) {
        o.push(po);
        u.push(pu);
        used = true;
      }
    }
    if (used) books++;
  }
  return {
    id: e.id,
    sport_key: e.sport_key,
    league: LEAGUES[e.sport_key] ?? e.sport_key,
    home: e.home_team,
    away: e.away_team,
    commence_time: e.commence_time,
    odds_home: avgOdds(h),
    odds_draw: avgOdds(d),
    odds_away: avgOdds(a),
    odds_over: avgOdds(o),
    odds_under: avgOdds(u),
    bookmakers: books,
  };
}

/** Biten maçın skoru (ev, deplasman). Bitmemişse veya skor eksikse null. */
export function finalScore(s: ApiScore): [number, number] | null {
  if (!s.completed || !s.scores) return null;
  const hs = s.scores.find((x) => x.name === s.home_team)?.score;
  const as = s.scores.find((x) => x.name === s.away_team)?.score;
  if (hs == null || as == null) return null;
  const h = Number(hs), a = Number(as);
  return Number.isInteger(h) && Number.isInteger(a) && h >= 0 && a >= 0 ? [h, a] : null;
}

/** TS tarafında da aynı kural (SQL sports_pick_result ile çapraz test edilir) */
export function pickResult(pick: PickCode, h: number, a: number): 'won' | 'lost' {
  const ok = pick === '1' ? h > a : pick === 'X' ? h === a : pick === '2' ? h < a : pick === 'O' ? h + a > TOTAL_LINE : h + a < TOTAL_LINE;
  return ok ? 'won' : 'lost';
}

/** Kupon toplam oranı: oranlar 2 ondalık olduğundan tam sayı aritmetiğiyle hesaplanır, sonra 2 ondalığa yuvarlanır */
export function couponOdds(odds: number[]): number {
  let num = 1n, den = 1n;
  for (const o of odds) {
    num *= BigInt(Math.round(o * 100));
    den *= 100n;
  }
  // yarım yukarı yuvarlama (Postgres round ile aynı)
  const q = (num * 100n * 2n + den) / (den * 2n);
  return Number(q) / 100;
}

export function oddsOf(ev: Pick<EventRow, 'odds_home' | 'odds_draw' | 'odds_away' | 'odds_over' | 'odds_under'>, pick: PickCode): number | null {
  const v = pick === '1' ? ev.odds_home : pick === 'X' ? ev.odds_draw : pick === '2' ? ev.odds_away : pick === 'O' ? ev.odds_over : ev.odds_under;
  return v == null ? null : Number(v);
}
