-- Merkez Bankası, vergi ve Sosyal Fon.
--   Günlük: TÜFE, kur, para arzı ve Gini kaydı.
--   Haftalık (pazartesi, İstanbul saati; uygulamayı ilk açan tetikler):
--     1. Enflasyon = TÜFE'nin haftalık değişimi. Politika faizi = enflasyon + %0,5 (en az %0,25, en çok %10).
--     2. Banka faizleri politika faizine bağlanır: kredi faizi > mevduat faizi, mevduat faizi bankanın kredi gelirini aşamaz.
--     3. Servet vergisi (kademeli, haftalık): 0-5.000 %0, 5.000-20.000 %1, 20.000-50.000 %2, üstü %3 → Sosyal Fon.
--     4. İddaa kasası ve bankanın sermaye fazlası süpürülür (kasa: yarısı Sosyal Fon, yarısı Hazine; banka: Hazine).
--        Sermayesinin altına düşen kasa/banka Hazine'den desteklenir (gerekirse para basılır → enflasyon).
--     5. Sosyal Fon dağıtılır: yarısı herkese eşit, yarısı net varlığı medyanın altında kalanlara eşit.
--   Stopaj: kazanan kupon kârının ve kiranın %10'u anında Sosyal Fon'a.

create table public.economy_snapshots (
  day date primary key,
  kur numeric(14, 4) not null,
  tufe numeric(10, 2) not null,
  money_supply numeric(18, 2) not null,
  users int not null,
  gini numeric(6, 4) not null,
  created_at timestamptz not null default now()
);

create table public.economy_weeks (
  week date primary key,
  inflation numeric(8, 5) not null default 0,
  policy_rate numeric(8, 5) not null default 0,
  loan_rate numeric(8, 5),
  deposit_rate numeric(8, 5),
  matches int not null default 0,
  tax_total numeric(14, 2) not null default 0,
  social_total numeric(14, 2) not null default 0,
  kasa_sweep numeric(14, 2) not null default 0,
  bank_sweep numeric(14, 2) not null default 0,
  gini_before numeric(6, 4),
  gini_after numeric(6, 4),
  baseline boolean not null default false,
  created_at timestamptz not null default now()
);

insert into public.app_settings (key, value) values ('economy', '{
  "brackets": [[5000, 0], [20000, 0.01], [50000, 0.02], [null, 0.03]],
  "stopaj": 0.10,
  "social_equal": 0.5,
  "kasa_capital": 50000,
  "bank_capital": 50000,
  "reserve_ratio": 0.2,
  "policy_spread": 0.005
}'::jsonb) on conflict (key) do nothing;

create or replace function private.econ(p_key text) returns numeric
language sql stable security definer set search_path = public as $$
  select (value ->> p_key)::numeric from app_settings where key = 'economy';
$$;

create or replace function private.istanbul_today() returns date
language sql stable as $$ select (now() at time zone 'Europe/Istanbul')::date; $$;

