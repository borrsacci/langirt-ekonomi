// Bildirim senaryoları (Edge Function'lar kullanır, Deno)
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { deriveFacts } from './game.ts';
import { generateVapid, type PushMessage, sendFcm, sendWebPush, type ServiceAccount, type Vapid } from './push.ts';
import type { MatchEvent } from './types.ts';

const SITE = 'https://langirt-ekonomi.pages.dev';

export async function getVapid(svc: SupabaseClient): Promise<Vapid> {
  const read = async () => (await svc.from('app_secrets').select('value').eq('name', 'vapid').maybeSingle()).data?.value as Vapid | undefined;
  let v = await read();
  if (v) return v;
  // ilk kullanımda bir kez üretilir; aynı anda iki istek gelirse ilk yazılan kalır
  const fresh = await generateVapid(SITE);
  await svc.from('app_secrets').upsert({ name: 'vapid', value: fresh }, { onConflict: 'name', ignoreDuplicates: true });
  v = await read();
  return v ?? fresh;
}

function serviceAccount(): ServiceAccount | null {
  const raw = Deno.env.get('FIREBASE_SERVICE_ACCOUNT');
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    console.error('FIREBASE_SERVICE_ACCOUNT okunamadı');
    return null;
  }
}

/** Kullanıcı başına mesaj üretip o kullanıcının tüm cihazlarına gönderir; geçersiz kayıtları siler */
export type PushCategory = 'match_open' | 'match_result' | 'bulletin' | 'transfer' | 'offer' | 'stock_move' | 'bank';

export async function sendToUsers(svc: SupabaseClient, msgFor: Map<string, PushMessage>, category?: PushCategory): Promise<{ sent: number; failed: number }> {
  // kişi bu türü kapattıysa gönderme (Profil → Bildirimler)
  if (category && msgFor.size) {
    const { data: off } = await svc.from('push_prefs').select('user_id').eq('key', category).eq('enabled', false).in('user_id', [...msgFor.keys()]);
    for (const o of off ?? []) msgFor.delete((o as { user_id: string }).user_id);
  }
  const ids = [...msgFor.keys()];
  if (!ids.length) return { sent: 0, failed: 0 };
  // Bildirimler sadece Android uygulamasına (FCM) gider. PUSH_KINDS sadece testlerde değiştirilir.
  const kinds = (Deno.env.get('PUSH_KINDS') ?? 'fcm').split(',');
  const { data: subs } = await svc.from('push_subscriptions').select('*').in('user_id', ids).in('kind', kinds);
  if (!subs?.length) return { sent: 0, failed: 0 };
  const sa = serviceAccount();
  const vapid = subs.some((s) => s.kind === 'web') ? await getVapid(svc) : null;
  let sent = 0, failed = 0;
  const gone: string[] = [];
  await Promise.all(
    subs.map(async (s) => {
      const msg = msgFor.get(s.user_id)!;
      let r: 'ok' | 'gone' | 'error' = 'error';
      if (s.kind === 'fcm' && sa) r = await sendFcm(sa, s.token, msg);
      if (s.kind === 'web' && vapid && s.keys) r = await sendWebPush(vapid, { endpoint: s.token, p256dh: s.keys.p256dh, auth: s.keys.auth }, msg);
      if (r === 'ok') sent++;
      else failed++;
      if (r === 'gone') gone.push(s.id);
    }),
  );
  if (gone.length) await svc.from('push_subscriptions').delete().in('id', gone);
  return { sent, failed };
}

/**
 * Bildirim alabilecek kullanıcılar: aktif, admin ayarında bildirimi kapalı olmayan ve
 * "her şeyi görür" seviyesindekiler. alsoPlayers: kısıtlı olsa da bu maçta oynayanlar da alır.
 */
