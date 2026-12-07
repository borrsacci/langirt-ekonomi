-- Dolar, döviz bürosu ve dolarla emlak.
--   Kullanıcının coin yanında dolar bakiyesi olur. Toplam dolar sabittir (10.000).
--   Döviz bürosu sabit çarpım havuzudur (coin × dolar = sabit): dolar alındıkça kur yükselir, satıldıkça düşer.
--   Her işlemde %1 komisyon Hazine'ye gider. Kur = havuzdaki coin / havuzdaki dolar.
--   Mülkler dolarla alınır. Mülk parası (dolar) Hazine'ye gider, Hazine onu hemen havuza satar
--   (dolar piyasaya döner, Hazine coin kazanır). Kira coin ödenir ve kurla endekslidir.

alter table public.profiles add column usd numeric(14,2) not null default 0 check (usd >= 0);

create table public.usd_transactions (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id),
  amount numeric(14,2) not null,
  balance_after numeric(14,2) not null,
  kind text not null check (kind in ('fx', 'property', 'transfer', 'admin', 'stock')),
  counterparty text not null,
  note text,
  created_at timestamptz not null default now()
);
create index usd_transactions_user on public.usd_transactions (user_id, id desc);

create table public.fx_rates (
  id bigint generated always as identity primary key,
  rate numeric(14,4) not null,
  volume_usd numeric(14,2) not null default 0,
  created_at timestamptz not null default now()
);
create index fx_rates_time on public.fx_rates (created_at);
insert into public.fx_rates (rate) values (100);

insert into public.app_settings (key, value) values ('fx', '{"fee": 0.01}'::jsonb) on conflict (key) do nothing;

create or replace function private.kur() returns numeric
language sql stable security definer set search_path = public as $$
  select round(balance / nullif(usd, 0), 4) from system_accounts where code = 'doviz';
$$;
create or replace function public.current_kur() returns numeric
language sql stable security definer set search_path = public as $$ select private.kur(); $$;

create or replace function private.usd_ledger(p_user uuid, p_amount numeric, p_kind text, p_note text) returns numeric
language plpgsql security definer set search_path = public as $$
declare nb numeric; v_cp text := case p_kind when 'fx' then 'doviz' when 'transfer' then 'user' when 'stock' then 'borsa' else 'hazine' end;
begin
  select usd + p_amount into nb from profiles where id = p_user for update;
  if nb is null then raise exception 'Kullanıcı bulunamadı'; end if;
  if nb < 0 then raise exception 'Yetersiz dolar' using errcode = 'P0001'; end if;
  update profiles set usd = nb where id = p_user;
  if v_cp <> 'user' then update system_accounts set usd = usd - p_amount where code = v_cp; end if;
  insert into usd_transactions (user_id, amount, balance_after, kind, counterparty, note) values (p_user, p_amount, nb, p_kind, v_cp, p_note);
  return nb;
end $$;

-- Havuz fiyatları: n dolar almanın / satmanın coin karşılığı (komisyon hariç)
create or replace function private.fx_cost(p_usd numeric) returns numeric
language sql stable security definer set search_path = public as $$
  select round(balance * p_usd / (usd - p_usd), 2) from system_accounts where code = 'doviz';
$$;
create or replace function private.fx_proceeds(p_usd numeric) returns numeric
language sql stable security definer set search_path = public as $$
  select round(balance * p_usd / (usd + p_usd), 2) from system_accounts where code = 'doviz';
$$;

create or replace function private.fx_log(p_vol numeric) returns void
language sql security definer set search_path = public as $$
  insert into fx_rates (rate, volume_usd) values (private.kur(), p_vol);
$$;

