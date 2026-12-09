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