-- Net varlık: coin + mevduat + (dolar + mülklere yatırılan dolar) × kur − kredi borcu
create or replace function private.net_worth(p_user uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select p.balance
    + coalesce((select deposit from bank_accounts a where a.user_id = p.id), 0)
    + round((p.usd + coalesce((select sum(invested) from property_owners o where o.user_id = p.id), 0)) * coalesce(private.kur(), 100), 2)
    - coalesce((select sum(outstanding) from loans l where l.user_id = p.id and l.status in ('active', 'default')), 0)
  from profiles p where p.id = p_user;
$$;

create or replace function private.gini() returns numeric
language sql stable security definer set search_path = public as $$
  with w as (select greatest(private.net_worth(id), 0) x from profiles where status = 'active'),
       r as (select x, row_number() over (order by x) i, count(*) over () n, sum(x) over () t from w)
  select coalesce(round(max(2 * s / (n * t) - (n + 1)::numeric / n), 4), 0)
  from (select sum(i * x) s, max(n) n, max(t) t from r) z where t > 0 and n > 1;
$$;

-- Dolaşımdaki para: kullanıcı coin'leri + mevduatlar
create or replace function private.money_in_hands() returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce((select sum(balance) from profiles where status = 'active'), 0) + coalesce((select sum(deposit) from bank_accounts), 0);
$$;

-- TÜFE: yarısı kur, yarısı kişi başı para (taban: ilk ölçüm = 100)
create or replace function private.tufe() returns numeric
language plpgsql stable security definer set search_path = public as $$
declare v_users int; v_mpu numeric; b jsonb;
begin
  select count(*) into v_users from profiles where status = 'active';
  v_mpu := private.money_in_hands() / greatest(v_users, 1);
  select value into b from app_settings where key = 'economy';
  if (b ->> 'base_mpu') is null or (b ->> 'base_mpu')::numeric <= 0 then return 100; end if;
  return round(50 * coalesce(private.kur(), 100) / (b ->> 'base_kur')::numeric + 50 * v_mpu / (b ->> 'base_mpu')::numeric, 2);
end $$;

create or replace function private.snapshot_today() returns void
language plpgsql security definer set search_path = public as $$
declare v_users int;
begin
  select count(*) into v_users from profiles where status = 'active';
  -- taban ilk kullanıcılar geldiğinde sabitlenir
  if v_users > 0 and private.econ('base_mpu') is null then
    update app_settings set value = value || jsonb_build_object('base_kur', coalesce(private.kur(), 100),
      'base_mpu', greatest(private.money_in_hands() / v_users, 1)) where key = 'economy';
  end if;
  insert into economy_snapshots (day, kur, tufe, money_supply, users, gini)
  values (private.istanbul_today(), coalesce(private.kur(), 100), private.tufe(), private.money_in_hands(), v_users, private.gini())
  on conflict (day) do update set kur = excluded.kur, tufe = excluded.tufe, money_supply = excluded.money_supply,
    users = excluded.users, gini = excluded.gini, created_at = now();
end $$;

-- Kademeli vergi (marjinal dilimler)
create or replace function private.wealth_tax(p_worth numeric) returns numeric
language plpgsql stable security definer set search_path = public as $$
declare b jsonb; v_prev numeric := 0; v_top numeric; v_tax numeric := 0; i int;
begin
  select value -> 'brackets' into b from app_settings where key = 'economy';
  for i in 0 .. jsonb_array_length(b) - 1 loop
    v_top := (b -> i ->> 0)::numeric;
    if p_worth > v_prev then
      v_tax := v_tax + (least(p_worth, coalesce(v_top, p_worth)) - v_prev) * (b -> i ->> 1)::numeric;
    end if;
    exit when v_top is null or p_worth <= v_top;
    v_prev := v_top;
  end loop;
  return round(greatest(v_tax, 0), 2);
end $$;

-- Kullanıcıdan vergi tahsili: önce bakiye, sonra mevduat; kalan silinir
create or replace function private.collect_tax(p_user uuid, p_amount numeric, p_note text) returns numeric
language plpgsql security definer set search_path = public as $$
declare v_bal numeric; v_dep numeric; v_take numeric; v_from_dep numeric;
begin
  if p_amount <= 0 then return 0; end if;
  select balance into v_bal from profiles where id = p_user for update;
  v_from_dep := 0;
  if v_bal < p_amount then
    select least(deposit, p_amount - v_bal) into v_from_dep from bank_accounts where user_id = p_user for update;
    v_from_dep := coalesce(v_from_dep, 0);
    if v_from_dep > 0 then
      update bank_accounts set deposit = deposit - v_from_dep, updated_at = now() where user_id = p_user;
      perform ledger(p_user, v_from_dep, 'bank', null, null, 'Vergi için mevduattan alındı');
      insert into bank_events (user_id, kind, amount, note) values (p_user, 'withdraw', v_from_dep, 'Vergi için');
    end if;
  end if;
  v_take := least(p_amount, v_bal + v_from_dep);
  if v_take > 0 then perform ledger(p_user, -v_take, 'tax', null, null, p_note); end if;
  return v_take;
end $$;

-- Kasada müşteriye ait para: açık kuponların yatırılan tutarları
create or replace function private.kasa_liability() returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce((select sum(stake) from bets where status = 'open'), 0)
       + coalesce((select sum(stake) from sports_coupons where status = 'open'), 0);
$$;

create or replace function private.run_week(p_week date) returns economy_weeks
language plpgsql security definer set search_path = public as $$
declare w economy_weeks; v_prev numeric; v_now numeric; v_m int; v_pol numeric; v_lr numeric; v_dr numeric;
  v_loans numeric; v_deps numeric; v_util numeric; u record; v_tax numeric; v_total_tax numeric := 0;
  v_kasa numeric; v_ex numeric; v_bank numeric; v_eq numeric; v_fund numeric; v_n int; v_eq_share numeric;
  v_poor int; v_poor_share numeric; v_median numeric; v_paid numeric := 0; v_cap numeric;
begin
  perform private.snapshot_today();
  w.week := p_week; w.baseline := false; w.created_at := now();
  w.tax_total := 0; w.social_total := 0; w.kasa_sweep := 0; w.bank_sweep := 0;
  w.gini_before := private.gini();

  -- 1. enflasyon ve politika faizi
  select tufe into v_now from economy_snapshots order by day desc limit 1;
  select tufe into v_prev from economy_snapshots where day <= p_week - 7 order by day desc limit 1;
  if v_prev is null then select tufe into v_prev from economy_snapshots order by day limit 1; end if;
  w.inflation := round(coalesce(v_now / nullif(v_prev, 0) - 1, 0), 5);
  v_pol := least(greatest(w.inflation + coalesce(private.econ('policy_spread'), 0.005), 0.0025), 0.10);
  w.policy_rate := round(v_pol, 5);

  -- 2. banka faizleri (maç başına): haftalık faiz geçen haftaki maç sayısına bölünür
  select count(*) into v_m from matches where status = 'approved' and decided_at >= p_week - 7 and decided_at < p_week + 1;
  w.matches := v_m;
  v_lr := least(greatest(v_pol * 1.5 / greatest(v_m, 5), 0.002), 0.05);
  select coalesce(sum(outstanding), 0) into v_loans from loans where status in ('active', 'default');
  select coalesce(sum(deposit), 0) into v_deps from bank_accounts;
  v_util := case when v_deps > 0 then least(v_loans / v_deps, 1) else 0 end;
  -- mevduata ödenen faiz, kredilerden alınan faizin %80'ini geçemez → banka zarar etmez
  v_dr := least(v_pol * 0.6 / greatest(v_m, 5), v_lr * v_util * 0.8, 0.02);
  w.loan_rate := round(v_lr, 5);
  w.deposit_rate := round(v_dr, 5);
  update app_settings set value = value || jsonb_build_object('loan_rate', w.loan_rate, 'deposit_rate', w.deposit_rate) where key = 'bank';

  -- 3. servet vergisi
  for u in select id from profiles where status = 'active' order by id loop
    v_tax := private.wealth_tax(private.net_worth(u.id));
    if v_tax > 0 then
      v_total_tax := v_total_tax + private.collect_tax(u.id, v_tax, 'Haftalık servet vergisi');
    end if;
  end loop;
  w.tax_total := v_total_tax;

  -- 4a. iddaa kasası: sermaye + açık kupon yükümlülüğü üstü süpürülür; altındaysa Hazine destekler
  v_cap := coalesce(private.econ('kasa_capital'), 50000);
  select balance into v_kasa from system_accounts where code = 'kasa' for update;
  v_ex := round(v_kasa - v_cap - private.kasa_liability(), 2);
  if v_ex > 0 then
    perform private.sys_transfer('kasa', 'sosyal_fon', round(v_ex / 2, 2), 'sweep', 'Kasa kârı: Sosyal Fon payı');
    perform private.sys_transfer('kasa', 'hazine', v_ex - round(v_ex / 2, 2), 'sweep', 'Kasa kârı: Hazine payı');
    w.kasa_sweep := v_ex;
  elsif v_kasa < v_cap then
    perform private.sys_transfer('hazine', 'kasa', v_cap - v_kasa, 'sweep', 'Kasa sermaye desteği');
    perform private.cover_hazine();
    w.kasa_sweep := -(v_cap - v_kasa);
  end if;

  -- 4b. banka: özkaynak = kasa + verilen krediler − mevduatlar
  v_cap := coalesce(private.econ('bank_capital'), 50000);
  select balance into v_bank from system_accounts where code = 'banka' for update;
  v_eq := v_bank + v_loans - v_deps;
  v_ex := least(v_eq - v_cap, v_bank - v_deps * coalesce(private.econ('reserve_ratio'), 0.2));
  if v_ex > 0 then
    perform private.sys_transfer('banka', 'hazine', round(v_ex, 2), 'sweep', 'Banka kârı');
    w.bank_sweep := round(v_ex, 2);
  elsif v_bank < 0 or v_eq < v_cap then
    v_ex := greatest(-v_bank, v_cap - v_eq);
    perform private.sys_transfer('hazine', 'banka', round(v_ex, 2), 'sweep', 'Banka sermaye desteği');
    perform private.cover_hazine();
    w.bank_sweep := -round(v_ex, 2);
  end if;

  -- 5. Sosyal Fon dağıtımı
  select balance into v_fund from system_accounts where code = 'sosyal_fon' for update;
  select count(*) into v_n from profiles where status = 'active';
  if v_n > 0 and v_fund >= v_n then
    v_eq_share := floor(v_fund * coalesce(private.econ('social_equal'), 0.5) / v_n * 100) / 100;
    select percentile_cont(0.5) within group (order by private.net_worth(id)) into v_median from profiles where status = 'active';
    select count(*) into v_poor from profiles where status = 'active' and private.net_worth(id) < v_median;
    v_poor_share := case when v_poor > 0 then floor((v_fund - v_eq_share * v_n) / v_poor * 100) / 100 else 0 end;
    for u in select id, private.net_worth(id) < v_median poor from profiles where status = 'active' order by id loop
      v_tax := v_eq_share + case when u.poor then v_poor_share else 0 end;
      if v_tax > 0 then
        perform ledger(u.id, v_tax, 'social', null, null,
          case when u.poor then 'Sosyal Fon: eşit pay + destek payı' else 'Sosyal Fon: eşit pay' end);
        v_paid := v_paid + v_tax;
      end if;
    end loop;
  end if;
  w.social_total := v_paid;

  perform private.snapshot_today();
  w.gini_after := private.gini();
  insert into economy_weeks select w.*;
  return w;
end $$;

-- Uygulama açılınca çağrılır: günlük kayıt + gerekiyorsa haftalık işlem (eşzamanlı çağrılar tek sefer çalışır)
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
      -- ilk hafta: sadece başlangıç kaydı, vergi alınmaz
      insert into economy_weeks (week, baseline, gini_before, gini_after, loan_rate, deposit_rate)
      values (v_week, true, private.gini(), private.gini(), private.bank_setting('loan_rate'), private.bank_setting('deposit_rate'));
    else
      perform private.run_week(v_week);
      v_ran := true;
    end if;
  end if;
  return jsonb_build_object('week', v_week, 'ran', v_ran);
end $$;

-- Stopaj: kupon kârı ve kira anında vergilenir
create or replace function private.stopaj() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_base numeric; v_tax numeric; v_rate numeric := coalesce(private.econ('stopaj'), 0.1);
begin
  if new.amount <= 0 then return null; end if;
  if new.kind = 'payout' and new.bet_id is not null then
    v_base := new.amount - coalesce((select stake from bets where id = new.bet_id), new.amount);
  elsif new.kind = 'rent' then
    v_base := new.amount;
  else
    return null;
  end if;
  v_tax := round(v_base * v_rate, 2);
  if v_tax > 0 then
    perform ledger(new.user_id, -v_tax, 'tax', new.bet_id, new.match_id,
      case when new.kind = 'rent' then 'Kira stopajı (%10)' else 'Kupon kazancı stopajı (%10)' end);
  end if;
  return null;
end $$;
create trigger transactions_stopaj after insert on public.transactions
  for each row when (new.kind in ('payout', 'rent')) execute function private.stopaj();

-- Banka karşılık oranı: krediler mevduatların %20'si kasada kalacak şekilde verilir
create or replace function private.loan_reserve_check() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_bank numeric; v_deps numeric;
begin
  select balance into v_bank from system_accounts where code = 'banka' for update;
  select coalesce(sum(deposit), 0) into v_deps from bank_accounts;
  if v_bank - new.principal < v_deps * coalesce(private.econ('reserve_ratio'), 0.2) then
    raise exception 'Banka şu an bu tutarda kredi veremiyor (kasada en fazla % coin kullanılabilir)',
      greatest(floor(v_bank - v_deps * coalesce(private.econ('reserve_ratio'), 0.2)), 0) using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger loans_reserve before insert on public.loans for each row execute function private.loan_reserve_check();

-- Ekonomi özeti (Ekonomi sekmesi)
create or replace function public.economy_summary() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me profiles; w economy_weeks; v_nw numeric;
begin
  me := require_active();
  select * into w from economy_weeks where not baseline order by week desc limit 1;
  v_nw := private.net_worth(me.id);
  return jsonb_build_object(
    'kur', private.kur(), 'tufe', private.tufe(), 'gini', private.gini(),
    'money_supply', private.money_in_hands(),
    'printed', (select coalesce(sum(amount), 0) from system_transactions where from_code is null and currency = 'coin'),
    'inflation', coalesce(w.inflation, 0), 'policy_rate', coalesce(w.policy_rate, 0),
    'loan_rate', private.bank_setting('loan_rate'), 'deposit_rate', private.bank_setting('deposit_rate'),
    'social_fund', (select balance from system_accounts where code = 'sosyal_fon'),
    'last_week', to_jsonb(w),
    'next_week', (date_trunc('week', private.istanbul_today())::date + 7),
    'my_net_worth', v_nw, 'my_tax', private.wealth_tax(v_nw),
    'brackets', (select value -> 'brackets' from app_settings where key = 'economy'),
    'accounts', (select jsonb_object_agg(code, jsonb_build_object('name', name, 'balance', balance, 'usd', usd)) from system_accounts)
  );
end $$;

create or replace function public.admin_set_economy(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  perform require_admin();
  select value into v from app_settings where key = 'economy';
  v := v || jsonb_strip_nulls(jsonb_build_object(
    'brackets', p -> 'brackets', 'stopaj', (p ->> 'stopaj')::numeric, 'social_equal', (p ->> 'social_equal')::numeric,
    'reserve_ratio', (p ->> 'reserve_ratio')::numeric, 'policy_spread', (p ->> 'policy_spread')::numeric));
  if (v ->> 'stopaj')::numeric not between 0 and 0.5 then raise exception 'Stopaj %%0-%%50 arasında olmalı' using errcode = 'P0001'; end if;
  if (v ->> 'social_equal')::numeric not between 0 and 1 then raise exception 'Eşit pay oranı 0-1 arasında olmalı' using errcode = 'P0001'; end if;
  update app_settings set value = v where key = 'economy';
end $$;

alter table public.economy_snapshots enable row level security;
alter table public.economy_weeks enable row level security;
create policy econ_snap_read on public.economy_snapshots for select to authenticated using (is_active());
create policy econ_weeks_read on public.economy_weeks for select to authenticated using (is_active());
revoke all on public.economy_snapshots, public.economy_weeks from anon, authenticated;
grant select on public.economy_snapshots, public.economy_weeks to authenticated;
grant all on public.economy_snapshots, public.economy_weeks to service_role;

revoke execute on function private.econ(text), private.net_worth(uuid), private.gini(), private.money_in_hands(), private.tufe(),
  private.snapshot_today(), private.wealth_tax(numeric), private.collect_tax(uuid, numeric, text), private.kasa_liability(),
  private.run_week(date), private.stopaj(), private.loan_reserve_check() from public, anon, authenticated;
revoke execute on function public.economy_tick(), public.economy_summary(), public.admin_set_economy(jsonb) from public, anon;
grant execute on function public.economy_tick(), public.economy_summary(), public.admin_set_economy(jsonb) to authenticated;
