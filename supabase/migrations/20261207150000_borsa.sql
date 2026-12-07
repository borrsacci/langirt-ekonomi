-- Borsa: sanal şirketler + langırt oyuncu hisseleri.
--   Her hissede 1.000 lot. Alım-satımın karşı tarafı Borsa Piyasa Yapıcı'dır (borsa hesabı).
--   Fiyat = Temel değer (F) × (0,6 + 0,8 × kullanıcılardaki lot / 1.000)
--     → alım fiyatı yükseltir, satış düşürür; aynı anda al-sat yapan kâr edemez (eğri simetrik).
--   F değişimi:
--     oyuncu: onaylanan her maçta galibiyet +%4, beraberlik +%1, mağlubiyet −%3, attığı her gol +%1;
--             haftada hiç oynamazsa −%2.
--     şirket: her gün rastgele yürüyüş + kur ve kasa etkisi, haberle birlikte.
--   Kurallar: oyuncu maçtayken (açık/canlı/onay bekliyor) hissesi işleme kapanır; bir kişi bir hissenin
--   en fazla %20'sine sahip olabilir; işlem komisyonu %1 (Hazine); satış kârına %10 stopaj (Sosyal Fon).
--   Şirketler haftalık temettü öder (F'nin %0,5'i / lot).

create table public.stocks (
  id text primary key,
  kind text not null check (kind in ('company', 'player')),
  name text not null,
  sector text,
  player_id uuid unique references public.players (id) on delete cascade,
  fundamental numeric(14, 4) not null check (fundamental > 0),
  held int not null default 0 check (held between 0 and 1000),
  beta_kur numeric not null default 0,
  beta_kasa numeric not null default 0,
  drift numeric not null default 0,
  vol numeric not null default 0.02,
  description text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.stock_holdings (
  user_id uuid not null references public.profiles (id) on delete cascade,
  stock_id text not null references public.stocks (id) on delete cascade,
  shares int not null check (shares > 0),
  cost numeric(14, 2) not null,
  primary key (user_id, stock_id)
);

create table public.stock_trades (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id),
  stock_id text not null references public.stocks (id),
  side text not null check (side in ('buy', 'sell')),
  shares int not null,
  amount numeric(14, 2) not null,
  fee numeric(14, 2) not null,
  created_at timestamptz not null default now()
);
create index stock_trades_stock on public.stock_trades (stock_id, created_at desc);

create table public.stock_prices (
  id bigint generated always as identity primary key,
  stock_id text not null references public.stocks (id) on delete cascade,
  price numeric(14, 4) not null,
  kind text not null check (kind in ('open', 'trade', 'match', 'news', 'decay')),
  match_id uuid references public.matches (id) on delete set null,
  note text,
  created_at timestamptz not null default now()
);
create index stock_prices_stock on public.stock_prices (stock_id, created_at);

create table public.stock_news (
  id bigint generated always as identity primary key,
  stock_id text not null references public.stocks (id) on delete cascade,
  day date not null,
  change numeric(8, 5) not null,
  text text not null,
  created_at timestamptz not null default now(),
  unique (stock_id, day)
);

alter table public.transactions drop constraint transactions_kind_check;
alter table public.transactions add constraint transactions_kind_check
  check (kind in ('signup', 'bet', 'payout', 'refund', 'admin', 'reward', 'property', 'rent', 'sponsor', 'sports',
                  'achievement', 'bank', 'transfer', 'award', 'tax', 'social', 'fx', 'stock', 'dividend', 'quest', 'wage'));

create or replace function private.counterparty(p_kind text) returns text
language sql immutable as $$
  select case
    when p_kind in ('bet', 'payout', 'refund', 'sports') then 'kasa'
    when p_kind = 'bank' then 'banka'
    when p_kind = 'transfer' then 'user'
    when p_kind in ('tax', 'social') then 'sosyal_fon'
    when p_kind = 'fx' then 'doviz'
    when p_kind in ('stock', 'dividend') then 'borsa'
    else 'hazine' end;  -- signup, reward, wage, award, achievement, admin, property, rent, sponsor, quest
$$;