-- Döviz bürosundan dolar al. p_max_coin: kur kayarsa en fazla bu kadar öde.
create or replace function public.fx_buy(p_usd numeric, p_max_coin numeric default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me profiles; v_pool system_accounts; v_cost numeric; v_fee numeric; v_fee_rate numeric;
begin
  me := require_active();
  if p_usd is null or p_usd < 0.01 or p_usd <> round(p_usd, 2) then raise exception 'Geçerli bir dolar miktarı girin' using errcode = 'P0001'; end if;
  select * into v_pool from system_accounts where code = 'doviz' for update;
  if p_usd >= v_pool.usd * 0.5 then raise exception 'Bir işlemde havuzdaki doların yarısından fazlası alınamaz' using errcode = 'P0001'; end if;
  v_fee_rate := coalesce((select (value ->> 'fee')::numeric from app_settings where key = 'fx'), 0.01);
  v_cost := private.fx_cost(p_usd);
  v_fee := round(v_cost * v_fee_rate, 2);
  if p_max_coin is not null and v_cost + v_fee > p_max_coin then raise exception 'Kur değişti, tekrar deneyin' using errcode = 'P0001'; end if;
  perform 1 from profiles where id = me.id for update;
  perform ledger(me.id, -(v_cost + v_fee), 'fx', null, null, p_usd || ' dolar alındı');
  perform private.sys_transfer('doviz', 'hazine', v_fee, 'fx_fee', 'Döviz komisyonu');
  perform private.usd_ledger(me.id, p_usd, 'fx', 'Döviz bürosundan alındı');
  perform private.fx_log(p_usd);
  return jsonb_build_object('usd', p_usd, 'coin', v_cost + v_fee, 'kur', private.kur());
end $$;

create or replace function public.fx_sell(p_usd numeric, p_min_coin numeric default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me profiles; v_got numeric; v_fee numeric; v_fee_rate numeric;
begin
  me := require_active();
  if p_usd is null or p_usd < 0.01 or p_usd <> round(p_usd, 2) then raise exception 'Geçerli bir dolar miktarı girin' using errcode = 'P0001'; end if;
  perform 1 from system_accounts where code = 'doviz' for update;
  v_fee_rate := coalesce((select (value ->> 'fee')::numeric from app_settings where key = 'fx'), 0.01);
  v_got := private.fx_proceeds(p_usd);
  v_fee := round(v_got * v_fee_rate, 2);
  if p_min_coin is not null and v_got - v_fee < p_min_coin then raise exception 'Kur değişti, tekrar deneyin' using errcode = 'P0001'; end if;
  perform 1 from profiles where id = me.id for update;
  perform private.usd_ledger(me.id, -p_usd, 'fx', 'Döviz bürosuna satıldı');
  perform ledger(me.id, v_got - v_fee, 'fx', null, null, p_usd || ' dolar satıldı');
  perform private.sys_transfer('doviz', 'hazine', v_fee, 'fx_fee', 'Döviz komisyonu');
  perform private.fx_log(-p_usd);
  return jsonb_build_object('usd', p_usd, 'coin', v_got - v_fee, 'kur', private.kur());
end $$;

-- Teklif: alış/satış fiyatı (önizleme)
create or replace function public.fx_quote(p_usd numeric default 1) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('kur', private.kur(),
    'buy', round(private.fx_cost(p_usd) * (1 + f), 2), 'sell', round(private.fx_proceeds(p_usd) * (1 - f), 2),
    'pool_usd', (select usd from system_accounts where code = 'doviz'), 'pool_coin', (select balance from system_accounts where code = 'doviz'), 'fee', f)
  from (select coalesce((select (value ->> 'fee')::numeric from app_settings where key = 'fx'), 0.01) f) x;
$$;

-- Hazine dolarını havuza satar / havuzdan alır (komisyonsuz, devlet işlemi)
create or replace function private.hazine_sell_usd(p_usd numeric) returns void
language plpgsql security definer set search_path = public as $$
declare v numeric;
begin
  if p_usd <= 0 then return; end if;
  v := private.fx_proceeds(p_usd);
  perform private.sys_transfer('hazine', 'doviz', p_usd, 'fx_gov', 'Hazine dolar sattı', 'usd');
  perform private.sys_transfer('doviz', 'hazine', v, 'fx_gov', 'Hazine dolar sattı');
  perform private.fx_log(-p_usd);
end $$;
create or replace function private.hazine_buy_usd(p_usd numeric) returns void
language plpgsql security definer set search_path = public as $$
declare v numeric;
begin
  if p_usd <= 0 then return; end if;
  v := private.fx_cost(p_usd);
  perform private.sys_transfer('hazine', 'doviz', v, 'fx_gov', 'Hazine dolar aldı');
  perform private.sys_transfer('doviz', 'hazine', p_usd, 'fx_gov', 'Hazine dolar aldı', 'usd');
  perform private.cover_hazine();
  perform private.fx_log(p_usd);
end $$;

-- Kullanıcılar arası dolar gönderimi
create or replace function public.transfer_usd(p_to uuid, p_amount numeric, p_note text default null) returns numeric
language plpgsql security definer set search_path = public as $$
declare me profiles; them profiles; nb numeric; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  me := require_active();
  if p_to = me.id then raise exception 'Kendinize gönderemezsiniz' using errcode = 'P0001'; end if;
  select * into them from profiles where id = p_to and status = 'active';
  if them.id is null then raise exception 'Kullanıcı bulunamadı' using errcode = 'P0001'; end if;
  if p_amount is null or p_amount < 0.01 or p_amount <> round(p_amount, 2) then raise exception 'Geçerli bir miktar girin' using errcode = 'P0001'; end if;
  perform 1 from profiles where id in (me.id, p_to) order by id for update;
  nb := private.usd_ledger(me.id, -p_amount, 'transfer', them.display_name || ' adlı kişiye gönderildi' || coalesce(': ' || v_note, ''));
  perform private.usd_ledger(them.id, p_amount, 'transfer', me.display_name || ' gönderdi' || coalesce(': ' || v_note, ''));
  return nb;
end $$;

-- ---------- Emlak dolarla ----------
-- Fiyatlar dolar (açılış kuru 100). Kira coin, kurla endeksli: taban kira × kur / 100.
update public.properties set price = round(price / 100, 2);
update public.property_owners set invested = round(invested / 100, 2);

create or replace function public.estate_rent(p_property text, p_level int, p_group_complete boolean, p_mult numeric)
returns numeric language sql stable security definer set search_path = public as $$
  select round(p.base_rent * coalesce(private.kur(), 100) / 100
    * (array[1, 1.6, 2.3, 3.2])[p_level + 1]
    * case when p_group_complete then 1.5 else 1 end
    * p_mult, 2)
  from properties p where p.id = p_property;
$$;

create or replace function public.buy_property(p_property text) returns numeric
language plpgsql security definer set search_path = public as $$
declare me profiles; pr properties; nb numeric;
begin
  me := require_estate();
  select * into pr from properties where id = p_property;
  if pr.id is null then raise exception 'Mülk bulunamadı' using errcode = 'P0001'; end if;
  select * into me from profiles where id = me.id for update;
  if exists (select 1 from property_owners where property_id = pr.id) then
    raise exception 'Bu mülkün zaten bir sahibi var' using errcode = 'P0001';
  end if;
  if me.usd < pr.price then raise exception 'Yetersiz dolar (% $ gerekli)', pr.price using errcode = 'P0001'; end if;
  if (select count(*) from property_owners where user_id = me.id) >= 4 then
    raise exception 'En fazla 4 mülkün olabilir' using errcode = 'P0001';
  end if;
  begin
    insert into property_owners (property_id, user_id, invested) values (pr.id, me.id, pr.price);
  exception when unique_violation then
    raise exception 'Bu mülkün zaten bir sahibi var' using errcode = 'P0001';
  end;
  nb := private.usd_ledger(me.id, -pr.price, 'property', 'Mülk alındı: ' || pr.name);
  perform private.hazine_sell_usd(pr.price);
  return nb;
end $$;

create or replace function public.upgrade_property(p_property text) returns numeric
language plpgsql security definer set search_path = public as $$
declare me profiles; o property_owners; pr properties; v_cost numeric; nb numeric;
begin
  me := require_estate();
  perform 1 from profiles where id = me.id for update;
  select * into o from property_owners where property_id = p_property and user_id = me.id for update;
  if o.property_id is null then raise exception 'Bu mülk senin değil' using errcode = 'P0001'; end if;
  if o.level >= 3 then raise exception 'Mülk en üst seviyede' using errcode = 'P0001'; end if;
  select * into pr from properties where id = p_property;
  v_cost := round(pr.price * (array[0.5, 0.75, 1.0])[o.level + 1], 2);
  if (select usd from profiles where id = me.id) < v_cost then raise exception 'Yetersiz dolar (% $ gerekli)', v_cost using errcode = 'P0001'; end if;
  update property_owners set level = level + 1, invested = invested + v_cost where property_id = p_property;
  nb := private.usd_ledger(me.id, -v_cost, 'property',
    pr.name || ' geliştirildi: ' || (array['Çay ocağı', 'Langırt masası', 'Turnuva salonu'])[o.level + 1]);
  perform private.hazine_sell_usd(v_cost);
  return nb;
end $$;

-- Bankaya satış: harcanan doların %70'i dolar olarak döner (Hazine havuzdan alır)
create or replace function public.sell_property(p_property text) returns numeric
language plpgsql security definer set search_path = public as $$
declare me profiles; o property_owners; pr properties; v_back numeric;
begin
  me := require_active();
  perform 1 from profiles where id = me.id for update;
  select * into o from property_owners where property_id = p_property and user_id = me.id for update;
  if o.property_id is null then raise exception 'Bu mülk senin değil' using errcode = 'P0001'; end if;
  select * into pr from properties where id = p_property;
  v_back := round(o.invested * 0.7, 2);
  delete from property_owners where property_id = p_property;
  perform private.hazine_buy_usd(v_back);
  return private.usd_ledger(me.id, v_back, 'property', 'Mülk bankaya satıldı: ' || pr.name);
end $$;

-- Kat tamamlama ödülü: katın dolar değerinin %10'u, o günkü kurla coin
create or replace function private.check_group_bonus(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare g record; v numeric;
begin
  for g in
    select p.grp, min(p.grp_name) grp_name, sum(p.price) total
    from properties p group by p.grp
    having bool_and(exists (select 1 from property_owners o where o.property_id = p.id and o.user_id = p_user))
  loop
    continue when exists (select 1 from group_bonuses where user_id = p_user and grp = g.grp);
    v := round(g.total * private.group_bonus_rate() * coalesce(private.kur(), 100), 2);
    insert into group_bonuses (user_id, grp, amount) values (p_user, g.grp, v);
    perform ledger(p_user, v, 'property', null, null, 'Kat tamamlama ödülü: ' || g.grp_name);
  end loop;
end $$;

-- Tapu: fiyat dolar; alıcı satıcıya dolar öder
create or replace function public.accept_offer(p_offer uuid, p_price numeric) returns numeric
language plpgsql security definer set search_path = public as $$
declare me profiles; seller profiles; f property_offers; o property_owners; pr properties; nb numeric;
begin
  me := require_estate();
  perform private.require_not_default(me.id);
  select * into f from property_offers where id = p_offer for update;
  if f.id is null or f.status <> 'open' then raise exception 'Bu teklif artık geçerli değil' using errcode = 'P0001'; end if;
  if f.seller = me.id then raise exception 'Kendi teklifini kabul edemezsin' using errcode = 'P0001'; end if;
  if f.buyer is not null and f.buyer <> me.id then raise exception 'Bu teklif sana yapılmadı' using errcode = 'P0001'; end if;
  if f.price is distinct from p_price then raise exception 'Fiyat değişti, teklifi kontrol edin' using errcode = 'P0001'; end if;
  select * into o from property_owners where property_id = f.property_id for update;
  if o.user_id is distinct from f.seller then
    update property_offers set status = 'cancelled', decided_at = now() where id = f.id;
    raise exception 'Satıcı bu mülkü artık elinde tutmuyor' using errcode = 'P0001';
  end if;
  select * into pr from properties where id = f.property_id;
  if (select count(*) from property_owners where user_id = me.id) >= 4 then raise exception 'En fazla 4 mülkün olabilir' using errcode = 'P0001'; end if;
  perform 1 from profiles where id in (me.id, f.seller) order by id for update;
  select * into me from profiles where id = me.id;
  select * into seller from profiles where id = f.seller;
  if me.usd < f.price then raise exception 'Yetersiz dolar' using errcode = 'P0001'; end if;
  update property_offers set status = 'accepted', decided_at = now(), decided_by = me.id where id = f.id;
  nb := private.usd_ledger(me.id, -f.price, 'transfer', 'Tapu: ' || pr.name || ' alındı (' || seller.display_name || ')');
  perform private.usd_ledger(f.seller, f.price, 'transfer', 'Tapu: ' || pr.name || ' satıldı (' || me.display_name || ')');
  update property_owners set user_id = me.id, invested = f.price where property_id = f.property_id;
  return nb;
end $$;

alter table public.usd_transactions enable row level security;
alter table public.fx_rates enable row level security;
create policy usd_tx_read on public.usd_transactions for select to authenticated using (user_id = auth.uid() or is_admin());
create policy fx_rates_read on public.fx_rates for select to authenticated using (is_active());
revoke all on public.usd_transactions, public.fx_rates from anon, authenticated;
grant select on public.usd_transactions, public.fx_rates to authenticated;
grant all on public.usd_transactions, public.fx_rates to service_role;

revoke execute on function private.kur(), private.usd_ledger(uuid, numeric, text, text), private.fx_cost(numeric), private.fx_proceeds(numeric),
  private.fx_log(numeric), private.hazine_sell_usd(numeric), private.hazine_buy_usd(numeric) from public, anon, authenticated;
revoke execute on function public.fx_buy(numeric, numeric), public.fx_sell(numeric, numeric), public.fx_quote(numeric), public.current_kur(),
  public.transfer_usd(uuid, numeric, text) from public, anon;
grant execute on function public.fx_buy(numeric, numeric), public.fx_sell(numeric, numeric), public.fx_quote(numeric), public.current_kur(),
  public.transfer_usd(uuid, numeric, text) to authenticated;

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.fx_rates;
  end if;
end $$;
