import type { RealtimeChannel } from '@supabase/supabase-js';
import { create } from 'zustand';
import { rpc } from './api';
import { supabase } from './supabase';
import type { Achievement, FixRuling, MatchVote, GroupBonus, PropertyOffer, BankAccount, BankEvent, BankQuote, Loan, Property, PropertyOwner, Sponsorship, SportsCoupon, SportsEvent } from './types';
import type { Bet, HistoryMatch, LeaderRow, Market, MatchEvent, MatchRow, Player, Profile, Selection } from './types';

type Part = 'votes' | 'fixes' | 'bank' | 'achievements' | 'access' | 'estate' | 'sports' | 'sportsCoupons' | 'me' | 'profiles' | 'players' | 'current' | 'events' | 'markets' | 'matchBets' | 'myBets' | 'allBets' | 'queue' | 'history' | 'leaderboard';

interface State {
  booted: boolean;
  uid: string | null;
  me: Profile | null;
  profiles: Profile[];
  players: Player[];
  current: MatchRow | null;
  events: MatchEvent[];
  markets: (Market & { selections: Selection[] })[];
  matchBets: Bet[];
  myBets: Bet[];
  /** herkesin kuponları (maç başladıktan sonra görünür hale gelenler) */
  allBets: Bet[];
  queue: MatchRow[];
  history: HistoryMatch[];
  leaderboard: LeaderRow[];
  /** kura çekip maç açabilir mi (admin ayarına göre) */
  canCreate: boolean;
  canSeeEstate: boolean;
  properties: Property[];
  owners: PropertyOwner[];
  sponsorships: Sponsorship[];
  rentMult: number;
  kur: number;
  /** açık tapu teklifleri (bana ait, bana yapılan veya herkese açık) */
  offers: PropertyOffer[];
  groupBonuses: GroupBonus[];
  achievements: Achievement[];
  /** iddaa kasası ayarları (kupon sınırları) */
  bookmaker: { max_stake: number; combo_max_stake: number; combo_max_payout: number; sports_max_stake: number; sports_max_payout: number };
  /** onay bekleyen maçların oyuncu oyları */
  votes: MatchVote[];
  fixes: FixRuling[];
  bank: { account: BankAccount | null; loan: Loan | null; quote: BankQuote | null; events: BankEvent[] };
  /** bültendeki (başlamamış) futbol maçları */
  sportsEvents: SportsEvent[];
  /** herkesin futbol kuponları (son 300) */
  sportsCoupons: SportsCoupon[];
  /** sunucu saati − cihaz saati (ms) */
  offset: number;
  online: boolean;
  start: (uid: string | null) => Promise<void>;
  refresh: (...parts: Part[]) => Promise<void>;
  setCurrent: (m: MatchRow) => void;
  syncClock: () => Promise<void>;
}

const num = <T extends Record<string, any>>(o: T, keys: (keyof T)[]): T => {
  const c: any = { ...o };
  for (const k of keys) if (c[k] !== null && c[k] !== undefined) c[k] = Number(c[k]);
  return c;
};
const fixBet = (b: any): Bet => {
  const x = num(b, ['stake', 'odds', 'payout']);
  if (x.selection) x.selection = num(x.selection, ['odds', 'prob']);
  return x;
};

/** Kombine kuponların seçimlerini tek sorguda ekler */
async function withLegs(bets: Bet[]): Promise<Bet[]> {
  const ids = [...new Set(bets.flatMap((b) => b.legs ?? []))];
  if (!ids.length) return bets;
  const { data } = await supabase.from('selections').select('*, market:markets(*)').in('id', ids);
  const map = new Map((data ?? []).map((s: any) => [s.id, num(s, ['odds', 'prob'])]));
  return bets.map((b) => (b.legs ? { ...b, legSels: b.legs.map((id) => map.get(id)).filter(Boolean) } : b));
}

const fixEvent = (e: any): SportsEvent => num(e, ['odds_home', 'odds_draw', 'odds_away', 'odds_over', 'odds_under']);

let channel: RealtimeChannel | null = null;
let poll: ReturnType<typeof setInterval> | null = null;
let generation = 0;
let allBetsLoaded = false; // "Tüm kuponlar" ekranı açılınca yüklenir, sonra canlı güncellenir
const pending = new Set<Part>();
let timer: ReturnType<typeof setTimeout> | null = null;

