-- Futbol: maç başı ve toplam risk sınırı (kasa zarar etmesin).
--   Her maç için 6 olası sonuç (ev/beraberlik/deplasman × 2,5 üst/alt) denenir. O sonuçta tutan seçimi
--   içeren her açık kuponun tam ödemesi kasanın kaybına yazılır (kombinede diğer maçlar tutmuş sayılır:
--   temkinli). Tek maçlık kaybeden kuponların yatırdığı para kasada kalır ve düşülür.
--   Bir maçın en kötü sonucundaki kayıp kasa sermayesinin %10'unu, bütün maçların toplamı %30'unu geçemez.
--   Oranlar değişmez (gerçek bahis şirketlerinin oranları).
update public.app_settings set value = value || '{"sports_match_limit_pct": 0.10, "sports_total_limit_pct": 0.30}'::jsonb
where key = 'bookmaker';

-- Seçim bu senaryoda tutar mı (r: H/D/A, ou: O/U)
create or replace function private.sports_pick_hits(p_pick text, r text, ou text) returns boolean
language sql immutable as $$
  select case p_pick when '1' then r = 'H' when 'X' then r = 'D' when '2' then r = 'A' when 'O' then ou = 'O' when 'U' then ou = 'U' else false end;
$$;

-- Bir maçın kasa açısından en kötü sonucu: olası net kayıp. p_extra: henüz yazılmamış yeni kupon (id, stake, odds)
create or replace function private.sports_event_exposure(p_event text, p_new uuid default null, p_new_odds numeric default null)
returns numeric language sql stable security definer set search_path = public as $$
  with c as (
    select sc.id, sc.stake, case when sc.id = p_new then p_new_odds else sc.odds end odds,
           (select count(*) from sports_coupon_legs x where x.coupon_id = sc.id) n, l.pick
    from sports_coupons sc join sports_coupon_legs l on l.coupon_id = sc.id and l.event_id = p_event
    where sc.status = 'open' and l.result = 'pending'
  ), s as (
    select r, ou from unnest(array['H', 'D', 'A']) r cross join unnest(array['O', 'U']) ou
  )
  select coalesce(max(loss), 0) from (
    select s.r, s.ou,
      coalesce(sum(c.stake * c.odds) filter (where private.sports_pick_hits(c.pick, s.r, s.ou)), 0)
      - coalesce(sum(c.stake) filter (where c.n = 1 and not private.sports_pick_hits(c.pick, s.r, s.ou)), 0) loss
    from s left join c on true group by s.r, s.ou
  ) z;
$$;

create or replace function private.sports_limits() returns trigger
language plpgsql security definer set search_path = public as $$
declare e record; v_cap numeric := private.kasa_capital(); v_ev numeric; v_lim numeric; v_total numeric := 0;
begin
  if new.stake > coalesce(private.bm('sports_max_stake'), 300) then
    raise exception 'Futbol kuponuna en fazla % coin yatırılabilir', private.bm('sports_max_stake') using errcode = 'P0001';
  end if;
  if new.stake * new.odds > coalesce(private.bm('sports_max_payout'), 5000) then
    raise exception 'Futbol kuponunun olası kazancı en fazla % coin olabilir', private.bm('sports_max_payout') using errcode = 'P0001';
  end if;
  -- kupon yazılırken (oran ilk kez belirlenince) risk kontrolü
  if old.odds = 1 and new.status = 'open' then
    perform pg_advisory_xact_lock(hashtext('sports_risk'));
    v_lim := v_cap * coalesce(private.bm('sports_match_limit_pct'), 0.10);
    for e in select ev.id, ev.home, ev.away from sports_coupon_legs l join sports_events ev on ev.id = l.event_id where l.coupon_id = new.id loop
      v_ev := private.sports_event_exposure(e.id, new.id, new.odds);
      if v_ev > v_lim then
        raise exception 'Kasa % - % maçı için risk limitini doldurdu. Bu maçı çıkar ya da daha düşük tutar dene.', e.home, e.away using errcode = 'P0001';
      end if;
    end loop;
    select coalesce(sum(private.sports_event_exposure(x.event_id, new.id, new.odds)), 0) into v_total
    from (select distinct l.event_id from sports_coupon_legs l join sports_coupons sc on sc.id = l.coupon_id
          where sc.status = 'open' and l.result = 'pending') x;
    if v_total > v_cap * coalesce(private.bm('sports_total_limit_pct'), 0.30) then
      raise exception 'Kasa futbol kuponları için toplam risk limitini doldurdu. Maçlar sonuçlandıkça yeniden açılır.' using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;

create or replace function public.admin_set_sports_risk(p_match_pct numeric, p_total_pct numeric) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_admin();
  if p_match_pct not between 0.001 and 0.5 or p_total_pct not between 0.001 and 1 or p_match_pct > p_total_pct then
    raise exception 'Risk limitleri geçersiz' using errcode = 'P0001';
  end if;
  update app_settings set value = value || jsonb_build_object('sports_match_limit_pct', p_match_pct, 'sports_total_limit_pct', p_total_pct)
  where key = 'bookmaker';
end $$;

revoke execute on function private.sports_pick_hits(text, text, text), private.sports_event_exposure(text, uuid, numeric),
  private.sports_limits() from public, anon, authenticated;
revoke execute on function public.admin_set_sports_risk(numeric, numeric) from public, anon;
grant execute on function public.admin_set_sports_risk(numeric, numeric) to authenticated;
