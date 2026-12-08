-- Profil rengi, bildirim tercihleri, bildirimlerin tek sefer gönderilmesi için kayıt.

-- Kişinin seçtiği renk (isminin yanındaki nokta, profil harfi, grafikler)
alter table public.profiles add column color text check (color ~ '^#[0-9a-fA-F]{6}$');

create or replace function public.set_my_color(p_color text) returns void
language plpgsql security definer set search_path = public as $$
declare me profiles;
begin
  me := require_active();
  if p_color is not null and p_color !~ '^#[0-9a-fA-F]{6}$' then raise exception 'Geçersiz renk' using errcode = 'P0001'; end if;
  update profiles set color = p_color where id = me.id;
end $$;

-- Bildirim türleri: kişi istemediğini kapatır (kayıt yoksa açık)
--   match_open: bahisler açıldı · match_result: maç sonucu ve kuponların · bulletin: pazartesi bülteni
--   transfer: sana coin/dolar gönderildi · offer: sana tapu teklifi · stock_move: hissen sert hareket etti · bank: banka uyarıları
create table public.push_prefs (
  user_id uuid not null references public.profiles (id) on delete cascade,
  key text not null check (key in ('match_open', 'match_result', 'bulletin', 'transfer', 'offer', 'stock_move', 'bank')),
  enabled boolean not null,
  primary key (user_id, key)
);

create or replace function public.set_push_pref(p_key text, p_enabled boolean) returns void
language plpgsql security definer set search_path = public as $$
declare me profiles;
begin
  me := require_active();
  insert into push_prefs (user_id, key, enabled) values (me.id, p_key, p_enabled)
  on conflict (user_id, key) do update set enabled = excluded.enabled;
end $$;

-- Aynı bildirimin iki kez gitmemesi için (sunucu)
create table public.push_log (
  key text primary key,
  created_at timestamptz not null default now()
);

create or replace function public.svc_push_claim(p_key text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  insert into push_log (key) values (p_key);
  return true;
exception when unique_violation then
  return false;
end $$;

-- Günün sert hareket eden hisseleri (dünkü kapanışa göre en az %5): elinde tutanlar
create or replace function public.svc_stock_moves(p_min numeric default 0.05)
returns table (user_id uuid, stock text, shares int, change numeric)
language sql stable security definer set search_path = public as $$
  with today as (select (date_trunc('day', now() at time zone 'Europe/Istanbul') at time zone 'Europe/Istanbul') t0),
  c as (
    select s.id, s.name, private.stock_price(s.fundamental, s.held) now_p,
      (select p.price from stock_prices p, today where p.stock_id = s.id and p.created_at < today.t0 order by p.created_at desc limit 1) prev_p
    from stocks s where s.active
  )
  select h.user_id, c.name, h.shares, round(c.now_p / c.prev_p - 1, 4)
  from c join stock_holdings h on h.stock_id = c.id
  where c.prev_p > 0 and abs(c.now_p / c.prev_p - 1) >= p_min;
$$;

-- economy_tick: yeni gün başladıysa istemci günlük bildirimleri (hisse hareketleri) tetiklesin
create or replace function public.economy_tick() returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_week date := date_trunc('week', private.istanbul_today())::date; v_ran boolean := false; v_new_day boolean := false;
begin
  perform require_active();
  perform pg_advisory_xact_lock(hashtext('economy_tick'));
  if not exists (select 1 from economy_snapshots where day = private.istanbul_today()) then
    perform private.snapshot_today();
    v_new_day := true;
  end if;
  if not exists (select 1 from economy_weeks where week = v_week) then
    if not exists (select 1 from economy_weeks) then
      insert into economy_weeks (week, baseline, gini_before, gini_after, loan_rate, deposit_rate)
      values (v_week, true, private.gini(), private.gini(), private.bank_setting('loan_rate'), private.bank_setting('deposit_rate'));
    else
      perform private.run_week(v_week);
      v_ran := true;
    end if;
  end if;
  return jsonb_build_object('week', v_week, 'ran', v_ran, 'new_day', v_new_day,
    'bulletin_pending', exists (select 1 from economy_weeks where not baseline and notified_at is null));
end $$;

alter table public.push_prefs enable row level security;
alter table public.push_log enable row level security;
create policy push_prefs_own on public.push_prefs for select to authenticated using (user_id = auth.uid());
revoke all on public.push_prefs, public.push_log from anon, authenticated;
grant select on public.push_prefs to authenticated;
grant all on public.push_prefs, public.push_log to service_role;

revoke execute on function public.set_my_color(text), public.set_push_pref(text, boolean), public.svc_push_claim(text), public.svc_stock_moves(numeric) from public, anon;
grant execute on function public.set_my_color(text), public.set_push_pref(text, boolean) to authenticated;
revoke execute on function public.svc_push_claim(text), public.svc_stock_moves(numeric) from authenticated;
grant execute on function public.svc_push_claim(text), public.svc_stock_moves(numeric) to service_role;
