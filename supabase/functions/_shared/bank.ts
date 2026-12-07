// Banka kuralları (SQL 20261201140000_bank.sql ile aynı). Arayüz önizlemesi ve testler için.

export const TERMS = [10, 20, 30] as const;
export const MIN_LOAN = 50;
export const MISS_LIMIT = 3;
export const SEIZE_RATIO = 0.7;

export type Tier = 'A' | 'B' | 'C' | 'D' | 'E';
export function tierOf(score: number): { tier: Tier; rateMult: number; limitMult: number } {
  if (score >= 800) return { tier: 'A', rateMult: 0.7, limitMult: 1.5 };
  if (score >= 650) return { tier: 'B', rateMult: 0.85, limitMult: 1.2 };
  if (score >= 500) return { tier: 'C', rateMult: 1, limitMult: 1 };
  if (score >= 350) return { tier: 'D', rateMult: 1.4, limitMult: 0.6 };
  return { tier: 'E', rateMult: 2, limitMult: 0.3 };
}

/** Eşit taksit (maç başı faizle), kuruşa yukarı yuvarlanır */
export function installment(principal: number, rate: number, term: number): number {
  const raw = rate === 0 ? principal / term : (principal * rate) / (1 - Math.pow(1 + rate, -term));
  return Math.ceil(Number((raw * 100).toPrecision(12))) / 100;
}

/** Vade sonunda toplam geri ödeme (zamanında ödenirse, yaklaşık) */
export function totalRepay(principal: number, rate: number, term: number): number {
  let out = principal, paid = 0;
  const inst = installment(principal, rate, term);
  for (let i = 0; i < term && out > 0; i++) {
    out = Math.round((out + Math.round(out * rate * 100) / 100) * 100) / 100;
    const p = i === term - 1 ? out : Math.min(inst, out);
    out = Math.round((out - p) * 100) / 100;
    paid += p;
  }
  return Math.round(paid * 100) / 100;
}

export const pctText = (r: number, digits = 2) => '%' + (r * 100).toFixed(digits).replace(/\.?0+$/, '').replace('.', ',');