async function recipients(svc: SupabaseClient, alsoPlayers: string[] = []): Promise<{ id: string; player_id: string | null }[]> {
  const [{ data: users }, { data: settings }] = await Promise.all([
    svc.from('profiles').select('id, player_id, is_admin').eq('status', 'active'),
    svc.from('profile_settings').select('user_id, visibility, notify'),
  ]);
  const st = new Map((settings ?? []).map((s: any) => [s.user_id, s]));
  return (users ?? []).filter((u: any) => {
    const s: any = st.get(u.id);
    if (s && s.notify === false) return false;
    if (u.is_admin || !s || s.visibility === 'full') return true;
    return !!u.player_id && alsoPlayers.includes(u.player_id);
  });
}

const odds = (n: number | null | undefined) => (n == null ? '—' : Number(n).toFixed(2).replace('.', ','));
const coins = (n: number) => (Math.round(n * 100) / 100).toLocaleString('tr-TR', { maximumFractionDigits: 2 });

async function names(svc: SupabaseClient): Promise<(id: string) => string> {
  const { data } = await svc.from('players').select('id,name');
  const m = new Map((data ?? []).map((p: { id: string; name: string }) => [p.id, p.name]));
  return (id) => m.get(id) ?? '?';
}

/** Bahisler açıldı: maçta oynamayan tüm aktif kullanıcılara */
export async function notifyOpen(svc: SupabaseClient, matchId: string) {
  const { data: m } = await svc
    .from('matches')
    .update({ notified_open_at: new Date().toISOString() })
    .eq('id', matchId)
    .is('notified_open_at', null)
    .select('*')
    .maybeSingle();
  if (!m) return { sent: 0, failed: 0 }; // zaten gönderilmiş
  const nm = await names(svc);
  const { data: ms } = await svc.from('markets').select('id').eq('match_id', matchId).eq('code', 'ms').maybeSingle();
  const { data: sels } = ms ? await svc.from('selections').select('code, odds').eq('market_id', ms.id) : { data: [] as { code: string; odds: number | null }[] };
  const o = (c: string) => odds(sels?.find((s: any) => s.code === c)?.odds);
  const lineup = [m.a_f, m.a_k, m.b_f, m.b_k];
  const users = await recipients(svc);
  const msg: PushMessage = {
    title: 'Bahisler açıldı',
    body: `${nm(m.a_f)} & ${nm(m.a_k)} – ${nm(m.b_f)} & ${nm(m.b_k)}\nMavi ${o('1')} · X ${o('X')} · Kırmızı ${o('2')}`,
    tab: 'match',
  };
  const to = new Map<string, PushMessage>();
  for (const u of users ?? []) if (!u.player_id || !lineup.includes(u.player_id)) to.set(u.id, msg);
  return sendToUsers(svc, to, 'match_open');
}

