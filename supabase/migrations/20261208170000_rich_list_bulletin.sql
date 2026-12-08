-- Zenginler listesi, net varlık geçmişi ve pazartesi ekonomi bülteni.
--   Net varlık = coin + mevduat + (dolar + mülklere yatırılan dolar) × kur + hisseler (son fiyat) − kredi borcu
--   Her gün (ekonomi kaydı alındıkça) herkesin net varlığı ve kalemleri kaydedilir → grafik ve haftalık değişim.
--   Pazartesi haftalık işlemlerden sonra herkese kişisel bülten bildirimi gider (bir kez).

create table public.net_worth_daily (
  day date not null,
  user_id uuid not null references public.profiles (id) on delete cascade,
  worth numeric(16, 2) not null,
  coin numeric(16, 2) not null,
  deposit numeric(16, 2) not null,
  usd_value numeric(16, 2) not null,
  property_value numeric(16, 2) not null,
  stocks_value numeric(16, 2) not null,
  loans numeric(16, 2) not null,
  primary key (day, user_id)
);
create index net_worth_daily_user on public.net_worth_daily (user_id, day);

alter table public.economy_weeks add column notified_at timestamptz;

-- Net varlık kalemleri (tek kaynak)
create or replace function private.worth_parts(p_user uuid)
returns table (coin numeric, deposit numeric, usd_value numeric, property_value numeric, stocks_value numeric, loans numeric, worth numeric)
language sql stable security definer set search_path = public as $$
  with k as (select coalesce(private.kur(), 100) kur), x as (
    select p.balance coin,
      coalesce((select a.deposit from bank_accounts a where a.user_id = p.id), 0) deposit,
      round(p.usd * k.kur, 2) usd_value,
      round(coalesce((select sum(o.invested) from property_owners o where o.user_id = p.id), 0) * k.kur, 2) property_value,
      coalesce((select sum(round(h.shares * private.stock_price(s.fundamental, s.held), 2)) from stock_holdings h join stocks s on s.id = h.stock_id where h.user_id = p.id), 0) stocks_value,
      coalesce((select sum(l.outstanding) from loans l where l.user_id = p.id and l.status in ('active', 'default')), 0) loans
    from profiles p, k where p.id = p_user
  )
  select coin, deposit, usd_value, property_value, stocks_value, loans,
         coin + deposit + usd_value + property_value + stocks_value - loans from x;
$$;

