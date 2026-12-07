// Uçtan uca: yeni sekme düzeni, Futbol bülteni ve kombine kupon, Emlak alımı,
// "İlk yarıyı bitir" düğmesi ve geri alma. (Oran servisi yerine bülten veritabanına doğrudan yazılır.)
import pg from 'pg';
import { chromium } from 'playwright-core';

const API = 'http://127.0.0.1:54321';
const ANON = process.env.ANON;
const SERVICE = process.env.SERVICE;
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
const login = async (p, u) => {
  await p.getByLabel('Kullanıcı adı').fill(u);
  await p.getByLabel('Şifre').fill('sifre123');
  await p.getByRole('button', { name: 'Giriş yap' }).last().click();
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const shot = (p, name) => p.screenshot({ path: `${SHOTS}/f${String(++n).padStart(2, '0')}-${name}.png` });
const tab = async (p, name) => { await p.locator('nav').getByRole('button', { name }).click(); await wait(400); };

try {
  const admin = await signup('okan');
  const U = {};
  for (const u of ['caner', 'burak', 'tolga']) {
    U[u] = await signup(u);
    await call('/rest/v1/rpc/admin_approve_user', admin.tok, { p_user: U[u].id, p_player: null });
  }
  const players = await (await fetch(`${API}/rest/v1/players?select=id,name`, { headers: { apikey: ANON, Authorization: `Bearer ${admin.tok}` } })).json();
  const pid = Object.fromEntries(players.map((p) => [p.name, p.id]));

  // ---- bülten (sports-sync'in yazacağı biçimde)
  const at = (h) => new Date(Date.now() + h * 3600_000).toISOString();
  const ev = (id, h, league, sport_key, home, away, o) => ({ id, sport_key, league, home, away, commence_time: at(h), odds_home: o[0], odds_draw: o[1], odds_away: o[2], odds_over: o[3], odds_under: o[4], bookmakers: 4 });
  await call('/rest/v1/rpc/svc_sports_upsert', SERVICE, { p_rows: [
    ev('g1', 3, 'Süper Lig', 'soccer_turkey_super_league', 'Galatasaray', 'Fenerbahçe', [2.05, 3.45, 3.3, 1.72, 2.08]),
    ev('g2', 5, 'Süper Lig', 'soccer_turkey_super_league', 'Beşiktaş', 'Trabzonspor', [1.9, 3.5, 3.9, 1.8, 1.95]),
    ev('p1', 27, 'Premier Lig', 'soccer_epl', 'Arsenal', 'Chelsea', [1.85, 3.6, 4.2, 1.7, 2.1]),
    ev('p2', 50, 'Premier Lig', 'soccer_epl', 'Liverpool', 'Everton', [1.3, 5.5, 9.5, 1.45, 2.65]),
  ] });

  const c = await page();
  await login(c, 'caner');
  await c.locator('nav').waitFor();
  const navText = (await c.locator('nav').innerText()).replace(/\s+/g, ' ');
  check(/Maç Kuponlar Futbol Finans Lig/.test(navText), 'sekmeler yanlış: ' + navText);

  // Futbol: 3 maçlık kombine
  await tab(c, 'Futbol');
  await c.getByText('Galatasaray').waitFor();
  await shot(c, 'futbol-bulten');
  const row = (team) => c.locator('div.rounded-2xl').filter({ hasText: team }).first();
  await row('Galatasaray').getByRole('button', { name: /^1\s*2,05/ }).click();
  await row('Arsenal').getByRole('button', { name: /2,5 Üst/ }).click();
  await row('Beşiktaş').getByRole('button', { name: /^X/ }).click();
  await row('Beşiktaş').getByRole('button', { name: /^2\s*3,90/ }).click(); // aynı maçta seçim değişir
  const bar = c.getByRole('button', { name: /3 maç · Kuponu aç/ });
  await bar.waitFor();
  check(/13,59/.test(await bar.innerText()), 'toplam oran yanlış: ' + (await bar.innerText())); // 2,05×1,7×3,9=13,5915
  await bar.click();
  await c.getByPlaceholder('Tutar').fill('20');
  await shot(c, 'futbol-kupon');
  await c.getByRole('button', { name: 'Kuponu onayla' }).click();
  await c.getByText(/Kupon alındı/).first().waitFor();
  const cp = (await db.query(`select c.stake::float, c.odds::float, (select string_agg(event_id||':'||pick, ',' order by event_id) from sports_coupon_legs where coupon_id=c.id) legs from sports_coupons c`)).rows;
  check(cp.length === 1 && cp[0].stake === 20 && cp[0].legs === 'g1:1,g2:2,p1:O', 'kupon kaydı yanlış: ' + JSON.stringify(cp));
  check(cp[0]?.odds === 13.59, 'kupon oranı yanlış: ' + cp[0]?.odds);

  // Kuponlar > Futbol
  await tab(c, 'Kuponlar');
  await c.getByRole('button', { name: 'Futbol', exact: true }).first().click();
  await c.getByText('3 maçlık kombine').waitFor();
  await shot(c, 'kuponlar-futbol');

  // sonuç: Galatasaray kazandı, Beşiktaş kaybetti → kupon yatar
  await db.query(`update sports_events set commence_time = now() - interval '3 hours' where id in ('g1','g2')`);
  await call('/rest/v1/rpc/svc_sports_results', SERVICE, { p_rows: [{ id: 'g1', home_score: 2, away_score: 0 }, { id: 'g2', home_score: 1, away_score: 0 }] });
  await c.reload();
  await tab(c, 'Kuponlar');
  await c.getByRole('button', { name: 'Futbol', exact: true }).first().click();
  await c.getByRole('button', { name: 'Sonuçlanan' }).click();
  await c.getByText('Kaybetti').first().waitFor();
  await shot(c, 'kuponlar-futbol-sonuc');

  // Emlak
  await call('/rest/v1/rpc/admin_adjust_balance', admin.tok, { p_user: U.caner.id, p_amount: 5000, p_note: 'test' });
  await c.reload();
  await tab(c, 'Finans');
  await c.getByText('Maç başı kira gelirin').waitFor();
  await shot(c, 'emlak');
  await c.getByRole('button', { name: /Çay Ocağı/ }).click();
  await c.getByRole('button', { name: /satın al/ }).click();
  await c.getByRole('button', { name: 'Satın al', exact: true }).last().click();
  await c.getByText(/artık senin/).first().waitFor();
  const own = (await db.query(`select user_id from property_owners where property_id='cay_ocagi'`)).rows;
  check(own[0]?.user_id === U.caner.id, 'mülk alınmadı');
  await wait(500);
  await shot(c, 'emlak-alindi');

  // Tapu: Çay Ocağı'nı Tolga'ya sat
  await c.getByRole('button', { name: /Çay Ocağı/ }).click();
  await c.locator('select').selectOption({ label: 'Tolga' });
  await c.getByPlaceholder('Fiyat').fill('2000');
  await c.getByRole('button', { name: 'Satışa çıkar' }).click();
  await c.getByText(/satışa çıktı/).first().waitFor();
  await c.getByText(/Tolga 2.000 coin'e satışta/).waitFor();
  await shot(c, 'tapu-satista');
  await c.keyboard.press('Escape');
  await call('/rest/v1/rpc/admin_adjust_balance', admin.tok, { p_user: U.tolga.id, p_amount: 3000, p_note: 'test' });
  const t = await page();
  await login(t, 'tolga');
  await tab(t, 'Finans');
  await t.getByText('Tapu teklifleri').waitFor();
  await shot(t, 'tapu-teklif');
  await t.getByRole('button', { name: 'Satın al' }).first().click();
  await t.getByRole('button', { name: 'Satın al', exact: true }).last().click();
  await t.getByText(/artık senin/).first().waitFor();
  const own2 = (await db.query(`select user_id, invested::float i from property_owners where property_id='cay_ocagi'`)).rows[0];
  check(own2?.user_id === U.tolga.id && own2.i === 2000, 'tapu devri yanlış: ' + JSON.stringify(own2));
  await c.reload();
  await tab(c, 'Finans');

  // Banka: kredi, mevduat, transfer
  await c.getByRole('button', { name: 'Banka', exact: true }).click();
  await c.getByText('Kredi notu', { exact: true }).waitFor();
  await c.getByPlaceholder(/^50–/).fill('500');
  await c.getByRole('button', { name: '10 maç' }).click();
  await c.getByText('Maç başı taksit').waitFor();
  await shot(c, 'banka-kredi-teklif');
  await c.getByRole('button', { name: 'Krediyi çek' }).first().click();
  await c.getByRole('button', { name: 'Krediyi çek' }).last().click();
  await c.getByText(/hesabına geçti/).first().waitFor();
  const ln = (await db.query(`select principal::float p, term, installment::float i from loans where user_id=$1`, [U.caner.id])).rows[0];
  check(ln?.p === 500 && ln.term === 10 && ln.i === 52.8, 'kredi yanlış: ' + JSON.stringify(ln));
  await c.getByText('Kalan borç', { exact: true }).waitFor();
  const sec = (t) => c.getByRole('heading', { name: t, exact: true }).locator('xpath=../..');
  await wait(500);
  const depIn = sec('Mevduat').getByPlaceholder('Tutar');
  await depIn.fill('200');
  await c.getByRole('button', { name: 'Yatır' }).click();
  await c.getByText(/mevduata yatırıldı/).first().waitFor();
  await c.getByRole('button', { name: 'Kime?' }).click();
  await c.getByRole('button', { name: 'Tolga' }).click();
  const tr = sec('Para gönder');
  await tr.getByPlaceholder('Tutar').fill('25');
  await tr.getByPlaceholder(/Not/).fill('çay');
  await tr.getByRole('button', { name: 'Gönder' }).click();
  await c.getByRole('button', { name: 'Gönder', exact: true }).last().click();
  await c.getByText(/coin gönderildi/).first().waitFor();
  const tt = (await db.query(`select amount::float a, note from transactions where user_id=$1 and kind='transfer'`, [U.tolga.id])).rows;
  check(tt.length === 1 && tt[0].a === 25 && tt[0].note === 'Caner gönderdi: çay', 'transfer yanlış: ' + JSON.stringify(tt));
  await wait(400);
  await shot(c, 'banka-kredi-acik');
  await c.mouse.wheel(0, 900);
  await wait(300);
  await shot(c, 'banka-alt');

  // Lig sekmesi
  await tab(c, 'Lig');
  await c.getByRole('button', { name: 'İstatistik' }).click();
  await wait(300);
  await shot(c, 'lig-istatistik');

  // Profil üst bardan
  await c.getByRole('button', { name: 'Profil' }).click();
  await c.getByText('Çıkış').first().waitFor();

  // ---- İlk yarıyı bitir
  const mid = (await call('/rest/v1/rpc/svc_create_match', SERVICE, {
    p_created_by: admin.id, p_lineup: { AF: pid.Okan, AK: pid.Caner, BF: pid.Burak, BK: pid.Tolga }, p_markets: [], p_model: {},
  }));
  await call('/rest/v1/rpc/start_match', U.caner.tok, { p_match: mid });
  await c.reload();
  await c.getByRole('button', { name: 'İlk yarıyı bitir' }).waitFor();
  await shot(c, 'canli-ilk-yari');
  await c.getByRole('button', { name: 'İlk yarıyı bitir' }).click();
  await c.getByRole('button', { name: 'İlk yarıyı bitir' }).last().click(); // onay penceresi
  await c.getByRole('button', { name: /ilk yarıya geri dön/ }).waitFor();
  check((await db.query('select half, half1_manual from matches where id=$1', [mid])).rows[0].half === 2, 'yarı bitmedi');
  await shot(c, 'ikinci-yari-geri-al');
  await c.getByRole('button', { name: /ilk yarıya geri dön/ }).click();
  await c.getByRole('button', { name: 'İlk yarıyı bitir' }).waitFor();
  check((await db.query('select half from matches where id=$1', [mid])).rows[0].half === 1, 'geri alınmadı');

  // defter
  const bad = (await db.query(`select p.display_name from profiles p left join transactions t on t.user_id=p.id group by p.id having p.balance <> coalesce(sum(t.amount),0)`)).rows;
  check(bad.length === 0, 'defter tutarsız: ' + JSON.stringify(bad));
} catch (e) {
  errors.push('TEST HATASI: ' + e.message);
} finally {
  console.log(errors.length ? 'HATALAR:\n' + errors.join('\n') : 'HATA YOK');
  await browser.close();
  await db.end();
}
