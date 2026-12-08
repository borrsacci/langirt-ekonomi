// Uçtan uca: kariyer sayfası, kafa kafaya, bildirim tercihleri, aydınlık tema ve kişi rengi.
import pg from 'pg';
import { chromium } from 'playwright-core';
import { randomUUID } from 'node:crypto';

const API = 'http://127.0.0.1:54321';
const ANON = process.env.ANON;
const SHOTS = process.env.SHOTS ?? '/tmp/shots';
const db = new pg.Client({ host: '/tmp', port: 55432, user: 'postgres', database: 'e2e' });
await db.connect();
const errors = [];
const check = (c, m) => { if (!c) errors.push(m); };
async function call(path, token, body) {
  const r = await fetch(API + path, { method: 'POST', headers: { apikey: ANON, Authorization: `Bearer ${token ?? ANON}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const t = await r.text();
  if (!r.ok) throw new Error(path + ': ' + t);
  return t ? JSON.parse(t) : null;
}
const signup = async (u) => {
  const j = await call('/auth/v1/signup', null, { email: `${u}@users.langirt.app`, password: 'sifre123', data: { username: u, display_name: u[0].toUpperCase() + u.slice(1) } });
  return { tok: j.access_token, id: j.user.id };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const shot = (p, name) => p.screenshot({ path: `${SHOTS}/c${String(++n).padStart(2, '0')}-${name}.png` });

try {
  const admin = await signup('okan');
  const caner = await signup('caner');
  // oyuncular ve geçmiş maçlar (doğrudan veritabanına; tetikleyiciler kapalı)
  const P = {};
  for (const nm of ['Okan', 'Caner', 'Burak', 'Tolga']) P[nm] = (await db.query('with x as (insert into players (name) values ($1) on conflict do nothing returning id) select id from x union all select id from players where name = $1 limit 1', [nm])).rows[0].id;
  await db.query('update profiles set player_id=$1 where id=$2', [P.Caner, caner.id]);
  await db.query('update profiles set player_id=$1 where id=$2', [P.Okan, admin.id]);
  await call('/rest/v1/rpc/admin_approve_user', admin.tok, { p_user: caner.id, p_player: P.Caner });
  await db.query("set session_replication_role = replica");
  const lineups = [
    ['Okan', 'Caner', 'Burak', 'Tolga', 'A'], ['Caner', 'Burak', 'Okan', 'Tolga', 'A'], ['Okan', 'Tolga', 'Caner', 'Burak', 'B'],
    ['Caner', 'Tolga', 'Okan', 'Burak', 'A'], ['Okan', 'Caner', 'Burak', 'Tolga', 'D'], ['Burak', 'Okan', 'Caner', 'Tolga', 'B'],
  ];
  for (let i = 0; i < lineups.length; i++) {
    const [af, ak, bf, bk, w] = lineups[i];
    const at = new Date(Date.now() - (lineups.length - i) * 86400_000).toISOString();
    const m = (await db.query(`insert into matches (created_by, created_at, status, a_f, a_k, b_f, b_k, half1_ms, half2_ms, decided_at)
      values ($1, $2, 'approved', $3, $4, $5, $6, 180000, 180000, $2) returning id`, [admin.id, at, P[af], P[ak], P[bf], P[bk]])).rows[0].id;
    const goals = w === 'A' ? [['A', af], ['A', af], ['B', bf]] : w === 'B' ? [['B', bf], ['B', bf], ['A', af]] : [['A', af], ['B', bf]];
    let t = 20000;
    for (const [team, pl] of goals) {
      await db.query(`insert into match_events (id, match_id, kind, half, clock_ms, team, player_id, role) values ($1, $2, 'goal', 1, $3, $4, $5, 'F')`, [randomUUID(), m, (t += 20000), team, P[pl]]);
    }
  }
  await db.query("set session_replication_role = origin");

  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome', args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const c = await ctx.newPage();
  c.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  c.on('console', (m) => m.type() === 'error' && !/WebSocket|realtime|ERR_CONNECTION_REFUSED|Failed to load resource/.test(m.text()) && errors.push(`console: ${m.text()}`));
  await c.goto('http://127.0.0.1:3000');
  await c.getByLabel('Kullanıcı adı').fill('caner');
  await c.getByLabel('Şifre').fill('sifre123');
  await c.getByRole('button', { name: 'Giriş yap' }).last().click();
  await c.locator('nav').waitFor();

  // Lig → İstatistik → Oyuncular → Caner (kariyer)
  await c.locator('nav').getByRole('button', { name: 'Lig' }).click();
  await c.getByRole('button', { name: 'İstatistik', exact: true }).click();
  await c.getByRole('button', { name: /Caner/ }).first().click();
  await c.getByText('Oyuncu kariyeri').waitFor();
  await wait(800);
  check(await c.getByText('En iyi ortağı').count() === 1, 'kariyer özeti yok');
  await shot(c, 'kariyer');
  await c.getByRole('button', { name: 'Ortaklar', exact: true }).click();
  await wait(300);
  await shot(c, 'kariyer-ortak');
  await c.getByRole('button', { name: 'Özet', exact: true }).click();
  await c.getByRole('button', { name: /Kafa kafaya karşılaştır/ }).click();
  await c.getByText(/Karşı karşıya · \d+ maç/).waitFor();
  await wait(400);
  await shot(c, 'kafa-kafaya');
  const txt = await c.getByText(/Karşı karşıya · \d+ maç/).innerText();
  check(/· [1-9]\d* maç/.test(txt), 'karşılaşma sayısı 0: ' + txt);

  // Profil: tema ve renk, bildirim tercihleri (web'de bildirim kartı yok)
  await c.getByRole('button', { name: 'Profil' }).click();
  await c.getByRole('button', { name: 'Aydınlık', exact: true }).click();
  await wait(300);
  check((await c.evaluate(() => document.documentElement.dataset.theme)) === 'light', 'aydınlık tema uygulanmadı');
  await c.getByRole('button', { name: 'Renk #ec4899' }).click();
  await wait(800);
  check((await db.query('select color from profiles where id=$1', [caner.id])).rows[0].color === '#ec4899', 'renk kaydedilmedi');
  await shot(c, 'profil-aydinlik');
  await c.locator('nav').getByRole('button', { name: 'Ekonomi' }).click();
  await c.getByText('Net varlığın').waitFor();
  await wait(600);
  await shot(c, 'ekonomi-aydinlik');
  await c.locator('nav').getByRole('button', { name: 'Lig' }).click();
  await wait(600);
  await shot(c, 'lig-aydinlik');
  await browser.close();
} catch (e) {
  errors.push('HATA: ' + (e.stack ?? e));
}
await db.end();
console.log(errors.length ? 'SORUNLAR:\n' + errors.join('\n') : 'TAMAM');
