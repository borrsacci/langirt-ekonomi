// Futbol bülteni senkronu. Futbol sekmesini açan her kullanıcı tetikler; iş kendini kısar:
//  - oranlar en fazla 20 saatte bir (admin "Şimdi yenile" ile hemen),
//  - skorlar sadece sonucu bekleyen kupon varsa, her lig için en fazla 3 saatte bir.
// The Odds API ücretsiz paketi ayda 500 kredi: oran çağrısı lig başına 2, skor çağrısı 2 kredi.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { cors, HttpError, json } from '../_shared/http.ts';
import { type ApiEvent, type ApiScore, DEFAULT_LEAGUES, finalScore, LEAGUES, toEventRow } from '../_shared/sports.ts';

const URL = Deno.env.get('SUPABASE_URL')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const BASE = Deno.env.get('ODDS_API_BASE') ?? 'https://api.the-odds-api.com';
const KEY = Deno.env.get('ODDS_API_KEY') ?? '';

const ODDS_EVERY = '20 hours';
const SCORES_EVERY = '3 hours';
const RESERVE_ODDS = 30; // bu kadar kredi kalınca oranlar yenilenmez (skorlar kuponları kapatabilsin)
const RESERVE_SCORES = 4;

let remaining: number | null = null;

async function api<T>(path: string, params: Record<string, string>): Promise<T> {
  const q = new URLSearchParams({ apiKey: KEY, ...params });
  const r = await fetch(`${BASE}/v4${path}?${q}`);
  const rem = r.headers.get('x-requests-remaining');
  if (rem != null && rem !== '') remaining = Number(rem);
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    throw new Error(`Oran servisi ${r.status}: ${t.slice(0, 160)}`);
  }
  return (await r.json()) as T;
}

const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const body = await req.json().catch(() => ({}));
    const svc = createClient(URL, SERVICE, { auth: { persistSession: false } });
    const authHeader = req.headers.get('Authorization') ?? '';
    const userClient = createClient(URL, ANON, { global: { headers: { Authorization: authHeader } }, auth: { persistSession: false } });
    const { data: u } = await userClient.auth.getUser(authHeader.replace(/^Bearer\s+/i, ''));
    if (!u?.user) throw new HttpError(401, 'Oturum geçersiz');
    const { data: me } = await svc.from('profiles').select('is_admin,status').eq('id', u.user.id).single();
    if (me?.status !== 'active') throw new HttpError(403, 'Hesabınız aktif değil');
    const force = body.force === true;
    if (force && !me.is_admin) throw new HttpError(403, 'Bu işlem sadece admin içindir');

    if (!KEY) return json({ configured: false });

    const { data: st } = await svc.from('app_settings').select('key,value').in('key', ['sports_leagues', 'sports_sync']);
    const leaguesRaw = st?.find((x) => x.key === 'sports_leagues')?.value;
    const sync = (st?.find((x) => x.key === 'sports_sync')?.value ?? {}) as Record<string, unknown>;
    const leagues = (Array.isArray(leaguesRaw) ? leaguesRaw : DEFAULT_LEAGUES).filter((k: string) => k in LEAGUES) as string[];
    const lastRem = typeof sync.remaining === 'number' ? sync.remaining : null;
    const out = { configured: true, odds: 0, scores: 0, settled: 0, errors: [] as string[] };

    // 1) Oranlar
    const canOdds = force || lastRem == null || lastRem > RESERVE_ODDS;
    if (canOdds && leagues.length) {
      const { data: claimed } = await svc.rpc('svc_sports_claim', { p_key: 'odds_at', p_every: force ? '1 minute' : ODDS_EVERY });
      if (claimed) {
        const now = new Date();
        const to = new Date(now.getTime() + 6 * 86400_000);
        for (const lg of leagues) {
          try {
            const evs = await api<ApiEvent[]>(`/sports/${lg}/odds`, {
              regions: 'eu', markets: 'h2h,totals', oddsFormat: 'decimal', dateFormat: 'iso',
              commenceTimeFrom: iso(now), commenceTimeTo: iso(to),
            });
            const rows = evs.map(toEventRow).filter((r) => r.odds_home || r.odds_over);
            if (rows.length) {
              const { data, error } = await svc.rpc('svc_sports_upsert', { p_rows: rows });
              if (error) throw new Error(error.message);
              out.odds += Number(data ?? 0);
            }
          } catch (e) {
            out.errors.push(`${LEAGUES[lg]}: ${e instanceof Error ? e.message : e}`);
          }
        }
      }
    }

    // 2) Skorlar: sadece sonucu bekleyen kupon olan ligler
    const { data: pend } = await svc.rpc('svc_sports_pending_leagues');
    const results: { id: string; home_score: number; away_score: number }[] = [];
    for (const lg of (pend ?? []) as string[]) {
      if (remaining != null ? remaining <= RESERVE_SCORES : lastRem != null && lastRem <= RESERVE_SCORES) break;
      const { data: claimed } = await svc.rpc('svc_sports_claim', { p_key: `scores_at:${lg}`, p_every: force ? '1 minute' : SCORES_EVERY });
      if (!claimed) continue;
      try {
        const sc = await api<ApiScore[]>(`/sports/${lg}/scores`, { daysFrom: '3', dateFormat: 'iso' });
        for (const s of sc) {
          const f = finalScore(s);
          if (f) results.push({ id: s.id, home_score: f[0], away_score: f[1] });
        }
        out.scores++;
      } catch (e) {
        out.errors.push(`${LEAGUES[lg] ?? lg} skorları: ${e instanceof Error ? e.message : e}`);
      }
    }

    // 3) Sonuçlandırma (ertelenen maçları da kapatır)
    const { data: settled, error: se } = await svc.rpc('svc_sports_results', { p_rows: results });
    if (se) throw new Error(se.message);
    out.settled = Number(settled ?? 0);

    const note: Record<string, unknown> = {};
    if (remaining != null) note.remaining = remaining;
    if (out.errors.length) note.last_error = out.errors.join(' · ');
    else if (out.odds || out.scores) note.last_error = null;
    if (Object.keys(note).length) await svc.rpc('svc_sports_note', { p: note });

    return json({ ...out, remaining: remaining ?? lastRem });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    console.error(e);
    return json({ error: e instanceof Error ? e.message : String(e) }, status);
  }
});
