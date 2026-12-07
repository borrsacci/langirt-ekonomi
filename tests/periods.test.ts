// Haftalık / aylık ödüller: dönem sınırları (İstanbul saati, pazartesi–cuma), mevki süreleri (değişimli),
// uygunluk eşikleri, sıralama ve tek seferlik ödeme.
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const HOST = process.env.PGTEST_HOST;
const d = HOST ? describe : describe.skip;
let db: pg.Client;
let name = '';
const connect = async (database: string) => {
  const c = new pg.Client({ host: HOST, port: Number(process.env.PGTEST_PORT ?? 5432), user: 'postgres', database });
  await c.connect();
  return c;
};
const q = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows;

d('dönem ödülleri', () => {
  const P: Record<string, string> = {};
  const U: Record<string, string> = {};
  const N = ['Ali', 'Bora', 'Can', 'Deniz', 'Ece', 'Fuat'];
  // maç: [İstanbul zamanı, AF, AK, BF, BK, goller [oyuncu, yarı, sn][], değişimler [takım, yarı, sn][]]
  type G = [string, 1 | 2, number];
  async function match(local: string, af: string, ak: string, bf: string, bk: string, goals: G[], swaps: [string, 1 | 2, number][] = [], status = 'approved') {
    const id = (await q(
      `insert into matches (created_by, created_at, status, a_f, a_k, b_f, b_k, half, half1_ms, half2_ms)
       values ($1, ($2::timestamp at time zone 'Europe/Istanbul'), $3, $4, $5, $6, $7, 2, 180000, 180000) returning id`,
      [U.Ali, local, status, P[af], P[ak], P[bf], P[bk]],
    ))[0].id;
    // kadroyu takip ederek gol sahibinin mevkisini ve rakip kaleciyi bul
    const l = { A: { F: af, K: ak }, B: { F: bf, K: bk } } as Record<'A' | 'B', { F: string; K: string }>;
    const evs = [
      ...goals.map((g) => ({ k: 'goal' as const, who: g[0], half: g[1], t: g[2] })),
      ...swaps.map((s) => ({ k: 'swap' as const, who: s[0], half: s[1], t: s[2] })),
    ].sort((x, y) => x.half - y.half || x.t - y.t);
    for (const e of evs) {
      if (e.k === 'swap') {
        const team = e.who as 'A' | 'B';
        await q(`insert into match_events (id, match_id, kind, half, clock_ms, team) values ($1,$2,'swap',$3,$4,$5)`, [randomUUID(), id, e.half, e.t * 1000, team]);
        l[team] = { F: l[team].K, K: l[team].F };
        continue;
      }
      const team = l.A.F === e.who || l.A.K === e.who ? 'A' : 'B';
      const role = l[team].F === e.who ? 'F' : 'K';
      const keeper = l[team === 'A' ? 'B' : 'A'].K;
      await q(`insert into match_events (id, match_id, kind, half, clock_ms, team, player_id, role, keeper_id) values ($1,$2,'goal',$3,$4,$5,$6,$7,$8)`,
        [randomUUID(), id, e.half, e.t * 1000, team, P[e.who], role, P[keeper]]);
    }
    return id;
  }

  beforeAll(async () => {
    db = await connect('postgres');
    name = `p_${Date.now()}`;
    await db.query(`create database ${name}`);
    await db.end();
    db = await connect(name);
    await db.query(readFileSync('tests/db/supabase_stub.sql', 'utf8'));
    for (const f of readdirSync('supabase/migrations').sort()) await db.query(readFileSync(`supabase/migrations/${f}`, 'utf8'));
    for (const n of N) {
      P[n] = (await q(`insert into players (name) values ($1) returning id`, [n]))[0].id;
      if (n === 'Fuat') continue; // hesabı yok
      const id = randomUUID();
      U[n] = id;
      await q(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)`, [id, `${n}@x`, { username: n.toLowerCase(), display_name: n }]);
      await q(`update profiles set status='active', player_id=$2 where id=$1`, [id, P[n]]);
    }
    await q(`update app_settings set value = '{"week_min_matches": 2, "month_min_matches": 3, "week_keeper_min": 10, "month_keeper_min": 20}' where key = 'period_awards'`);
  });
  afterAll(async () => {
    await db?.end();
    const c = await connect('postgres');
    await c.query(`drop database if exists ${name}`);
    await c.end();
  });

  it('mevki süreleri değişimle doğru bölünür', async () => {
    const id = await match('2026-11-20 10:00', 'Ali', 'Bora', 'Can', 'Deniz', [['Ali', 1, 10]], [['A', 1, 60], ['A', 2, 30]]);
    const r = Object.fromEntries((await q(`select p.name || r.role k, sum(r.ms)::int ms from private.match_role_ms($1) r join players p on p.id = r.player_id group by 1`, [id])).map((x) => [x.k, x.ms]));
    // Ali: 0–60 sn forvet, 60–210 kaleci, 210–360 forvet
    expect(r).toMatchObject({ AliF: 60000 + 150000, AliK: 150000, BoraK: 210000, BoraF: 150000, CanF: 360000, DenizK: 360000 });
  });

  it('hafta pazartesi–cuma, İstanbul saati; uygunluk, sıralama, ödeme bir kez', async () => {
    // 7–11 Aralık haftası. Cumartesi ve önceki pazar sayılmaz.
    await match('2026-12-06 23:30', 'Ece', 'Bora', 'Can', 'Deniz', Array(9).fill(['Ece', 1, 5])); // pazar: sayılmaz
    await match('2026-12-07 00:10', 'Ali', 'Bora', 'Can', 'Deniz', [['Ali', 1, 10], ['Ali', 2, 20], ['Can', 2, 40]]); // A 2-1
    await match('2026-12-08 12:00', 'Ali', 'Can', 'Bora', 'Deniz', [['Ali', 1, 10], ['Bora', 1, 50], ['Bora', 2, 9]]); // B 2-1 (Bora, Deniz)
    await match('2026-12-09 12:00', 'Ece', 'Deniz', 'Ali', 'Bora', [['Ece', 1, 30], ['Ece', 2, 30], ['Ece', 2, 50]]); // A 3-0 (Ece, Deniz)
    await match('2026-12-11 23:50', 'Fuat', 'Deniz', 'Ece', 'Can', [['Fuat', 1, 30], ['Fuat', 2, 60]]); // cuma gecesi: A 2-0
    await match('2026-12-12 10:00', 'Bora', 'Ali', 'Can', 'Ece', Array(9).fill(['Can', 1, 5])); // cumartesi: sayılmaz

    const st = await q(`select pl.name, s.* from private.period_stats('week', '2026-12-07') s join players pl on pl.id = s.player_id order by pl.name`);
    const by = Object.fromEntries(st.map((s) => [s.name, s]));
    expect(by.Deniz).toMatchObject({ matches: 4, wins: 3 });
    expect(by.Ali).toMatchObject({ matches: 3, wins: 1, goals: 3 });
    expect(by.Ece).toMatchObject({ matches: 2, wins: 1, goals: 3 });
    expect(by.Fuat).toMatchObject({ matches: 1, goals: 2 });

    const rank = async (c: string) => (await q(`select pl.name, r.eligible, r.value::float v from private.period_rank('week','2026-12-07',$1) r join players pl on pl.id = r.player_id`, [c]));
    const wr = await rank('winrate');
    expect(wr.slice(0, 2).map((r) => r.name)).toEqual(['Deniz', 'Bora']); // 3/4, sonra Bora 2/4? (Bora: 1. maç kaybetti, 2. kazandı, 3. kaybetti) → 1/3
    expect(wr.find((r) => r.name === 'Fuat').eligible).toBe(false); // 1 maç < 2
    const sc = await rank('scorer');
    expect(sc[0].name).toBe('Ece'); // 3 gol / 12 dk (2 maç)
    const kp = await rank('keeper');
    expect(kp[0]).toMatchObject({ name: 'Deniz', eligible: true });

    // dönem bitmeden ödeme yok; bitmemiş maç varken de yok
    expect((await q(`select private.finalize_periods_at('2026-12-11 12:00+03') n`))[0].n).toBe(0);
    const open = await match('2026-12-10 12:00', 'Ali', 'Bora', 'Can', 'Deniz', [], [], 'review');
    expect((await q(`select private.finalize_periods_at('2026-12-13 12:00+03') n`))[0].n).toBe(0);
    await q(`update matches set status = 'cancelled' where id = $1`, [open]);
    const n = (await q(`select private.finalize_periods_at('2026-12-13 12:00+03') n`))[0].n;
    expect(n).toBeGreaterThan(0);
    const aw = await q(`select a.category, a.rank, pl.name, a.amount::float, a.paid from period_awards a join players pl on pl.id = a.player_id where kind='week' order by category, rank`);
    expect(aw.filter((a) => a.category === 'winrate').map((a) => [a.name, a.amount])).toEqual([['Deniz', 1000], ...aw.filter((a) => a.category === 'winrate').slice(1).map((a, i) => [a.name, [500, 250][i]])]);
    const bal = async (n: string) => Number((await q(`select balance from profiles where id=$1`, [U[n]]))[0].balance);
    const deniz = aw.filter((a) => a.name === 'Deniz').reduce((t, a) => t + a.amount, 0);
    expect(await bal('Deniz')).toBe(deniz);
    // tekrar çalıştırmak ödemez
    expect((await q(`select private.finalize_periods_at('2026-12-20 12:00+03') n`))[0].n).toBe(0);
    expect(await bal('Deniz')).toBe(deniz);
    // ödül notu
    expect((await q(`select note from transactions where user_id=$1 and kind='award' order by id limit 1`, [U.Deniz]))[0].note).toMatch(/07\.12 haftası/);
    // defter
    expect(await q(`select p.id from profiles p left join transactions t on t.user_id=p.id group by p.id having p.balance <> coalesce(sum(t.amount),0)`)).toEqual([]);
  });

  it('ay: aralık ayı 1 ocak hariç, ödüller ay tutarlarıyla', async () => {
    await match('2026-11-30 23:59', 'Ali', 'Bora', 'Can', 'Deniz', Array(5).fill(['Ali', 1, 5])); // kasım: sayılmaz
    await match('2027-01-01 00:00', 'Ali', 'Bora', 'Can', 'Deniz', Array(5).fill(['Ali', 1, 5])); // ocak: sayılmaz
    const st = await q(`select pl.name, s.matches from private.period_stats('month', '2026-12-01') s join players pl on pl.id = s.player_id where pl.name='Ali'`);
    expect(st[0].matches).toBe(4); // 7, 8, 9 ve 12 Aralık (ayda hafta sonu da sayılır)
  });
});
