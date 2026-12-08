import type { BetRule, MatchCore, MatchEvent } from '../../supabase/functions/_shared/types.ts';

export interface Player {
  id: string;
  name: string;
  active: boolean;
}

export interface Property {
  id: string;
  name: string;
  grp: string;
  grp_name: string;
  color: string;
  price: number;
  base_rent: number;
  sort: number;
}

export interface PropertyOwner {
  property_id: string;
  user_id: string;
  level: number;
  invested: number;
}

export interface PropertyOffer {
  id: string;
  property_id: string;
  seller: string;
  buyer: string | null;
  price: number;
  status: 'open' | 'accepted' | 'cancelled' | 'declined';
  created_at: string;
}

export interface GroupBonus {
  user_id: string;
  grp: string;
  amount: number;
}

export interface Sponsorship {
  player_id: string;
  user_id: string;
  price: number;
}

export interface Profile {
  id: string;
  username: string;
  display_name: string;
  is_admin: boolean;
  status: 'pending' | 'active' | 'disabled';
  balance: number;
  usd: number;
  player_id: string | null;
  color?: string | null;
  created_at: string;
}

export interface MatchRow extends MatchCore {
  created_by: string;
  half: 1 | 2;
  clock_running: boolean;
  clock_remaining_ms: number;
  clock_updated_at: string;
  last_ball: boolean;
  ended_early: boolean;
  half1_manual?: boolean;
  started_at: string | null;
  finished_at: string | null;
  submitted_at: string | null;
  decided_at: string | null;
  bets_voided: boolean;
  decision_note: string | null;
  model: ModelSnapshot;
  version: number;
  /** şike cezası nedeniyle bahise kapalı */
  no_bets?: boolean;
}

export interface ModelSnapshot {
  probs?: { A: number; D: number; B: number };
  expectedGoals?: { A: number; B: number };
  nMatches?: number;
  effMatches?: number;
  ratings?: Record<string, { F: number; K: number }>;
  pair?: { A: number; B: number };
}

export interface Market {
  id: string;
  match_id: string;
  code: string;
  title: string;
  sort: number;
}

export interface Selection {
  id: string;
  market_id: string;
  match_id: string;
  code: string;
  label: string;
  rule: BetRule;
  prob: number;
  odds: number | null;
  allowed_players: string[];
  sort: number;
  result: 'won' | 'lost' | 'void' | null;
}

export interface Bet {
  id: string;
  user_id: string;
  match_id: string;
  selection_id: string;
  stake: number;
  odds: number;
  status: 'open' | 'won' | 'lost' | 'void' | 'cancelled';
  payout: number;
  created_at: string;
  settled_at: string | null;
  selection?: Selection & { market?: Market };
  /** kombine kuponun tüm seçimleri (tekli kuponda null) */
  legs?: string[] | null;
  legSels?: Selection[];
  match?: MatchRow;
}

export interface Transaction {
  id: number;
  amount: number;
  balance_after: number;
  kind: 'signup' | 'bet' | 'payout' | 'refund' | 'admin' | 'reward' | 'property' | 'rent' | 'sponsor' | 'sports' | 'achievement' | 'bank' | 'transfer' | 'award';
  note: string | null;
  created_at: string;
  match_id: string | null;
}

export interface LeaderRow {
  user_id: string;
  display_name: string;
  balance: number;
  bets_total: number;
  bets_won: number;
  bets_settled: number;
  staked: number;
  returned: number;
  profit: number;
  biggest_win: number;
  best_odds: number;
  net_worth: number;
  in_default: boolean;
}

export interface HistoryMatch extends MatchCore {
  ended_early: boolean;
  events: MatchEvent[];
}

export type { MatchEvent };

export interface SportsEvent {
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
  home_score: number | null;
  away_score: number | null;
  status: 'scheduled' | 'finished' | 'void';
}

export interface SportsLeg {
  coupon_id: string;
  event_id: string;
  pick: '1' | 'X' | '2' | 'O' | 'U';
  odds: number;
  result: 'pending' | 'won' | 'lost' | 'void';
  event?: SportsEvent;
}

export interface SportsCoupon {
  id: string;
  user_id: string;
  stake: number;
  odds: number;
  status: 'open' | 'won' | 'lost' | 'void';
  payout: number | null;
  created_at: string;
  settled_at: string | null;
  legs: SportsLeg[];
}

export interface Achievement {
  id: number;
  kind: 'pair_goals' | 'player_goals' | 'win_streak' | 'pair_conceded' | 'margin';
  match_id: string;
  value: number;
  players: string[];
  keeper: string | null;
  paid: number;
  baseline: boolean;
  achieved_at: string;
}

export interface BankAccount {
  user_id: string;
  credit_score: number;
  deposit: number;
  deposit_interest: number;
}

export interface Loan {
  id: string;
  user_id: string;
  principal: number;
  rate: number;
  term: number;
  installment: number;
  outstanding: number;
  arrears: number;
  interest_total: number;
  paid_total: number;
  matches: number;
  missed: number;
  ever_missed: boolean;
  status: 'active' | 'default' | 'closed';
  created_at: string;
  closed_at: string | null;
}

export interface BankEvent {
  id: number;
  loan_id: string | null;
  match_id: string | null;
  kind: 'loan' | 'interest' | 'payment' | 'missed' | 'seize' | 'closed' | 'deposit' | 'withdraw' | 'deposit_interest';
  amount: number;
  note: string | null;
  created_at: string;
}

export interface BankQuote {
  score: number;
  tier: 'A' | 'B' | 'C' | 'D' | 'E';
  limit: number;
  rate: number;
  deposit_rate: number;
  enabled: boolean;
  assets: number;
}

export interface MatchVote {
  match_id: string;
  user_id: string;
  approve: boolean;
  accused: string | null;
  note: string | null;
  created_at: string;
}

export interface MatchReport {
  match_id: string;
  user_id: string;
  accused: string;
  note: string | null;
}

export interface FixRuling {
  id: string;
  match_id: string;
  player_id: string;
  user_id: string | null;
  fine: number;
  note: string | null;
  created_at: string;
}
