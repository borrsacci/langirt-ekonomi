// Veritabanı entegrasyon testleri: gerçek Postgres üzerinde (Supabase auth taklidiyle)
// tüm para, yetki ve maç akışı kurallarını uçtan uca dener.
// Çalıştırmak için: PGTEST_HOST=/tmp PGTEST_PORT=55432 npm test
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deriveFacts } from '../supabase/functions/_shared/game.ts';
import { fitForLineup } from '../supabase/functions/_shared/model.ts';
import { priceMatch } from '../supabase/functions/_shared/pricing.ts';
import { settleRule } from '../supabase/functions/_shared/settle.ts';
import { rent } from '../supabase/functions/_shared/estate.ts';
import { installment, tierOf } from '../supabase/functions/_shared/bank.ts';
import { couponOdds, pickResult, toEventRow, type PickCode } from '../supabase/functions/_shared/sports.ts';
import type { MatchEvent } from '../supabase/functions/_shared/types.ts';

const HOST = process.env.PGTEST_HOST;
const d = HOST ? describe : describe.skip;

let admin: pg.Client; // süper kullanıcı (test kurulumu)
let dbName = '';

async function connect(db: string) {
  const c = new pg.Client({ host: HOST, port: Number(process.env.PGTEST_PORT ?? 5432), user: 'postgres', database: db });
  await c.connect();
  return c;
}

async function as<T = any>(uid: string | 'service' | null, sql: string, params: unknown[] = [], client = admin): Promise<T[]> {
  await client.query('begin');
  try {
    if (uid === 'service') {
      await client.query(`set local role service_role; select set_config('request.jwt.claim.role','service_role',true)`);
    } else if (uid) {
      await client.query(`set local role authenticated`);
      await client.query(`select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)`, [uid]);
    } else {
      await client.query(`set local role anon`);
    }
    const r = await client.query(sql, params);
    await client.query('commit');
    return r.rows;
  } catch (e) {
    await client.query('rollback');
    throw e;
  }
}