export const useStore = create<State>((set, get) => {
  const schedule = (...parts: Part[]) => {
    parts.forEach((p) => pending.add(p));
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      const ps = [...pending];
      pending.clear();
      get().refresh(...ps);
    }, 150);
  };

  const loaders: Record<Part, () => Promise<void>> = {
    access: async () => {
      const a = await rpc<{ can_create_match: boolean; can_see_estate: boolean }>('my_access').catch(() => null);
      set({ canCreate: !!a?.can_create_match, canSeeEstate: !!a?.can_see_estate });
    },
    estate: async () => {
      supabase.from('app_settings').select('value').eq('key', 'bookmaker').maybeSingle().then(({ data }) => {
        if (data?.value) set({ bookmaker: { ...get().bookmaker, ...(data.value as object) } });
      });
      rpc<number>('current_kur').then((k) => set({ kur: Number(k) || 100 })).catch(() => null);
      const [p, o, s, m, f, g] = await Promise.all([
        supabase.from('properties').select('*').order('sort'),
        supabase.from('property_owners').select('*'),
        supabase.from('sponsorships').select('*'),
        supabase.from('app_settings').select('value').eq('key', 'rent_multiplier').maybeSingle(),
        supabase.from('property_offers').select('*').eq('status', 'open').order('created_at', { ascending: false }),
        supabase.from('group_bonuses').select('*'),
      ]);
      set({
        properties: (p.data ?? []).map((x) => num(x as Property, ['price', 'base_rent'])),
        owners: (o.data ?? []).map((x) => num(x as PropertyOwner, ['invested'])),
        sponsorships: (s.data ?? []).map((x) => num(x as Sponsorship, ['price'])),
        rentMult: m.data ? Number(m.data.value) : 1,
        offers: (f.data ?? []).map((x) => num(x as PropertyOffer, ['price'])),
        groupBonuses: (g.data ?? []).map((x) => num(x as GroupBonus, ['amount'])),
      });
    },
    bank: async () => {
      const uid = get().uid;
      if (!uid) return;
      const [a, l, q, e] = await Promise.all([
        supabase.from('bank_accounts').select('*').eq('user_id', uid).maybeSingle(),
        supabase.from('loans').select('*').eq('user_id', uid).order('created_at', { ascending: false }).limit(1),
        rpc<BankQuote>('bank_quote').catch(() => null),
        supabase.from('bank_events').select('*').eq('user_id', uid).order('id', { ascending: false }).limit(60),
      ]);
      const loan = (l.data?.[0] as Loan) ?? null;
      set({
        bank: {
          account: a.data ? num(a.data as BankAccount, ['deposit', 'deposit_interest']) : null,
          loan: loan ? num(loan, ['principal', 'rate', 'installment', 'outstanding', 'arrears', 'interest_total', 'paid_total']) : null,
          quote: q ? num(q, ['limit', 'rate', 'deposit_rate', 'assets']) : null,
          events: (e.data ?? []).map((x) => num(x as BankEvent, ['amount'])),
        },
      });
    },
    votes: async () => {
      const ids = get().queue.map((m) => m.id);
      if (!ids.length) return set({ votes: [] });
      const { data } = await supabase.from('match_votes').select('*').in('match_id', ids);
      if (data) set({ votes: data as MatchVote[] });
    },
    fixes: async () => {
      const { data } = await supabase.from('fix_rulings').select('*').order('created_at', { ascending: false });
      if (data) set({ fixes: data.map((f) => num(f as FixRuling, ['fine'])) });
    },
    achievements: async () => {
      const { data } = await supabase.from('achievements').select('*').order('id', { ascending: false });
      if (data) set({ achievements: data.map((a) => num(a as Achievement, ['paid'])) });
    },
    sports: async () => {
      const { data } = await supabase
        .from('sports_events')
        .select('*')
        .eq('status', 'scheduled')
        .gt('commence_time', new Date().toISOString())
        .order('commence_time')
        .limit(400);
      if (data) set({ sportsEvents: data.map(fixEvent) });
    },
    sportsCoupons: async () => {
      const { data } = await supabase
        .from('sports_coupons')
        .select('*, legs:sports_coupon_legs(*, event:sports_events(*))')
        .order('created_at', { ascending: false })
        .limit(300);
      if (data)
        set({
          sportsCoupons: data.map((c: any) => ({
            ...num(c, ['stake', 'odds', 'payout']),
            legs: (c.legs ?? []).map((l: any) => ({ ...num(l, ['odds']), event: l.event ? fixEvent(l.event) : undefined })),
          })),
        });
    },
    me: async () => {
      const uid = get().uid;
      if (!uid) return set({ me: null });
      const { data } = await supabase.from('profiles').select('*').eq('id', uid).maybeSingle();
      set({ me: data ? num(data as Profile, ['balance', 'usd']) : null });
    },
    profiles: async () => {
      const { data } = await supabase.from('profiles').select('*').order('display_name');
      if (data) set({ profiles: data.map((p) => num(p as Profile, ['balance'])) });
    },
    players: async () => {
      const { data } = await supabase.from('players').select('*').order('name');
      if (data) set({ players: data as Player[] });
    },
    current: async () => {
      const { data } = await supabase.from('matches').select('*').in('status', ['open', 'live', 'review']).order('created_at', { ascending: false }).limit(1);
      const cur = (data?.[0] as MatchRow) ?? null;
      const prev = get().current;
      set({ current: cur });
      if (cur?.id !== prev?.id) await Promise.all([loaders.events(), loaders.markets(), loaders.matchBets()]);
    },
    events: async () => {
      const cur = get().current;
      if (!cur) return set({ events: [] });
      const { data } = await supabase.from('match_events').select('*').eq('match_id', cur.id).order('seq');
      if (data && get().current?.id === cur.id) set({ events: data.map((e) => ({ ...e, seq: Number(e.seq) })) as MatchEvent[] });
    },
    markets: async () => {
      const cur = get().current;
      if (!cur) return set({ markets: [] });
      const { data } = await supabase.from('markets').select('*, selections(*)').eq('match_id', cur.id).order('sort');
      if (data && get().current?.id === cur.id)
        set({
          markets: data.map((m: any) => ({
            ...m,
            selections: (m.selections as Selection[]).map((s) => num(s, ['odds', 'prob'])).sort((a, b) => a.sort - b.sort),
          })),
        });
    },
    matchBets: async () => {
      const cur = get().current;
      if (!cur) return set({ matchBets: [] });
      const { data } = await supabase.from('bets').select('*').eq('match_id', cur.id).order('created_at', { ascending: false });
      if (data && get().current?.id === cur.id) set({ matchBets: data.map(fixBet) });
    },
    myBets: async () => {
      const uid = get().uid;
      if (!uid) return;
      const { data } = await supabase
        .from('bets')
        .select('*, selection:selections(*, market:markets(*)), match:matches(*)')
        .eq('user_id', uid)
        .order('created_at', { ascending: false })
        .limit(300);
      if (data) set({ myBets: await withLegs(data.map(fixBet)) });
    },
    allBets: async () => {
      allBetsLoaded = true;
      const { data } = await supabase
        .from('bets')
        .select('*, selection:selections(*, market:markets(*)), match:matches(*)')
        .neq('status', 'cancelled')
        .order('created_at', { ascending: false })
        .limit(500);
      if (data) set({ allBets: await withLegs(data.map(fixBet)) });
    },
    queue: async () => {
      const { data } = await supabase.from('matches').select('*').in('status', ['review', 'pending']).order('created_at');
      if (data) {
        set({ queue: data as MatchRow[] });
        await loaders.votes();
      }
    },
    history: async () => {
      const h = await rpc<HistoryMatch[]>('approved_history').catch(() => null);
      if (h) set({ history: h.map((m) => ({ ...m, events: m.events.map((e) => ({ ...e, seq: Number(e.seq) })) })) });
    },
    leaderboard: async () => {
      const l = await rpc<LeaderRow[]>('get_leaderboard').catch(() => null);
      if (l) set({ leaderboard: l.map((r) => num(r, ['balance', 'staked', 'returned', 'profit', 'biggest_win', 'best_odds', 'net_worth'])) });
    },
  };

  return {
    booted: false,
    uid: null,
    me: null,
    profiles: [],
    players: [],
    current: null,
    events: [],
    markets: [],
    matchBets: [],
    myBets: [],
    allBets: [],
    queue: [],
    history: [],
    leaderboard: [],
    offset: 0,
    canCreate: false,
    canSeeEstate: false,
    properties: [],
    owners: [],
    sponsorships: [],
    rentMult: 1,
    kur: 100,
    offers: [],
    groupBonuses: [],
    achievements: [],
    bookmaker: { max_stake: 500, combo_max_stake: 100, combo_max_payout: 3000, sports_max_stake: 300, sports_max_payout: 5000 },
    votes: [],
    fixes: [],
    bank: { account: null, loan: null, quote: null, events: [] },
    sportsEvents: [],
    sportsCoupons: [],
    online: true,

    async start(uid) {
      // Aynı anda gelen başlatma çağrılarında (oturum olayı + ilk yükleme) sadece sonuncusu geçerli
      const gen = ++generation;
      if (channel) {
        supabase.removeChannel(channel);
        channel = null;
      }
      if (poll) {
        clearInterval(poll);
        poll = null;
      }
      set({ uid, me: null, booted: false });
      if (!uid) return set({ booted: true });
      await loaders.me();
      if (gen !== generation) return;
      const me = get().me;
      if (me?.status === 'active') {
        rpc('finalize_periods').catch(() => null);
        // önce ekranı açmak için gerekenler (maç, oranlar, isimler); geri kalanı arkadan gelir
        await Promise.all([get().refresh('access', 'profiles', 'players', 'current'), get().syncClock()]);
        if (gen !== generation) return;
        set({ booted: true });
        get().refresh('myBets', 'queue', 'bank', 'leaderboard', 'history', 'fixes', 'achievements', 'estate', 'sportsCoupons');
        channel = supabase
          .channel(`db-${gen}-${Date.now()}`)
          .on('postgres_changes', { event: '*', schema: 'public', table: 'matches' }, (p: any) => {
            const st = p.new?.status;
            const parts: Part[] = ['current', 'queue', 'myBets'];
            if (st === 'approved' || st === 'rejected' || st === 'cancelled') {
              parts.push('history', 'leaderboard', 'me', 'achievements', 'estate', 'bank');
              if (allBetsLoaded) parts.push('allBets');
              // biten haftanın/ayın son maçı sonuçlandıysa dönem ödüllerini öder (tekrar ödemez)
              rpc('finalize_periods').catch(() => null);
            }
            // maç bitince o maçın bütün kuponları görünür olur
            if (st === 'review' || st === 'pending') parts.push('matchBets', 'leaderboard', ...(allBetsLoaded ? (['allBets'] as Part[]) : []));
            if (p.new?.id && p.new.id === get().current?.id) {
              // canlı skor için gelen satırı beklemeden uygula
              if ((p.new.version ?? 0) >= (get().current?.version ?? 0)) set({ current: { ...get().current!, ...p.new } });
            }
            schedule(...parts);
          })
          .on('postgres_changes', { event: '*', schema: 'public', table: 'match_events' }, () => schedule('events'))
          .on('postgres_changes', { event: '*', schema: 'public', table: 'bets' }, () => schedule('matchBets', 'myBets'))
          .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, () => schedule('me', 'access', 'profiles', 'leaderboard'))
          .on('postgres_changes', { event: '*', schema: 'public', table: 'players' }, () => schedule('players'))
          .on('postgres_changes', { event: '*', schema: 'public', table: 'property_owners' }, () => schedule('estate'))
          .on('postgres_changes', { event: '*', schema: 'public', table: 'sponsorships' }, () => schedule('estate'))
          .on('postgres_changes', { event: '*', schema: 'public', table: 'property_offers' }, () => schedule('estate'))
          .on('postgres_changes', { event: '*', schema: 'public', table: 'match_votes' }, () => schedule('votes'))
          .on('postgres_changes', { event: '*', schema: 'public', table: 'fix_rulings' }, () => schedule('fixes', 'me'))
          .on('postgres_changes', { event: '*', schema: 'public', table: 'loans' }, () => schedule('bank', 'leaderboard'))
          .on('postgres_changes', { event: '*', schema: 'public', table: 'bank_accounts' }, () => schedule('bank'))
          .on('postgres_changes', { event: '*', schema: 'public', table: 'sports_coupons' }, () => schedule('sportsCoupons'))
          .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'sports_events' }, () => schedule('sports'))
          .on('postgres_changes', { event: '*', schema: 'public', table: 'selections' }, () => schedule('markets'))
          .subscribe((status) => {
            const online = status === 'SUBSCRIBED';
            set({ online });
            // bağlantı koptuktan sonra geri gelince kaçırılan değişiklikleri çek
            if (online) schedule('me', 'current', 'events', 'markets', 'matchBets', 'myBets', 'queue');
          });
      }
      // Canlı bağlantı yoksa (zayıf mobil ağ vb.) maçı birkaç saniyede bir yokla
      if (me?.status === 'active')
        poll = setInterval(() => {
          if (!get().online && document.visibilityState === 'visible') get().refresh('current', 'events', 'matchBets', 'me');
        }, 4000);
      set({ booted: true });
    },

    async refresh(...parts) {
      if (!get().uid) return;
      const list = parts.length ? parts : (Object.keys(loaders) as Part[]);
      const order: Part[] = ['me', 'current'];
      // önce maç (diğerleri ona bağlı), sonra geri kalanı paralel
      for (const p of order) if (list.includes(p)) await loaders[p]().catch(() => {});
      await Promise.all(list.filter((p) => !order.includes(p)).map((p) => loaders[p]().catch(() => {})));
    },

    setCurrent(m) {
      const cur = get().current;
      if (!cur || cur.id !== m.id || m.version >= cur.version) {
        if (['open', 'live', 'review'].includes(m.status)) set({ current: m });
        else schedule('current');
      }
    },

    async syncClock() {
      const t0 = Date.now();
      const s = await rpc<string>('server_now').catch(() => null);
      const t1 = Date.now();
      if (s) set({ offset: Math.round(Date.parse(s) - (t0 + t1) / 2) });
    },
  };
});

export const playerName = (id: string | null | undefined) =>
  (id && useStore.getState().players.find((p) => p.id === id)?.name) || '?';

export function usePlayerName() {
  const players = useStore((s) => s.players);
  return (id: string | null | undefined) => (id && players.find((p) => p.id === id)?.name) || '?';
}