create or replace function private.stock_price(p_f numeric, p_held int) returns numeric
language sql immutable as $$ select round(p_f * (0.6 + 0.8 * p_held / 1000.0), 4); $$;
-- held'den held+n'ye çıkmanın maliyeti (n<0: satış geliri negatif işaretli)
create or replace function private.stock_area(p_f numeric, p_held int, p_n int) returns numeric
language sql immutable as $$
  select round(p_f * (0.6 * p_n + 0.4 * ((p_held + p_n)::numeric ^ 2 - p_held::numeric ^ 2) / 1000.0), 2);
$$;

create or replace function private.stock_log(p_stock text, p_kind text, p_match uuid default null, p_note text default null) returns void
language sql security definer set search_path = public as $$
  insert into stock_prices (stock_id, price, kind, match_id, note)
  select id, private.stock_price(fundamental, held), p_kind, p_match, p_note from stocks where id = p_stock;
$$;

create or replace function private.stock_halted(s stocks) returns boolean
language sql stable security definer set search_path = public as $$
  select s.player_id is not null and exists (
    select 1 from matches m where m.status in ('open', 'live', 'review', 'pending')
      and s.player_id in (m.a_f, m.a_k, m.b_f, m.b_k));
$$;

create or replace function public.stock_quote(p_stock text, p_shares int) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s stocks; v_buy numeric; v_sell numeric; v_fee numeric := 0.01;
begin
  perform require_active();
  select * into s from stocks where id = p_stock;
  if s.id is null then raise exception 'Hisse bulunamadı' using errcode = 'P0001'; end if;
  v_buy := case when s.held + p_shares <= 1000 then private.stock_area(s.fundamental, s.held, p_shares) end;
  v_sell := case when s.held - p_shares >= 0 then -private.stock_area(s.fundamental, s.held, -p_shares) end;
  return jsonb_build_object('price', private.stock_price(s.fundamental, s.held), 'held', s.held,
    'buy', round(v_buy * (1 + v_fee), 2), 'sell', round(v_sell * (1 - v_fee), 2), 'halted', private.stock_halted(s));
end $$;