async function signup(username: string, display: string) {
  const id = randomUUID();
  await admin.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1,$2,$3)`, [
    id, `${username}@users.langirt.app`, { username, display_name: display },
  ]);
  return id;
}

const bal = async (uid: string) => Number((await admin.query('select balance from profiles where id=$1', [uid])).rows[0].balance);
const usd = async (uid: string) => Number((await admin.query('select usd from profiles where id=$1', [uid])).rows[0].usd);
const kur = async () => Number((await admin.query('select current_kur() k')).rows[0].k);
/** Test kolaylığı: döviz bürosu havuzundan kullanıcıya dolar aktarır (toplam dolar korunur, kur biraz yükselir) */
async function giveUsd(uid: string, amount: number) {
  await admin.query(`with u as (update profiles set usd = usd + $2 where id = $1 returning usd)
    insert into usd_transactions (user_id, amount, balance_after, kind, counterparty, note) select $1, $2, usd, 'admin', 'doviz', 'test' from u`, [uid, amount]);
  await admin.query(`update system_accounts set usd = usd - $1 where code = 'doviz'`, [amount]);
}
// maçtaki 4 oyuncunun (Okan, Caner, Burak, Tolga) onayı
const voteAll = async (M: string) => {
  for (const u of [A, U2, U3, U4]) await as(u, 'select vote_match($1, true, null, null)', [M]);
};
const one = async <T = any>(sql: string, p: unknown[] = []) => (await admin.query(sql, p)).rows[0] as T;

/** Saati ileri sarar (sunucu zamanını taklit): çalışan saatin başlangıcını geriye kaydırır */
async function advanceClock(matchId: string, ms: number) {
  await admin.query(`update matches set clock_updated_at = clock_updated_at - make_interval(secs => $2::float8/1000) where id=$1`, [matchId, ms]);
}

async function createMatch(creator: string, lineup: { AF: string; AK: string; BF: string; BK: string }) {
  const names = Object.fromEntries((await admin.query('select id,name from players')).rows.map((r) => [r.id, r.name]));
  const pr = priceMatch(fitForLineup([], lineup), lineup, (id) => names[id]);
  const rows = await as('service', 'select svc_create_match($1,$2,$3,$4) as id', [creator, lineup, JSON.stringify(pr.markets), { probs: pr.probs }]);
  return rows[0].id as string;
}

async function sel(matchId: string, market: string, code: string) {
  return one<{ id: string; odds: string }>(
    `select s.id, s.odds from selections s join markets m on m.id=s.market_id where s.match_id=$1 and m.code=$2 and s.code=$3`,
    [matchId, market, code],
  );
}

async function expectErr(p: Promise<unknown>, msg: RegExp) {
  await expect(p).rejects.toThrow(msg);
}

let A: string, U2: string, U3: string, U4: string, U5: string, PEND: string;
let P: Record<string, string> = {};

d('veritabanı kuralları', () => {
  beforeAll(async () => {
    admin = await connect('postgres');
    dbName = `t_${Date.now()}`;
    await admin.query(`create database ${dbName}`);
    await admin.end();
    admin = await connect(dbName);
    await admin.query(readFileSync('tests/db/supabase_stub.sql', 'utf8'));
    for (const f of readdirSync('supabase/migrations').sort()) await admin.query(readFileSync(`supabase/migrations/${f}`, 'utf8'));
  });
  afterAll(async () => {
    await admin?.end();
    const c = await connect('postgres');
    await c.query(`drop database if exists ${dbName}`);
    await c.end();
  });

  it('kayıt: ilk hesap admin olur, diğerleri onay bekler', async () => {
    A = await signup('okan', 'Okan');
    expect(await one('select is_admin, status, balance::float, player_id is not null as p from profiles where id=$1', [A]))
      .toEqual({ is_admin: true, status: 'active', balance: 1000, p: true });
    U2 = await signup('caner', 'Caner');
    expect(await one('select is_admin, status, balance::float from profiles where id=$1', [U2])).toEqual({ is_admin: false, status: 'pending', balance: 0 });
    // onaysız kullanıcı veri göremez, işlem yapamaz
    expect(await as(U2, 'select * from players')).toHaveLength(0);
    expect(await as(U2, 'select id from profiles')).toEqual([{ id: U2 }]);
    expect((await as(U2, 'select approved_history() as h'))[0].h).toEqual([]);
    // admin onaylar → 1000 coin; iki kez onay çift bonus vermez
    await as(A, 'select admin_approve_user($1, null)', [U2]);
    await as(A, 'select admin_set_user_status($1, $2)', [U2, 'active']);
    expect(await bal(U2)).toBe(1000);
    U3 = await signup('burak', 'Burak');
    U4 = await signup('tolga', 'Tolga');
    U5 = await signup('sefa', 'Sefa'); // izleyici
    PEND = await signup('yabanci', 'Yabancı');
    for (const u of [U3, U4, U5]) await as(A, 'select admin_approve_user($1, null)', [u]);
    for (const r of (await admin.query('select p.display_name, p.player_id from profiles p')).rows) P[r.display_name] = r.player_id;
    expect(Object.values(P).filter(Boolean)).toHaveLength(5);
  });

  it('yetki: admin olmayan admin işlemi yapamaz, tablolara doğrudan yazılamaz', async () => {
    await expectErr(as(U2, 'select admin_adjust_balance($1, 5000, null)', [U2]), /sadece admin/);
    await expectErr(as(U2, 'select admin_approve_user($1, null)', [PEND]), /sadece admin/);
    await expectErr(as(U2, `update profiles set balance = 99999 where id = $1`, [U2]), /permission denied/);
    await expectErr(as(U2, `insert into transactions (user_id, amount, balance_after, kind) values ($1, 1, 1, 'admin')`, [U2]), /permission denied/);
    await expectErr(as(null, `select place_bet($1, 2)`, [randomUUID()]), /permission denied/);
    await expectErr(as(U2, `select svc_create_match($1,'{}','[]','{}')`, [U2]), /permission denied/);
    await expectErr(as(PEND, `select place_bet($1, 2)`, [randomUUID()]), /onaylanmadı/);
    expect(await as(null, `select username_available('okan') as a`)).toEqual([{ a: false }]);
    // admin kendini kapatamaz; ikinci admin olamaz
    await expectErr(as(A, 'select admin_set_user_status($1, $2)', [A, 'disabled']), /Kendi/);
  });

  let M1: string;
  it('maç açılır, ikinci açık maç engellenir', async () => {
    M1 = await createMatch(U2, { AF: P['Okan'], AK: P['Caner'], BF: P['Burak'], BK: P['Tolga'] });
    expect((await one('select status from matches where id=$1', [M1])).status).toBe('open');
    await expectErr(createMatch(U2, { AF: P['Okan'], AK: P['Caner'], BF: P['Burak'], BK: P['Sefa'] }), /Zaten açık/);
    expect(Number((await one('select count(*) from selections where match_id=$1', [M1])).count)).toBeGreaterThan(20);
  });

  it('bahis kuralları', async () => {
    const msA = await sel(M1, 'ms', '1');
    const msB = await sel(M1, 'ms', '2');
    const msX = await sel(M1, 'ms', 'X');
    const ouCode = (await one(`select code from markets where match_id=$1 and code like 'ou_%' order by sort limit 1 offset 1`, [M1])).code;
    const btts = await sel(M1, ouCode, 'O'); // nötr pazar (alt/üst)
    await expectErr(as(U5, 'select place_bet($1, 1.99)', [msA.id]), /En az/);
    await expectErr(as(U5, 'select place_bet($1, 2.001)', [msA.id]), /ondalık/);
    await expectErr(as(U5, 'select place_bet($1, 500.01)', [msA.id]), /en fazla 500 coin/);
    // Okan (A takımı forvet): kendi lehine olanlar serbest, aleyhine/nötr yasak
    await as(A, 'select place_bet($1, 100)', [msA.id]);
    await as(A, 'select place_bet($1, 50)', [(await sel(M1, 'dc', '1X')).id]);
    await as(A, 'select place_bet($1, 10)', [(await sel(M1, `pg_${P['Caner']}`, 'Y')).id]);
    await as(A, 'select place_bet($1, 5)', [(await sel(M1, 'tg_B', 'U')).id]); // rakip takımın golüne alt
    // oyuncu gol pazarlarında alt / atamaz kapalı (oyuncu mevkiden çıkınca o mevkideki golü zaten durur)
    await expectErr(as(A, 'select place_bet($1, 5)', [(await sel(M1, `pgl_${P['Burak']}`, 'U')).id]), /kapalı|kapandı/);
    await as(A, 'select place_bet($1, 5)', [(await sel(M1, `pgl_${P['Caner']}`, 'O')).id]); // takım arkadaşına üst
    await expectErr(as(A, 'select place_bet($1, 5)', [(await sel(M1, 'tg_B', 'O')).id]), /kendi lehinize/); // rakibe üst yok
    await expectErr(as(A, 'select place_bet($1, 5)', [(await sel(M1, `pgl_${P['Burak']}`, 'O')).id]), /kendi lehinize/);
    await expectErr(as(A, 'select place_bet($1, 5)', [(await sel(M1, 'tg_A', 'U')).id]), /kendi lehinize/); // kendi takımına alt yok
    await expectErr(as(A, 'select place_bet($1, 10)', [msB.id]), /kendi lehinize/);
    await as(A, 'select place_bet($1, 10)', [msX.id]); // beraberlik oyunculara açık
    await expectErr(as(A, 'select place_bet($1, 10)', [btts.id]), /kendi lehinize/);
    await expectErr(as(A, 'select place_bet($1, 10)', [(await sel(M1, `pg_${P['Okan']}`, 'N')).id]), /kendi lehinize|kapalı/);
    await expectErr(as(U3, 'select place_bet($1, 10)', [msA.id]), /kendi lehinize/); // Burak B takımında
    // izleyici her şeye oynayabilir
    for (const s of [msA, msB, msX, btts]) await as(U5, 'select place_bet($1, 25)', [s.id]);
    await as(U5, 'select place_bet($1, 2)', [(await sel(M1, 'fg', P['Tolga'])).id]);
    expect(await bal(A)).toBe(820);
    expect(await bal(U5)).toBe(898);
    // aynı bahis türüne sonradan kupon yapıldıysa (oran oynadı) iptal yok
    const anyBet = await one(`select id from bets where user_id=$1 and selection_id=$2`, [U5, msA.id]);
    await expectErr(as(U5, 'select cancel_bet($1)', [anyBet.id]), /sizden sonra kupon yapıldı/);
    expect(await bal(U5)).toBe(898);
    // başkasının kuponu bahis açıkken görünmez
    expect(await as(U2, 'select * from bets where user_id=$1', [U5])).toHaveLength(0);
  });

  it('başlat: bahis kapanır, yetkisiz kişi maçı yönetemez', async () => {
    await expectErr(as(U5, 'select start_match($1)', [M1]), /sadece maçta oynayanlar/);
    await as(U3, 'select start_match($1)', [M1]); // oyunculardan biri başlatabilir
    await expectErr(as(U5, 'select place_bet($1, 10)', [(await sel(M1, 'ms', '1')).id]), /kapandı/);
    // maç bitene kadar başkasının kuponu görünmez (admin dahil), kendi kuponu görünür
    expect(await as(U2, 'select * from bets where user_id=$1', [U5])).toHaveLength(0);
    expect(await as(A, 'select * from bets where user_id=$1', [U5])).toHaveLength(0);
    expect((await as(U5, 'select * from bets where user_id=$1', [U5])).length).toBe(5);
    const b = await one(`select id from bets where user_id=$1 and status='open' limit 1`, [U5]);
    await expectErr(as(U5, 'select cancel_bet($1)', [b.id]), /iptal edilemez/);
  });

  it('canlı maç: goller, mevki değişimi, son top, devre, geri alma', async () => {
    const goal = (uid: string, player: string, rem?: number, ev = randomUUID()) =>
      as(uid, 'select (record_goal($1,$2,$3,$4)).*', [M1, ev, player, rem ?? null]).then((r) => r[0]);
    await expectErr(goal(U5, P['Okan']), /sadece maçta oynayanlar/);
    await expectErr(goal(U2, P['Sefa']), /maçta değil/);
    await advanceClock(M1, 30_000);
    const ev1 = randomUUID();
    await goal(U2, P['Okan'], undefined, ev1);
    await goal(U2, P['Okan'], undefined, ev1); // aynı istek iki kez → tek gol
    expect(Number((await one(`select count(*) from match_events where match_id=$1 and kind='goal'`, [M1])).count)).toBe(1);
    const e1 = await one('select * from match_events where id=$1', [ev1]);
    expect(e1).toMatchObject({ team: 'A', role: 'F', keeper_id: P['Tolga'], last_ball: false, half: 1 });
    expect(e1.clock_ms).toBeGreaterThanOrEqual(30_000);
    expect(e1.clock_ms).toBeLessThan(32_000);
    // mevki değişimi sadece devre arasında
    await expectErr(as(U2, 'select swap_roles($1,$2,$3)', [M1, randomUUID(), 'B']), /devre arasında/);
    await advanceClock(M1, 10_000);
    const g2 = randomUUID();
    await goal(U2, P['Tolga'], undefined, g2); // Tolga kalecide
    expect(await one('select team, role, keeper_id from match_events where id=$1', [g2])).toEqual({ team: 'B', role: 'K', keeper_id: P['Caner'] });
    // saat duraklat / devam
    await as(U2, 'select set_clock($1,false)', [M1]);
    const paused = await one('select clock_remaining_ms from matches where id=$1', [M1]);
    await advanceClock(M1, 60_000); // duraklatılmışken zaman geçmez
    await as(U2, 'select set_clock($1,true)', [M1]);
    expect((await one('select clock_remaining_ms from matches where id=$1', [M1])).clock_remaining_ms).toBe(paused.clock_remaining_ms);
    // süre biter → son top
    await advanceClock(M1, 200_000);
    await as(U2, 'select tick($1)', [M1]);
    expect(await one('select last_ball, clock_running, clock_remaining_ms from matches where id=$1', [M1]))
      .toEqual({ last_ball: true, clock_running: false, clock_remaining_ms: 0 });
    await expectErr(as(U2, 'select undo_event($1,$2)', [M1, randomUUID()]), /bulunamadı/);
    // son top golü yarıyı bitirir, saat sıfırlanır
    const g3 = randomUUID();
    await goal(U2, P['Burak'], 0, g3);
    expect(await one('select half, last_ball, clock_running, clock_remaining_ms, half1_ms from matches where id=$1', [M1]))
      .toEqual({ half: 2, last_ball: false, clock_running: false, clock_remaining_ms: 180000, half1_ms: 180000 });
    // yarıyı bitiren gol geri alınabilir (ikinci yarı başlamadıysa)
    await as(U2, 'select undo_event($1,$2)', [M1, g3]);
    expect(await one('select half, last_ball from matches where id=$1', [M1])).toEqual({ half: 1, last_ball: true });
    await goal(U2, P['Burak'], 0);
    // devre arası: mevki değişimi bir kez
    const swA = randomUUID();
    await as(U2, 'select swap_roles($1,$2,$3)', [M1, swA, 'A']);
    await as(U2, 'select swap_roles($1,$2,$3)', [M1, randomUUID(), 'B']);
    await expectErr(as(U2, 'select swap_roles($1,$2,$3)', [M1, randomUUID(), 'B']), /hakkını kullandı/);
    // devre arasında geri alınabilir (son işlem olmasa bile)
    await as(U2, 'select undo_event($1,$2)', [M1, swA]);
    const swA2 = randomUUID();
    await as(U2, 'select swap_roles($1,$2,$3)', [M1, swA2, 'A']);
    await as(U2, 'select undo_event($1,$2)', [M1, swA2]);
    // 2. yarı
    await as(U2, 'select set_clock($1,true)', [M1]);
    await advanceClock(M1, 1_000);
    await expectErr(as(U2, 'select undo_event($1,$2)', [M1, (await one(`select id from match_events where match_id=$1 and kind='swap' and team='B' and deleted_at is null`, [M1])).id]), /ikinci yarı başlamadan/);
    await expectErr(as(U2, 'select swap_roles($1,$2,$3)', [M1, randomUUID(), 'A']), /devre arasında/); // ikinci yarı başladı
    await advanceClock(M1, 50_000);
    await goal(U2, P['Caner']);
    // ağ gecikmesi: süre bitiminden hemen sonra gelen, ekranda süre varken basılmış gol son top sayılmaz
    await advanceClock(M1, 131_000);
    const late = randomUUID();
    await goal(U2, P['Okan'], 400, late);
    expect(await one('select last_ball, ends_half from match_events where id=$1', [late])).toEqual({ last_ball: false, ends_half: false });
    expect((await one('select status, last_ball from matches where id=$1', [M1]))).toEqual({ status: 'live', last_ball: true });
    // son top → maç biter → kontrol ekranı
    const fin = randomUUID();
    await goal(U2, P['Okan'], 0, fin);
    expect((await one('select status, half2_ms from matches where id=$1', [M1]))).toEqual({ status: 'review', half2_ms: 180000 });
    await as(U2, 'select undo_event($1,$2)', [M1, fin]);
    expect((await one('select status, last_ball from matches where id=$1', [M1]))).toEqual({ status: 'live', last_ball: true });
    await goal(U2, P['Okan'], 0, randomUUID());
    await expectErr(as(U5, 'select submit_match($1)', [M1]), /sadece maçta oynayanlar/);
    await as(U2, 'select submit_match($1)', [M1]);
    // maç bitti: artık herkes görür
    expect((await as(U2, 'select * from bets where user_id=$1', [U5])).length).toBe(5);
    expect((await one('select status from matches where id=$1', [M1])).status).toBe('pending');
    // onay beklerken istatistiklere girmez
    expect((await as(U2, 'select approved_history() as h'))[0].h).toEqual([]);
  });

  it('admin düzeltip onaylar: tüm kuponlar TS kurallarıyla birebir aynı sonuçlanır', async () => {
    // admin bir gol ekler, birini siler
    const extra = randomUUID();
    await as(A, 'select admin_add_goal($1,$2,$3::smallint,$4)', [M1, extra, 2, P['Caner']]);
    await as(A, 'select admin_delete_goal($1,$2)', [M1, extra]);
    await expectErr(as(U2, 'select approve_match($1,false,null)', [M1]), /sadece admin/);
    const before: Record<string, number> = {};
    for (const u of [A, U2, U3, U4, U5]) before[u] = await bal(u);
    // oyuncu onayı olmadan admin onaylayamaz (ancak "yine de onayla")
    await expectErr(as(A, 'select approve_match($1,false,$2)', [M1, 'tamam']), /Oyuncuların onayı bekleniyor \(0\/3 onay\)/);
    await voteAll(M1);
    await as(A, 'select approve_match($1,false,$2)', [M1, 'tamam']);
    await expectErr(as(A, 'select approve_match($1,false,null)', [M1]), /onaylanamaz/);

    const events = (await admin.query('select * from match_events where match_id=$1', [M1])).rows.map((e) => ({ ...e, seq: Number(e.seq), deleted_at: e.deleted_at })) as MatchEvent[];
    const facts = deriveFacts(events);
    expect([facts.goalsA, facts.goalsB]).toEqual([4, 2]); // A: Okan 3 + Caner 1 ; B: Tolga 1 + Burak 1 (ilk yarı son top)
    expect([facts.htA, facts.htB]).toEqual([1, 2]);
    expect(facts.firstScorer).toBe(P['Okan']);
    const sels = (await admin.query('select rule, result from selections where match_id=$1', [M1])).rows;
    for (const s of sels) expect(s.result).toBe(settleRule(s.rule, facts));
    // Tolga kalecideyken gol attı: "Tolga kaleciyken gol atar" tutar; Burak devrede kaleye geçti, forvet golü ilk yarıda
    expect((await sel(M1, `pg_${P['Tolga']}`, 'Y').then((x) => one('select result, rule from selections where id=$1', [x.id])))).toMatchObject({ result: 'won', rule: { role: 'K' } });
    // ödemeler
    const bets = (await admin.query('select b.*, s.result from bets b join selections s on s.id=b.selection_id where b.match_id=$1', [M1])).rows;
    const expected = { ...before };
    for (const b of bets) {
      if (b.status === 'cancelled') continue;
      expect(b.status).toBe(b.result);
      if (b.result === 'won') {
        const pay = Math.round(Number(b.stake) * Number(b.odds) * 100) / 100;
        expected[b.user_id] += pay - Math.round((pay - Number(b.stake)) * 0.1 * 100) / 100; // %10 stopaj
      }
      if (b.result === 'void') expected[b.user_id] += Number(b.stake);
    }
    // maç ödülleri: Mavi (Okan, Caner) 4-2 kazandı → 30'ar; Kırmızı (Burak, Tolga) → 10'ar; izleyici 0
    expected[A] += 30;
    expected[U2] += 30;
    expected[U3] += 10;
    expected[U4] += 10;
    // ilk onaylı maç tüm rekorları açar ama ilk 20 maç taban: ödül yok
    expect((await one(`select count(*)::int c from transactions where kind='achievement' and match_id=$1`, [M1])).c).toBe(0);
    const ach = await one(`select count(*)::int c, bool_and(baseline) b, sum(paid)::float p from achievements where match_id=$1`, [M1]);
    expect(ach.c).toBeGreaterThan(0);
    expect(ach).toMatchObject({ b: true, p: 0 });
    for (const u of Object.keys(expected)) expect(await bal(u)).toBeCloseTo(expected[u], 2);
    const rw = await admin.query(`select count(*)::int c, sum(amount)::float s from transactions where kind='reward' and match_id=$1`, [M1]);
    expect(rw.rows[0]).toEqual({ c: 4, s: 80 });
    // istatistiğe girdi
    const h = (await as(U2, 'select approved_history() as h'))[0].h;
    expect(h).toHaveLength(1);
    expect(h[0].events.filter((e: any) => e.kind === 'goal')).toHaveLength(6);
  });

  it('defter tutarlılığı: her bakiye = hareketlerin toplamı', async () => {
    const r = await admin.query(`select p.id, p.balance, coalesce(sum(t.amount),0) s from profiles p left join transactions t on t.user_id=p.id group by p.id`);
    for (const x of r.rows) expect(Number(x.balance)).toBeCloseTo(Number(x.s), 2);
    const last = await admin.query(`select distinct on (user_id) user_id, balance_after from transactions order by user_id, id desc`);
    for (const x of last.rows) expect(Number(x.balance_after)).toBeCloseTo(await bal(x.user_id), 2);
  });

  it('iptal ve ret: tüm bahisler iade', async () => {
    const M2 = await createMatch(A, { AF: P['Okan'], AK: P['Caner'], BF: P['Burak'], BK: P['Tolga'] });
    const b0 = await bal(U5);
    await as(U5, 'select place_bet($1, 77.5)', [(await sel(M2, 'ms', '1')).id]);
    await expectErr(as(U5, 'select cancel_match($1)', [M2]), /yetkiniz yok/); // izleyici iptal edemez
    await as(U4, 'select cancel_match($1)', [M2]); // maçtaki oyuncu, başlamadan iptal edebilir
    expect(await bal(U5)).toBeCloseTo(b0, 2);
    const M3 = await createMatch(A, { AF: P['Okan'], AK: P['Caner'], BF: P['Burak'], BK: P['Tolga'] });
    await as(U5, 'select place_bet($1, 33)', [(await sel(M3, 'ms', '2')).id]);
    await as(U2, 'select start_match($1)', [M3]);
    await expectErr(as(U2, 'select cancel_match($1)', [M3]), /sadece admin/);
    await as(U2, 'select finish_early($1)', [M3]);
    await as(U2, 'select resume_match($1)', [M3]);
    expect((await one('select status from matches where id=$1', [M3])).status).toBe('live');
    await as(U2, 'select finish_early($1)', [M3]);
    await as(U2, 'select submit_match($1)', [M3]);
    await as(A, 'select reject_match($1, $2)', [M3, 'yanlış kayıt']);
    expect(await bal(U5)).toBeCloseTo(b0, 2);
    expect((await admin.query(`select count(*)::int c from transactions where kind='reward' and match_id=$1`, [M3])).rows[0].c).toBe(0); // reddedilen maça ödül yok
    expect((await one(`select count(*) from bets where match_id=$1 and status='void'`, [M3])).count).toBe('1');
  });

  it('eşzamanlılık: "Başlat" ile aynı anda gelen bahis reddedilir', async () => {
    const M4 = await createMatch(A, { AF: P['Okan'], AK: P['Caner'], BF: P['Burak'], BK: P['Tolga'] });
    const s = await sel(M4, 'ms', '1');
    const c2 = await connect(dbName);
    await admin.query('begin');
    await admin.query(`set local role authenticated`);
    await admin.query(`select set_config('request.jwt.claim.sub',$1,true)`, [U2]);
    await admin.query('select start_match($1)', [M4]);
    const betP = as(U5, 'select place_bet($1, 5)', [s.id], c2);
    await new Promise((r) => setTimeout(r, 300));
    await admin.query('commit');
    await expectErr(betP, /kapandı/);
    await c2.end();
    await as(A, 'select cancel_match($1)', [M4]);
  });

  it('kasa özeti ve herkese coin', async () => {
    const M5 = await createMatch(A, { AF: P['Okan'], AK: P['Caner'], BF: P['Burak'], BK: P['Tolga'] });
    const s = await sel(M5, 'ms', '1');
    const b0 = await bal(U5);
    const [{ place_bet: r }] = await as(U5, 'select place_bet($1, 33.33)', [s.id]);
    expect(await bal(U5)).toBeCloseTo(b0 - 33.33, 2);
    await as(A, 'select cancel_match($1)', [M5]); // maç iptalinde kupon tutarı iade
    expect(await bal(U5)).toBeCloseTo(b0, 2);
    expect((await one('select status from bets where id=$1', [r.bet_id])).status).not.toBe('open');
    const hs = (await as(A, 'select admin_house_stats() as h'))[0].h;
    expect(Number(hs.bets)).toBeGreaterThan(0);
    await expectErr(as(U2, 'select admin_house_stats()'), /sadece admin/);
    await expectErr(as(U2, 'select admin_grant_all(10, null)'), /sadece admin/);
    const before = await bal(U2);
    const n = (await as(A, 'select admin_grant_all(250, $1) as n', ['Bayram']))[0].n;
    expect(n).toBe(5);
    expect(await bal(U2)).toBeCloseTo(before + 250, 2);
    await expectErr(as(A, 'select admin_grant_all(-5, null)'), /Geçersiz/);
  });

  it('başkalarının kuponları maç başladıktan sonra görünür', async () => {
    const all = await as(U2, 'select user_id, status from bets');
    expect(all.some((b: any) => b.user_id === U5)).toBe(true);
  });

  it('maçta oynamayan kişi (kurayı çekse bile) maçı yönetemez', async () => {
    // Sefa (U5) kurayı çekip bahsi açıyor ama maçta değil
    const M6 = await createMatch(U5, { AF: P['Okan'], AK: P['Caner'], BF: P['Burak'], BK: P['Tolga'] });
    await expectErr(as(U5, 'select start_match($1)', [M6]), /sadece/);
    await expectErr(as(U5, 'select cancel_match($1)', [M6]), /yetkiniz yok/);
    await as(U3, 'select start_match($1)', [M6]); // maçtaki oyuncu başlatır
    await expectErr(as(U5, 'select (record_goal($1,$2,$3,null)).id', [M6, randomUUID(), P['Okan']]), /sadece/);
    await expectErr(as(U5, 'select swap_roles($1,$2,$3)', [M6, randomUUID(), 'A']), /sadece/);
    await expectErr(as(U5, 'select finish_early($1)', [M6]), /sadece/);
    await as(U4, 'select (record_goal($1,$2,$3,null)).id', [M6, randomUUID(), P['Okan']]); // oyuncu girebilir
    await as(A, 'select (record_goal($1,$2,$3,null)).id', [M6, randomUUID(), P['Burak']]); // admin girebilir
    await as(A, 'select cancel_match($1)', [M6]);
  });

  it('görünürlük: kısıtlı kullanıcılar maçları göremez, ayarı sadece admin görür', async () => {
    const W = await signup('patron', 'Patron'); // maçlardan haberi olmasın
    const L = await signup('yari', 'Yarı'); // sadece onaylı sonuçları görsün
    for (const u of [W, L]) await as(A, 'select admin_approve_user($1, null)', [u]);
    await as(A, 'select admin_set_access($1, $2, $3)', [W, 'none', false]);
    await as(A, 'select admin_set_access($1, $2, $3)', [L, 'no_live', true]);
    await expectErr(as(U2, 'select admin_set_access($1, $2, $3)', [W, 'full', true]), /sadece admin/);
    await expectErr(as(U2, 'select * from admin_list_access()'), /sadece admin/);
    await expectErr(as(A, 'select admin_set_access($1, $2, $3)', [A, 'none', true]), /Admin hesabı/);
    // kullanıcı kendi ayarını göremez, yardımcı fonksiyonlara API'den erişemez
    await expectErr(as(W, 'select * from profile_settings'), /permission denied/);
    expect((await as(W, 'select my_access() a'))[0].a).toEqual({ can_create_match: false, can_see_estate: false });
    expect((await as(U2, 'select my_access() a'))[0].a).toEqual({ can_create_match: true, can_see_estate: true });
    const acc = await as(A, 'select * from admin_list_access()');
    expect(acc.find((r: any) => r.user_id === W)).toMatchObject({ visibility: 'none', notify: false });

    // açık bir maç + onaylanmış eski maçlar var
    const M7 = await createMatch(A, { AF: P['Okan'], AK: P['Caner'], BF: P['Burak'], BK: P['Tolga'] });
    const ms1 = await sel(M7, 'ms', '1');
    for (const u of [W, L]) {
      expect(await as(u, 'select id from matches where status in ($1, $2)', ['open', 'live'])).toHaveLength(0);
      expect(await as(u, 'select id from markets where match_id = $1', [M7])).toHaveLength(0);
      expect(await as(u, 'select id from selections where match_id = $1', [M7])).toHaveLength(0);
      await expectErr(as(u, 'select place_bet($1, 5)', [ms1.id]), /bulunamadı/);
      await expectErr(as(u, 'select tick($1)', [M7]), /bulunamadı/);
    }
    // no_live: onaylanmış sonuçları ve sıralamayı görür; none: hiçbir şey
    expect((await as(L, 'select approved_history() h'))[0].h.length).toBeGreaterThan(0);
    expect((await as(L, 'select count(*)::int c from match_events'))[0].c).toBeGreaterThan(0);
    expect((await as(L, 'select * from get_leaderboard()')).length).toBeGreaterThan(1);
    expect((await as(W, 'select approved_history() h'))[0].h).toEqual([]);
    expect((await as(W, 'select count(*)::int c from matches'))[0].c).toBe(0);
    expect((await as(W, 'select count(*)::int c from match_events'))[0].c).toBe(0);
    expect((await as(W, 'select count(*)::int c from bets'))[0].c).toBe(0);
    expect((await as(W, 'select id from profiles')).map((r: any) => r.id)).toEqual([W]);
    expect((await as(W, 'select user_id from get_leaderboard()')).map((r: any) => r.user_id)).toEqual([W]);
    // kısıtlama kalkınca her şey görünür
    await as(A, 'select admin_set_access($1, $2, $3)', [L, 'full', true]);
    expect(await as(L, 'select id from matches where id = $1', [M7])).toHaveLength(1);
    // kısıtlı kullanıcı maçta oynuyorsa o maçı görür
    const wp = (await as(A, `select admin_add_player('Misafir') id`))[0].id;
    await as(A, 'select admin_link_player($1, $2)', [W, wp]);
    await as(A, 'select cancel_match($1)', [M7]);
    const M8 = await createMatch(A, { AF: wp, AK: P['Caner'], BF: P['Burak'], BK: P['Tolga'] });
    expect(await as(W, 'select id from matches where id = $1', [M8])).toHaveLength(1);
    await as(A, 'select cancel_match($1)', [M8]);
    // yardımcı fonksiyonlar public şemada değil (API'den çağrılamaz)
    const pub = await admin.query(`select proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and proname in ('my_visibility','can_see_match','can_see_match_id')`);
    expect(pub.rows).toHaveLength(0);
  });

  it('ilk yarıyı elle bitirme ve geri alma', async () => {
    const M9 = await createMatch(A, { AF: P['Okan'], AK: P['Caner'], BF: P['Burak'], BK: P['Tolga'] });
    await as(U2, 'select start_match($1)', [M9]);
    await advanceClock(M9, 170_000);
    await expectErr(as(U5, 'select end_first_half($1)', [M9]), /sadece maçta oynayanlar/);
    await as(U2, 'select end_first_half($1)', [M9]);
    let m = await one('select half, half1_ms, half1_manual, clock_running, clock_remaining_ms from matches where id=$1', [M9]);
    expect(m).toMatchObject({ half: 2, half1_manual: true, clock_running: false, clock_remaining_ms: 180000 });
    expect(m.half1_ms).toBeGreaterThanOrEqual(170_000);
    expect(m.half1_ms).toBeLessThan(172_000);
    await expectErr(as(U2, 'select end_first_half($1)', [M9]), /zaten bitti/);
    // geri al: kaldığı yerden devam
    await as(U2, 'select reopen_first_half($1)', [M9]);
    m = await one('select half, half1_ms, half1_manual, last_ball, clock_remaining_ms from matches where id=$1', [M9]);
    expect(m).toMatchObject({ half: 1, half1_ms: null, half1_manual: false, last_ball: false });
    expect(m.clock_remaining_ms).toBeGreaterThan(8_000);
    // son topta beklerken bitirme → yarı süresi tam 3 dk
    await as(U2, 'select set_clock($1, true)', [M9]);
    await advanceClock(M9, 60_000);
    await as(U2, 'select tick($1)', [M9]);
    await as(U2, 'select end_first_half($1)', [M9]);
    expect((await one('select half1_ms from matches where id=$1', [M9])).half1_ms).toBe(180000);
    // ikinci yarı başlayınca geri dönülemez
    await as(U2, 'select set_clock($1, true)', [M9]);
    await expectErr(as(U2, 'select reopen_first_half($1)', [M9]), /başladıktan sonra/);
    await as(A, 'select cancel_match($1)', [M9]);
  });

  it('emlak: alım, tek sahip, sınırlar, geliştirme, satış, maç başı kira ve sponsorluk', async () => {
    await as(A, 'select admin_adjust_balance($1, 40000, $2)', [U5, 'test']);
    await as(A, 'select admin_adjust_balance($1, 20000, $2)', [U4, 'test']);
    await giveUsd(U5, 400);
    const b0 = await bal(U5), d0 = await usd(U5);
    await as(U5, `select buy_property('cay_ocagi')`);
    await as(U5, `select buy_property('mutfak')`);
    const k3 = await kur();
    await as(U5, `select buy_property('yemekhane')`); // mavi grup tamam → kat ödülü: katın dolar değerinin %10'u, kurla coin
    expect(await usd(U5)).toBeCloseTo(d0 - 82.5, 2);
    expect(await bal(U5)).toBeCloseTo(b0 + Math.round(8.25 * k3 * 100) / 100, 2);
    // mülk parası Hazine'ye gidip havuza geri satılır: kur neredeyse eski yerine döner
    expect(Math.abs((await kur()) - k3)).toBeLessThan(1);
    await expectErr(as(U4, `select buy_property('mutfak')`), /zaten bir sahibi/);
    await as(U5, `select buy_property('otopark')`);
    await expectErr(as(U5, `select buy_property('sigara')`), /En fazla 4/);
    await as(U5, `select upgrade_property('cay_ocagi')`); // 1250
    await as(U5, `select upgrade_property('cay_ocagi')`); // 1875
    expect(await one(`select level, invested::float from property_owners where property_id='cay_ocagi'`)).toEqual({ level: 2, invested: 56.25 });
    await expectErr(as(U4, `select upgrade_property('cay_ocagi')`), /senin değil/);
    // fakir kullanıcı alamaz
    await expectErr(as(U3, `select buy_property('patron')`), /Yetersiz/);
    // sponsorluk
    await as(U4, 'select buy_sponsorship($1)', [P['Okan']]);
    await expectErr(as(U5, 'select buy_sponsorship($1)', [P['Okan']]), /zaten bir sponsoru/);
    // admin kira çarpanı
    await expectErr(as(U2, 'select admin_set_rent_multiplier(2)'), /sadece admin/);
    await as(A, 'select admin_set_rent_multiplier(1.5)');

    // maç oynanır ve onaylanır → kiralar ve sponsor geliri
    const M10 = await createMatch(A, { AF: P['Okan'], AK: P['Caner'], BF: P['Burak'], BK: P['Tolga'] });
    await as(U2, 'select start_match($1)', [M10]);
    await as(U2, 'select (record_goal($1,$2,$3,null)).id', [M10, randomUUID(), P['Okan']]);
    await as(U2, 'select finish_early($1)', [M10]);
    await as(U2, 'select submit_match($1)', [M10]);
    const before5 = await bal(U5), before4 = await bal(U4);
    await voteAll(M10);
    const kM = await kur();
    await as(A, 'select approve_match($1,false,null)', [M10]);
    const expected5 = (rent(25, 2, true, 1.5) + rent(28, 0, true, 1.5) + rent(31, 0, true, 1.5) + rent(15, 0, false, 1.5)) * kM / 100 * 0.9; // %10 stopaj
    expect(await bal(U5)).toBeCloseTo(before5 + expected5, 0);
    const t5 = await one(`select amount::float a, note from transactions where user_id=$1 and kind='rent' and match_id=$2`, [U5, M10]);
    expect(t5.note).toBe('Emlak kirası (4 mülk)');
    // Tolga (U4) maçta Kırmızı'da oynadı ve kaybetti (10 ödül); sponsoru olduğu Okan kazandı → 60 × 1,5
    expect(await bal(U4)).toBeCloseTo(before4 + 10 + 90, 2);
    // satış: harcanan doların %70'i dolar olarak
    const bs = await usd(U5);
    await as(U5, `select sell_property('cay_ocagi')`);
    expect(await usd(U5)).toBeCloseTo(bs + 39.38, 2);
    expect(await one(`select count(*)::int c from property_owners where property_id='cay_ocagi'`)).toEqual({ c: 0 });
    // reddedilen maça kira yok
    const M11 = await createMatch(A, { AF: P['Okan'], AK: P['Caner'], BF: P['Burak'], BK: P['Tolga'] });
    await as(U2, 'select start_match($1)', [M11]);
    await as(U2, 'select finish_early($1)', [M11]);
    await as(A, 'select reject_match($1, null)', [M11]);
    expect((await one(`select count(*)::int c from transactions where match_id=$1 and kind in ('rent','sponsor')`, [M11])).c).toBe(0);
    // doğrudan yazma yok
    await expectErr(as(U5, `insert into property_owners (property_id, user_id, invested) values ('patron', $1, 1)`, [U5]), /permission denied/);
    await as(A, 'select admin_set_rent_multiplier(1)');
  });

  it('futbol bülteni: oran yazımı, kombine kupon, sonuçlandırma, erteleme', async () => {
    const soon = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
    const ev = (id: string, h: number, home: string, away: string, o: number[]) => ({
      ...toEventRow({ id, sport_key: 'soccer_epl', commence_time: soon(h), home_team: home, away_team: away, bookmakers: [] }),
      odds_home: o[0], odds_draw: o[1], odds_away: o[2], odds_over: o[3], odds_under: o[4], bookmakers: 3,
    });
    const rows = [ev('e1', 5, 'Arsenal', 'Chelsea', [1.85, 3.6, 4.2, 1.7, 2.1]), ev('e2', 6, 'Liverpool', 'Everton', [1.3, 5.5, 9.5, 1.45, 2.65]),
      ev('e3', 7, 'Spurs', 'Leeds', [2.05, 3.4, 3.5, 1.9, 1.9])];
    // kullanıcı oran yazamaz, servis yazar
    await expectErr(as(U2, 'select svc_sports_upsert($1)', [JSON.stringify(rows)]), /permission denied/);
    expect((await as('service', 'select svc_sports_upsert($1) n', [JSON.stringify(rows)]))[0].n).toBe(3);
    expect(await as(U2, 'select count(*)::int c from sports_events')).toEqual([{ c: 3 }]);

    const legs = (l: [string, PickCode, number][]) => JSON.stringify(l.map(([event_id, pick, odds]) => ({ event_id, pick, odds })));
    // kurallar
    await expectErr(as(U2, 'select place_sports_coupon(1, $1)', [legs([['e1', '1', 1.85]])]), /En az bahis/);
    await expectErr(as(U2, 'select place_sports_coupon(10, $1)', [legs([])]), /en az bir maç/);
    await expectErr(as(U2, 'select place_sports_coupon(10, $1)', [legs([['e1', '1', 1.85], ['e1', 'O', 1.7]])]), /bir kez/);
    await expectErr(as(U2, 'select place_sports_coupon(10, $1)', [legs([['e1', '1', 1.9]])]), /Oranlar güncellendi/);
    await expectErr(as(U2, 'select place_sports_coupon(300.01, $1)', [legs([['e1', '1', 1.85]])]), /en fazla 300 coin/);
    expect(await one(`select count(*)::int c from sports_coupons`)).toEqual({ c: 0 }); // hatalı kupon iz bırakmaz

    // maç başı risk sınırı: kasa sermayesinin %0,2'si (~100 coin) → 1,85 oranla 100 coin'lik kupon (185) reddedilir
    await as(A, 'select admin_set_sports_risk(0.002, 0.3)');
    await expectErr(as(U3, 'select place_sports_coupon(100, $1)', [legs([['e1', '1', 1.85]])]), /Arsenal - Chelsea maçı için risk limitini/);
    // karşı seçeneklere yatan para kasada kalır: X'e 20 (72) ve 1'e 20 (37) → en kötü sonuç beraberlik: 72 − 20 = 52
    await as(U3, 'select place_sports_coupon(20, $1)', [legs([['e1', 'X', 3.6]])]);
    await as(U3, 'select place_sports_coupon(20, $1)', [legs([['e1', '1', 1.85]])]);
    expect(Number((await one(`select private.sports_event_exposure('e1') x`)).x)).toBeCloseTo(Math.max(72 - 20, 37 - 20), 2);
    await expectErr(as(U2, 'select admin_set_sports_risk(0.1, 0.3)'), /sadece admin/);
    await as(A, 'select admin_set_sports_risk(0.1, 0.3)');
    await admin.query(`delete from sports_coupons where user_id=$1`, [U3]); // testin geri kalanı için temizlik (bakiye kontrolü U3'te yapılmıyor)

    const b2 = await bal(U2);
    const c1 = (await as(U2, 'select place_sports_coupon(10, $1) r', [legs([['e1', '1', 1.85], ['e2', 'O', 1.45], ['e3', 'X', 3.4]])]))[0].r;
    expect(Number(c1.odds)).toBe(couponOdds([1.85, 1.45, 3.4]));
    expect(await bal(U2)).toBeCloseTo(b2 - 10, 2);
    const c2 = (await as(U3, 'select place_sports_coupon(20, $1) r', [legs([['e1', '2', 4.2]])]))[0].r;
    const c3 = (await as(U4, 'select place_sports_coupon(7.5, $1) r', [legs([['e1', '1', 1.85], ['e3', 'U', 1.9]])]))[0].r;

    // maç başladıktan sonra kupon yok, oran değişmez
    await admin.query(`update sports_events set commence_time = now() - interval '3 hours' where id in ('e1','e2')`);
    await expectErr(as(U5, 'select place_sports_coupon(5, $1)', [legs([['e1', '1', 1.85]])]), /başladı/);
    await as('service', 'select svc_sports_upsert($1)', [JSON.stringify([{ ...rows[0], odds_home: 9 }])]);
    expect(Number((await one(`select odds_home from sports_events where id='e1'`)).odds_home)).toBe(1.85);
    expect((await as('service', 'select svc_sports_pending_leagues() l'))[0].l).toEqual(['soccer_epl']);

    // e1 2-1 bitti, e2 1-1 (üst kaybetti); e3 henüz oynanmadı
    await as('service', 'select svc_sports_results($1)', [JSON.stringify([{ id: 'e1', home_score: 2, away_score: 1 }, { id: 'e2', home_score: 1, away_score: 1 }])]);
    const st = async (id: string) => one(`select status, payout::float p from sports_coupons where id=$1`, [id]);
    expect(await st(c1.coupon_id)).toEqual({ status: 'lost', p: 0 }); // tek maç kuponu yakar
    expect(await st(c2.coupon_id)).toEqual({ status: 'lost', p: 0 });
    expect((await st(c3.coupon_id)).status).toBe('open');
    // e3 ertelendi: 3 gün geçti → oran 1 sayılır, kalan maç kazandıysa kazanır
    await admin.query(`update sports_events set commence_time = now() - interval '4 days' where id = 'e3'`);
    const b4 = await bal(U4);
    await as('service', 'select svc_sports_results($1)', ['[]']);
    expect(await st(c3.coupon_id)).toEqual({ status: 'won', p: 13.88 }); // 7,5 × 1,85
    const net = 13.88 - Math.round((13.88 - 7.5) * 0.1 * 100) / 100; // %10 stopaj kârdan
    expect(await bal(U4)).toBeCloseTo(b4 + net, 2);
    expect((await one(`select amount::float a from transactions where user_id=$1 and kind='tax' order by id desc limit 1`, [U4])).a).toBeCloseTo(-0.64, 2);
    // ikinci çalıştırma çift ödeme yapmaz
    await as('service', 'select svc_sports_results($1)', ['[]']);
    expect(await bal(U4)).toBeCloseTo(b4 + net, 2);

    // tamamı ertelenen kupon iade edilir
    await as('service', 'select svc_sports_upsert($1)', [JSON.stringify([ev('e4', 2, 'Milan', 'Inter', [2.5, 3.2, 2.8, 1.8, 2])])]);
    const b5 = await bal(U5);
    const c4 = (await as(U5, 'select place_sports_coupon(5, $1) r', [legs([['e4', '2', 2.8]])]))[0].r;
    await admin.query(`update sports_events set commence_time = now() - interval '4 days' where id = 'e4'`);
    await as('service', 'select svc_sports_results($1)', ['[]']);
    expect(await st(c4.coupon_id)).toEqual({ status: 'void', p: 5 });
    expect(await bal(U5)).toBeCloseTo(b5, 2);

    // TS ve SQL sonuç kuralı birebir aynı
    for (const pick of ['1', 'X', '2', 'O', 'U'] as PickCode[])
      for (let h = 0; h <= 4; h++)
        for (let a = 0; a <= 4; a++) {
          const r = (await one('select sports_pick_result($1,$2,$3) r', [pick, h, a])).r;
          expect(r).toBe(pickResult(pick, h, a));
        }
    // tam çarpım: 12 maçlık kupon kayma yapmaz
    const many = [1.11, 1.23, 1.37, 1.49, 1.51, 1.67, 1.73, 1.89, 1.91, 2.03, 1.07, 1.19];
    expect(Number((await one('select round(mul(x), 2) r from unnest($1::numeric[]) x', [many])).r)).toBe(couponOdds(many));
    // admin lig seçimi
    await expectErr(as(U2, `select admin_set_sports_leagues('{soccer_epl}')`), /sadece admin/);
    await as(A, `select admin_set_sports_leagues('{soccer_epl,soccer_turkey_super_league}')`);
    expect((await one(`select value from app_settings where key='sports_leagues'`)).value).toEqual(['soccer_epl', 'soccer_turkey_super_league']);
  });

  it('banka: kredi, maç başı taksit, gecikme ve el koyma, mevduat, transfer', async () => {
    const playMatch = async () => {
      const M = await createMatch(A, { AF: P['Okan'], AK: P['Caner'], BF: P['Burak'], BK: P['Tolga'] });
      await as(U2, 'select start_match($1)', [M]);
      await as(U2, 'select finish_early($1)', [M]);
      await as(U2, 'select submit_match($1)', [M]);
      await voteAll(M);
      await as(A, 'select approve_match($1,false,null)', [M]);
      return M;
    };
    const loan = async (u: string) => one(`select * from loans where user_id=$1 order by created_at desc limit 1`, [u]);
    const score = async (u: string) => (await one(`select credit_score from bank_accounts where user_id=$1`, [u])).credit_score;

    // teklif: Sefa'nın mülkleri teminat
    const assets = Math.round(Number((await one(`select coalesce(sum(invested),0) s from property_owners where user_id=$1`, [U5])).s) * (await kur()) * 100) / 100
      + Number((await one(`select coalesce(sum(price),0) s from sponsorships where user_id=$1`, [U5])).s);
    const q = (await as(U5, 'select bank_quote() q'))[0].q;
    expect(q).toMatchObject({ score: 600, tier: 'C', limit: Math.floor((500 + assets * 0.5) / 10) * 10 });
    expect(Number(q.rate)).toBe(0.01);
    expect(tierOf(600).tier).toBe('C');

    await expectErr(as(U5, 'select take_loan(20, 10)'), /En az 50/);
    await expectErr(as(U5, 'select take_loan(100, 15)'), /Vade/);
    await expectErr(as(U5, 'select take_loan($1, 10)', [q.limit + 10]), /Limitiniz/);
    // Sefa'nın bütün parasını sıfırla ki taksit ödeyemesin
    await as(A, 'select admin_adjust_balance($1, $2, $3)', [U5, -(await bal(U5)), 'test']);
    // açık maç varken kredi yok
    const Mo = await createMatch(A, { AF: P['Okan'], AK: P['Caner'], BF: P['Burak'], BK: P['Tolga'] });
    await expectErr(as(U5, 'select take_loan(1000, 10)'), /Açık veya oynanan bir maç/);
    await as(U2, 'select start_match($1)', [Mo]);
    await expectErr(as(U5, 'select take_loan(1000, 10)'), /Açık veya oynanan bir maç/);
    await as(U2, 'select finish_early($1)', [Mo]);
    await as(A, 'select reject_match($1, null)', [Mo]);
    await as(U5, 'select take_loan(1000, 10)');
    await expectErr(as(U5, 'select take_loan(100, 10)'), /mevcut krediyi/);
    const l0 = await loan(U5);
    expect(Number(l0.installment)).toBe(installment(1000, 0.01, 10));
    expect(await bal(U5)).toBe(1000);

    // 400 mevduata yatır, 600 başkasına gönder (borç 1000: bakiye+mevduat 1000 kalmalı → engellenir)
    await as(U5, 'select bank_deposit(400)');
    await expectErr(as(U5, 'select transfer_coins($1, 10, null)', [U4]), /Kredi borcun var/);
    // kalan 600 bakiyeyi kupon vb. ile harcamış gibi düş
    await as(A, 'select admin_adjust_balance($1, -600, $2)', [U5, 'harcadı']);

    // 1. maç: Sefa oynamıyor ama taksit öder; bakiye 0 → mevduattan alınır
    const dep0 = Number((await one(`select deposit from bank_accounts where user_id=$1`, [U5])).deposit);
    const M1b = await playMatch();
    const rentIn = Number((await one(`select coalesce(sum(amount),0) s from transactions where user_id=$1 and match_id=$2 and kind in ('rent','sponsor','tax')`, [U5, M1b])).s);
    expect(rentIn).toBeGreaterThan(0); // kira önce gelir, taksite o da kullanılır
    let l = await loan(U5);
    const int1 = Math.round(1000 * 0.01 * 100) / 100;
    expect(Number(l.interest_total)).toBe(int1);
    expect(Number(l.outstanding)).toBeCloseTo(1000 + int1 - Number(l0.installment), 2);
    expect(Number(l.arrears)).toBe(0);
    expect(l.status).toBe('active');
    expect(await score(U5)).toBe(604);
    const dep1 = Number((await one(`select deposit from bank_accounts where user_id=$1`, [U5])).deposit);
    expect(dep1).toBeCloseTo(dep0 + Math.round(dep0 * 0.001 * 100) / 100 - Math.max(0, Number(l0.installment) - rentIn), 2);

    // mevduatı tamamen çek ve harca → 3 maç taksit ödenemez → temerrüt, el koyma
    await as(U5, 'select bank_withdraw($1)', [dep1]);
    await as(A, 'select admin_adjust_balance($1, $2, $3)', [U5, -(await bal(U5)), 'harcadı']);
    await playMatch();
    l = await loan(U5);
    expect(l.missed).toBe(1);
    expect(await score(U5)).toBe(564);
    await playMatch();
    expect((await loan(U5)).missed).toBe(2);
    const owned0 = (await one(`select count(*)::int c from property_owners where user_id=$1`, [U5])).c;
    await playMatch();
    l = await loan(U5);
    // en ucuz mülke el konuldu, gecikme kapandı → kredi yine aktif ama not düştü
    expect((await one(`select count(*)::int c from property_owners where user_id=$1`, [U5])).c).toBe(owned0 - 1);
    expect(await one(`select note from transactions where user_id=$1 and kind='property' order by id desc limit 1`, [U5])).toEqual({ note: 'Banka el koydu: Otopark satıldı' });
    expect(Number(l.arrears)).toBe(0);
    expect(l.status).toBe('active');
    expect(await score(U5)).toBe(564 - 40 - 40 - 100);

    // temerrüt kısıtları: mülk yokken ödenemezse temerrütte kalır
    await as(A, `update property_owners set user_id = $1 where user_id = $2`, [U4, U5]).catch(() => null);
    await admin.query(`update property_owners set user_id = $1 where user_id = $2`, [U4, U5]);
    await admin.query(`delete from sponsorships where user_id = $1`, [U5]);
    await as(A, 'select admin_adjust_balance($1, $2, $3)', [U5, -(await bal(U5)), 'harcadı']);
    await admin.query(`update loans set missed = 2 where id = $1`, [l.id]);
    await playMatch();
    l = await loan(U5);
    expect(l.status).toBe('default');
    expect(Number(l.arrears)).toBeGreaterThan(0);
    await as(A, 'select admin_adjust_balance($1, 50, $2)', [U5, 'test']);
    await expectErr(as(U5, 'select bank_deposit(10)'), /gecikmede/);
    await expectErr(as(U5, 'select transfer_coins($1, 10, null)', [U4]), /gecikmede/);
    const lb = (await as(U2, 'select user_id, in_default, net_worth from get_leaderboard()')).find((r: any) => r.user_id === U5);
    expect(lb.in_default).toBe(true);
    expect(Number(lb.net_worth)).toBeCloseTo(50 - Number(l.outstanding), 2);
    // gecikmeyi ödeyince temerrütten çıkar
    await as(A, 'select admin_adjust_balance($1, 5000, $2)', [U5, 'test']);
    await expectErr(as(U5, `select buy_property('sigara')`), /gecikmede/);
    await as(U5, 'select repay_loan($1)', [Number(l.arrears)]);
    expect((await loan(U5)).status).toBe('active');
    // tamamını öde → kapanır (gecikme yaşadığı için bonus yok)
    const sc = await score(U5);
    await as(U5, 'select repay_loan(99999)');
    expect((await loan(U5))).toMatchObject({ status: 'closed', outstanding: '0.00' });
    expect(await score(U5)).toBe(sc);

    // transfer
    const b2 = await bal(U2), b3 = await bal(U3);
    await expectErr(as(U2, 'select transfer_coins($1, 10, null)', [U2]), /Kendinize/);
    await expectErr(as(U2, 'select transfer_coins($1, 0.5, null)', [U3]), /En az 1/);
    await expectErr(as(U2, 'select transfer_coins($1, 10, null)', [PEND]), /bulunamadı/);
    await expectErr(as(U2, 'select transfer_coins($1, $2, null)', [U3, b2 + 1]), /Yetersiz/);
    await as(U2, 'select transfer_coins($1, 12.5, $2)', [U3, 'çay parası']);
    expect(await bal(U2)).toBeCloseTo(b2 - 12.5, 2);
    expect(await bal(U3)).toBeCloseTo(b3 + 12.5, 2);
    expect(await one(`select note from transactions where user_id=$1 order by id desc limit 1`, [U3])).toEqual({ note: 'Caner gönderdi: çay parası' });
    // başkasının kredisini/hesabını göremez
    expect(await as(U2, 'select * from loans')).toHaveLength(0);
    // admin ayarı
    await expectErr(as(U2, `select admin_set_bank('{"loan_rate":0.02}')`), /sadece admin/);
    await as(A, `select admin_set_bank('{"loan_rate":0.02}')`);
    expect(Number((await as(U3, 'select bank_quote() q'))[0].q.rate)).toBe(0.02);
    await as(A, `select admin_set_bank('{"loan_rate":0.01}')`);
    // kasa özeti
    const h = (await as(A, 'select admin_house_stats() h'))[0].h;
    expect(Number(h.loan_interest)).toBeGreaterThan(0);
    // defter: her bakiye = hareketlerin toplamı
    const bad = await admin.query(`select p.id from profiles p left join transactions t on t.user_id=p.id group by p.id having p.balance <> coalesce(sum(t.amount),0)`);
    expect(bad.rows).toEqual([]);
  });

  it('kombine kupon: teklifle açılır, kurallar, sonuçlanma', async () => {
    const M = await createMatch(A, { AF: P['Okan'], AK: P['Caner'], BF: P['Burak'], BK: P['Tolga'] });
    const ouCode = (await one(`select code from markets where match_id=$1 and code like 'ou\_%' order by code limit 1`, [M])).code;
    const ms1 = await sel(M, 'ms', '1'), ms2 = await sel(M, 'ms', '2'), msX = await sel(M, 'ms', 'X');
    const over = await sel(M, ouCode, 'O'), under = await sel(M, ouCode, 'U');
    const x2 = await sel(M, 'dc', 'X2'), htX = await sel(M, 'ht', 'X');
    const quote = async (u: string, legs: string[], odds: number) => {
      const key = (await one(`select string_agg(x::text, ',' order by x::text collate "C") k from unnest($1::uuid[]) x`, [legs])).k;
      await admin.query(`insert into combo_quotes (user_id, match_id, legs_key, legs, prob, odds) values ($1,$2,$3,$4,0.3,$5)
        on conflict (user_id, match_id, legs_key) do update set odds = excluded.odds, created_at = now()`, [u, M, key, legs, odds]);
    };
    const place = (u: string, legs: string[], stake: number, odds: number) => as(u, 'select place_combo($1,$2,$3,$4) r', [M, legs, stake, odds]);

    await expectErr(place(U5, [ms1.id, over.id], 10, 3.1), /oranı bulunamadı/);
    await quote(U5, [over.id, ms1.id], 3.1); // sıra önemli değil
    await expectErr(place(U5, [ms1.id, over.id], 10, 3.2), /Oran değişti/);
    await expectErr(place(U5, [ms1.id], 10, 3.1), /2 ile 6/);
    await expectErr(place(U5, [ms1.id, ms2.id], 10, 3.1), /Aynı bahis türünden/);
    await expectErr(place(U5, [ms1.id, over.id], 1, 3.1), /En az bahis/);
    // maçtaki oyuncu (Caner, Mavi) rakip galibiyeti içeren kombine yapamaz
    await quote(U2, [ms2.id, under.id], 4);
    await expectErr(place(U2, [ms2.id, under.id], 10, 4), /kendi lehinize/);
    // eski teklif geçersiz (Burak, Kırmızı: kendi lehine kombine serbest)
    await quote(U3, [ms2.id, x2.id], 4);
    await admin.query(`update combo_quotes set created_at = now() - interval '20 minutes' where user_id=$1`, [U3]);
    await expectErr(place(U3, [ms2.id, x2.id], 10, 4), /oranı bulunamadı/);
    await quote(U3, [ms2.id, x2.id], 4);
    await quote(U4, [msX.id, htX.id], 9.5);

    const b5 = await bal(U5);
    const r = (await place(U5, [ms1.id, over.id], 10, 3.1))[0].r;
    expect(Number(r.odds)).toBe(3.1);
    expect(await bal(U5)).toBeCloseTo(b5 - 10, 2);
    expect(await one(`select legs, selection_id, odds::float from bets where id=$1`, [r.bet_id])).toMatchObject({ legs: [ms1.id, over.id], selection_id: ms1.id, odds: 3.1 });
    await place(U3, [ms2.id, x2.id], 20, 4);
    await place(U4, [msX.id, htX.id], 5, 9.5);

    // oyna: 2-1 Mavi kazanır (ilk yarı son topu + ikinci yarı)
    await as(U2, 'select start_match($1)', [M]);
    await admin.query(`update matches set clock_remaining_ms = 0, clock_updated_at = now() - interval '1 hour', last_ball = true where id=$1`, [M]);
    await as(U2, 'select (record_goal($1,$2,$3,null)).id', [M, randomUUID(), P['Okan']]);
    await as(U2, 'select finish_early($1)', [M]);
    await as(U2, 'select submit_match($1)', [M]);
    await voteAll(M);
    await as(A, 'select approve_match($1,false,null)', [M]);
    const res = Object.fromEntries((await admin.query(`select id, result from selections where match_id=$1`, [M])).rows.map((x) => [x.id, x.result]));
    const expectStatus = (legs: string[]) => (legs.some((l) => res[l] === 'lost') ? 'lost' : legs.some((l) => res[l] === 'void') ? 'void' : 'won');
    for (const b of (await admin.query(`select legs, status, stake::float, odds::float, payout::float from bets where match_id=$1`, [M])).rows) {
      expect(b.status).toBe(expectStatus(b.legs));
      expect(b.payout).toBeCloseTo(b.status === 'won' ? Math.round(b.stake * b.odds * 100) / 100 : b.status === 'void' ? b.stake : 0, 2);
    }
    expect(res[ms1.id]).toBe('won'); // 1-0 Mavi
    const bad = await admin.query(`select p.id from profiles p left join transactions t on t.user_id=p.id group by p.id having p.balance <> coalesce(sum(t.amount),0)`);
    expect(bad.rows).toEqual([]);
  });

  it('emlak genişlemesi: 36 mülk, kat ödülü, tapu satışı', async () => {
    const props = (await admin.query(`select id, grp, price::float from properties order by sort`)).rows;
    expect(props).toHaveLength(36);
    expect(props.find((p) => p.id === 'teras_kafe').price).toBe(2 * 125);
    expect(props.at(-1).price).toBeGreaterThan(props.at(-4).price * 1.3);
    // fiyatlar sıra boyunca artar
    for (let i = 1; i < props.length; i++) expect(props[i].price).toBeGreaterThanOrEqual(props[i - 1].price);

    // kat tamamlama ödülü: bir kez
    await giveUsd(U3, 2000);
    const before = await usd(U3), cb = await bal(U3);
    await as(U3, 'select buy_property($1)', ['teras_kafe']);
    await as(U3, 'select buy_property($1)', ['seyir_terasi']);
    const kb = await kur();
    await as(U3, 'select buy_property($1)', ['cati_bahcesi']);
    const total = 250 + 285 + 325;
    expect(await usd(U3)).toBeCloseTo(before - total, 2);
    const bonus = Math.round(total * 0.1 * kb * 100) / 100;
    expect(await one(`select amount::float a from group_bonuses where user_id=$1 and grp='teras'`, [U3])).toEqual({ a: bonus });
    expect(await bal(U3)).toBeCloseTo(cb + bonus, 2);
    await as(U3, `select sell_property('cati_bahcesi')`);
    const b2 = await usd(U3), c2 = await bal(U3);
    await as(U3, `select buy_property('cati_bahcesi')`);
    expect(await usd(U3)).toBeCloseTo(b2 - 325, 2);
    expect(await bal(U3)).toBe(c2); // ikinci kez ödül yok

    // tapu: belirli kişiye teklif
    await expectErr(as(U2, `select offer_property('teras_kafe', null, 100)`), /senin değil/);
    await expectErr(as(U3, `select offer_property('teras_kafe', $1, 100)`, [U3]), /Kendine/);
    const off = (await as(U3, `select offer_property('teras_kafe', $1, 200) id`, [U2]))[0].id;
    expect(await as(U4, `select id from property_offers where status='open'`)).toHaveLength(0); // özel teklif görünmez
    await expectErr(as(U4, 'select accept_offer($1, 200)', [off]), /sana yapılmadı/);
    await expectErr(as(U2, 'select accept_offer($1, 190)', [off]), /Fiyat değişti/);
    await expectErr(as(U2, 'select accept_offer($1, 200)', [off]), /Yetersiz dolar/);
    await giveUsd(U2, 300);
    const s3 = await usd(U3), s2 = await usd(U2);
    await as(U2, 'select accept_offer($1, 200)', [off]);
    expect(await one(`select user_id, invested::float i from property_owners where property_id='teras_kafe'`)).toEqual({ user_id: U2, i: 200 });
    expect(await usd(U3)).toBeCloseTo(s3 + 200, 2);
    expect(await usd(U2)).toBeCloseTo(s2 - 200, 2);
    expect((await one(`select status from property_offers where id=$1`, [off])).status).toBe('accepted');
    await expectErr(as(U2, 'select accept_offer($1, 200)', [off]), /geçerli değil/);

    // herkese açık teklif; satıcı bankaya satınca teklif kapanır
    const pub = (await as(U3, `select offer_property('seyir_terasi', null, 50) id`))[0].id;
    expect((await as(U4, `select id from property_offers where status='open'`)).map((r: any) => r.id)).toEqual([pub]);
    await as(U3, `select sell_property('seyir_terasi')`);
    expect((await one(`select status from property_offers where id=$1`, [pub])).status).toBe('cancelled');
    // satıcı iptal, alıcı reddeder
    const o2 = (await as(U3, `select offer_property('cati_bahcesi', $1, 10) id`, [U4]))[0].id;
    await as(U4, 'select cancel_offer($1)', [o2]);
    expect((await one(`select status from property_offers where id=$1`, [o2])).status).toBe('declined');
    const o3 = (await as(U3, `select offer_property('cati_bahcesi', null, 10) id`))[0].id;
    await expectErr(as(U4, 'select cancel_offer($1)', [o3]), /sana ait değil/);
    await as(U3, 'select cancel_offer($1)', [o3]);
    expect((await one(`select status from property_offers where id=$1`, [o3])).status).toBe('cancelled');
    const bad = await admin.query(`select p.id from profiles p left join transactions t on t.user_id=p.id group by p.id having p.balance <> coalesce(sum(t.amount),0)`);
    expect(bad.rows).toEqual([]);
  });

  it('şike: oyuncu onayı, itirazla iptal, bildirim, admin kararı, ceza ve bahis yasağı', async () => {
    const lineup = { AF: P['Okan'], AK: P['Caner'], BF: P['Burak'], BK: P['Tolga'] };
    const finished = async () => {
      const M = await createMatch(A, lineup);
      const ms1 = await sel(M, 'ms', '1');
      await as(U5, 'select place_bet($1, 50)', [ms1.id]);
      await as(U2, 'select start_match($1)', [M]);
      await as(U2, 'select (record_goal($1,$2,$3,null)).id', [M, randomUUID(), P['Okan']]);
      await as(U2, 'select finish_early($1)', [M]);
      return M;
    };
    // 1) onaya gönderilmeden oylama yok; sadece maçtakiler oylar; onaylarken şike girilemez
    const M = await finished();
    await expectErr(as(U2, 'select vote_match($1, true)', [M]), /oylamaya açık değil/);
    await as(U2, 'select submit_match($1)', [M]);
    await expectErr(as(U5, 'select vote_match($1, true)', [M]), /Sadece maçta oynayanlar/);
    await expectErr(as(U2, 'select vote_match($1, true, $2)', [M, P['Burak']]), /Onaylarken şike/);
    await expectErr(as(U2, 'select vote_match($1, false, $2)', [M, P['Caner']]), /diğer oyunculardan/);
    // 2 onay + 1 itiraz: hâlâ 3. onay mümkün → bekler
    await as(A, 'select vote_match($1, true)', [M]);
    await as(U3, 'select vote_match($1, true)', [M]);
    const r1 = (await as(U4, 'select vote_match($1, false, $2, $3) r', [M, P['Burak'], 'bilerek kaçırdı']))[0].r;
    expect(r1).toMatchObject({ status: 'pending', approvals: 2, rejections: 1, needed: 3, voters: 4 });
    await expectErr(as(A, 'select approve_match($1,false,null)', [M]), /2\/3 onay, 1 itiraz/);
    // kupon yapan bildirir (oy sayılmaz), oyuncu olmayan ve kuponu olmayan bildiremez
    await as(U5, 'select report_fix($1, $2, $3)', [M, P['Burak'], 'çok bariz']);
    expect(await as(U2, 'select * from match_reports')).toHaveLength(0); // sadece admin ve bildiren görür
    expect(await as(A, 'select * from match_reports where match_id=$1', [M])).toHaveLength(1);
    // Caner fikrini değiştirip itiraz eder → 2 itiraz, 3 onay imkânsız → maç iptal, kuponlar iade
    const b5 = await bal(U5);
    const r2 = (await as(U2, 'select vote_match($1, false, null, $2) r', [M, 'skor yanlış']))[0].r;
    expect(r2.status).toBe('rejected');
    expect((await one('select status, bets_voided from matches where id=$1', [M]))).toEqual({ status: 'rejected', bets_voided: true });
    expect(await bal(U5)).toBeCloseTo(b5 + 50, 2);

    // 2) admin şike kararı (oylama bitmeden): iptal + iade + ceza; 2. kararda 3 maç bahis yasağı
    const rule = async () => {
      const Mx = await finished();
      await as(U2, 'select submit_match($1)', [Mx]);
      const bb = await bal(U3), b5x = await bal(U5);
      const r = (await as(A, 'select admin_rule_fix($1, $2, 1000, $3) r', [Mx, P['Burak'], 'kendi kalesine attı']))[0].r;
      expect(await bal(U5)).toBeCloseTo(b5x + 50, 2); // kupon iade
      expect(await bal(U3)).toBeCloseTo(bb - Math.min(1000, bb), 2);
      expect((await one('select status, decision_note from matches where id=$1', [Mx]))).toEqual({ status: 'rejected', decision_note: 'Şike: Burak · kendi kalesine attı' });
      return r;
    };
    await expectErr(as(U2, 'select admin_rule_fix($1, $2)', [M, P['Burak']]), /sadece admin/);
    await as(A, 'select admin_adjust_balance($1, 5000, $2)', [U3, 'test']);
    expect(await rule()).toMatchObject({ count: 1, bet_ban_matches: 0 });
    expect(await rule()).toMatchObject({ count: 2, bet_ban_matches: 3 });
    expect(await as(U2, 'select count(*)::int c from fix_rulings')).toEqual([{ c: 2 }]); // herkes görür
    // Burak'ın oynadığı sonraki 3 maç bahise kapalı, 4. açık
    for (let i = 0; i < 4; i++) {
      const Mi = await createMatch(A, lineup);
      const msx = await sel(Mi, 'ms', 'X');
      if (i < 3) {
        expect((await one('select no_bets from matches where id=$1', [Mi])).no_bets).toBe(true);
        await expectErr(as(U5, 'select place_bet($1, 10)', [msx.id]), /bahis kapalı/);
      } else {
        expect((await one('select no_bets from matches where id=$1', [Mi])).no_bets).toBe(false);
        await as(U5, 'select place_bet($1, 10)', [msx.id]);
      }
      await as(U2, 'select cancel_match($1)', [Mi]);
    }
    // Burak'ın oynamadığı maç etkilenmez
    expect((await one('select bet_ban_matches from players where id=$1', [P['Burak']])).bet_ban_matches).toBe(0);
    // admin "yine de onayla" ile oy beklemeden onaylayabilir
    const My = await finished();
    await as(U2, 'select submit_match($1)', [My]);
    await expectErr(as(U2, 'select admin_force_approve($1)', [My]), /sadece admin/);
    await as(A, 'select admin_force_approve($1)', [My]);
    expect((await one('select status from matches where id=$1', [My])).status).toBe('approved');
    const bad = await admin.query(`select p.id from profiles p left join transactions t on t.user_id=p.id group by p.id having p.balance <> coalesce(sum(t.amount),0)`);
    expect(bad.rows).toEqual([]);
  });

  it('iddaa kasası: para akışına göre oran, risk limiti, oran değişimi kontrolü', async () => {
    const M = await createMatch(A, { AF: P['Okan'], AK: P['Caner'], BF: P['Burak'], BK: P['Tolga'] });
    const get = async (id: string) => one('select odds::float o, base_odds::float b, prob from selections where id=$1', [id]);
    const s1 = await sel(M, 'ms', '1'), s2 = await sel(M, 'ms', '2'), sx = await sel(M, 'ms', 'X');
    const a1 = await get(s1.id);
    expect(a1.o).toBe(a1.b);
    await expectErr(as(U5, 'select place_bet($1, 10, $2)', [s1.id, a1.o + 0.01]), /Oran değişti/);
    await as(A, 'select admin_adjust_balance($1, 3000, $2)', [U5, 'test']);
    await as(U5, 'select place_bet($1, 400, $2)', [s1.id, a1.o]);
    const b1 = await get(s1.id), b2 = await get(s2.id), bx = await get(sx.id);
    // formül: taban · (K+S)/K · K·p / (K·p + S_i), K = 2000
    const K = 2000, f = (b: number, p: number, si: number, S: number) => Math.max(1.01, Math.min(b * 1.5, Math.floor(b * (K + S) / K * (K * p) / (K * p + si) * 100) / 100));
    expect(b1.o).toBeCloseTo(f(a1.b, a1.prob, 400, 400), 2);
    expect(b1.o).toBeLessThan(a1.o);
    expect(b2.o).toBeGreaterThan(b2.b);
    expect(bx.o).toBeGreaterThan(bx.b);
    // kupon alındığı oranla sabit kalır
    expect(Number((await one(`select odds from bets where user_id=$1 and selection_id=$2`, [U5, s1.id])).odds)).toBe(a1.o);
    // risk limiti: seçenek başına kasa sermayesinin %1'i
    await as(A, `select admin_set_bookmaker('{"sel_limit_pct": 0.01}')`);
    const cap = Number((await one(`select balance from system_accounts where code='kasa'`)).balance);
    const loss = (await one('select private.selection_loss($1)::float l', [s1.id])).l;
    const room = Math.floor((cap * 0.01 - loss) / (b1.o - 1));
    await expectErr(as(U5, 'select place_bet($1, 500, $2)', [s1.id, b1.o]), new RegExp(`en fazla ${room} coin`));
    await as(U5, 'select place_bet($1, $2, $3)', [s1.id, room, b1.o]);
    await expectErr(as(U5, 'select place_bet($1, 5)', [s1.id]), /limitini doldurdu|en fazla/);
    await as(A, `select admin_set_bookmaker('{"sel_limit_pct": 0.05}')`);
    await expectErr(as(U2, `select admin_set_bookmaker('{"max_stake": 10}')`), /sadece admin/);
    // kupon iptali: oranlar sonradan oynamadıysa serbest, oranlar tam eski haline döner
    const sb = sx;
    const ob = await get(sb.id), obN = await get(s2.id);
    const before = await bal(U5);
    await as(U5, 'select place_bet($1, 100)', [sb.id]);
    expect((await get(sb.id)).o).toBeLessThan(ob.o);
    const myB = await one(`select id from bets where user_id=$1 and selection_id=$2 and status='open'`, [U5, sb.id]);
    expect(Number((await as(U5, 'select cancel_bet($1) n', [myB.id]))[0].n)).toBe(before);
    expect(await bal(U5)).toBe(before);
    expect((await get(sb.id)).o).toBe(ob.o);
    expect((await get(s2.id)).o).toBe(obN.o);
    expect((await one('select status from bets where id=$1', [myB.id])).status).toBe('cancelled');
    await expectErr(as(U5, 'select cancel_bet($1)', [myB.id]), /iptal edilemez/);
    // manipülasyon: büyük bas, karşı taraftan şişmiş oranla al, ilkini iptal et → engellenir
    await as(U5, 'select place_bet($1, 100)', [sb.id]);
    const big = await one(`select id from bets where user_id=$1 and selection_id=$2 and status='open'`, [U5, sb.id]);
    await as(U5, 'select place_bet($1, 20)', [s2.id]);
    await expectErr(as(U5, 'select cancel_bet($1)', [big.id]), /sizden sonra kupon yapıldı/);
    // başkasının kuponu iptal edilemez
    await expectErr(as(U3, 'select cancel_bet($1)', [big.id]), /bulunamadı/);
    // iptal edilen kupon görev ilerlemesine sayılmaz
    const qn = (await one(`select private.quest_progress($1,'bet',(now() at time zone 'Europe/Istanbul')::date) n`, [U5])).n;
    expect(qn).toBe(Number((await one(`select count(*) from bets where user_id=$1 and status<>'cancelled' and created_at > now() - interval '1 day'`, [U5])).count));
    await as(A, 'select cancel_match($1)', [M]);
  });

  it('borsa: eğri fiyat, komisyon, sınır, maçta durdurma, maç sonrası değer, mum grafik', async () => {
    const area = (F: number, h: number, n: number) => Math.round(F * (0.6 * n + 0.4 * ((h + n) ** 2 - h ** 2) / 1000) * 100) / 100;
    const nPlayers = (await one('select count(*)::int c from players')).c;
    expect((await one(`select count(*)::int c from stocks where kind='player'`)).c).toBe(nPlayers);
    expect((await one(`select count(*)::int c from stocks where kind='company'`)).c).toBe(6);
    await as(A, 'select admin_adjust_balance($1, 20000, $2)', [U3, 'test']);
    const st = await one(`select fundamental::float f, held from stocks where id='IDDA'`);
    const c0 = await bal(U3);
    const q = (await as(U3, `select stock_quote('IDDA', 50) q`))[0].q;
    await expectErr(as(U3, `select buy_stock('IDDA', 50, $1)`, [Number(q.buy) - 1]), /Fiyat değişti/);
    await as(U3, `select buy_stock('IDDA', 50, $1)`, [q.buy]);
    const cost = area(st.f, st.held, 50);
    expect(await bal(U3)).toBeCloseTo(c0 - cost - Math.round(cost * 1) / 100, 1);
    expect((await one(`select held from stocks where id='IDDA'`)).held).toBe(st.held + 50);
    await expectErr(as(U3, `select buy_stock('IDDA', 151)`), /%20|200 lot/);
    // al-sat: sadece komisyon kadar kayıp, stopaj yok (kâr yok)
    const c1 = await bal(U3);
    await as(U3, `select buy_stock('LNGR', 20)`);
    await as(U3, `select sell_stock('LNGR', 20)`);
    expect(await bal(U3)).toBeLessThan(c1);
    expect(await bal(U3)).toBeGreaterThan(c1 - 0.03 * 20 * 60);
    await expectErr(as(U3, `select sell_stock('LNGR', 1)`), /Elinde 0 lot/);
    // oyuncu hissesi: maçtayken kapalı
    const okan = (await one('select id from stocks where player_id=$1', [P['Okan']])).id;
    await as(U3, 'select buy_stock($1, 10)', [okan]);
    const M = await createMatch(A, { AF: P['Okan'], AK: P['Caner'], BF: P['Burak'], BK: P['Tolga'] });
    await expectErr(as(U3, 'select buy_stock($1, 1)', [okan]), /maçta/);
    await expectErr(as(U3, 'select sell_stock($1, 1)', [okan]), /maçta/);
    const f0 = Number((await one('select fundamental from stocks where id=$1', [okan])).fundamental);
    const burak = (await one('select id from stocks where player_id=$1', [P['Burak']])).id;
    const fb0 = Number((await one('select fundamental from stocks where id=$1', [burak])).fundamental);
    await as(U2, 'select start_match($1)', [M]);
    await as(U2, 'select (record_goal($1,$2,$3,null)).id', [M, randomUUID(), P['Okan']]);
    await as(U2, 'select finish_early($1)', [M]);
    await as(U2, 'select submit_match($1)', [M]);
    await voteAll(M);
    await as(A, 'select approve_match($1,false,null)', [M]);
    expect(Number((await one('select fundamental from stocks where id=$1', [okan])).fundamental)).toBeCloseTo(f0 * 1.04 * 1.01, 3);
    expect((await one(`select note from stock_prices where stock_id=$1 and kind='match' and match_id=$2`, [okan, M])).note).toBe('Galibiyet, 1 gol');
    expect(Number((await one('select fundamental from stocks where id=$1', [burak])).fundamental)).toBeCloseTo(fb0 * 0.97, 3);
    // kârlı satış → stopaj
    const r = (await as(U3, 'select sell_stock($1, 10) r', [okan]))[0].r;
    // 300+ kuralları: fiyat 300'ü bir kez geçince kalıcı
    const held = (await one('select held from stocks where id=$1', [okan])).held;
    await admin.query('update stocks set fundamental = $2 where id = $1', [okan, 310 / (0.6 + 0.8 * held / 1000)]);
    await admin.query(`select private.stock_log($1, 'admin')`, [okan]);
    expect(await one('select premium, description from stocks where id=$1', [okan])).toMatchObject({ premium: true, description: expect.stringContaining('kaleden') });
    await admin.query('update stocks set fundamental = $2 where id = $1', [okan, 250 / (0.6 + 0.8 * held / 1000)]);
    await admin.query(`select private.stock_log($1, 'admin')`, [okan]);
    expect((await one('select premium from stocks where id=$1', [okan])).premium).toBe(true); // 300 altında da geçerli
    const pm = async (lineup: { AF: string; AK: string; BF: string; BK: string }, goals: [string, number | null][]) => {
      const M2 = await createMatch(A, lineup);
      await as(U2, 'select start_match($1)', [M2]);
      for (const [pl] of goals) await as(U2, 'select (record_goal($1,$2,$3,null)).id', [M2, randomUUID(), pl]);
      await as(U2, 'select finish_early($1)', [M2]);
      await as(U2, 'select submit_match($1)', [M2]);
      await voteAll(M2);
      await as(A, 'select approve_match($1,false,null)', [M2]);
      return M2;
    };
    const F = async () => Number((await one('select fundamental from stocks where id=$1', [okan])).fundamental);
    await admin.query('update stocks set day = null where id = $1', [okan]);
    let fa = await F();
    // Okan kalede: 1 gol attı, takım kazandı, 1 gol yedi → +3 +1,5 −0,25 = +%4,25
    let Mx = await pm({ AF: P['Caner'], AK: P['Okan'], BF: P['Burak'], BK: P['Tolga'] }, [[P['Okan'], null], [P['Caner'], null], [P['Burak'], null]]);
    expect(await F()).toBeCloseTo(fa * 1.0425, 3);
    expect((await one(`select note from stock_prices where stock_id=$1 and match_id=$2`, [okan, Mx])).note).toBe('Galibiyet, kaleden 1 gol, takım 1 gol yedi');
    // Okan forvette: 2 gol attı, kaybetti (2-3) → −4 +1 −0,75 = −%3,75
    fa = await F();
    await pm({ AF: P['Okan'], AK: P['Caner'], BF: P['Burak'], BK: P['Tolga'] }, [[P['Okan'], null], [P['Okan'], null], [P['Burak'], null], [P['Burak'], null], [P['Tolga'], null]]);
    expect(await F()).toBeCloseTo(fa * (1 - 0.0375), 3);
    // günlük +%10 sınırı (gün başındaki değere göre)
    const dayF = Number((await one('select day_f from stocks where id=$1', [okan])).day_f);
    for (let i = 0; i < 4; i++)
      await pm({ AF: P['Caner'], AK: P['Okan'], BF: P['Burak'], BK: P['Tolga'] }, [[P['Okan'], null], [P['Okan'], null], [P['Okan'], null]]);
    expect(await F()).toBeCloseTo(dayF * 1.1, 3);
    // 300'ün altındaki diğer oyuncular eski kurallarla
    expect((await one('select premium from stocks where player_id=$1', [P['Burak']])).premium).toBe(false);
    expect(Number(r.profit)).toBeGreaterThan(0);
    expect(Number(r.tax)).toBeCloseTo(Math.round(Number(r.profit) * 10) / 100, 2);
    // mum grafik
    const candles = await as(U2, `select * from stock_candles($1, 'hour', 50)`, [okan]);
    expect(candles.length).toBeGreaterThan(0);
    expect(Number(candles.at(-1).h)).toBeGreaterThanOrEqual(Number(candles.at(-1).l));
    expect(candles.reduce((a: number, c: any) => a + c.matches, 0)).toBeGreaterThanOrEqual(1);
    // günlük mumlar: açılış önceki kapanış, hacim işlem gören lot
    const daily = await as(U2, 'select * from stock_candles_daily($1, 30)', ['IDDA']);
    expect(daily.length).toBeGreaterThan(0);
    const lastD = daily.at(-1);
    expect(Number(lastD.h)).toBeGreaterThanOrEqual(Math.max(Number(lastD.o), Number(lastD.c)));
    expect(lastD.volume).toBe((await one(`select sum(shares)::int s from stock_trades where stock_id='IDDA'`)).s);
    // şirket haberi
    await admin.query('select private.snapshot_today()');
    expect((await one(`select count(*)::int c from stock_news`)).c).toBe(6);
    const board = await as(U3, 'select * from stock_board()');
    expect(board.find((b: any) => b.id === 'IDDA').my_shares).toBe(50);
    await expectErr(as(U3, `insert into stock_holdings (user_id, stock_id, shares, cost) values ($1, 'TEKN', 1, 0)`, [U3]), /permission denied/);
  });

  it('günlük görevler ve maç ücreti ayarı', async () => {
    let claimed = 0;
    for (const u of [U2, U3, U4, U5]) {
      const qs = await as(u, 'select * from my_quests()');
      expect(qs).toHaveLength(3);
      expect(await as(u, 'select * from my_quests()')).toEqual(qs); // gün içinde sabit
      for (const q of qs) {
        if (q.progress >= q.target) {
          const b0 = await bal(u);
          await as(u, 'select claim_quest($1)', [q.id]);
          expect(await bal(u)).toBeCloseTo(b0 + Number(q.reward), 2);
          await expectErr(as(u, 'select claim_quest($1)', [q.id]), /zaten aldın/);
          claimed++;
        } else {
          await expectErr(as(u, 'select claim_quest($1)', [q.id]), /tamamlanmadı/);
        }
      }
    }
    expect(claimed).toBeGreaterThan(0);
    const mine = (await as(U3, 'select id from my_quests()')).map((x: any) => x.id);
    const other = (await admin.query('select id from quest_defs')).rows.map((x) => x.id).find((id) => !mine.includes(id));
    await expectErr(as(U3, 'select claim_quest($1)', [other]), /sende yok/);
    await expectErr(as(U2, 'select admin_set_wages(10, 30, 15)'), /sadece admin/);
    await as(A, 'select admin_set_wages(10, 30, 15)');
    expect((await one(`select value from app_settings where key='wages'`)).value).toEqual({ base: 10, win: 30, draw: 15 });
  });

  it('merkez bankası: haftalık vergi, kasa/banka süpürme, sosyal fon, faizler', async () => {
    expect(Number((await one('select private.wealth_tax(60000) t')).t)).toBe(1050);
    expect(Number((await one('select private.wealth_tax(4000) t')).t)).toBe(0);
    const t0 = (await as(U2, 'select economy_tick() r'))[0].r;
    expect(t0.ran).toBe(false); // ilk hafta sadece başlangıç kaydı
    expect((await one('select baseline from economy_weeks where week=$1', [t0.week])).baseline).toBe(true);
    expect((await as(U3, 'select economy_tick() r'))[0].r.ran).toBe(false); // aynı hafta tekrar çalışmaz
    const ids = (await admin.query(`select id from profiles where status='active'`)).rows.map((r) => r.id);
    const nw = async () => Object.fromEntries(await Promise.all(ids.map(async (id) => [id, Number((await one('select private.net_worth($1) n', [id])).n)])));
    const before = await nw();
    const rich = ids.reduce((a, b) => (before[a] > before[b] ? a : b));
    const poor = ids.reduce((a, b) => (before[a] < before[b] ? a : b));
    const nextWeek = new Date(new Date(t0.week).getTime() + 7 * 86400_000).toISOString().slice(0, 10);
    const w = await one('select * from private.run_week($1::date)', [nextWeek]);
    expect(Number(w.tax_total)).toBeGreaterThan(0);
    expect(Number(w.social_total)).toBeGreaterThan(0);
    expect(Number(w.gini_after)).toBeLessThan(Number(w.gini_before));
    expect(Number(w.loan_rate)).toBeGreaterThan(Number(w.deposit_rate));
    const bank = (await one(`select value from app_settings where key='bank'`)).value;
    expect(Number(bank.loan_rate)).toBe(Number(w.loan_rate));
    const after = await nw();
    expect(after[poor] - before[poor]).toBeGreaterThan(0);
    // en zengin vergisinden fazlasını geri almaz
    expect(after[rich]).toBeLessThan(before[rich]);
    const taxRich = Number((await one(`select coalesce(-sum(amount),0) s from transactions where user_id=$1 and kind='tax' and note='Haftalık servet vergisi'`, [rich])).s);
    expect(taxRich).toBeCloseTo(Number((await one('select private.wealth_tax($1) t', [before[rich]])).t), 0);
    // fon dağıtıldı (kuruş artığı kalabilir)
    expect(Number((await one(`select balance from system_accounts where code='sosyal_fon'`)).balance)).toBeLessThan(ids.length * 0.02 + 1);
    // özet
    const sum = (await as(U3, 'select economy_summary() s'))[0].s;
    expect(sum).toHaveProperty('tufe');
    // TÜFE: para basılmadıkça kurla birlikte hareket eder; oyuncunun coinini varlığa çevirmesi düşürmez
    const minted = Number((await one(`select sum(amount) s from system_transactions where from_code is null and currency='coin'`)).s);
    expect(Number(sum.tufe)).toBeCloseTo(50 * Number(sum.kur) / 100 + 50 * minted / 1350000, 1);
    expect(Number(sum.policy_rate)).toBe(Number(w.policy_rate));
    expect(Object.keys(sum.accounts)).toContain('sosyal_fon');
    // pazartesi bülteni: kişisel özet, bir kez gönderilir
    const bul = (await as(U3, 'select my_week_bulletin() b'))[0].b;
    expect(bul.week).toBe(nextWeek);
    expect(Number(bul.tax) + Number(bul.social)).toBeGreaterThan(0);
    expect(bul.rank).toBeGreaterThanOrEqual(1);
    expect(bul.users).toBe(ids.length);
    expect(typeof bul.star).toBe('string');
    expect((await as(U3, 'select economy_tick() r'))[0].r.bulletin_pending).toBe(true);
    await expectErr(as(U3, 'select * from svc_week_bulletins()'), /permission denied/);
    const sent = await as('service', 'select * from svc_week_bulletins()');
    expect(sent).toHaveLength(ids.length);
    expect(await as('service', 'select * from svc_week_bulletins()')).toHaveLength(0);
    expect((await as(U3, 'select economy_tick() r'))[0].r.bulletin_pending).toBe(false);
    // zenginler listesi ve net varlık geçmişi
    const list = await as(U2, 'select * from rich_list()');
    expect(list).toHaveLength(ids.length);
    expect(list[0].rank).toBe(1);
    for (let i = 1; i < list.length; i++) expect(Number(list[i - 1].worth)).toBeGreaterThanOrEqual(Number(list[i].worth));
    const r3 = list.find((r: any) => r.user_id === U3);
    expect(Number(r3.worth)).toBeCloseTo(Number(r3.coin) + Number(r3.deposit) + Number(r3.usd_value) + Number(r3.property_value) + Number(r3.stocks_value) - Number(r3.loans), 2);
    expect(Number(r3.worth)).toBeCloseTo(Number((await one('select private.net_worth($1) n', [U3])).n), 2);
    const hist = await as(U2, 'select * from net_worth_history($1, 30)', [U3]);
    expect(hist.length).toBeGreaterThanOrEqual(1);
    expect(Number(hist.at(-1).worth)).toBeCloseTo(Number(r3.worth), 2);
    expect((await one('select count(*)::int c from net_worth_daily')).c).toBeGreaterThan(0);
    // şirket temettüsü (IDDA, 50 lot)
    expect((await one(`select count(*)::int c from transactions where user_id=$1 and kind='dividend'`, [U3])).c).toBe(1);
    // kasa sermayesi korunur
    const kasa = Number((await one(`select balance from system_accounts where code='kasa'`)).balance);
    expect(kasa).toBeGreaterThanOrEqual(50000);
    await expectErr(as(U2, 'select private.run_week(current_date)'), /permission denied/);
  });

  it('kapalı ekonomi: toplam coin = basılan para, her hareketin karşı hesabı var', async () => {
    const r = (await admin.query(`select
      (select sum(balance) from profiles)::float u,
      (select sum(balance) from system_accounts)::float s,
      (select coalesce(sum(amount),0) from system_transactions where from_code is null and currency='coin')::float printed,
      (select sum(usd) from system_accounts)::float usd`)).rows[0];
    expect(r.u + r.s).toBeCloseTo(r.printed, 2);
    // kasa: kuponlara yatan - ödenen, kasa hesabının değişimiyle aynı
    const k = (await admin.query(`select coalesce(-sum(amount),0)::float d from transactions where counterparty='kasa'`)).rows[0].d;
    const ks = (await admin.query(`select coalesce(sum(case when to_code='kasa' then amount else -amount end),0)::float d
      from system_transactions where currency='coin' and (to_code='kasa' or from_code='kasa')`)).rows[0].d;
    expect((await admin.query(`select balance::float b from system_accounts where code='kasa'`)).rows[0].b).toBeCloseTo(k + ks, 2);
    // dolar: toplam sabit 10.000, kullanıcı dolar bakiyeleri kendi hareketleriyle tutarlı
    const tu = (await admin.query(`select (select sum(usd) from profiles)::float + (select sum(usd) from system_accounts)::float t`)).rows[0].t;
    expect(tu).toBeCloseTo(10000, 2);
    const badUsd = await admin.query(`select p.id from profiles p left join usd_transactions t on t.user_id=p.id group by p.id having p.usd <> coalesce(sum(t.amount),0)`);
    expect(badUsd.rows).toEqual([]);
  });

  it('döviz bürosu: alım kuru yükseltir, satış düşürür, komisyon Hazine’ye', async () => {
    await as(A, 'select admin_adjust_balance($1, 30000, $2)', [U4, 'test']);
    const k0 = await kur(), c0 = await bal(U4), u0 = await usd(U4);
    const hz0 = Number((await one(`select balance from system_accounts where code='hazine'`)).balance);
    const q = (await as(U4, 'select fx_quote(100) q'))[0].q;
    await expectErr(as(U4, 'select fx_buy(100, $1)', [Number(q.buy) - 1]), /Kur değişti/);
    const r = (await as(U4, 'select fx_buy(100, $1) r', [q.buy]))[0].r;
    expect(Number(r.coin)).toBeCloseTo(Number(q.buy), 2);
    expect(await usd(U4)).toBeCloseTo(u0 + 100, 2);
    expect(await bal(U4)).toBeCloseTo(c0 - Number(q.buy), 2);
    const k1 = await kur();
    expect(k1).toBeGreaterThan(k0);
    // komisyon Hazine'ye (hazine başka işlem görmediyse)
    expect(Number((await one(`select balance from system_accounts where code='hazine'`)).balance) - hz0).toBeCloseTo(Number(q.buy) - Number(q.buy) / 1.01, 0);
    // geri sat: alış-satış farkı kadar zarar (makas)
    await as(U4, 'select fx_sell(100, null)');
    expect(await kur()).toBeLessThan(k1);
    expect(await usd(U4)).toBeCloseTo(u0, 2);
    expect(await bal(U4)).toBeLessThan(c0);
    expect(await bal(U4)).toBeGreaterThan(c0 - Number(q.buy) * 0.03);
    await expectErr(as(U4, 'select fx_sell(100000, null)'), /Yetersiz dolar/);
    const fxd = await as(U4, 'select * from fx_candles_daily(30)');
    expect(fxd.length).toBeGreaterThan(0);
    expect(Number(fxd.at(-1).volume)).toBeGreaterThanOrEqual(200);
    await expectErr(as(U4, 'select fx_buy(6000, null)'), /yarısından fazlası/);
    // dolar transferi
    await as(U4, 'select fx_buy(10, null)');
    await as(U4, 'select transfer_usd($1, 4, $2)', [U3, 'borç']);
    expect(await usd(U4)).toBeCloseTo(u0 + 6, 2);
    await expectErr(as(U4, 'insert into usd_transactions (user_id, amount, balance_after, kind, counterparty) values ($1, 1, 1, $2, $3)', [U4, 'fx', 'doviz']), /permission denied/);
  });

  it('admin isim değiştirir; bağlı oyuncu ve hissesi de güncellenir', async () => {
    const u = await one('select display_name, player_id from profiles where id=$1', [U3]);
    await expectErr(as(U2, 'select admin_rename_user($1, $2)', [U3, 'Yeni Ad']), /sadece admin/);
    await expectErr(as(A, 'select admin_rename_user($1, $2)', [U3, 'X']), /2-24/);
    await as(A, 'select admin_rename_user($1, $2)', [U3, 'Burak Y']);
    expect((await one('select display_name from profiles where id=$1', [U3])).display_name).toBe('Burak Y');
    expect((await one('select name from players where id=$1', [u.player_id])).name).toBe('Burak Y');
    expect((await one('select name from stocks where player_id=$1', [u.player_id])).name).toBe('Burak Y');
    // sadece görünen ad
    await as(A, 'select admin_rename_user($1, $2, false)', [U3, 'Bu']);
    expect((await one('select name from players where id=$1', [u.player_id])).name).toBe('Burak Y');
    await as(A, 'select admin_rename_user($1, $2)', [U3, u.display_name]);
  });

  it('profil rengi ve bildirim tercihleri; sunucu bildirim kaydı ve hisse hareketleri', async () => {
    await as(U3, 'select set_my_color($1)', ['#e0457b']);
    expect((await one('select color from profiles where id=$1', [U3])).color).toBe('#e0457b');
    await expectErr(as(U3, 'select set_my_color($1)', ['kırmızı']), /Geçersiz renk/);
    await as(U3, 'select set_my_color(null)');
    await as(U3, 'select set_push_pref($1, false)', ['stock_move']);
    await as(U3, 'select set_push_pref($1, true)', ['stock_move']);
    await as(U3, 'select set_push_pref($1, false)', ['bulletin']);
    expect(await as(U3, 'select key, enabled from push_prefs order by key')).toEqual([{ key: 'bulletin', enabled: false }, { key: 'stock_move', enabled: true }]);
    expect(await as(U2, 'select * from push_prefs')).toEqual([]); // başkasınınkini göremez
    await expectErr(as(U3, 'select set_push_pref($1, false)', ['spam']), /check constraint/);
    await expectErr(as(U3, 'select svc_push_claim($1)', ['x']), /permission denied/);
    expect((await as('service', 'select svc_push_claim($1) c', ['offer:1']))[0].c).toBe(true);
    expect((await as('service', 'select svc_push_claim($1) c', ['offer:1']))[0].c).toBe(false);
    // dünkü kapanış: IDDA şimdikinin yarısıymış gibi → bugün +%100
    await admin.query(`insert into stock_prices (stock_id, price, kind, created_at) select 'IDDA', private.stock_price(fundamental, held) / 2, 'news', now() - interval '2 days' from stocks where id='IDDA'`);
    const moves = await as('service', 'select * from svc_stock_moves(0.5)');
    expect(moves.find((m: any) => m.user_id === U3 && m.stock === 'İddaa A.Ş.').change).toBe('1.0000');
    expect(moves.some((m: any) => m.user_id === U3)).toBe(true);
    expect((await as(U3, 'select economy_tick() r'))[0].r).toHaveProperty('new_day');
  });

  it('piyasa akışı: herkesin borsa, döviz, banka, emlak işlemleri', async () => {
    const feed = await as(U2, 'select * from market_feed(null, null, null, 200)');
    const kinds = new Set(feed.map((r: any) => r.kind));
    for (const k of ['stock', 'fx', 'bank', 'estate']) expect(kinds.has(k)).toBe(true);
    // sıralama yeniden eskiye
    for (let i = 1; i < feed.length; i++) expect(new Date(feed[i - 1].at).getTime()).toBeGreaterThanOrEqual(new Date(feed[i].at).getTime());
    // başkasının hisse alımı görünür, fiyat lot başı
    const t = await one(`select shares, amount::float a from stock_trades where user_id=$1 and side='buy' order by id limit 1`, [U3]);
    const row = feed.find((r: any) => r.kind === 'stock' && r.user_id === U3 && r.action === 'buy' && Number(r.qty) === t.shares);
    expect(Number(row.price)).toBeCloseTo(Math.round((t.a / t.shares) * 100) / 100, 2);
    // döviz: kur = coin / dolar
    const fx = feed.find((r: any) => r.kind === 'fx' && r.user_id === U4 && r.action === 'buy');
    expect(Number(fx.price)).toBeCloseTo(Math.abs(Number(fx.amount)) / Number(fx.qty), 1);
    // filtre ve sayfalama
    const only = await as(U2, `select * from market_feed('bank', $1, null, 50)`, [U5]);
    expect(only.length).toBeGreaterThan(0);
    expect(only.every((r: any) => r.kind === 'bank' && r.user_id === U5)).toBe(true);
    expect(only.some((r: any) => r.action === 'loan')).toBe(true);
    const older = await as(U2, 'select * from market_feed(null, null, $1, 5)', [feed[2].at]);
    expect(older.every((r: any) => new Date(r.at) < new Date(feed[2].at))).toBe(true);
    // kişiler arası gönderim: alıcı ve not görünür
    await as(U3, 'select transfer_coins($1, 15, $2)', [U2, 'çay parası']);
    await as(U4, 'select transfer_usd($1, 1, null)', [U2]);
    const tr = await as(U2, `select * from market_feed('transfer', null, null, 10)`);
    const u2name = (await one('select display_name from profiles where id=$1', [U2])).display_name;
    expect(tr.find((r: any) => r.user_id === U3 && r.action === 'coin')).toMatchObject({ subject: u2name, note: 'çay parası', unit: 'coin' });
    expect(Number(tr.find((r: any) => r.user_id === U3 && r.action === 'coin').amount)).toBe(-15);
    expect(tr.some((r: any) => r.user_id === U4 && r.action === 'usd' && Number(r.amount) === -1)).toBe(true);
    expect(tr.every((r: any) => !String(r.note ?? '').startsWith('Tapu'))).toBe(true);
    // pozisyonlar
    const pos = await as(U2, 'select * from market_positions()');
    const openLoan = Number((await one(`select coalesce(sum(outstanding),0) s from loans where user_id=$1 and status in ('active','default')`, [U5])).s);
    expect(Number(pos.find((r: any) => r.user_id === U5).loan)).toBeCloseTo(openLoan, 2);
    expect(pos.find((r: any) => r.user_id === U3).stocks.length).toBeGreaterThan(0);
  });

  it('sıralama tablosu', async () => {
    const lb = await as(U2, 'select * from get_leaderboard()');
    expect(lb.length).toBe(7);
    const s = lb.find((x: any) => x.user_id === U5);
    expect(Number(s.profit)).toBeCloseTo(Number(s.returned) - Number(s.staked), 2);
    expect(lb.map((x: any) => Number(x.balance))).toEqual([...lb.map((x: any) => Number(x.balance))].sort((a, b) => b - a));
  });
});
