// Kombine kupon oranı. Kullanıcı seçimlerini gönderir; oran, maç açılırken saklanan model örneklerinden
// simülasyonla hesaplanır ve kullanıcıya özel teklif olarak kaydedilir (place_combo bunu doğrular).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { COMBO, comboOdds, comboProbFor, decodeDraws, type HalfSims, legsKey, type Scenario, simulateHalves } from '../_shared/combo.ts';
import { cors, HttpError, isUuid, json } from '../_shared/http.ts';
import type { BetRule, Lineup } from '../_shared/types.ts';

const URL = Deno.env.get('SUPABASE_URL')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

// aynı maçın simülasyonları kısa süre bellekte tutulur (sıcak çalışmada her teklif için yeniden üretilmez)
const cache = new Map<string, { at: number; sims: HalfSims; best: Scenario }>();

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    if (req.method !== 'POST') throw new HttpError(405, 'Sadece POST');
    const authHeader = req.headers.get('Authorization') ?? '';
    const userClient = createClient(URL, ANON, { global: { headers: { Authorization: authHeader } }, auth: { persistSession: false } });
    const { data: u, error: ue } = await userClient.auth.getUser(authHeader.replace(/^Bearer\s+/i, ''));
    if (ue || !u.user) throw new HttpError(401, 'Oturum geçersiz, tekrar giriş yapın');

    const body = await req.json().catch(() => ({}));
    const matchId = body?.match_id;
    const ids: string[] = Array.isArray(body?.selection_ids) ? body.selection_ids : [];
    if (!isUuid(matchId) || !ids.every(isUuid)) throw new HttpError(400, 'Geçersiz istek');
    if (new Set(ids).size !== ids.length || ids.length < COMBO.minLegs || ids.length > COMBO.maxLegs)
      throw new HttpError(400, `Kombine kupon ${COMBO.minLegs} ile ${COMBO.maxLegs} seçim arasında olmalı`);

    // kullanıcının yetkisiyle oku: göremediği maçın seçimlerini göremez
    const [{ data: m }, { data: sels }] = await Promise.all([
      userClient.from('matches').select('id,status,a_f,a_k,b_f,b_k').eq('id', matchId).maybeSingle(),
      userClient.from('selections').select('id,match_id,market_id,rule,odds').in('id', ids),
    ]);
    if (!m) throw new HttpError(404, 'Maç bulunamadı');
    if (m.status !== 'open') throw new HttpError(400, 'Bu maçın bahisleri kapandı');
    if (!sels || sels.length !== ids.length || sels.some((s) => s.match_id !== matchId)) throw new HttpError(400, 'Seçenek bulunamadı');
    if (sels.some((s) => s.odds === null)) throw new HttpError(400, 'Seçeneklerden biri bahse kapalı');
    if (new Set(sels.map((s) => s.market_id)).size !== sels.length) throw new HttpError(400, 'Aynı bahis türünden tek seçim eklenebilir');

    const svc = createClient(URL, SERVICE, { auth: { persistSession: false } });
    let sims = cache.get(matchId)?.sims;
    let best = cache.get(matchId)?.best ?? 'N';
    if (!sims) {
      const { data: ms } = await svc.from('match_sims').select('draws, alt').eq('match_id', matchId).maybeSingle();
      // devre arası durumları olmayan eski maçlarda kombine yok (takımın mevki kararı fiyatlanamaz)
      if (!ms?.alt) throw new HttpError(400, 'Bu maçta kombine kupon yok (yeni açılan maçlarda var)');
      const l: Lineup = { AF: m.a_f, AK: m.a_k, BF: m.b_f, BK: m.b_k };
      const alt: Partial<Record<Scenario, ReturnType<typeof decodeDraws>>> = {};
      const raw = ms.alt as Record<string, string>;
      best = (raw.best as Scenario) ?? 'N';
      for (const k of ['A', 'B', 'AB'] as const) if (raw[k]) alt[k] = decodeDraws(raw[k]);
      sims = simulateHalves(decodeDraws(ms.draws), l, alt);
      for (const [k, v] of cache) if (Date.now() - v.at > 30 * 60_000) cache.delete(k);
      cache.set(matchId, { at: Date.now(), sims, best });
    }
    // oyuncu bahsi varsa: takımlar devre arasında kupona en uygun mevki kararını verebilir varsayımıyla
    const p = comboProbFor(sims, sels.map((s) => s.rule as BetRule), best);
    const odds = comboOdds(p);
    if (odds === null) {
      return json({ prob: p, odds: null, reason: p < COMBO.minProb ? 'Bu seçimler birlikte neredeyse hiç olmuyor' : 'Bu kombinasyon neredeyse kesin, bahse kapalı' });
    }
    const { error } = await svc.from('combo_quotes').upsert({
      user_id: u.user.id, match_id: matchId, legs_key: legsKey(ids), legs: ids,
      prob: Math.round(p * 1e6) / 1e6, odds, created_at: new Date().toISOString(),
    });
    if (error) throw new Error(error.message);
    return json({ prob: p, odds });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    console.error(e);
    return json({ error: e instanceof Error ? e.message : String(e) }, status);
  }
});
