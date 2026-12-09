// Aynı maçtan kombine kupon (bet builder).
// Seçimler birbirine bağlıdır (ör. "Mavi kazanır" ile "Okan 3+ gol"), bu yüzden oranlar çarpılmaz.
// Maç açılırken modelin belirsizlik örnekleri (gol hızları) saklanır; kombine oranı bu örneklerden
// tekli oranlarla AYNI kurallarla simüle edilen maçlarda tüm seçimlerin birlikte tuttuğu oranla bulunur:
//   her yarı: her slotun süre içi golü Poisson(180·λ), sonra son topu slot λ payı olasılıkla atar;
//   ilk gol: süre içi gol varsa gollerden biri (eşit olasılıkla), yoksa son top.
// Tohum sabit olduğundan aynı kombinasyon her seferinde aynı oranı alır.

import { mulberry32 } from './rng.ts';
import { settleRule } from './settle.ts';
import { type BetRule, HALF_MS, type Lineup, type MatchFacts, type Slot, SLOTS } from './types.ts';

export const COMBO = { sims: 20000, margin: 0.1, maxOdds: 100, minProb: 0.01, maxProb: 0.95, minLegs: 2, maxLegs: 6, seed: 777 };

type Rates = Record<Slot, number>;

// ---------- örnekleri saklama (Float32, base64) ----------
export function encodeDraws(draws: Rates[]): string {
  const f = new Float32Array(draws.length * 4);
  draws.forEach((r, i) => SLOTS.forEach((s, j) => (f[i * 4 + j] = r[s])));
  const bytes = new Uint8Array(f.buffer);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function decodeDraws(b64: string): Rates[] {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const f = new Float32Array(bytes.buffer);
  const out: Rates[] = [];
  for (let i = 0; i + 3 < f.length; i += 4) out.push({ AF: f[i], AK: f[i + 1], BF: f[i + 2], BK: f[i + 3] });
  return out;
}

// ---------- simülasyon ----------
function poisson(mu: number, rng: () => number): number {
  if (mu <= 0) return 0;
  if (mu < 30) {
    const L = Math.exp(-mu);
    let k = 0, p = 1;
    do {
      k++;
      p *= rng();
    } while (p > L);
    return k - 1;
  }
  // büyük ortalamada normal yaklaşım (langırtta pratikte oluşmaz)
  let u = 0;
  while (u === 0) u = rng();
  const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
  return Math.max(0, Math.round(mu + Math.sqrt(mu) * z));
}

function pick(weights: number[], rng: () => number): number {
  const total = weights.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return Math.floor(rng() * weights.length);
  let x = rng() * total;
  for (let i = 0; i < weights.length; i++) {
    x -= weights[i];
    if (x < 0) return i;
  }
  return weights.length - 1;
}

/**
 * Maç simülasyonu. İkinci yarı (devre arası mevki değişikliğinden sonra) ayrı örnekler ve diziliş ile oynanabilir;
 * goller o yarıda o mevkideki oyuncuya ve mevkiye yazılır.
 */
export function simulate(draws: Rates[], l: Lineup, n = COMBO.sims, seed = COMBO.seed, draws2?: Rates[], l2?: Lineup): MatchFacts[] {
  const rng = mulberry32(seed);
  const T = HALF_MS / 1000;
  const L2 = l2 ?? l;
  const out: MatchFacts[] = [];
  for (let i = 0; i < n; i++) {
    const playerGoals: Record<string, number> = {};
    const roleGoals: Record<string, { F: number; K: number }> = {};
    for (const s of SLOTS) {
      for (const id of [l[s], L2[s]]) {
        playerGoals[id] ??= 0;
        roleGoals[id] ??= { F: 0, K: 0 };
      }
    }
    let gA = 0, gB = 0, htA = 0, htB = 0;
    let firstScorer: string | null = null, firstRole: 'F' | 'K' | null = null;
    for (let h = 1; h <= 2; h++) {
      const lin = h === 1 ? l : L2;
      const r = (h === 1 ? draws : (draws2 ?? draws))[i % (h === 1 ? draws : (draws2 ?? draws)).length];
      const lam = SLOTS.map((s) => r[s]);
      const inTime = lam.map((x) => poisson(x * T, rng));
      const last = pick(lam, rng);
      const g = [...inTime];
      if (h === 1 && firstScorer === null) {
        const tot = inTime[0] + inTime[1] + inTime[2] + inTime[3];
        const k = tot > 0 ? pick(inTime, rng) : last;
        firstScorer = lin[SLOTS[k]];
        firstRole = SLOTS[k][1] as 'F' | 'K';
      }
      g[last]++;
      SLOTS.forEach((s, k) => {
        const id = lin[s];
        playerGoals[id] += g[k];
        roleGoals[id][s[1] as 'F' | 'K'] += g[k];
      });
      gA += g[0] + g[1];
      gB += g[2] + g[3];
      if (h === 1) {
        htA = gA;
        htB = gB;
      }
    }
    out.push({ goalsA: gA, goalsB: gB, htA, htB, playerGoals, firstScorer, roleGoals, firstRole });
  }
  return out;
}

// ---------- devre arası mevki kararı ----------
// Her takım devre arasında mevki değiştirip değiştirmemeye ilk yarıyı gördükten sonra karar verir.
// Kombine oranı, takımların kupon için en iyi kararı verdiği varsayımıyla hesaplanır: ilk yarı bir kez simüle edilir,
// ikinci yarı 4 durumda (N: kimse değiştirmez, A, B, AB) aynı rastgele sayılarla oynanır; ilk yarının kupona etki eden
// durumu (skor, ilgili oyuncunun o mevkideki golleri) aynı olan maçlar gruplanır ve her grupta en yüksek olasılıklı durum alınır.

export type Scenario = 'N' | 'A' | 'B' | 'AB';
export const SCENARIOS: Scenario[] = ['N', 'A', 'B', 'AB'];

export function swapLineup(l: Lineup, s: Scenario): Lineup {
  const a = s === 'A' || s === 'AB', b = s === 'B' || s === 'AB';
  return { AF: a ? l.AK : l.AF, AK: a ? l.AF : l.AK, BF: b ? l.BK : l.BF, BK: b ? l.BF : l.BK };
}

export interface HalfSims {
  l: Lineup;
  n: number;
  h1: Int16Array; // sim başına 4 slot golü (son top dahil)
  first: Int8Array; // ilk golü atan slot
  h2: Partial<Record<Scenario, Int16Array>>;
}

function playHalf(r: Rates, rng: () => number, T: number) {
  const lam = SLOTS.map((s) => r[s]);
  const g = lam.map((x) => poisson(x * T, rng));
  const tot = g[0] + g[1] + g[2] + g[3];
  const last = pick(lam, rng);
  const first = tot > 0 ? pick(g, rng) : last;
  g[last]++;
  return { g, first };
}

/** alt: değişiklik durumlarının ikinci yarı örnekleri (o durumdaki dizilişe göre slot hızları); N için draws kullanılır */
export function simulateHalves(draws: Rates[], l: Lineup, alt: Partial<Record<Scenario, Rates[]>>, n = COMBO.sims, seed = COMBO.seed): HalfSims {
  const T = HALF_MS / 1000;
  const rng = mulberry32(seed);
  const h1 = new Int16Array(n * 4);
  const first = new Int8Array(n);
  for (let i = 0; i < n; i++) {
    const { g, first: f } = playHalf(draws[i % draws.length], rng, T);
    g.forEach((v, k) => (h1[i * 4 + k] = v));
    first[i] = f;
  }
  const h2: HalfSims['h2'] = {};
  for (const sc of SCENARIOS) {
    const ds = sc === 'N' ? draws : alt[sc];
    if (!ds?.length) continue;
    const rng2 = mulberry32(seed + 1); // ortak rastgele sayılar: durumlar arası fark gürültüden değil
    const arr = new Int16Array(n * 4);
    for (let i = 0; i < n; i++) playHalf(ds[i % ds.length], rng2, T).g.forEach((v, k) => (arr[i * 4 + k] = v));
    h2[sc] = arr;
  }
  return { l, n, h1, first, h2 };
}

function factsOf(hs: HalfSims, i: number, sc: Scenario): MatchFacts {
  const l2 = swapLineup(hs.l, sc);
  const g2 = hs.h2[sc]!;
  const playerGoals: Record<string, number> = {};
  const roleGoals: Record<string, { F: number; K: number }> = {};
  let gA = 0, gB = 0;
  for (let h = 0; h < 2; h++) {
    const lin = h === 0 ? hs.l : l2;
    SLOTS.forEach((s, k) => {
      const v = h === 0 ? hs.h1[i * 4 + k] : g2[i * 4 + k];
      const id = lin[s];
      playerGoals[id] = (playerGoals[id] ?? 0) + v;
      roleGoals[id] ??= { F: 0, K: 0 };
      roleGoals[id][s[1] as 'F' | 'K'] += v;
      if (k < 2) gA += v;
      else gB += v;
    });
  }
  const htA = hs.h1[i * 4] + hs.h1[i * 4 + 1], htB = hs.h1[i * 4 + 2] + hs.h1[i * 4 + 3];
  const fs = SLOTS[hs.first[i]];
  return { goalsA: gA, goalsB: gB, htA, htB, playerGoals, roleGoals, firstScorer: hs.l[fs], firstRole: fs[1] as 'F' | 'K' };
}

/** İlk yarıdan sonra kuponun kalan şansını belirleyen durum (takımlar bunu görüp karar verir) */
function h1Key(hs: HalfSims, i: number, rules: BetRule[]): string {
  const g = (k: number) => hs.h1[i * 4 + k];
  const parts: (number | string)[] = [];
  if (rules.some((r) => ['ms', 'dc', 'ht', 'htft', 'htou', 'ou', 'tg', 'btts'].includes(r.k))) parts.push(g(0) + g(1), g(2) + g(3));
  for (const r of rules) {
    if (r.k !== 'pg' && r.k !== 'pgl') continue;
    let c = 0;
    SLOTS.forEach((s, k) => {
      if (hs.l[s] === r.player && (!r.role || s[1] === r.role)) c += g(k);
    });
    parts.push(Math.min(c, r.k === 'pg' ? 1 : Math.floor(r.line) + 1));
  }
  return parts.join(',');
}

/** Takımların devre arasında kupon için en iyi kararı verdiği varsayımıyla birlikte tutma olasılığı */
export function comboProbAdaptive(hs: HalfSims, rules: BetRule[]): number {
  const scs = SCENARIOS.filter((s) => hs.h2[s]);
  const groups = new Map<string, number[]>();
  for (let i = 0; i < hs.n; i++) {
    const key = h1Key(hs, i, rules);
    let acc = groups.get(key);
    if (!acc) groups.set(key, (acc = new Array(scs.length).fill(0)));
    scs.forEach((sc, k) => {
      const f = factsOf(hs, i, sc);
      if (rules.every((r) => settleRule(r, f) === 'won')) acc![k]++;
    });
  }
  let won = 0;
  for (const acc of groups.values()) won += Math.max(...acc);
  return won / hs.n;
}

/** Sabit bir durumda (ör. takımların en iyi dizilişi) birlikte tutma olasılığı */
export function comboProbFixed(hs: HalfSims, rules: BetRule[], sc: Scenario): number {
  if (!hs.h2[sc]) sc = 'N';
  let ok = 0;
  for (let i = 0; i < hs.n; i++) {
    const f = factsOf(hs, i, sc);
    if (rules.every((r) => settleRule(r, f) === 'won')) ok++;
  }
  return ok / hs.n;
}

/**
 * Kombine olasılığı. Oyuncu gol bahsi (mevkiye bağlı) içeren kuponda takımlar devre arasında kupona en uygun kararı
 * verebileceği için uyarlamalı en kötü durum; diğerlerinde tekli oranlarla aynı varsayım (ikinci yarı en iyi diziliş).
 */
export function comboProbFor(hs: HalfSims, rules: BetRule[], best: Scenario): number {
  return rules.some((r) => r.k === 'pg' || r.k === 'pgl') ? comboProbAdaptive(hs, rules) : comboProbFixed(hs, rules, best);
}

/** Tüm seçimlerin birlikte tutma olasılığı */
export function comboProb(sims: MatchFacts[], rules: BetRule[]): number {
  let ok = 0;
  for (const f of sims) if (rules.every((r) => settleRule(r, f) === 'won')) ok++;
  return ok / sims.length;
}

/** Kasa payı eklenmiş kombine oranı; çok düşük veya çok yüksek olasılıkta kapalı (null) */
export function comboOdds(p: number): number | null {
  if (!(p >= COMBO.minProb) || p > COMBO.maxProb) return null;
  const raw = Math.min(COMBO.maxOdds, 1 / (p * (1 + COMBO.margin)));
  const odds = Math.floor(raw * 100 + 1e-9) / 100;
  return odds >= 1.05 ? odds : null;
}

/** Kombine için seçimlerin sıralı anahtarı (aynı kombinasyon = aynı anahtar) */
export const legsKey = (ids: string[]) => [...ids].sort().join(',');
