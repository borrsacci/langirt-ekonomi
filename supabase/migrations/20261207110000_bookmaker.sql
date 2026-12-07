-- İddaa A.Ş.: kasa zarar yazmasın diye gerçek bahis şirketi kuralları.
--   1) Oranlar para akışına göre güncellenir. Model olasılığı p ile her bahis türüne K coinlik "sanal para"
--      dağıtılmış sayılır; bir seçeneğe para yığıldıkça oranı düşer, diğerlerininki artar:
--        oran_i = taban_i · (K + S_pazar) / K · (K·p_i) / (K·p_i + S_i)      (1,01 ile taban·1,5 arası)
--      Kupon, alındığı andaki oranla sabitlenir.
--   2) Risk limiti: bir seçenek tutarsa kasanın o bahis türündeki net kaybı sermayenin %5'ini,
--      bir maçtaki toplam olası kaybı %15'ini geçemez. Limit dolunca en fazla ne kadar yatırılabileceği söylenir.
--   3) Kupon başına üst sınır (ayar, varsayılan 500 coin); kombine ve futbol için ayrı sınırlar.
--   4) Oranlar oynadığı için kupon iptali yoktur (yoksa al-iptal et ile oran oynatılabilir).

alter table public.selections add column base_odds numeric(6,2);
update public.selections set base_odds = odds;
alter table public.selections alter column odds type numeric(8,2);

insert into public.app_settings (key, value) values ('bookmaker', '{
  "max_stake": 500, "liquidity": 2000, "sel_limit_pct": 0.05, "match_limit_pct": 0.15,
  "combo_max_stake": 100, "combo_max_payout": 3000, "sports_max_stake": 300, "sports_max_payout": 5000
}'::jsonb) on conflict (key) do nothing;

create or replace function private.bm(p_key text) returns numeric
language sql stable security definer set search_path = public as $$
  select (value ->> p_key)::numeric from app_settings where key = 'bookmaker';
$$;

create or replace function private.kasa_capital() returns numeric
language sql stable security definer set search_path = public as $$
  select greatest(balance, 0) from system_accounts where code = 'kasa';
$$;

-- Bahis türündeki her seçeneğin oranını para akışına göre yeniden hesaplar
create or replace function private.reprice_market(p_market uuid) returns void
language plpgsql security definer set search_path = public as $$
declare k numeric := coalesce(private.bm('liquidity'), 2000); v_total numeric;
begin
  select coalesce(sum(b.stake), 0) into v_total from bets b join selections s on s.id = b.selection_id
  where s.market_id = p_market and b.status = 'open' and b.legs is null;
  update selections s set odds = case
      when s.base_odds is null or s.prob <= 0 then null
      else greatest(1.01, least(s.base_odds * 1.5, floor(
        s.base_odds * (k + v_total) / k * (k * s.prob) / (k * s.prob + coalesce(st.stake, 0)) * 100) / 100))
    end
  from (select s2.id, (select coalesce(sum(b.stake), 0) from bets b where b.selection_id = s2.id and b.status = 'open' and b.legs is null) stake
        from selections s2 where s2.market_id = p_market) st
  where s.id = st.id;
end $$;

-- Bir seçenek tutarsa kasanın o bahis türündeki net kaybı (ödenecek − o türe yatan toplam)
create or replace function private.selection_loss(p_selection uuid, p_extra_stake numeric default 0, p_extra_odds numeric default 0)
returns numeric language sql stable security definer set search_path = public as $$
  with s as (select market_id from selections where id = p_selection)
  select coalesce((select sum(b.stake * b.odds) from bets b where b.selection_id = p_selection and b.status = 'open' and b.legs is null), 0)
       + p_extra_stake * p_extra_odds
       - coalesce((select sum(b.stake) from bets b join selections x on x.id = b.selection_id
                   where x.market_id = (select market_id from s) and b.status = 'open' and b.legs is null), 0)
       - p_extra_stake;
$$;