/** Maç sonuçlandı: herkese skor; kupon yapanlara sonuçları, oynayanlara ödülleri */
export async function notifySettled(svc: SupabaseClient, matchId: string) {
  const { data: m } = await svc
    .from('matches')
    .update({ notified_settled_at: new Date().toISOString() })
    .eq('id', matchId)
    .eq('status', 'approved')
    .is('notified_settled_at', null)
    .select('*')
    .maybeSingle();
  if (!m) return { sent: 0, failed: 0 };
  const nm = await names(svc);
  const users = await recipients(svc, [m.a_f, m.a_k, m.b_f, m.b_k]);
  const [{ data: events }, { data: bets }, { data: rewards }, { data: seized }] = await Promise.all([
    svc.from('match_events').select('*').eq('match_id', matchId),
    svc.from('bets').select('user_id, status, stake, payout').eq('match_id', matchId).neq('status', 'cancelled'),
    svc.from('transactions').select('user_id, amount').eq('match_id', matchId).eq('kind', 'reward'),
    svc.from('bank_events').select('user_id, note').eq('match_id', matchId).eq('kind', 'seize'),
  ]);
  const f = deriveFacts(((events ?? []) as MatchEvent[]).map((e) => ({ ...e, seq: Number(e.seq) })));
  const A = `${nm(m.a_f)} & ${nm(m.a_k)}`, B = `${nm(m.b_f)} & ${nm(m.b_k)}`;
  const result = f.goalsA > f.goalsB ? `${A} kazandı` : f.goalsB > f.goalsA ? `${B} kazandı` : `${A} ile ${B} berabere`;
  const title = `Maç bitti: Mavi ${f.goalsA}-${f.goalsB} Kırmızı`;
  const to = new Map<string, PushMessage>();
  for (const u of users ?? []) {
    const parts = [result];
    const mine = (bets ?? []).filter((b: any) => b.user_id === u.id);
    if (mine.length) {
      if (m.bets_voided) parts.push('Bu maçın kuponları iade edildi.');
      else {
        const settled = mine.filter((b: any) => b.status === 'won' || b.status === 'lost');
        const won = settled.filter((b: any) => b.status === 'won');
        const net = settled.reduce((s: number, b: any) => s + Number(b.payout) - Number(b.stake), 0);
        parts.push(`Kuponların: ${won.length}/${settled.length} tuttu, net ${net > 0 ? '+' : ''}${coins(net)} coin`);
      }
    }
    const rw = (rewards ?? []).filter((r: any) => r.user_id === u.id).reduce((s: number, r: any) => s + Number(r.amount), 0);
    if (rw > 0) parts.push(`Maç ödülü +${coins(rw)} coin`);
    for (const z of (seized ?? []).filter((x: any) => x.user_id === u.id)) parts.push(`Banka el koydu: ${z.note}`);
    to.set(u.id, { title, body: parts.join('\n'), tab: mine.length ? 'coupons' : 'match' });
  }
  return sendToUsers(svc, to, 'match_result');
}