create or replace function private.net_worth(p_user uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select worth from private.worth_parts(p_user);
$$;

create or replace function private.record_net_worth(p_day date) returns void
language sql security definer set search_path = public as $$
  insert into net_worth_daily (day, user_id, worth, coin, deposit, usd_value, property_value, stocks_value, loans)
  select p_day, p.id, w.worth, w.coin, w.deposit, w.usd_value, w.property_value, w.stocks_value, w.loans
  from profiles p, lateral private.worth_parts(p.id) w where p.status = 'active'
  on conflict (day, user_id) do update set worth = excluded.worth, coin = excluded.coin, deposit = excluded.deposit,
    usd_value = excluded.usd_value, property_value = excluded.property_value, stocks_value = excluded.stocks_value, loans = excluded.loans;
$$;

create or replace function private.on_snapshot_worth() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform private.record_net_worth(new.day);
  return null;
end $$;
create trigger snapshots_net_worth after insert or update on public.economy_snapshots
  for each row execute function private.on_snapshot_worth();

-- Bugünün kaydını hemen al (geçmiş oluşmaya bugünden başlar)
select private.record_net_worth((now() at time zone 'Europe/Istanbul')::date);

-- Zenginler listesi: canlı net varlık, kalemler, 7 günlük değişim
create or replace function public.rich_list()
returns table (rank int, user_id uuid, name text, worth numeric, coin numeric, deposit numeric, usd_value numeric,
               property_value numeric, stocks_value numeric, loans numeric, change_7d numeric)
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_active();
  return query
  select (row_number() over (order by w.worth desc))::int, p.id, p.display_name, w.worth, w.coin, w.deposit, w.usd_value,
    w.property_value, w.stocks_value, w.loans,
    (select round(w.worth / nullif(d.worth, 0) - 1, 4) from net_worth_daily d
      where d.user_id = p.id and d.day <= (now() at time zone 'Europe/Istanbul')::date - 7 order by d.day desc limit 1)
  from profiles p, lateral private.worth_parts(p.id) w
  where p.status = 'active'
  order by w.worth desc;
end $$;

-- Bir kişinin net varlık geçmişi (bugün canlı değerle)
create or replace function public.net_worth_history(p_user uuid, p_days int default 180)
returns table (day date, worth numeric)
language plpgsql stable security definer set search_path = public as $$
declare v_today date := (now() at time zone 'Europe/Istanbul')::date;
begin
  perform require_active();
  return query
  select d.day, d.worth from net_worth_daily d
  where d.user_id = p_user and d.day > v_today - greatest(least(p_days, 730), 1) and d.day < v_today
  union all
  select v_today, private.net_worth(p_user)
  order by 1;
end $$;

-- Haftalık bülten: bir kişi için geçen haftanın özeti
create or replace function private.week_bulletin(p_user uuid, p_week date) returns jsonb
language sql stable security definer set search_path = public as $$
  with w as (select * from economy_weeks where week = p_week),
  -- bu haftanın işlemi (vergi, fon, temettü) ile bir önceki haftanınki arasındaki dönem
  range as (select (select created_at from economy_weeks where week = p_week) hi,
                   coalesce((select created_at from economy_weeks where week < p_week order by week desc limit 1), '-infinity') lo),
  me as (
    select
      coalesce(-(select sum(t.amount) from transactions t where t.user_id = p_user and t.kind = 'tax' and t.note = 'Haftalık servet vergisi'
        and t.created_at > (select lo from range) and t.created_at <= (select hi from range)), 0) tax,
      coalesce((select sum(t.amount) from transactions t where t.user_id = p_user and t.kind = 'social'
        and t.created_at > (select lo from range) and t.created_at <= (select hi from range)), 0) social,
      coalesce((select sum(t.amount) from transactions t where t.user_id = p_user and t.kind = 'dividend'
        and t.created_at > (select lo from range) and t.created_at <= (select hi from range)), 0) dividend,
      private.net_worth(p_user) worth,
      (select d.worth from net_worth_daily d where d.user_id = p_user and d.day <= p_week - 7 order by d.day desc limit 1) worth_prev
  ),
  rnk as (
    select r.rank, r.n from (
      select p.id, row_number() over (order by private.net_worth(p.id) desc)::int rank, count(*) over ()::int n
      from profiles p where p.status = 'active') r where r.id = p_user
  ),
  star as (
    select s.name, round(private.stock_price(s.fundamental, s.held) / nullif(
      (select sp.price from stock_prices sp where sp.stock_id = s.id and sp.created_at < (select lo from range) order by sp.created_at desc limit 1), 0) - 1, 4) chg
    from stocks s where s.active order by 2 desc nulls last limit 1
  )
  select jsonb_build_object(
    'week', p_week, 'inflation', w.inflation, 'policy_rate', w.policy_rate, 'kur', private.kur(),
    'tax', me.tax, 'social', me.social, 'dividend', me.dividend,
    'worth', me.worth, 'worth_prev', me.worth_prev,
    'rank', rnk.rank, 'users', rnk.n,
    'star', star.name, 'star_change', star.chg)
  from w, me, rnk left join star on true;
$$;

create or replace function public.my_week_bulletin() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me profiles; v_week date;
begin
  me := require_active();
  select week into v_week from economy_weeks where not baseline order by week desc limit 1;
  if v_week is null then return null; end if;
  return private.week_bulletin(me.id, v_week);
end $$;

-- Bildirim için (sunucu): son haftanın bülteni henüz gönderilmediyse işaretle ve herkesinkini döndür
create or replace function public.svc_week_bulletins() returns table (user_id uuid, bulletin jsonb)
language plpgsql security definer set search_path = public as $$
declare v_week date;
begin
  update economy_weeks set notified_at = now()
  where week = (select week from economy_weeks where not baseline order by week desc limit 1) and notified_at is null
  returning week into v_week;
  if v_week is null then return; end if;
  return query select p.id, private.week_bulletin(p.id, v_week) from profiles p where p.status = 'active';
end $$;

-- economy_tick: bülten bekliyorsa istemci bildirimi tetiklesin
create or replace function public.economy_tick() returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_week date := date_trunc('week', private.istanbul_today())::date; v_ran boolean := false;
begin
  perform require_active();
  perform pg_advisory_xact_lock(hashtext('economy_tick'));
  if not exists (select 1 from economy_snapshots where day = private.istanbul_today()) then
    perform private.snapshot_today();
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
  return jsonb_build_object('week', v_week, 'ran', v_ran,
    'bulletin_pending', exists (select 1 from economy_weeks where not baseline and notified_at is null));
end $$;

alter table public.net_worth_daily enable row level security;
create policy nwd_read on public.net_worth_daily for select to authenticated using (is_active());
revoke all on public.net_worth_daily from anon, authenticated;
grant select on public.net_worth_daily to authenticated;
grant all on public.net_worth_daily to service_role;
grant update (notified_at) on public.economy_weeks to service_role;

revoke execute on function private.worth_parts(uuid), private.record_net_worth(date), private.on_snapshot_worth(),
  private.week_bulletin(uuid, date) from public, anon, authenticated;
revoke execute on function public.rich_list(), public.net_worth_history(uuid, int), public.my_week_bulletin(), public.svc_week_bulletins() from public, anon;
grant execute on function public.rich_list(), public.net_worth_history(uuid, int), public.my_week_bulletin() to authenticated;
revoke execute on function public.svc_week_bulletins() from authenticated;
grant execute on function public.svc_week_bulletins() to service_role;