create or replace function public.buy_stock(p_stock text, p_shares int, p_max_cost numeric default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me profiles; s stocks; v_cost numeric; v_fee numeric; v_mine int;
begin
  me := require_active();
  perform private.require_not_default(me.id);
  if p_shares is null or p_shares < 1 or p_shares > 200 then raise exception 'Lot sayısı 1-200 arasında olmalı' using errcode = 'P0001'; end if;
  select * into s from stocks where id = p_stock and active for update;
  if s.id is null then raise exception 'Hisse bulunamadı' using errcode = 'P0001'; end if;
  if private.stock_halted(s) then raise exception 'Oyuncu maçta: hisse maç bitip onaylanana kadar işleme kapalı' using errcode = 'P0001'; end if;
  if s.held + p_shares > 1000 then raise exception 'Piyasada % lot kaldı', 1000 - s.held using errcode = 'P0001'; end if;
  v_mine := coalesce((select shares from stock_holdings where user_id = me.id and stock_id = s.id), 0);
  if v_mine + p_shares > 200 then raise exception 'Bir hissenin en fazla %%20''sine (200 lot) sahip olabilirsin' using errcode = 'P0001'; end if;
  v_cost := private.stock_area(s.fundamental, s.held, p_shares);
  v_fee := round(v_cost * 0.01, 2);
  if p_max_cost is not null and v_cost + v_fee > p_max_cost then raise exception 'Fiyat değişti, tekrar deneyin' using errcode = 'P0001'; end if;
  perform ledger(me.id, -(v_cost + v_fee), 'stock', null, null, s.name || ': ' || p_shares || ' lot alındı');
  perform private.sys_transfer('borsa', 'hazine', v_fee, 'stock_fee', 'Borsa komisyonu');
  update stocks set held = held + p_shares where id = s.id;
  insert into stock_holdings (user_id, stock_id, shares, cost) values (me.id, s.id, p_shares, v_cost + v_fee)
  on conflict (user_id, stock_id) do update set shares = stock_holdings.shares + excluded.shares, cost = stock_holdings.cost + excluded.cost;
  insert into stock_trades (user_id, stock_id, side, shares, amount, fee) values (me.id, s.id, 'buy', p_shares, v_cost, v_fee);
  perform private.stock_log(s.id, 'trade');
  return jsonb_build_object('shares', p_shares, 'paid', v_cost + v_fee, 'price', (select private.stock_price(fundamental, held) from stocks where id = s.id));
end $$;

create or replace function public.sell_stock(p_stock text, p_shares int, p_min_amount numeric default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me profiles; s stocks; h stock_holdings; v_got numeric; v_fee numeric; v_basis numeric; v_profit numeric; v_tax numeric;
begin
  me := require_active();
  if p_shares is null or p_shares < 1 then raise exception 'Geçerli bir lot sayısı girin' using errcode = 'P0001'; end if;
  select * into s from stocks where id = p_stock for update;
  if s.id is null then raise exception 'Hisse bulunamadı' using errcode = 'P0001'; end if;
  if private.stock_halted(s) then raise exception 'Oyuncu maçta: hisse maç bitip onaylanana kadar işleme kapalı' using errcode = 'P0001'; end if;
  select * into h from stock_holdings where user_id = me.id and stock_id = s.id for update;
  if coalesce(h.shares, 0) < p_shares then raise exception 'Elinde % lot var', coalesce(h.shares, 0) using errcode = 'P0001'; end if;
  v_got := -private.stock_area(s.fundamental, s.held, -p_shares);
  v_fee := round(v_got * 0.01, 2);
  if p_min_amount is not null and v_got - v_fee < p_min_amount then raise exception 'Fiyat değişti, tekrar deneyin' using errcode = 'P0001'; end if;
  v_basis := round(h.cost * p_shares / h.shares, 2);
  perform ledger(me.id, v_got - v_fee, 'stock', null, null, s.name || ': ' || p_shares || ' lot satıldı');
  perform private.sys_transfer('borsa', 'hazine', v_fee, 'stock_fee', 'Borsa komisyonu');
  update stocks set held = held - p_shares where id = s.id;
  if h.shares = p_shares then delete from stock_holdings where user_id = me.id and stock_id = s.id;
  else update stock_holdings set shares = shares - p_shares, cost = cost - v_basis where user_id = me.id and stock_id = s.id; end if;
  insert into stock_trades (user_id, stock_id, side, shares, amount, fee) values (me.id, s.id, 'sell', p_shares, v_got, v_fee);
  v_profit := v_got - v_fee - v_basis;
  v_tax := round(greatest(v_profit, 0) * coalesce(private.econ('stopaj'), 0.1), 2);
  if v_tax > 0 then perform ledger(me.id, -v_tax, 'tax', null, null, 'Hisse satış kârı stopajı (%10): ' || s.name); end if;
  perform private.stock_log(s.id, 'trade');
  return jsonb_build_object('shares', p_shares, 'got', v_got - v_fee - v_tax, 'profit', v_profit, 'tax', v_tax);
end $$;

-- Mum grafik verisi: zaman dilimine göre açılış / en yüksek / en düşük / kapanış (+ maç işaretleri)
create or replace function public.stock_candles(p_stock text, p_bucket text default 'hour', p_limit int default 120)
returns table (t timestamptz, o numeric, h numeric, l numeric, c numeric, matches int)
language sql stable security definer set search_path = public as $$
  with b as (
    select case p_bucket
             when '15m' then date_trunc('hour', created_at) + floor(extract(minute from created_at) / 15) * interval '15 minutes'
             when 'day' then date_trunc('day', created_at at time zone 'Europe/Istanbul') at time zone 'Europe/Istanbul'
             else date_trunc('hour', created_at) end t,
           price, kind, id
    from stock_prices where stock_id = p_stock and is_active()
  ), g as (
    select t, (array_agg(price order by id))[1] o, max(price) h, min(price) l, (array_agg(price order by id desc))[1] c,
           count(*) filter (where kind = 'match')::int matches
    from b group by t
  )
  select * from (select * from g order by t desc limit least(greatest(p_limit, 1), 500)) x order by t;
$$;

-- ---------- Oyuncu hisseleri: maç sonucu ----------
create or replace function private.stocks_on_match(p_match uuid) returns void
language plpgsql security definer set search_path = public as $$
declare m matches; f record; pid uuid; v_team text; v_res text; v_goals int; v_mult numeric; s stocks;
begin
  select * into m from matches where id = p_match;
  select * into f from match_facts(p_match);
  for pid, v_team in select * from (values (m.a_f, 'A'), (m.a_k, 'A'), (m.b_f, 'B'), (m.b_k, 'B')) v(p, t) loop
    select * into s from stocks where player_id = pid for update;
    continue when s.id is null;
    v_res := case when f.goals_a = f.goals_b then 'D'
                  when (f.goals_a > f.goals_b) = (v_team = 'A') then 'W' else 'L' end;
    select count(*) into v_goals from match_events e where e.match_id = p_match and e.kind = 'goal' and e.player_id = pid and e.team = v_team;
    v_mult := (case v_res when 'W' then 1.04 when 'D' then 1.01 else 0.97 end) * (1 + 0.01 * v_goals);
    update stocks set fundamental = least(greatest(fundamental * v_mult, 2), 500) where id = s.id;
    perform private.stock_log(s.id, 'match', p_match,
      (case v_res when 'W' then 'Galibiyet' when 'D' then 'Beraberlik' else 'Mağlubiyet' end)
      || case when v_goals > 0 then ', ' || v_goals || ' gol' else '' end);
  end loop;
end $$;

create or replace function private.on_match_approved() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform private.stocks_on_match(new.id);
  return null;
end $$;
create trigger matches_stocks after update of status on public.matches
  for each row when (new.status = 'approved' and old.status is distinct from 'approved')
  execute function private.on_match_approved();

-- Yeni oyuncuya hisse aç
create or replace function private.player_stock() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into stocks (id, kind, name, sector, player_id, fundamental, vol, description)
  values ('P' || substr(replace(new.id::text, '-', ''), 1, 8), 'player', new.name, 'Langırt', new.id, 20, 0,
          'Oyuncu hissesi: maç sonuçlarıyla değer kazanır ya da kaybeder')
  on conflict do nothing;
  perform private.stock_log('P' || substr(replace(new.id::text, '-', ''), 1, 8), 'open');
  return null;
end $$;
create trigger players_stock after insert on public.players for each row execute function private.player_stock();

insert into public.stocks (id, kind, name, sector, player_id, fundamental, vol, description)
select 'P' || substr(replace(id::text, '-', ''), 1, 8), 'player', name, 'Langırt', id, 20, 0,
       'Oyuncu hissesi: maç sonuçlarıyla değer kazanır ya da kaybeder' from public.players
on conflict do nothing;

insert into public.stocks (id, kind, name, sector, fundamental, beta_kur, beta_kasa, drift, vol, description) values
  ('LNGR', 'company', 'Langırt Masa Sanayi', 'Üretim', 50, 0, 0, 0.0008, 0.020, 'Ofisin langırt masalarını üretir ve tamir eder.'),
  ('KAHV', 'company', 'Ofis Kahve A.Ş.', 'Gıda', 30, 0.3, 0, 0.0005, 0.015, 'Maç arası kahvenin tek tedarikçisi.'),
  ('DLRH', 'company', 'Dolar Holding', 'Finans', 80, 1.0, 0, 0, 0.012, 'Dolar varlıkları tutar: kur yükselince değeri artar.'),
  ('PLZA', 'company', 'Plaza GYO', 'Gayrimenkul', 60, 0.6, 0, 0.0004, 0.015, 'Ofis binasının katlarını işletir.'),
  ('IDDA', 'company', 'İddaa A.Ş.', 'Şans oyunları', 40, 0, 2.0, 0, 0.010, 'Kupon kasasını işletir: kasa kâr edince değeri artar.'),
  ('TEKN', 'company', 'Ofis Teknoloji', 'Teknoloji', 25, 0, 0, 0.0015, 0.040, 'Skor tabelası ve uygulama altyapısı. Oynaktır.');

do $$ declare r record; begin
  for r in select id from public.stocks loop perform private.stock_log(r.id, 'open'); end loop;
end $$;

-- ---------- Şirketler: günlük haber ve fiyat hareketi ----------
create or replace function private.companies_daily(p_day date) returns void
language plpgsql security definer set search_path = public as $$
declare s stocks; v_prev economy_snapshots; v_now economy_snapshots; v_dkur numeric := 0; v_dkasa numeric := 0;
  v_r numeric; v_z numeric; v_txt text; v_kasa numeric; v_kasa_prev numeric;
  ups text[] := array['% yeni bir sözleşme imzaladı', '% beklentilerin üstünde kâr açıkladı', '% yeni ürününü tanıttı',
                      '% için analistler hedef fiyatı yükseltti', '% ihracat rekoru kırdı'];
  downs text[] := array['% kâr uyarısı verdi', '%''da üretim aksadı', '% beklentilerin altında kaldı',
                        '% için analistler temkinli', '%''a vergi incelemesi başladı'];
begin
  select * into v_now from economy_snapshots where day = p_day;
  select * into v_prev from economy_snapshots where day < p_day order by day desc limit 1;
  if v_prev.day is not null and v_prev.kur > 0 then v_dkur := ln(v_now.kur / v_prev.kur); end if;
  select balance into v_kasa from system_accounts where code = 'kasa';
  v_kasa_prev := coalesce((select (value ->> 'kasa')::numeric from app_settings where key = 'borsa_state'), v_kasa);
  if v_kasa_prev > 0 then v_dkasa := (v_kasa - v_kasa_prev) / v_kasa_prev; end if;
  insert into app_settings (key, value) values ('borsa_state', jsonb_build_object('kasa', v_kasa))
  on conflict (key) do update set value = excluded.value;
  for s in select * from stocks where kind = 'company' and active order by id for update loop
    continue when exists (select 1 from stock_news where stock_id = s.id and day = p_day);
    v_z := sqrt(-2 * ln(greatest(random(), 1e-9))) * cos(2 * pi() * random());
    v_r := least(greatest(s.drift + s.beta_kur * v_dkur + s.beta_kasa * least(greatest(v_dkasa, -0.2), 0.2) + s.vol * v_z, -0.25), 0.25);
    update stocks set fundamental = least(greatest(fundamental * exp(v_r), 1), 2000) where id = s.id;
    v_txt := replace(case when v_r >= 0 then ups[1 + floor(random() * 5)::int] else downs[1 + floor(random() * 5)::int] end, '%', s.name);
    insert into stock_news (stock_id, day, change, text) values (s.id, p_day, round(exp(v_r) - 1, 5), v_txt);
    perform private.stock_log(s.id, 'news', null, v_txt);
  end loop;
end $$;

create or replace function private.on_snapshot() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform private.companies_daily(new.day);
  return null;
end $$;
create trigger snapshots_companies after insert on public.economy_snapshots for each row execute function private.on_snapshot();

-- ---------- Haftalık: temettü, hareketsizlik, piyasa yapıcı süpürme ----------
create or replace function private.borsa_week(p_week date) returns void
language plpgsql security definer set search_path = public as $$
declare h record; s stocks; v numeric; v_bal numeric; v_liab numeric; v_cap numeric := 50000; v_ex numeric;
begin
  -- temettü: şirketler F'nin %0,5'i / lot
  for h in select sh.user_id, sh.shares, st.id, st.name, st.fundamental from stock_holdings sh join stocks st on st.id = sh.stock_id
           where st.kind = 'company' order by sh.user_id, st.id loop
    v := round(h.shares * h.fundamental * 0.005, 2);
    if v > 0 then perform ledger(h.user_id, v, 'dividend', null, null, h.name || ' temettüsü (' || h.shares || ' lot)'); end if;
  end loop;
  -- hafta boyunca oynamayan oyuncunun hissesi %2 erir
  for s in select * from stocks st where st.kind = 'player' and not exists (
             select 1 from matches m where m.status = 'approved' and m.decided_at >= p_week - 7 and m.decided_at < p_week + 1
               and st.player_id in (m.a_f, m.a_k, m.b_f, m.b_k)) for update loop
    update stocks set fundamental = greatest(fundamental * 0.98, 2) where id = s.id;
    perform private.stock_log(s.id, 'decay', null, 'Bu hafta maç oynamadı');
  end loop;
  -- piyasa yapıcı: elindeki para, kullanıcıların tüm lotlarını geri alabilecek kadar + sermaye kalmalı
  select balance into v_bal from system_accounts where code = 'borsa' for update;
  select coalesce(sum(-private.stock_area(fundamental, held, -held)), 0) into v_liab from stocks;
  v_ex := round(v_bal - v_liab - v_cap, 2);
  if v_ex > 0 then perform private.sys_transfer('borsa', 'hazine', v_ex, 'sweep', 'Borsa piyasa yapıcı kârı');
  elsif v_ex < 0 then
    perform private.sys_transfer('hazine', 'borsa', -v_ex, 'sweep', 'Borsa piyasa yapıcı sermaye desteği');
    perform private.cover_hazine();
  end if;
end $$;

create or replace function private.on_week() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not new.baseline then perform private.borsa_week(new.week); end if;
  return null;
end $$;
create trigger weeks_borsa after insert on public.economy_weeks for each row execute function private.on_week();

-- Net varlığa hisseler (güncel fiyat × lot) da girer
create or replace function private.net_worth(p_user uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select p.balance
    + coalesce((select deposit from bank_accounts a where a.user_id = p.id), 0)
    + round((p.usd + coalesce((select sum(invested) from property_owners o where o.user_id = p.id), 0)) * coalesce(private.kur(), 100), 2)
    + coalesce((select sum(round(h.shares * private.stock_price(s.fundamental, s.held), 2)) from stock_holdings h join stocks s on s.id = h.stock_id where h.user_id = p.id), 0)
    - coalesce((select sum(outstanding) from loans l where l.user_id = p.id and l.status in ('active', 'default')), 0)
  from profiles p where p.id = p_user;
$$;

-- Liste: fiyat, günlük değişim, işlem durumu
create or replace function public.stock_board() returns table (id text, kind text, name text, sector text, player_id uuid,
  price numeric, held int, change_1d numeric, halted boolean, my_shares int, my_cost numeric, description text)
language sql stable security definer set search_path = public as $$
  select s.id, s.kind, s.name, s.sector, s.player_id, private.stock_price(s.fundamental, s.held), s.held,
    round(private.stock_price(s.fundamental, s.held) / nullif((select price from stock_prices p where p.stock_id = s.id
      and p.created_at <= now() - interval '1 day' order by p.created_at desc limit 1), 0) - 1, 4),
    private.stock_halted(s),
    coalesce((select shares from stock_holdings h where h.user_id = auth.uid() and h.stock_id = s.id), 0),
    coalesce((select cost from stock_holdings h where h.user_id = auth.uid() and h.stock_id = s.id), 0),
    s.description
  from stocks s where s.active and is_active()
  order by s.kind, s.name;
$$;

alter table public.stocks enable row level security;
alter table public.stock_holdings enable row level security;
alter table public.stock_trades enable row level security;
alter table public.stock_prices enable row level security;
alter table public.stock_news enable row level security;
create policy stocks_read on public.stocks for select to authenticated using (is_active());
create policy holdings_read on public.stock_holdings for select to authenticated using (user_id = auth.uid() or is_admin());
create policy trades_read on public.stock_trades for select to authenticated using (user_id = auth.uid() or is_admin());
create policy prices_read on public.stock_prices for select to authenticated using (is_active());
create policy news_read on public.stock_news for select to authenticated using (is_active());
revoke all on public.stocks, public.stock_holdings, public.stock_trades, public.stock_prices, public.stock_news from anon, authenticated;
grant select on public.stocks, public.stock_holdings, public.stock_trades, public.stock_prices, public.stock_news to authenticated;
grant all on public.stocks, public.stock_holdings, public.stock_trades, public.stock_prices, public.stock_news to service_role;

revoke execute on function private.stock_price(numeric, int), private.stock_area(numeric, int, int), private.stock_log(text, text, uuid, text),
  private.stock_halted(stocks), private.stocks_on_match(uuid), private.on_match_approved(), private.player_stock(),
  private.companies_daily(date), private.on_snapshot(), private.borsa_week(date), private.on_week() from public, anon, authenticated;
revoke execute on function public.stock_quote(text, int), public.buy_stock(text, int, numeric), public.sell_stock(text, int, numeric),
  public.stock_candles(text, text, int), public.stock_board() from public, anon;
grant execute on function public.stock_quote(text, int), public.buy_stock(text, int, numeric), public.sell_stock(text, int, numeric),
  public.stock_candles(text, text, int), public.stock_board() to authenticated;

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.stock_prices;
  end if;
end $$;
