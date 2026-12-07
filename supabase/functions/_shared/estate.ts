// Emlak kuralları (sunucudaki estate_rent ve pay_estate ile aynı; testler karşılaştırır)
/** Bir katın bütün mülklerine ilk kez sahip olunca, katın toplam fiyatının bu oranı bir kerelik ödenir */
export const GROUP_COMPLETE_BONUS = 0.1;
export const MAX_PROPERTIES = 4;
export const MAX_SPONSORS = 2;
export const LEVEL_MULT = [1, 1.6, 2.3, 3.2];
export const LEVEL_COST = [0.5, 0.75, 1.0]; // bir sonraki seviyenin bedeli / mülk fiyatı
export const LEVEL_NAMES = ['Boş', 'Çay ocağı', 'Langırt masası', 'Turnuva salonu'];
export const GROUP_BONUS = 1.5;
export const SELL_RATIO = 0.7;
export const SPONSOR_PRICE = 3000;
export const SPONSOR_WIN = 60;
export const SPONSOR_DRAW = 20;

// Sunucudaki numeric round ile aynı sonuç için önce kayan nokta hatası temizlenir (25×2,3 = 57,4999… gibi)
const r2 = (x: number) => Math.round(Number((x * 100).toPrecision(12))) / 100;

export function rent(baseRent: number, level: number, groupComplete: boolean, mult: number): number {
  return r2(baseRent * LEVEL_MULT[level] * (groupComplete ? GROUP_BONUS : 1) * mult);
}

export function upgradeCost(price: number, level: number): number | null {
  return level >= 3 ? null : r2(price * LEVEL_COST[level]);
}

export function sellValue(invested: number): number {
  return r2(invested * SELL_RATIO);
}
