-- Futbol bülteni: gerçek maçlar, gerçek oranlar (The Odds API, bahis sitelerinin ortalaması).
-- Oranlar ve sonuçlar sadece sunucu fonksiyonu (sports-sync) tarafından yazılır; kullanıcı yalnızca kupon yapar.

alter table public.transactions drop constraint if exists transactions_kind_check;
alter table public.transactions add constraint transactions_kind_check
  check (kind in ('signup', 'bet', 'payout', 'refund', 'admin', 'reward', 'property', 'rent', 'sponsor', 'sports'));

-- tam (kaymasız) çarpım
create aggregate public.mul(numeric) (sfunc = numeric_mul, stype = numeric, initcond = '1');

create table public.sports_events (
  id text primary key,                         -- The Odds API etkinlik kimliği
  sport_key text not null,
  league text not null,
  home text not null,
  away text not null,
  commence_time timestamptz not null,
  odds_home numeric(8,2),
  odds_draw numeric(8,2),
  odds_away numeric(8,2),
  odds_over numeric(8,2),
  odds_under numeric(8,2),
  bookmakers int not null default 0,
  home_score int,
  away_score int,
  status text not null default 'scheduled' check (status in ('scheduled', 'finished', 'void')),
  odds_updated_at timestamptz,
  completed_at timestamptz
);
create index sports_events_time on public.sports_events (commence_time);
create index sports_events_pending on public.sports_events (sport_key, commence_time) where status = 'scheduled';

create table public.sports_coupons (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  stake numeric(12,2) not null check (stake >= 2),
  odds numeric(12,2) not null check (odds >= 1),
  status text not null default 'open' check (status in ('open', 'won', 'lost', 'void')),
  payout numeric(14,2),
  created_at timestamptz not null default now(),
  settled_at timestamptz
);
create index sports_coupons_user on public.sports_coupons (user_id, created_at desc);
create index sports_coupons_open on public.sports_coupons (status) where status = 'open';

create table public.sports_coupon_legs (
  coupon_id uuid not null references public.sports_coupons(id) on delete cascade,
  event_id text not null references public.sports_events(id),
  pick text not null check (pick in ('1', 'X', '2', 'O', 'U')),
  odds numeric(8,2) not null check (odds > 1),
  result text not null default 'pending' check (result in ('pending', 'won', 'lost', 'void')),
  primary key (coupon_id, event_id)
);
create index sports_legs_event on public.sports_coupon_legs (event_id) where result = 'pending';

insert into public.app_settings (key, value) values
  ('sports_leagues', '["soccer_turkey_super_league","soccer_epl","soccer_spain_la_liga","soccer_italy_serie_a","soccer_germany_bundesliga"]'::jsonb),
  ('sports_sync', '{}'::jsonb)
on conflict (key) do nothing;

alter table public.sports_events enable row level security;
alter table public.sports_coupons enable row level security;
alter table public.sports_coupon_legs enable row level security;

create policy sports_events_read on public.sports_events for select to authenticated
  using (exists (select 1 from profiles where id = auth.uid() and status = 'active'));
-- Kuponlar herkese açık (langırt kuponları gibi): kim ne oynadı görülsün
create policy sports_coupons_read on public.sports_coupons for select to authenticated
  using (exists (select 1 from profiles where id = auth.uid() and status = 'active'));
create policy sports_legs_read on public.sports_coupon_legs for select to authenticated
  using (exists (select 1 from profiles where id = auth.uid() and status = 'active'));

-- Bir seçimin sonucu. Toplam gol çizgisi 2,5 (beraberlik olmaz).
create or replace function public.sports_pick_result(p_pick text, h int, a int) returns text
language sql immutable as $$
  select case
    when h is null or a is null then 'pending'
    when p_pick = '1' then case when h > a then 'won' else 'lost' end
    when p_pick = 'X' then case when h = a then 'won' else 'lost' end
    when p_pick = '2' then case when h < a then 'won' else 'lost' end
    when p_pick = 'O' then case when h + a > 2.5 then 'won' else 'lost' end
    when p_pick = 'U' then case when h + a < 2.5 then 'won' else 'lost' end
  end;
$$;

