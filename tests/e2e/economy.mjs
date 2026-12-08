// Uçtan uca: Ekonomi sekmesi — özet, döviz alımı, dolarla mülk, borsa (mum grafik), görevler.
import pg from 'pg';
import { chromium } from 'playwright-core';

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
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome', args: ['--no-sandbox'] });
const page = async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  p.on('console', (m) => m.type() === 'error' && !/WebSocket|realtime|ERR_CONNECTION_REFUSED|Failed to load resource/.test(m.text()) && errors.push(`console: ${m.text()}`));
  await p.goto('http://127.0.0.1:3000');
  return p;
};
const closeSheet = async (p) => {
  await wait(500);
  const b = p.locator('div.fixed.inset-0.z-50');
  if (await b.count()) await b.first().click({ position: { x: 20, y: 20 }, timeout: 3000 }).catch(() => {});
  await wait(400);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const shot = (p, name) => p.screenshot({ path: `${SHOTS}/e${String(++n).padStart(2, '0')}-${name}.png` });

try {
  const admin = await signup('okan');
  const caner = await signup('caner');
  await call('/rest/v1/rpc/admin_approve_user', admin.tok, { p_user: caner.id, p_player: null });
  await call('/rest/v1/rpc/admin_adjust_balance', admin.tok, { p_user: caner.id, p_amount: 20000, p_note: 'test' });
  // biraz geçmiş: kur ve şirket fiyatları için birkaç günlük kayıt
  await call('/rest/v1/rpc/economy_tick', admin.tok, {});

  const c = await page();
  await c.getByLabel('Kullanıcı adı').fill('caner');
  await c.getByLabel('Şifre').fill('sifre123');
  await c.getByRole('button', { name: 'Giriş yap' }).last().click();
  await c.locator('nav').waitFor();
  const navText = (await c.locator('nav').innerText()).replace(/\s+/g, ' ');
  check(/Ekonomi/.test(navText), 'Ekonomi sekmesi yok: ' + navText);
  await c.locator('nav').getByRole('button', { name: 'Ekonomi' }).click();
  await c.getByText('Net varlığın').waitFor();
  await wait(500);
  await shot(c, 'ozet');
  await c.mouse.wheel(0, 900); await wait(300);
  await shot(c, 'ozet-alt');

  // Döviz: 120 dolar al
  await c.getByRole('button', { name: 'Döviz', exact: true }).click();
  await c.getByLabel('Dolar miktarı').fill('120');
  await wait(500);
  await c.getByRole('button', { name: /^Al · / }).click();
  await c.getByRole('button', { name: 'Al', exact: true }).click();
  await c.getByText('$120,00 alındı').waitFor();
  await wait(600);
  await shot(c, 'doviz');
  const usd = Number((await db.query(`select usd from profiles where id=$1`, [caner.id])).rows[0].usd);
  check(usd === 120, 'dolar alınmadı: ' + usd);
  check(/\$120,00/.test(await c.locator('header').innerText()), 'başlıkta dolar yok');

  // Emlak: çay ocağı ($25)
  await c.getByRole('button', { name: 'Emlak', exact: true }).click();
  await c.getByText('Çay Ocağı').first().click();
  await c.getByRole('button', { name: /ile satın al/ }).click();
  await c.getByRole('button', { name: 'Satın al', exact: true }).click();
  await c.getByText('artık senin').waitFor();
  await wait(400);
  await shot(c, 'emlak');
  check((await db.query(`select count(*)::int c from property_owners where user_id=$1`, [caner.id])).rows[0].c === 1, 'mülk alınmadı');
  await closeSheet(c);
  await wait(300);

  // Borsa: Dolar Holding 10 lot
  await c.getByRole('button', { name: 'Borsa', exact: true }).click();
  await c.getByText('Dolar Holding').click();
  await wait(800);
  for (const x of ['10', '50', '1']) {
    await c.getByRole('button', { name: `${x} lot`, exact: true }).click();
    await wait(500);
    await c.getByRole('button', { name: `${x} lot al`, exact: true }).click();
    await c.getByRole('button', { name: 'Al', exact: true }).last().click();
    await c.getByText(`${x} lot alındı`).waitFor();
    await wait(300);
  }
  await wait(600);
  await shot(c, 'borsa-hisse-ust');
  // klavye: lot alanına odaklanınca alt menü gizlenir
  await c.getByLabel('Lot').focus();
  await wait(200);
  check(!(await c.locator('nav').isVisible()), 'yazarken alt menü görünüyor');
  await c.getByLabel('Lot').blur();
  await wait(200);
  check(await c.locator('nav').isVisible(), 'yazma bitince alt menü geri gelmedi');
  await wait(900);
  await shot(c, 'borsa-hisse');
  check((await db.query(`select shares from stock_holdings where user_id=$1 and stock_id='DLRH'`, [caner.id])).rows[0]?.shares === 61, 'hisse alınmadı');
  check(await c.locator('canvas').count() > 0, 'grafik çizilmedi');
  await closeSheet(c);
  await wait(300);
  await shot(c, 'borsa-liste');
  await c.mouse.wheel(0, 0);

  // Görevler: döviz + borsa görevi bugün tamamlandı (hangileri düştüyse)
  await c.getByRole('button', { name: 'Görevler', exact: true }).click();
  await c.getByText('Her gün 3 görev').waitFor();
  await wait(400);
  await shot(c, 'gorevler');

  // Zenginler: sıralama, kalemler, net varlık grafiği (geçmiş günleri test için doldur)
  await db.query(`insert into net_worth_daily (day, user_id, worth, coin, deposit, usd_value, property_value, stocks_value, loans)
    select current_date - g, $1, 20000 + (random() * 2000 - 1000) - g * 60, 20000, 0, 0, 0, 0, 0 from generate_series(1, 20) g
    on conflict do nothing`, [caner.id]);
  await c.getByRole('button', { name: 'Zenginler', exact: true }).click();
  await c.getByText('Net varlık: coin + mevduat').waitFor();
  check(await c.getByText('sen', { exact: true }).count() === 1, 'listede kendi satırım işaretli değil');
  await c.getByRole('button', { name: /Caner/ }).first().click();
  await wait(1200);
  check(await c.locator('canvas').count() > 0, 'net varlık grafiği çizilmedi');
  await shot(c, 'zenginler');
  // Akış: kendi işlemleri listede
  await c.getByRole('button', { name: 'Akış', exact: true }).click();
  await c.getByText('Dolar Holding: 50 lot aldı').waitFor();
  check(await c.getByText('$120,00 aldı').count() === 1, 'döviz işlemi akışta yok');
  await shot(c, 'akis');
  await c.getByRole('button', { name: 'Kimde ne var' }).click();
  await c.getByText('Dolar Holding 61 lot').waitFor();
  await shot(c, 'akis-pozisyon');
} catch (e) {
  errors.push('HATA: ' + (e.stack ?? e));
}
await browser.close();
await db.end();
console.log(errors.length ? 'SORUNLAR:\n' + errors.join('\n') : 'TAMAM');
