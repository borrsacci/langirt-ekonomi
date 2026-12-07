-- Aynı maçtan kombine kupon (bet builder).
-- Oran sunucu fonksiyonunda (combo-quote) modelin saklanan örneklerinden hesaplanır ve kullanıcıya
-- özel teklif olarak yazılır; place_combo sadece geçerli bir teklifle ve aynı oranla kupon açar.
-- Kupon: bets.selection_id ilk seçim, bets.legs tüm seçimler. Bir seçim kaybederse kupon kaybeder;
-- hiç kaybeden yokken bir seçim iade (void) olursa kupon iade edilir (oranlar birbirine bağlı olduğundan
-- tek seçim çıkarılıp yeniden hesaplanamaz).

alter table public.bets add column legs uuid[];
alter table public.bets add constraint bets_legs_check check (legs is null or cardinality(legs) between 2 and 6);
alter table public.bets alter column odds type numeric(8,2);

create table public.match_sims (
  match_id uuid primary key references public.matches (id) on delete cascade,
  draws text not null,          -- gol hızı örnekleri (Float32, base64)
  created_at timestamptz not null default now()
);
alter table public.match_sims enable row level security;
revoke all on public.match_sims from anon, authenticated;
grant all on public.match_sims to service_role;

create table public.combo_quotes (
  user_id uuid not null references public.profiles (id) on delete cascade,
  match_id uuid not null references public.matches (id) on delete cascade,
  legs_key text not null,
  legs uuid[] not null,
  prob numeric(8,6) not null,
  odds numeric(8,2) not null,
  created_at timestamptz not null default now(),
  primary key (user_id, match_id, legs_key)
);
alter table public.combo_quotes enable row level security;
revoke all on public.combo_quotes from anon, authenticated;
grant all on public.combo_quotes to service_role;

create or replace function public.place_combo(p_match uuid, p_legs uuid[], p_stake numeric, p_odds numeric)
returns jsonb language plpgsql security definer set search_path = public as $$
declare me profiles; m matches; q combo_quotes; s selections; v_sid uuid; v_key text; v_bet uuid; nb numeric; v_markets uuid[] := '{}';
begin
  me := require_active();
  if not private.can_see_match_id(p_match) then raise exception 'Maç bulunamadı' using errcode = 'P0001'; end if;
  select * into m from matches where id = p_match for share;
  if m.status <> 'open' then raise exception 'Bu maçın bahisleri kapandı' using errcode = 'P0001'; end if;
  if p_legs is null or cardinality(p_legs) not between 2 and 6 then raise exception 'Kombine kupon 2 ile 6 seçim arasında olmalı' using errcode = 'P0001'; end if;
  if p_stake is null or p_stake < 2 then raise exception 'En az bahis 2 coin' using errcode = 'P0001'; end if;
  if p_stake <> round(p_stake, 2) then raise exception 'Tutar en fazla 2 ondalık olabilir' using errcode = 'P0001'; end if;
  foreach v_sid in array p_legs loop
    select * into s from selections where id = v_sid;
    if s.id is null or s.match_id <> p_match then raise exception 'Seçenek bulunamadı' using errcode = 'P0001'; end if;
    if s.odds is null then raise exception 'Seçeneklerden biri bahse kapalı' using errcode = 'P0001'; end if;
    if s.market_id = any (v_markets) then raise exception 'Aynı bahis türünden tek seçim eklenebilir' using errcode = 'P0001'; end if;
    v_markets := v_markets || s.market_id;
    if me.player_id is not null and me.player_id in (m.a_f, m.a_k, m.b_f, m.b_k) and not (me.player_id = any (s.allowed_players)) then
      raise exception 'Kendi maçınızda sadece kendi lehinize veya beraberliğe bahis yapabilirsiniz' using errcode = 'P0001';
    end if;
  end loop;
  select string_agg(x::text, ',' order by x::text collate "C") into v_key from unnest(p_legs) x;
  select * into q from combo_quotes where user_id = me.id and match_id = p_match and legs_key = v_key and created_at > now() - interval '15 minutes';
  if q.user_id is null then raise exception 'Kombine oranı bulunamadı, tekrar deneyin' using errcode = 'P0001'; end if;
  if q.odds is distinct from p_odds then raise exception 'Oran değişti, kuponu kontrol edin' using errcode = 'P0001'; end if;
  select * into me from profiles where id = me.id for update;
  if me.balance < p_stake then raise exception 'Yetersiz bakiye' using errcode = 'P0001'; end if;
  insert into bets (user_id, match_id, selection_id, legs, stake, odds)
  values (me.id, m.id, p_legs[1], p_legs, p_stake, q.odds) returning id into v_bet;
  nb := ledger(me.id, -p_stake, 'bet', v_bet, m.id, 'Kombine kupon (' || cardinality(p_legs) || ' seçim)');
  return jsonb_build_object('bet_id', v_bet, 'balance', nb, 'odds', q.odds);
end $$;
revoke execute on function public.place_combo(uuid, uuid[], numeric, numeric) from public, anon;
grant execute on function public.place_combo(uuid, uuid[], numeric, numeric) to authenticated;

-- Onay: kombine kuponlar da sonuçlanır
create or replace function public.approve_match(p_match uuid, p_void_bets boolean default false, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare m matches; f record; s selections; b bets; v_res text; v_pay numeric; v_lost boolean; v_void boolean;
begin
  perform require_admin();
  select * into m from matches where id = p_match for update;
  if m.id is null then raise exception 'Maç bulunamadı' using errcode = 'P0001'; end if;
  if m.status not in ('review', 'pending') then raise exception 'Bu maç onaylanamaz (%)', m.status using errcode = 'P0001'; end if;
  update matches set status = 'approved', decided_at = now(), decided_by = auth.uid(), bets_voided = p_void_bets,
    decision_note = p_note, submitted_at = coalesce(submitted_at, now()), version = version + 1 where id = p_match;
  perform pay_match_rewards(p_match);
  perform pay_estate(p_match);
  perform private.check_achievements(p_match, true);
  if p_void_bets then
    update selections set result = 'void' where match_id = p_match;
    perform refund_match_bets(p_match, 'Bahisler admin tarafından iade edildi');
  else
    select * into f from match_facts(p_match);
    for s in select * from selections where match_id = p_match loop
      update selections set result = settle_rule(s.rule, f.goals_a, f.goals_b, f.ht_a, f.ht_b, f.first_scorer, p_match)
      where id = s.id;
    end loop;
    for b in select * from bets where match_id = p_match and status = 'open' order by created_at for update loop
      if b.legs is not null then
        select bool_or(result = 'lost'), bool_or(result = 'void') into v_lost, v_void from selections where id = any (b.legs);
        v_res := case when v_lost then 'lost' when v_void then 'void' else 'won' end;
      else
        select result into v_res from selections where id = b.selection_id;
      end if;
      if v_res = 'won' then
        v_pay := round(b.stake * b.odds, 2);
        update bets set status = 'won', payout = v_pay, settled_at = now() where id = b.id;
        perform ledger(b.user_id, v_pay, 'payout', b.id, p_match, case when b.legs is null then 'Kazanan kupon' else 'Kazanan kombine kupon' end);
      elsif v_res = 'void' then
        update bets set status = 'void', payout = b.stake, settled_at = now() where id = b.id;
        perform ledger(b.user_id, b.stake, 'refund', b.id, p_match, 'Bahis iade (sonuç oluşmadı)');
      else
        update bets set status = 'lost', payout = 0, settled_at = now() where id = b.id;
      end if;
    end loop;
  end if;
  perform private.bank_on_match(p_match);
end $$;