create or replace function public.place_sports_coupon(p_stake numeric, p_legs jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  me profiles; leg jsonb; e sports_events; v_odds numeric; v_cur numeric; v_total numeric := 1;
  v_id uuid; v_n int; nb numeric; v_seen text[] := '{}';
begin
  me := require_active();
  if p_stake is null or p_stake < 2 then raise exception 'En az bahis 2 coin' using errcode = 'P0001'; end if;
  if p_stake <> round(p_stake, 2) then raise exception 'Tutar en fazla 2 ondalık olabilir' using errcode = 'P0001'; end if;
  v_n := coalesce(jsonb_array_length(p_legs), 0);
  if v_n < 1 then raise exception 'Kupona en az bir maç ekleyin' using errcode = 'P0001'; end if;
  if v_n > 12 then raise exception 'Bir kuponda en fazla 12 maç olabilir' using errcode = 'P0001'; end if;

  insert into sports_coupons (user_id, stake, odds) values (me.id, p_stake, 1) returning id into v_id;
  for leg in select * from jsonb_array_elements(p_legs) loop
    select * into e from sports_events where id = leg ->> 'event_id' for share;
    if e.id is null then raise exception 'Maç bulunamadı' using errcode = 'P0001'; end if;
    if e.id = any (v_seen) then raise exception 'Aynı maç kupona bir kez eklenebilir' using errcode = 'P0001'; end if;
    v_seen := v_seen || e.id;
    if e.status <> 'scheduled' or e.commence_time <= now() then
      raise exception '% - % başladı, kupondan çıkarın', e.home, e.away using errcode = 'P0001';
    end if;
    v_cur := case leg ->> 'pick'
      when '1' then e.odds_home when 'X' then e.odds_draw when '2' then e.odds_away
      when 'O' then e.odds_over when 'U' then e.odds_under end;
    if v_cur is null or v_cur <= 1 then raise exception 'Bu seçenek bahse kapalı' using errcode = 'P0001'; end if;
    v_odds := (leg ->> 'odds')::numeric;
    if v_odds is distinct from v_cur then
      raise exception 'Oranlar güncellendi, kuponu kontrol edin' using errcode = 'P0001';
    end if;
    insert into sports_coupon_legs (coupon_id, event_id, pick, odds) values (v_id, e.id, leg ->> 'pick', v_cur);
    v_total := v_total * v_cur;
  end loop;
  v_total := round(v_total, 2);
  if v_total > 5000 then raise exception 'Toplam oran en fazla 5000 olabilir' using errcode = 'P0001'; end if;
  update sports_coupons set odds = v_total where id = v_id;

  select * into me from profiles where id = me.id for update;
  if me.balance < p_stake then raise exception 'Yetersiz bakiye' using errcode = 'P0001'; end if;
  nb := ledger(me.id, -p_stake, 'sports', null, null, 'Futbol kuponu (' || v_n || ' maç, oran ' || replace(v_total::text, '.', ',') || ')');
  return jsonb_build_object('coupon_id', v_id, 'odds', v_total, 'balance', nb);
end $$;

-- Açık kuponları sonuçlandırır. Kaybeden tek maç kuponu yakar; ertelenen (void) maç oran 1 sayılır.
create or replace function public.settle_sports() returns int
language plpgsql security definer set search_path = public as $$
declare c record; v_lost boolean; v_pending boolean; v_odds numeric; v_all_void boolean; v_any_void boolean; v_pay numeric; n int := 0;
begin
  update sports_coupon_legs l set result = case when e.status = 'void' then 'void' else sports_pick_result(l.pick, e.home_score, e.away_score) end
  from sports_events e
  where e.id = l.event_id and l.result = 'pending' and e.status in ('finished', 'void');

  for c in select * from sports_coupons where status = 'open' for update skip locked loop
    select bool_or(result = 'lost'), bool_or(result = 'pending'), bool_and(result = 'void'), bool_or(result = 'void'),
           round(mul(case when result = 'won' then odds else 1 end), 2)
      into v_lost, v_pending, v_all_void, v_any_void, v_odds
      from sports_coupon_legs where coupon_id = c.id;
    if v_lost then
      update sports_coupons set status = 'lost', payout = 0, settled_at = now() where id = c.id;
      n := n + 1;
    elsif not v_pending then
      if v_all_void then
        update sports_coupons set status = 'void', payout = c.stake, settled_at = now() where id = c.id;
        perform ledger(c.user_id, c.stake, 'sports', null, null, 'Futbol kuponu iadesi (maçlar ertelendi)');
      else
        -- ertelenen maç yoksa kupondaki toplam oran aynen geçerli
        v_pay := round(c.stake * case when v_any_void then v_odds else c.odds end, 2);
        update sports_coupons set status = 'won', payout = v_pay, settled_at = now() where id = c.id;
        perform ledger(c.user_id, v_pay, 'sports', null, null, 'Futbol kuponu kazandı');
      end if;
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

-- Senkron işinin tek seferde bir kez çalışması için zaman damgası "kapma"
create or replace function public.svc_sports_claim(p_key text, p_every interval) returns boolean
language plpgsql security definer set search_path = public as $$
declare v jsonb; t timestamptz;
begin
  select value into v from app_settings where key = 'sports_sync' for update;
  t := nullif(v ->> p_key, '')::timestamptz;
  if t is not null and t > now() - p_every then return false; end if;
  update app_settings set value = coalesce(v, '{}'::jsonb) || jsonb_build_object(p_key, now()) where key = 'sports_sync';
  return true;
end $$;

create or replace function public.svc_sports_note(p jsonb) returns void
language sql security definer set search_path = public as $$
  update app_settings set value = value || p where key = 'sports_sync';
$$;

-- Bültendeki oranları yazar. Başlamış/bitmiş maçların oranı ve takımları değişmez.
create or replace function public.svc_sports_upsert(p_rows jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  insert into sports_events as e (id, sport_key, league, home, away, commence_time,
    odds_home, odds_draw, odds_away, odds_over, odds_under, bookmakers, odds_updated_at)
  select r.id, r.sport_key, r.league, r.home, r.away, r.commence_time,
    r.odds_home, r.odds_draw, r.odds_away, r.odds_over, r.odds_under, coalesce(r.bookmakers, 0), now()
  from jsonb_to_recordset(p_rows) as r(id text, sport_key text, league text, home text, away text, commence_time timestamptz,
    odds_home numeric, odds_draw numeric, odds_away numeric, odds_over numeric, odds_under numeric, bookmakers int)
  where r.id is not null and r.commence_time is not null
  on conflict (id) do update set
    commence_time = excluded.commence_time, league = excluded.league,
    odds_home = excluded.odds_home, odds_draw = excluded.odds_draw, odds_away = excluded.odds_away,
    odds_over = excluded.odds_over, odds_under = excluded.odds_under,
    bookmakers = excluded.bookmakers, odds_updated_at = now()
  where e.status = 'scheduled' and e.commence_time > now();
  get diagnostics n = row_count;
  return n;
end $$;

-- Sonuç beklenen kuponu olan ve başlamasının üzerinden en az 2 saat geçmiş maçların ligleri
create or replace function public.svc_sports_pending_leagues() returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct e.sport_key), '{}')
  from sports_events e
  where e.status = 'scheduled' and e.commence_time < now() - interval '2 hours'
    and exists (select 1 from sports_coupon_legs l where l.event_id = e.id and l.result = 'pending');