-- Maçtaki toplam olası kayıp: her bahis türünün en kötü sonucu + kombinelerin olası net ödemesi
create or replace function private.match_exposure(p_match uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce((select sum(greatest(w, 0)) from (
      select mk.id, max(private.selection_loss(s.id)) w from markets mk join selections s on s.market_id = mk.id
      where mk.match_id = p_match group by mk.id) x), 0)
    + coalesce((select sum(stake * odds - stake) from bets where match_id = p_match and status = 'open' and legs is not null), 0);
$$;

create or replace function public.place_bet(p_selection uuid, p_stake numeric, p_odds numeric)
returns jsonb language plpgsql security definer set search_path = public as $$
declare me profiles; s selections; m matches; v_bet uuid; nb numeric; v_cap numeric; v_sel_lim numeric; v_match_lim numeric;
  v_loss numeric; v_room numeric; v_max numeric := coalesce(private.bm('max_stake'), 500);
begin
  me := require_active();
  select * into s from selections where id = p_selection;
  if s.id is null or not private.can_see_match_id(s.match_id) then raise exception 'Seçenek bulunamadı' using errcode = 'P0001'; end if;
  select * into m from matches where id = s.match_id for share;
  if m.status <> 'open' then raise exception 'Bu maçın bahisleri kapandı' using errcode = 'P0001'; end if;
  -- aynı bahis türüne gelen kuponlar sırayla işlenir (oranlar tutarlı kalsın)
  perform 1 from markets where id = s.market_id for update;
  select * into s from selections where id = p_selection;
  if s.odds is null then raise exception 'Bu seçenek bahse kapalı' using errcode = 'P0001'; end if;
  if p_odds is not null and p_odds is distinct from s.odds then
    raise exception 'Oran değişti: yeni oran %', replace(s.odds::text, '.', ',') using errcode = 'P0001';
  end if;
  if p_stake is null or p_stake < 2 then raise exception 'En az bahis 2 coin' using errcode = 'P0001'; end if;
  if p_stake <> round(p_stake, 2) then raise exception 'Tutar en fazla 2 ondalık olabilir' using errcode = 'P0001'; end if;
  if p_stake > v_max then raise exception 'Bir kupona en fazla % coin yatırılabilir', v_max using errcode = 'P0001'; end if;
  if me.player_id is not null and me.player_id in (m.a_f, m.a_k, m.b_f, m.b_k) and not (me.player_id = any (s.allowed_players)) then
    raise exception 'Kendi maçınızda sadece kendi lehinize veya beraberliğe bahis yapabilirsiniz' using errcode = 'P0001';
  end if;
  -- risk limitleri
  v_cap := private.kasa_capital();
  v_sel_lim := v_cap * coalesce(private.bm('sel_limit_pct'), 0.05);
  v_match_lim := v_cap * coalesce(private.bm('match_limit_pct'), 0.15);
  v_loss := private.selection_loss(s.id, p_stake, s.odds);
  if v_loss > v_sel_lim then
    v_room := floor(greatest(0, (v_sel_lim - private.selection_loss(s.id)) / (s.odds - 1)));
    raise exception '%', case when v_room >= 2 then 'Kasa bu seçenek için şu an en fazla ' || v_room || ' coin kabul ediyor'
      else 'Kasa bu seçenek için limitini doldurdu' end using errcode = 'P0001';
  end if;
  select * into me from profiles where id = me.id for update;
  if me.balance < p_stake then raise exception 'Yetersiz bakiye' using errcode = 'P0001'; end if;
  insert into bets (user_id, match_id, selection_id, stake, odds) values (me.id, m.id, s.id, p_stake, s.odds) returning id into v_bet;
  if private.match_exposure(m.id) > v_match_lim then
    raise exception 'Kasa bu maç için risk limitini doldurdu' using errcode = 'P0001';
  end if;
  nb := ledger(me.id, -p_stake, 'bet', v_bet, m.id, null);
  perform private.reprice_market(s.market_id);
  return jsonb_build_object('bet_id', v_bet, 'balance', nb, 'odds', s.odds);
end $$;

-- eski imza: oran kontrolü olmadan (o anki oranla)
create or replace function public.place_bet(p_selection uuid, p_stake numeric)
returns jsonb language sql security definer set search_path = public as $$
  select public.place_bet(p_selection, p_stake, null::numeric);
$$;

create or replace function public.cancel_bet(p_bet uuid) returns numeric
language plpgsql security definer set search_path = public as $$
begin
  raise exception 'Oranlar para akışına göre değiştiği için kupon iptal edilemez' using errcode = 'P0001';
end $$;

-- Kombine: tutar ve olası kazanç sınırı + maç riski
create or replace function private.combo_limits() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.legs is null then return new; end if;
  if new.stake > coalesce(private.bm('combo_max_stake'), 100) then
    raise exception 'Kombine kupona en fazla % coin yatırılabilir', private.bm('combo_max_stake') using errcode = 'P0001';
  end if;
  if new.stake * new.odds > coalesce(private.bm('combo_max_payout'), 3000) then
    raise exception 'Kombine kuponun olası kazancı en fazla % coin olabilir', private.bm('combo_max_payout') using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger bets_combo_limits before insert on public.bets for each row execute function private.combo_limits();

create or replace function private.combo_exposure_check() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.legs is not null and private.match_exposure(new.match_id) > private.kasa_capital() * coalesce(private.bm('match_limit_pct'), 0.15) then
    raise exception 'Kasa bu maç için risk limitini doldurdu' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger bets_combo_exposure after insert on public.bets for each row execute function private.combo_exposure_check();

-- Futbol kuponu sınırları
create or replace function private.sports_limits() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.stake > coalesce(private.bm('sports_max_stake'), 300) then
    raise exception 'Futbol kuponuna en fazla % coin yatırılabilir', private.bm('sports_max_stake') using errcode = 'P0001';
  end if;
  if new.stake * new.odds > coalesce(private.bm('sports_max_payout'), 5000) then
    raise exception 'Futbol kuponunun olası kazancı en fazla % coin olabilir', private.bm('sports_max_payout') using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger sports_coupons_limits before update of odds on public.sports_coupons for each row execute function private.sports_limits();

-- Yeni maçın seçeneklerinde taban oran = açılış oranı
create or replace function private.set_base_odds() returns trigger
language plpgsql as $$
begin
  if new.base_odds is null then new.base_odds := new.odds; end if;
  return new;
end $$;
create trigger selections_base_odds before insert on public.selections for each row execute function private.set_base_odds();

-- Admin: kasa ayarları
create or replace function public.admin_set_bookmaker(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  perform require_admin();
  select value into v from app_settings where key = 'bookmaker';
  v := v || jsonb_strip_nulls(jsonb_build_object(
    'max_stake', (p ->> 'max_stake')::numeric, 'liquidity', (p ->> 'liquidity')::numeric,
    'sel_limit_pct', (p ->> 'sel_limit_pct')::numeric, 'match_limit_pct', (p ->> 'match_limit_pct')::numeric,
    'combo_max_stake', (p ->> 'combo_max_stake')::numeric, 'combo_max_payout', (p ->> 'combo_max_payout')::numeric,
    'sports_max_stake', (p ->> 'sports_max_stake')::numeric, 'sports_max_payout', (p ->> 'sports_max_payout')::numeric));
  if (v ->> 'max_stake')::numeric not between 2 and 100000 then raise exception 'Kupon sınırı 2 ile 100.000 arasında olmalı' using errcode = 'P0001'; end if;
  if (v ->> 'sel_limit_pct')::numeric not between 0.001 and 0.5 or (v ->> 'match_limit_pct')::numeric not between 0.001 and 1 then
    raise exception 'Risk limitleri geçersiz' using errcode = 'P0001';
  end if;
  update app_settings set value = v where key = 'bookmaker';
end $$;

revoke execute on function private.bm(text), private.kasa_capital(), private.reprice_market(uuid), private.selection_loss(uuid, numeric, numeric),
  private.match_exposure(uuid), private.combo_limits(), private.combo_exposure_check(), private.sports_limits(), private.set_base_odds()
  from public, anon, authenticated;
revoke execute on function public.place_bet(uuid, numeric, numeric), public.admin_set_bookmaker(jsonb) from public, anon;
grant execute on function public.place_bet(uuid, numeric, numeric), public.admin_set_bookmaker(jsonb) to authenticated;
