-- Kupon iptali: maç başlamadan, ancak kuponun oranları sonradan oynamadıysa.
-- Tekli: aynı bahis türüne kuponunuzdan sonra kimse kupon yapmadıysa iptal edilebilir; iptal oranları tam eski haline
-- döndürür (oranlar o türdeki açık kuponlardan yeniden hesaplanır). Böylece "büyük bas, karşı taraftan şişmiş oran al,
-- ilk kuponu iptal et" yapılamaz. Kombine oranları para akışıyla değişmez; yine de iptal kasanın maç riski sınırını aşmamalı.
create or replace function public.cancel_bet(p_bet uuid) returns numeric
language plpgsql security definer set search_path = public as $$
declare b bets; m matches; s selections; nb numeric;
begin
  perform require_active();
  select * into b from bets where id = p_bet and user_id = auth.uid();
  if b.id is null then raise exception 'Kupon bulunamadı' using errcode = 'P0001'; end if;
  -- kilit sırası her yerde aynı: önce maç, sonra bahis türü, sonra kupon, sonra bakiye
  select * into m from matches where id = b.match_id for share;
  if m.status <> 'open' then raise exception 'Maç başladı, kupon iptal edilemez' using errcode = 'P0001'; end if;
  select * into s from selections where id = b.selection_id;
  if b.legs is null then perform 1 from markets where id = s.market_id for update; end if;
  select * into b from bets where id = p_bet for update;
  if b.status <> 'open' then raise exception 'Bu kupon iptal edilemez' using errcode = 'P0001'; end if;
  if b.legs is null and exists (
      select 1 from bets x join selections y on y.id = x.selection_id
      where y.market_id = s.market_id and x.legs is null and x.id <> b.id and x.status = 'open' and x.created_at >= b.created_at) then
    raise exception 'Bu bahis türüne sizden sonra kupon yapıldı, oranlar değişti: kupon artık iptal edilemez' using errcode = 'P0001';
  end if;
  update bets set status = 'cancelled', settled_at = now() where id = p_bet;
  if private.match_exposure(m.id) > private.kasa_capital() * coalesce(private.bm('match_limit_pct'), 0.15) then
    raise exception 'Kasa riski nedeniyle bu kupon şu an iptal edilemez' using errcode = 'P0001';
  end if;
  nb := ledger(b.user_id, b.stake, 'refund', b.id, b.match_id, 'Kupon iptal');
  if b.legs is null then perform private.reprice_market(s.market_id); end if;
  return nb;
end $$;
revoke execute on function public.cancel_bet(uuid) from public, anon;
grant execute on function public.cancel_bet(uuid) to authenticated;

-- İptal edilen kupon görev ilerlemesine ve şike bildirme hakkına sayılmaz
create or replace function private.quest_progress(p_user uuid, p_metric text, p_day date) returns int
language plpgsql stable security definer set search_path = public as $$
declare v_from timestamptz := p_day::timestamp at time zone 'Europe/Istanbul'; v_to timestamptz := v_from + interval '1 day';
  v_pid uuid; v int;
begin
  select player_id into v_pid from profiles where id = p_user;
  case p_metric
    when 'play' then
      select count(*) into v from matches where status = 'approved' and decided_at >= v_from and decided_at < v_to
        and v_pid in (a_f, a_k, b_f, b_k);
    when 'win' then
      select count(*) into v from matches m, lateral match_facts(m.id) f
      where m.status = 'approved' and m.decided_at >= v_from and m.decided_at < v_to
        and ((v_pid in (m.a_f, m.a_k) and f.goals_a > f.goals_b) or (v_pid in (m.b_f, m.b_k) and f.goals_b > f.goals_a));
    when 'goals' then
      select count(*) into v from match_events e join matches m on m.id = e.match_id
      where m.status = 'approved' and m.decided_at >= v_from and m.decided_at < v_to and e.kind = 'goal' and e.player_id = v_pid;
    when 'bet' then
      select count(*) into v from bets where user_id = p_user and status <> 'cancelled' and created_at >= v_from and created_at < v_to;
    when 'stock' then
      select count(*) into v from stock_trades where user_id = p_user and created_at >= v_from and created_at < v_to;
    when 'fx' then
      select count(*) into v from usd_transactions where user_id = p_user and kind = 'fx' and created_at >= v_from and created_at < v_to;
    when 'deposit' then
      select count(*) into v from bank_events where user_id = p_user and kind = 'deposit' and created_at >= v_from and created_at < v_to;
    when 'transfer' then
      select (select count(*) from transactions where user_id = p_user and kind = 'transfer' and amount < 0 and created_at >= v_from and created_at < v_to)
           + (select count(*) from usd_transactions where user_id = p_user and kind = 'transfer' and amount < 0 and created_at >= v_from and created_at < v_to)
        into v;
    else v := 0;
  end case;
  return coalesce(v, 0);
end $$;

create or replace function public.report_fix(p_match uuid, p_accused uuid, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare me profiles; m matches; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  me := require_active();
  select * into m from matches where id = p_match;
  if m.id is null or not private.can_see_match_id(p_match) then raise exception 'Maç bulunamadı' using errcode = 'P0001'; end if;
  if m.status not in ('review', 'pending') then raise exception 'Şike bildirimi maç bitince, admin onayından önce yapılabilir' using errcode = 'P0001'; end if;
  if p_accused not in (m.a_f, m.a_k, m.b_f, m.b_k) or p_accused = me.player_id then raise exception 'Maçtaki bir oyuncuyu seçin' using errcode = 'P0001'; end if;
  if not exists (select 1 from bets where match_id = p_match and user_id = me.id and status <> 'cancelled') and not exists (select 1 from private.match_voters(p_match) x where x.user_id = me.id) then
    raise exception 'Sadece bu maça kupon yapanlar ve oyuncular bildirebilir' using errcode = 'P0001';
  end if;
  insert into match_reports (match_id, user_id, accused, note) values (p_match, me.id, p_accused, v_note)
  on conflict (match_id, user_id) do update set accused = excluded.accused, note = excluded.note, created_at = now();
end $$;