/** Pazartesi ekonomi bülteni: haftalık işlemlerden sonra herkese kişisel özet (bir kez) */
export async function notifyWeekBulletin(svc: SupabaseClient) {
  const { data, error } = await svc.rpc('svc_week_bulletins');
  if (error) throw error;
  const rows = (data ?? []) as { user_id: string; bulletin: Record<string, any> }[];
  if (!rows.length) return { sent: 0, failed: 0 };
  const pct = (x: number, d = 1) => `%${(Math.abs(x) * 100).toLocaleString('tr-TR', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
  const to = new Map<string, PushMessage>();
  for (const { user_id, bulletin: b } of rows) {
    const infl = Number(b.inflation ?? 0);
    const worth = Number(b.worth ?? 0);
    const prev = b.worth_prev == null ? null : Number(b.worth_prev);
    const lines = [
      `Enflasyon ${infl < 0 ? '−' : ''}${pct(infl, 2)} · faiz ${pct(Number(b.policy_rate ?? 0), 2)} · dolar ${coins(Number(b.kur ?? 0))}`,
    ];
    const money: string[] = [];
    if (Number(b.tax) > 0) money.push(`vergi −${coins(Number(b.tax))}`);
    if (Number(b.social) > 0) money.push(`Sosyal Fon +${coins(Number(b.social))}`);
    if (Number(b.dividend) > 0) money.push(`temettü +${coins(Number(b.dividend))}`);
    if (money.length) lines.push(money.join(' · '));
    const chg = prev && prev > 0 ? (worth - prev) / prev : null;
    lines.push(`Net varlığın ${coins(Math.round(worth))}${chg === null ? '' : ` (${chg >= 0 ? '+' : '−'}${pct(chg)})`} · ${b.rank}./${b.users}`);
    if (b.star) lines.push(`Haftanın yıldızı: ${b.star}${b.star_change == null ? '' : ` ${Number(b.star_change) >= 0 ? '+' : '−'}${pct(Number(b.star_change))}`}`);
    to.set(user_id, { title: 'Pazartesi ekonomi bülteni', body: lines.join('\n'), tab: 'estate' });
  }
  return sendToUsers(svc, to, 'bulletin');
}

const claim = async (svc: SupabaseClient, key: string) => {
  const { data, error } = await svc.rpc('svc_push_claim', { p_key: key });
  if (error) throw error;
  return data === true;
};

/** Gönderenin son 2 dakikadaki coin/dolar transferleri: alıcıya bildirim (her transfer bir kez) */
export async function notifyTransfers(svc: SupabaseClient, senderId: string) {
  const since = new Date(Date.now() - 120_000).toISOString();
  const { data: me } = await svc.from('profiles').select('display_name').eq('id', senderId).single();
  const to = new Map<string, PushMessage>();
  for (const [table, unit] of [['transactions', 'coin'], ['usd_transactions', 'dolar']] as const) {
    const { data: out } = await svc.from(table).select('id, amount, created_at, note').eq('user_id', senderId).eq('kind', 'transfer').lt('amount', 0).gte('created_at', since);
    for (const t of out ?? []) {
      if (String(t.note ?? '').startsWith('Tapu')) continue;
      const { data: rx } = await svc.from(table).select('user_id').eq('kind', 'transfer').eq('created_at', t.created_at).eq('amount', -Number(t.amount)).neq('user_id', senderId).limit(1).maybeSingle();
      if (!rx || !(await claim(svc, `tx:${table}:${t.id}`))) continue;
      const msg = String(t.note ?? '').match(/: (.*)$/)?.[1];
      const amt = unit === 'dolar' ? `$${coins(-Number(t.amount))}` : `${coins(-Number(t.amount))} coin`;
      to.set(rx.user_id, { title: `${me?.display_name ?? 'Biri'} sana ${amt} gönderdi`, body: msg ? `“${msg}”` : 'Bakiyene eklendi.', tab: 'estate' });
    }
  }
  return sendToUsers(svc, to, 'transfer');
}

/** Satıcı bir kişiye tapu teklifi yaptı: alıcıya bildirim (bir kez) */
export async function notifyOffer(svc: SupabaseClient, sellerId: string, offerId: string) {
  const { data: f } = await svc.from('property_offers').select('id, buyer, price, property_id, status, seller').eq('id', offerId).maybeSingle();
  if (!f || f.seller !== sellerId || f.status !== 'open' || !f.buyer) return { sent: 0, failed: 0 };
  if (!(await claim(svc, `offer:${f.id}`))) return { sent: 0, failed: 0 };
  const [{ data: me }, { data: pr }] = await Promise.all([
    svc.from('profiles').select('display_name').eq('id', sellerId).single(),
    svc.from('properties').select('name').eq('id', f.property_id).single(),
  ]);
  return sendToUsers(svc, new Map([[f.buyer, {
    title: 'Sana tapu teklifi var',
    body: `${me?.display_name ?? 'Biri'}, ${pr?.name ?? 'bir mülkün'} tapusunu sana $${coins(Number(f.price))} karşılığında satmak istiyor.`,
    tab: 'estate' as const,
  }]]), 'offer');
}

/** Günün ilk açılışında: elindeki hisse dünkü kapanışa göre en az %5 oynadıysa (günde bir kez) */
export async function notifyStockMoves(svc: SupabaseClient) {
  const day = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10); // İstanbul günü
  if (!(await claim(svc, `stocks:${day}`))) return { sent: 0, failed: 0 };
  const { data, error } = await svc.rpc('svc_stock_moves', { p_min: 0.05 });
  if (error) throw error;
  const by = new Map<string, string[]>();
  for (const r of (data ?? []) as { user_id: string; stock: string; shares: number; change: number }[]) {
    const c = Number(r.change);
    const line = `${r.stock} ${c >= 0 ? '+' : '−'}%${(Math.abs(c) * 100).toLocaleString('tr-TR', { maximumFractionDigits: 1 })} (${r.shares} lot)`;
    by.set(r.user_id, [...(by.get(r.user_id) ?? []), line]);
  }
  const to = new Map<string, PushMessage>();
  for (const [u, lines] of by) to.set(u, { title: 'Hisselerin bugün sert hareket etti', body: lines.join('\n'), tab: 'estate' });
  return sendToUsers(svc, to, 'stock_move');
}