$$;

-- Skorları işler, 3 günü geçen sonuçsuz maçları ertelendi sayar, kuponları sonuçlandırır
create or replace function public.svc_sports_results(p_rows jsonb) returns int
language plpgsql security definer set search_path = public as $$
begin
  update sports_events e set home_score = r.home_score, away_score = r.away_score, status = 'finished', completed_at = now()
  from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) as r(id text, home_score int, away_score int)
  where e.id = r.id and e.status = 'scheduled' and e.commence_time < now()
    and r.home_score >= 0 and r.away_score >= 0;
  update sports_events set status = 'void', completed_at = now()
  where status = 'scheduled' and commence_time < now() - interval '3 days';
  return settle_sports();
end $$;

create or replace function public.admin_set_sports_leagues(p_leagues text[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_admin();
  if p_leagues is null or cardinality(p_leagues) > 8 then raise exception 'En fazla 8 lig seçilebilir' using errcode = 'P0001'; end if;
  update app_settings set value = to_jsonb(p_leagues) where key = 'sports_leagues';
end $$;

revoke execute on function public.place_sports_coupon(numeric, jsonb), public.settle_sports(),
  public.svc_sports_claim(text, interval), public.svc_sports_note(jsonb), public.svc_sports_upsert(jsonb), public.svc_sports_pending_leagues(), public.svc_sports_results(jsonb), public.admin_set_sports_leagues(text[]) from public, anon, authenticated;
grant execute on function public.place_sports_coupon(numeric, jsonb), public.admin_set_sports_leagues(text[]) to authenticated;
grant execute on function public.settle_sports(), public.svc_sports_claim(text, interval), public.svc_sports_note(jsonb), public.svc_sports_upsert(jsonb), public.svc_sports_pending_leagues(), public.svc_sports_results(jsonb) to service_role;

revoke all on public.sports_events, public.sports_coupons, public.sports_coupon_legs from anon, authenticated;
grant select on public.sports_events, public.sports_coupons, public.sports_coupon_legs to authenticated;
grant all on public.sports_events, public.sports_coupons, public.sports_coupon_legs to service_role;

alter publication supabase_realtime add table public.sports_coupons, public.sports_events;
