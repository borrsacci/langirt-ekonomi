// Başarımlar: gerçek 23 maçlık geçmiş üzerinde rekorların doğru hesaplandığını ve
// yeni maçta rekor kırılınca ödeme yapıldığını dener.
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const HOST = process.env.PGTEST_HOST;
const d = HOST ? describe : describe.skip;
let db: pg.Client;
let name = '';
let rest: string[] = [];
const connect = async (database: string) => {
  const c = new pg.Client({ host: HOST, port: Number(process.env.PGTEST_PORT ?? 5432), user: 'postgres', database });
  await c.connect();
  return c;
};
const q = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows;

d('başarımlar', () => {
  const P: Record<string, string> = {};
  const U: Record<string, string> = {};
  beforeAll(async () => {
    db = await connect('postgres');
    name = `a_${Date.now()}`;
    await db.query(`create database ${name}`);
    await db.end();
    db = await connect(name);
    await db.query(readFileSync('tests/db/supabase_stub.sql', 'utf8'));
    // yayındaki sıra: geçmiş maçlar varken başarım göçleri çalışır
    const migs = readdirSync('supabase/migrations').sort();
    const cut = migs.findIndex((f) => f.includes('_achievements.sql'));
    for (const f of migs.slice(0, cut)) await db.query(readFileSync(`supabase/migrations/${f}`, 'utf8'));
    rest = migs.slice(cut);
    // hesaplar: Cemal'in hesabı yok (ödeme almaz)
    for (const n of ['Okan', 'Fadullah', 'Özcan', 'Tolga', 'Burak', 'Caner', 'Cemal']) {
      P[n] = (await q(`insert into players (name) values ($1) returning id`, [n]))[0].id;
      if (n === 'Cemal') continue;
      const id = randomUUID();
      U[n] = id;
      await q(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)`, [id, `${n}@x`, { username: n.toLowerCase().replace('ö', 'o').replace('ç', 'c'), display_name: n }]);
      await q(`update profiles set status='active', player_id=$2 where id=$1`, [id, P[n]]);
    }
    // gerçek geçmiş
    const lines = readFileSync('tests/data-real-matches.csv', 'utf8').trim().split('\n');
    let t = Date.parse('2026-11-25T13:00:00Z');
    for (const line of lines) {
      const [, af, ak, bf, bk, a, b, ha, hb, gs] = line.split(',');
      const m = (await q(
        `insert into matches (created_by, created_at, status, a_f, a_k, b_f, b_k, half, half1_ms, half2_ms) values ($1, $2, 'approved', $3, $4, $5, $6, 2, 180000, 180000) returning id`,
        [U.Okan, new Date((t += 600_000)).toISOString(), P[af], P[ak], P[bf], P[bk]],
      ))[0].id;
      const left = { A: Number(ha), B: Number(hb) };
      for (const part of gs.split(';')) {
        const [pn, c] = [part.slice(0, part.lastIndexOf(' ')), Number(part.slice(part.lastIndexOf(' ') + 1))];
        const team = [af, ak].includes(pn) ? 'A' : 'B';
        const role = pn === af || pn === bf ? 'F' : 'K';
        for (let i = 0; i < c; i++) {
          const half = left[team] > 0 ? 1 : 2;
          if (half === 1) left[team]--;
          await q(`insert into match_events (id, match_id, kind, half, clock_ms, team, player_id, role) values ($1,$2,'goal',$3,1000,$4,$5,$6)`, [randomUUID(), m, half, team, P[pn], role]);
        }
      }
      const s = (await q(`select goals_a, goals_b from match_facts($1)`, [m]))[0];
      expect([s.goals_a, s.goals_b]).toEqual([Number(a), Number(b)]);
    }
  });
  afterAll(async () => {
    await db?.end();
    const c = await connect('postgres');
    await c.query(`drop database if exists ${name}`);
    await c.end();
  });

  const holders = async (kind: string) =>
    (await q(`select value, (select array_agg(name order by name) from players where id = any(a.players)) ps, (select name from players where id = a.keeper) k, paid::float
              from achievements a where kind = $1 order by id desc limit 1`, [kind]))[0];

  it('geçmişten rekorlar taban olur, dağıtılan ödül geri alınır', async () => {
    const bal = async (n: string) => Number((await q(`select balance from profiles where id=$1`, [U[n]]))[0].balance);
    // 1) başarım göçü: geçmişi işler ve (o sürümde) bugünkü sahiplerine öder
    await db.query(readFileSync(`supabase/migrations/${rest[0]}`, 'utf8'));
    expect(await bal('Özcan')).toBe(3000);
    expect(await bal('Fadullah')).toBe(1000);
    expect(await bal('Burak')).toBe(500);
    // Burak bu arada 300 harcamış olsun
    await q(`select ledger($1, -300, 'admin', null, null, 'test')`, [U.Burak]);
    // 2) taban göçü: ödemeler geri alınır, bakiye eksiye düşmez
    for (const f of rest.slice(1)) await db.query(readFileSync(`supabase/migrations/${f}`, 'utf8'));
    // bu testte geçmiş maçlar taban: ısınma eşiği kapalı (ayrı test ediliyor)
    await db.query(`update app_settings set value = '0'::jsonb where key = 'achievements_warmup'`);
    expect(await bal('Özcan')).toBe(0);
    expect(await bal('Fadullah')).toBe(0);
    expect(await bal('Burak')).toBe(0);
    expect((await q(`select count(*)::int c from transactions where note like 'Rekor ödülü geri alındı%'`))[0].c).toBe(3);

    expect(await holders('pair_goals')).toMatchObject({ value: 16, ps: ['Fadullah', 'Özcan'], paid: 0 });
    expect(await holders('player_goals')).toMatchObject({ value: 12, ps: ['Özcan'], paid: 0 });
    expect(await holders('margin')).toMatchObject({ value: 13, ps: ['Fadullah', 'Özcan'], paid: 0 });
    expect(await holders('pair_conceded')).toMatchObject({ value: 1, ps: ['Burak', 'Özcan'], k: 'Özcan', paid: 0 });
    expect(await holders('win_streak')).toMatchObject({ value: 5, ps: ['Özcan'], paid: 0 });
    expect((await q(`select bool_and(baseline) b from achievements`))[0].b).toBe(true);
    // ikinci kez çalışmaz
    await q('select private.backfill_achievements()');
    expect(await bal('Özcan')).toBe(0);
  });

  it('yeni maçta rekor kırılınca hemen ödenir, eşitlemek sayılmaz', async () => {
    const before = Number((await q(`select balance from profiles where id=$1`, [U.Tolga]))[0].balance);
    const mk = async (goals: [string, number][], af: string, ak: string, bf: string, bk: string) => {
      const m = (await q(`insert into matches (created_by, status, a_f, a_k, b_f, b_k, half, half1_ms, half2_ms) values ($1,'review',$2,$3,$4,$5,2,180000,180000) returning id`,
        [U.Okan, P[af], P[ak], P[bf], P[bk]]))[0].id;
      for (const [pn, c] of goals)
        for (let i = 0; i < c; i++)
          await q(`insert into match_events (id, match_id, kind, half, clock_ms, team, player_id, role) values ($1,$2,'goal',1,1000,$3,$4,$5)`,
            [randomUUID(), m, [af, ak].includes(pn) ? 'A' : 'B', P[pn], pn === af || pn === bf ? 'F' : 'K']);
      await q(`update profiles set is_admin = (id = $1)`, [U.Okan]);
      await db.query('begin');
      await db.query(`set local role authenticated`);
      await db.query(`select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)`, [U.Okan]);
      await db.query(`select admin_force_approve($1, false, null)`, [m]); // oyuncu oyu bu testin konusu değil
      await db.query('commit');
      return m;
    };
    // Tolga 12 gol: rekor eşitlenir → ödeme yok
    await mk([['Tolga', 12], ['Okan', 1]], 'Tolga', 'Burak', 'Okan', 'Caner');
    expect((await holders('player_goals')).ps).toEqual(['Özcan']);
    // Tolga 13 gol: rekor kırılır
    await mk([['Tolga', 13]], 'Tolga', 'Burak', 'Okan', 'Caner');
    expect(await holders('player_goals')).toMatchObject({ value: 13, ps: ['Tolga'], paid: 2500 }); // ödül 2500'e çıktı
    expect((await q(`select baseline from achievements order by id desc limit 1`))[0].baseline).toBe(false);
    const tx = await q(`select amount::float a, note from transactions where user_id=$1 and kind='achievement' order by id`, [U.Tolga]);
    expect(tx).toEqual([
      { a: 2500, note: 'Rekor: Bir maçta en çok gol (13 gol)' },
      { a: 2500, note: 'Rekor: Bir maçta en az gol yiyen ikili (0 gol)' },
    ]);
    // maç ödülleri (2 galibiyet × 30) + iki rekor
    expect(Number((await q(`select balance from profiles where id=$1`, [U.Tolga]))[0].balance)).toBe(before + 60 + 5000);
    const burak = await q(`select amount::float a, note from transactions where user_id=$1 and kind='achievement' order by id desc limit 1`, [U.Burak]);
    expect(burak).toEqual([{ a: 5000, note: 'Rekor: Bir maçta en az gol yiyen ikili (0 gol) + kaleci ödülü' }]);
    // ikinci maçta 13-0: margin rekoru 13 eşit → yok; yenilen 0 → yeni en az gol yiyen rekoru
    const pc = await holders('pair_conceded');
    expect(pc).toMatchObject({ value: 0, ps: ['Burak', 'Tolga'], k: 'Burak', paid: 7500 });
    expect((await holders('margin')).value).toBe(13);
    // defter tutarlı
    const bad = await q(`select p.id from profiles p left join transactions t on t.user_id=p.id group by p.id having p.balance <> coalesce(sum(t.amount),0)`);
    expect(bad).toEqual([]);
  });
});
