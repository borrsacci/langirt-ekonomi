// Bahis sonuçlandırma kuralları. Aynı mantık veritabanında (settle_rule SQL
// fonksiyonu) da vardır; testler ikisinin her durumda aynı sonucu verdiğini doğrular.

import type { BetResult, BetRule, MatchFacts, Outcome } from './types.ts';

function outcome(a: number, b: number): Outcome {
  return a > b ? 'A' : a < b ? 'B' : 'D';
}

/** Oyuncunun golleri; mevki verilmişse sadece o mevkideyken attıkları */
function goalsOf(f: MatchFacts, player: string, role?: 'F' | 'K'): number {
  if (!role) return f.playerGoals[player] ?? 0;
  return f.roleGoals?.[player]?.[role] ?? 0;
}

export function settleRule(rule: BetRule, f: MatchFacts): BetResult {
  const won = (c: boolean): BetResult => (c ? 'won' : 'lost');
  switch (rule.k) {
    case 'ms':
      return won(outcome(f.goalsA, f.goalsB) === rule.o);
    case 'dc':
      return won(rule.o.includes(outcome(f.goalsA, f.goalsB)));
    case 'ht':
      return won(outcome(f.htA, f.htB) === rule.o);
    case 'h2':
      return won(outcome(f.goalsA - f.htA, f.goalsB - f.htB) === rule.o);
    case 'htft':
      return won(outcome(f.htA, f.htB) === rule.ht && outcome(f.goalsA, f.goalsB) === rule.ft);
    case 'htou': {
      const t = f.htA + f.htB;
      return won(rule.side === 'over' ? t > rule.line : t < rule.line);
    }
    case 'ou': {
      const t = f.goalsA + f.goalsB;
      return won(rule.side === 'over' ? t > rule.line : t < rule.line);
    }
    case 'tg': {
      const g = rule.team === 'A' ? f.goalsA : f.goalsB;
      return won(rule.side === 'over' ? g > rule.line : g < rule.line);
    }
    case 'btts':
      return won((f.goalsA > 0 && f.goalsB > 0) === rule.yes);
    case 'pg':
      return won((goalsOf(f, rule.player, rule.role) > 0) === rule.yes);
    case 'pgl': {
      const g = goalsOf(f, rule.player, rule.role);
      return won(rule.side === 'over' ? g > rule.line : g < rule.line);
    }
    case 'fg':
      if (f.firstScorer === null) return 'void';
      return won(f.firstScorer === rule.player && (!rule.role || f.firstRole === rule.role));
  }
}

const roleTxt = (r?: 'F' | 'K') => (r === 'F' ? ' forvetken' : r === 'K' ? ' kaleciyken' : '');

export function ruleText(rule: BetRule, name: (id: string) => string): string {
  const o = (x: Outcome) => (x === 'A' ? 'Mavi' : x === 'B' ? 'Kırmızı' : 'Beraberlik');
  switch (rule.k) {
    case 'ms':
      return `MS ${o(rule.o)}`;
    case 'dc':
      return `ÇŞ ${o(rule.o[0])} / ${o(rule.o[1])}`;
    case 'ht':
      return `İY ${o(rule.o)}`;
    case 'h2':
      return `2. yarı ${o(rule.o)}`;
    case 'htft':
      return `İY/MS ${o(rule.ht)} / ${o(rule.ft)}`;
    case 'htou':
      return `İY ${rule.line.toFixed(1).replace('.', ',')} ${rule.side === 'over' ? 'Üst' : 'Alt'}`;
    case 'ou':
      return `${rule.line.toFixed(1).replace('.', ',')} ${rule.side === 'over' ? 'Üst' : 'Alt'}`;
    case 'tg':
      return `${o(rule.team)} ${rule.line.toFixed(1).replace('.', ',')} gol ${rule.side === 'over' ? 'üst' : 'alt'}`;
    case 'btts':
      return `KG ${rule.yes ? 'Var' : 'Yok'}`;
    case 'pg':
      return `${name(rule.player)}${roleTxt(rule.role)} gol ${rule.yes ? 'atar' : 'atamaz'}`;
    case 'pgl':
      return `${name(rule.player)}${roleTxt(rule.role)} ${rule.line.toFixed(1).replace('.', ',')} gol ${rule.side === 'over' ? 'üst' : 'alt'}`;
    case 'fg':
      return `İlk gol: ${name(rule.player)}${rule.role ? (rule.role === 'F' ? ' (forvetken)' : ' (kaleciyken)') : ''}`;
  }
}
