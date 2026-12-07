// Uçtan uca: maç sonu oyuncu onayı, itiraz + şike bildirimi, admin şike kararı.
import pg from 'pg';
import { chromium } from 'playwright-core';

const API = 'http://127.0.0.1:54321';
const ANON = process.env.ANON, SERVICE = process.env.SERVICE;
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
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome', args: ['--no-sandbox'] });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const page = async (u) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await p.goto('http://127.0.0.1:3000');
  await p.getByLabel('Kullanıcı adı').fill(u);
  await p.getByLabel('Şifre').fill('sifre123');
  await p.getByRole('button', { name: 'Giriş yap' }).last().click();
  await p.locator('nav').waitFor();
  return p;
};
try {
  const admin = await signup('okan');
  const U = {};
  for (const u of ['caner', 'burak', 'tolga', 'sefa']) {
    U[u] = await signup(u);
    await call('/rest/v1/rpc/admin_approve_user', admin.tok, { p_user: U[u].id, p_player: null });
  }
  const players = await (await fetch(`${API}/rest/v1/players?select=id,name`, { headers: { apikey: ANON, Authorization: `Bearer ${admin.tok}` } })).json();
  const pid = Object.fromEntries(players.map((p) => [p.name, p.id]));
  const mid = await call('/rest/v1/rpc/svc_create_match', SERVICE, { p_created_by: admin.id, p_lineup: { AF: pid.Okan, AK: pid.Caner, BF: pid.Burak, BK: pid.Tolga }, p_markets: [], p_model: {} });
  await call('/rest/v1/rpc/start_match', U.caner.tok, { p_match: mid });
  await call('/rest/v1/rpc/finish_early', U.caner.tok, { p_match: mid });
  await call('/rest/v1/rpc/submit_match', U.caner.tok, { p_match: mid });
  await call('/rest/v1/rpc/vote_match', admin.tok, { p_match: mid, p_approve: true, p_accused: null, p_note: null });

  const c = await page('caner');
  await c.getByText('Maç sonucunu onayla').waitFor();
  await c.screenshot({ path: '/tmp/shots/v1-onay.png' });
  await c.getByRole('button', { name: 'İtiraz et' }).first().click();
  await wait(400);
  await wait(1200);
  await c.locator('div.mb-4').getByRole('button', { name: 'Burak', exact: true }).click();
  await c.getByPlaceholder(/Kısa not/).fill('bilerek kaçırdı');
  await c.screenshot({ path: '/tmp/shots/v2-itiraz.png' });
  await c.getByRole('button', { name: 'İtiraz et' }).last().click();
  await c.getByText(/İtirazın kaydedildi/).first().waitFor();
  const v = (await db.query(`select approve, accused, note from match_votes where user_id=$1`, [U.caner.id])).rows[0];
  check(v && !v.approve && v.accused === pid.Burak && v.note === 'bilerek kaçırdı', 'oy yanlış: ' + JSON.stringify(v));

  const a = await page('okan');
  await a.getByRole('button', { name: 'Profil' }).click();
  await a.getByRole('button', { name: /Admin/ }).first().click();
  await a.getByText(/Onaya gönderildi/).first().click();
  await a.getByText('Oyuncu onayı').waitFor();
  await a.getByRole('button', { name: 'Yine de onayla' }).waitFor();
  await a.screenshot({ path: '/tmp/shots/v3-admin.png' });
  await a.getByRole('button', { name: 'Şike kararı ver' }).click();
  await wait(1200);
  await a.getByText('Burak', { exact: true }).last().dispatchEvent('click');
  await a.getByRole('button', { name: 'Kararı uygula' }).click();
  await a.getByRole('button', { name: 'Karar ver' }).last().click();
  await a.getByText(/Şike kararı verildi/).first().waitFor();
  const m = (await db.query('select status, decision_note from matches where id=$1', [mid])).rows[0];
  check(m.status === 'rejected' && m.decision_note.startsWith('Şike: Burak'), 'karar yanlış: ' + JSON.stringify(m));
  check((await db.query('select fine::float f from fix_rulings')).rows[0]?.f === 1000, 'ceza yanlış');
  await a.locator('nav').getByRole('button', { name: 'Lig' }).click();
  await a.getByText('şike').first().waitFor();
  await a.screenshot({ path: '/tmp/shots/v4-sira.png' });
} catch (e) {
  errors.push('TEST HATASI: ' + e.message);
} finally {
  console.log(errors.length ? 'HATALAR:\n' + errors.join('\n') : 'HATA YOK');
  await browser.close();
  await db.end();
}
