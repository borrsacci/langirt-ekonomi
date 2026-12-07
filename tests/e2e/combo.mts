// Uçtan uca: kombine kupon. Oran fonksiyonu (combo-quote) Deno'da çalıştığından burada aynı paylaşılan
// kodla tarayıcı isteği yakalanıp yanıtlanır; teklif veritabanına yazılır, kupon gerçek place_combo ile açılır.
import pg from 'pg';
import { chromium } from 'playwright-core';
import { comboOdds, comboProb, legsKey, simulate } from '../../supabase/functions/_shared/combo.ts';
import { fitForLineup, slotRates } from '../../supabase/functions/_shared/model.ts';
import { predictiveDraws, priceMatch } from '../../supabase/functions/_shared/pricing.ts';
import type { Lineup } from '../../supabase/functions/_shared/types.ts';

const API = 'http://127.0.0.1:54321';
const ANON = process.env.ANON!, SERVICE = process.env.SERVICE!;
const db = new pg.Client({ host: '/tmp', port: 55432, user: 'postgres', database: 'e2e' });
await db.connect();
const errors: string[] = [];
const check = (c: unknown, m: string) => { if (!c) errors.push(m); };
async function call(path: string, token: string | null, body: unknown) {
  const r = await fetch(API + path, { method: 'POST', headers: { apikey: ANON, Authorization: `Bearer ${token ?? ANON}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const t = await r.text();
  if (!r.ok) throw new Error(path + ': ' + t);
  return t ? JSON.parse(t) : null;
}
const signup = async (u: string) => {
  const j = await call('/auth/v1/signup', null, { email: `${u}@users.langirt.app`, password: 'sifre123', data: { username: u, display_name: u[0].toUpperCase() + u.slice(1) } });
  return { tok: j.access_token as string, id: j.user.id as string };
};
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome', args: ['--no-sandbox'] });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
try {
  const admin = await signup('okan');
  const U: Record<string, { tok: string; id: string }> = {};
  for (const u of ['caner', 'burak', 'tolga', 'sefa']) {
    U[u] = await signup(u);
    await call('/rest/v1/rpc/admin_approve_user', admin.tok, { p_user: U[u].id, p_player: null });
  }
  const players = await (await fetch(`${API}/rest/v1/players?select=id,name`, { headers: { apikey: ANON, Authorization: `Bearer ${admin.tok}` } })).json();
  const pid = Object.fromEntries(players.map((p: any) => [p.name, p.id]));
  const l: Lineup = { AF: pid.Okan, AK: pid.Caner, BF: pid.Burak, BK: pid.Tolga };
  const model = fitForLineup([], l);
  const pr = priceMatch(model, l, (id) => players.find((p: any) => p.id === id)?.name ?? '?');
  const mid = await call('/rest/v1/rpc/svc_create_match', SERVICE, { p_created_by: admin.id, p_lineup: l, p_markets: pr.markets, p_model: { probs: pr.probs } });
  const sims = simulate(predictiveDraws(model, l, 2000) ?? [slotRates(model, l)], l);

  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  // combo-quote fonksiyonunun yerine (aynı hesap)
  await p.route('**/functions/v1/combo-quote', async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}');
    const rows = (await db.query('select id, rule from selections where id = any($1)', [body.selection_ids])).rows;
    const prob = comboProb(sims, rows.map((r) => r.rule));
    const odds = comboOdds(prob);
    if (odds !== null)
      await db.query(`insert into combo_quotes (user_id, match_id, legs_key, legs, prob, odds) values ($1,$2,$3,$4,$5,$6)
        on conflict (user_id, match_id, legs_key) do update set odds = excluded.odds, created_at = now()`,
        [U.sefa.id, body.match_id, legsKey(body.selection_ids), body.selection_ids, Math.round(prob * 1e6) / 1e6, odds]);
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ prob, odds }) });
  });
  await p.goto('http://127.0.0.1:3000');
  await p.getByLabel('Kullanıcı adı').fill('sefa');
  await p.getByLabel('Şifre').fill('sifre123');
  await p.getByRole('button', { name: 'Giriş yap' }).last().click();
  await p.getByRole('button', { name: /^Kombine/ }).click();
  const card = (t: string) => p.locator('div.rounded-2xl').filter({ has: p.getByText(t, { exact: true }) }).first();
  await card('Maç Sonucu').getByRole('button', { name: /^Mavi/ }).click();
  const ou = pr.markets.find((m) => m.code.startsWith('ou_'))!;
  await card(ou.title).getByRole('button', { name: /Üst/ }).click();
  await card('Karşılıklı Gol').getByRole('button').first().click().catch(() => null);
  await p.getByRole('button', { name: /seçim · Kombineyi aç/ }).click();
  await p.getByText('Kombine oranı').waitFor();
  await p.getByPlaceholder('Tutar').last().fill('10');
  await p.screenshot({ path: '/tmp/shots/c1-kombine.png' });
  await p.getByRole('button', { name: 'Kombineyi onayla' }).click();
  await p.getByText(/Kombine alındı/).first().waitFor();
  const b = (await db.query(`select legs, odds::float, stake::float from bets where user_id=$1`, [U.sefa.id])).rows;
  check(b.length === 1 && b[0].legs.length >= 2 && b[0].stake === 10, 'kombine kaydı yanlış: ' + JSON.stringify(b));
  await wait(500);
  await p.screenshot({ path: '/tmp/shots/c2-sonra.png' });
  await p.locator('nav').getByRole('button', { name: 'Kuponlar' }).click();
  await p.getByText(/Kombine · \d seçim/).first().waitFor();
  await p.screenshot({ path: '/tmp/shots/c3-kuponlar.png' });
} catch (e) {
  errors.push('TEST HATASI: ' + (e as Error).message);
} finally {
  console.log(errors.length ? 'HATALAR:\n' + errors.join('\n') : 'HATA YOK');
  await browser.close();
  await db.end();
}
