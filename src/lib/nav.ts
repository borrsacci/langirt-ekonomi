import { create } from 'zustand';

export type Tab = 'match' | 'coupons' | 'football' | 'estate' | 'league' | 'profile';
const TABS: Tab[] = ['match', 'coupons', 'football', 'estate', 'league', 'profile'];
// eski bağlantılar (bildirimler, ana ekran kısayolları)
const ALIAS: Record<string, Tab> = { stats: 'league', ranks: 'league' };
export const toTab = (t: unknown): Tab => (TABS.includes(t as Tab) ? (t as Tab) : (ALIAS[String(t)] ?? 'match'));

const initial = (() => {
  try {
    return toTab(new URLSearchParams(location.search).get('tab'));
  } catch {
    return 'match' as Tab;
  }
})();

/** Hangi sekmenin açık olduğu (bildirime dokununca ilgili sekmeye gitmek için global) */
export const useNav = create<{ tab: Tab; go: (t: Tab) => void }>((set) => ({ tab: initial, go: (tab) => set({ tab: toTab(tab) }) }));
