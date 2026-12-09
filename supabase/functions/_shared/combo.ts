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

export function simulate(draws: Rates[], l: Lineup, n = COMBO.sims, seed = COMBO.seed): MatchFacts[] {
  const rng = mulberry32(seed);
  const T = HALF_MS / 1000;
  const ids = SLOTS.map((s) => l[s]);
  const out: MatchFacts[] = [];
  for (let i = 0; i < n; i++) {
    const r = draws[i % draws.length];
    const lam = SLOTS.map((s) => r[s]);
    const g = [0, 0, 0, 0];
    let htA = 0, htB = 0, first = -1;
    for (let h = 1; h <= 2; h++) {
      const inTime = lam.map((x) => poisson(x * T, rng));
      const last = pick(lam, rng);
      if (h === 1) {
        const tot = inTime[0] + inTime[1] + inTime[2] + inTime[3];
        first = tot > 0 ? pick(inTime, rng) : last;
      }
      inTime.forEach((v, k) => (g[k] += v));
      g[last]++;
      if (h === 1) {
        htA = g[0] + g[1];
        htB = g[2] + g[3];
      }
    }
    const playerGoals: Record<string, number> = {};
    const roleGoals: Record<string, { F: number; K: number }> = {};
    ids.forEach((id, k) => {
      playerGoals[id] = g[k];
      roleGoals[id] = SLOTS[k][1] === 'F' ? { F: g[k], K: 0 } : { F: 0, K: g[k] };
    });
    out.push({ goalsA: g[0] + g[1], goalsB: g[2] + g[3], htA, htB, playerGoals, firstScorer: ids[first], roleGoals, firstRole: SLOTS[first][1] as 'F' | 'K' });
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
