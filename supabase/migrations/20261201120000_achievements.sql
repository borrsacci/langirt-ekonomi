-- Başarımlar (rekorlar). Onaylanan her maçta rekor kırılırsa rekoru kıran oyunculara coin verilir.
-- Rekoru kırmak gerekir; eşitlemek sayılmaz. Geçmiş maçlar da işlenir: rekor geçmişi oluşturulur,
-- ödemeyi bugün rekoru elinde tutanlar alır.
--   pair_goals     bir maçta en çok gol atan ikili            → ikisine 500'er
--   player_goals   bir maçta en çok gol atan oyuncu           → 500
--   win_streak     en uzun art arda galibiyet serisi          → 500 (seri her uzadığında)
--   pair_conceded  bir maçta en az gol yiyen ikili            → ikisine 500'er + kaleciye ek 500
--                  (süresi dolmadan bitirilen maçlar sayılmaz)
--   margin         en farklı galibiyet                        → ikisine 500'er

alter table public.transactions drop constraint if exists transactions_kind_check;
alter table public.transactions add constraint transactions_kind_check
  check (kind in ('signup', 'bet', 'payout', 'refund', 'admin', 'reward', 'property', 'rent', 'sponsor', 'sports', 'achievement'));

create table public.achievements (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('pair_goals', 'player_goals', 'win_streak', 'pair_conceded', 'margin')),
  match_id uuid not null references public.matches (id) on delete cascade,
  value int not null,
  players uuid[] not null,          -- rekoru kıran oyuncu(lar)
  keeper uuid,                      -- pair_conceded: o maçta kalede en uzun duran
  paid numeric(12,2) not null default 0, -- toplam ödenen coin
  achieved_at timestamptz not null, -- maçın oynandığı an
  created_at timestamptz not null default now()
);
create index achievements_kind on public.achievements (kind, id desc);

create or replace function private.achievement_reward() returns numeric language sql immutable as $$ select 500::numeric $$;

-- Bir takımın maçta kalede en uzun duran oyuncusu (her takım maçta en fazla bir kez mevki değiştirir)
create or replace function private.team_keeper(p_match uuid, p_team text) returns uuid
language plpgsql stable security definer set search_path = public as $$
declare m matches; e record; v_total int; v_kept int; k0 uuid; k1 uuid;
begin
  select * into m from matches where id = p_match;
  k0 := case when p_team = 'A' then m.a_k else m.b_k end;
  k1 := case when p_team = 'A' then m.a_f else m.b_f end;
  select * into e from match_events where match_id = p_match and kind = 'swap' and team = p_team and deleted_at is null order by seq limit 1;
  if not found then return k0; end if;
  v_total := coalesce(m.half1_ms, 180000) + coalesce(m.half2_ms, 180000);
  v_kept := case when e.half = 1 then e.clock_ms else coalesce(m.half1_ms, 180000) + e.clock_ms end;
  return case when v_kept * 2 >= v_total then k0 else k1 end;
end $$;

-- Oyuncunun bu maçla biten art arda galibiyet sayısı (onaylı maçlar, oynanma sırasına göre)
create or replace function private.win_streak(p_player uuid, p_match uuid) returns int
language plpgsql stable security definer set search_path = public as $$
declare r record; n int := 0; t timestamptz;
begin
  select created_at into t from matches where id = p_match;
  for r in
    select m.a_f, m.a_k, m.b_f, m.b_k, f.goals_a, f.goals_b
    from matches m cross join lateral match_facts(m.id) f
    where m.status = 'approved' and m.created_at <= t and p_player in (m.a_f, m.a_k, m.b_f, m.b_k)
    order by m.created_at desc
  loop
    exit when not ((p_player in (r.a_f, r.a_k) and r.goals_a > r.goals_b) or (p_player in (r.b_f, r.b_k) and r.goals_b > r.goals_a));
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function private.achievement_pay(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
declare a achievements; pid uuid; u uuid; amt numeric; total numeric := 0; title text;
begin
  select * into a from achievements where id = p_id for update;
  title := case a.kind
    when 'pair_goals' then 'Bir maçta en çok gol atan ikili (' || a.value || ' gol)'
    when 'player_goals' then 'Bir maçta en çok gol (' || a.value || ' gol)'
    when 'win_streak' then 'En uzun galibiyet serisi (' || a.value || ' maç)'
    when 'pair_conceded' then 'Bir maçta en az gol yiyen ikili (' || a.value || ' gol)'
    when 'margin' then 'En farklı galibiyet (' || a.value || ' fark)' end;
  foreach pid in array a.players loop
    amt := private.achievement_reward();
    if a.kind = 'pair_conceded' and pid = a.keeper then amt := amt * 2; end if;
    select id into u from profiles where player_id = pid and status = 'active';
    if u is null then continue; end if;
    perform ledger(u, amt, 'achievement', null, a.match_id,
      'Rekor: ' || title || case when amt > private.achievement_reward() then ' + kaleci ödülü' else '' end);
    total := total + amt;
  end loop;
  update achievements set paid = total where id = p_id;
end $$;

-- Maçı rekorlara karşı dener; kırılan her rekor için kayıt açar, p_pay ise öder.
create or replace function private.check_achievements(p_match uuid, p_pay boolean) returns int
language plpgsql security definer set search_path = public as $$
declare
  m matches; f record; v_best int; v_id bigint; n int := 0; r record; v_g int; v_c int; v_k uuid;
begin
  select * into m from matches where id = p_match;
  if m.status <> 'approved' then return 0; end if;
  select * into f from match_facts(p_match);

  -- ikili golü
  select max(value) into v_best from achievements where kind = 'pair_goals';
  for r in select * from (values ('A', f.goals_a, array[m.a_f, m.a_k]), ('B', f.goals_b, array[m.b_f, m.b_k])) t(team, g, ps) loop
    if r.g > 0 and (v_best is null or r.g > v_best) then
      insert into achievements (kind, match_id, value, players, achieved_at) values ('pair_goals', p_match, r.g, r.ps, m.created_at) returning id into v_id;
      if p_pay then perform private.achievement_pay(v_id); end if;
      n := n + 1;
    end if;
  end loop;

  -- oyuncu golü
  select max(value) into v_best from achievements where kind = 'player_goals';
  for r in select player_id, count(*)::int g from match_events
           where match_id = p_match and kind = 'goal' and deleted_at is null group by player_id loop
    if v_best is null or r.g > v_best then
      insert into achievements (kind, match_id, value, players, achieved_at) values ('player_goals', p_match, r.g, array[r.player_id], m.created_at) returning id into v_id;
      if p_pay then perform private.achievement_pay(v_id); end if;
      n := n + 1;
    end if;
  end loop;

  -- en farklı galibiyet
  select max(value) into v_best from achievements where kind = 'margin';
  v_g := abs(f.goals_a - f.goals_b);
  if v_g > 0 and (v_best is null or v_g > v_best) then
    insert into achievements (kind, match_id, value, players, achieved_at)
    values ('margin', p_match, v_g, case when f.goals_a > f.goals_b then array[m.a_f, m.a_k] else array[m.b_f, m.b_k] end, m.created_at)
    returning id into v_id;
    if p_pay then perform private.achievement_pay(v_id); end if;
    n := n + 1;
  end if;

  -- en az gol yiyen ikili (süresi dolan maçlarda)
  if not m.ended_early then
    select min(value) into v_best from achievements where kind = 'pair_conceded';
    for r in select * from (values ('A', f.goals_b, array[m.a_f, m.a_k]), ('B', f.goals_a, array[m.b_f, m.b_k])) t(team, c, ps) loop
      if v_best is null or r.c < v_best then
        v_k := private.team_keeper(p_match, r.team);
        insert into achievements (kind, match_id, value, players, keeper, achieved_at) values ('pair_conceded', p_match, r.c, r.ps, v_k, m.created_at) returning id into v_id;
        if p_pay then perform private.achievement_pay(v_id); end if;
        n := n + 1;
      end if;
    end loop;
  end if;

  -- galibiyet serisi (her uzadığında yeni rekor)
  select max(value) into v_best from achievements where kind = 'win_streak';
  for r in select unnest(array[m.a_f, m.a_k, m.b_f, m.b_k]) p loop
    v_c := private.win_streak(r.p, p_match);
    if v_c > 0 and (v_best is null or v_c > v_best) then
      insert into achievements (kind, match_id, value, players, achieved_at) values ('win_streak', p_match, v_c, array[r.p], m.created_at) returning id into v_id;
      if p_pay then perform private.achievement_pay(v_id); end if;
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

-- Geçmiş: oynanma sırasıyla rekor geçmişini kur, bugün rekoru tutanlara öde
create or replace function private.backfill_achievements() returns void
language plpgsql security definer set search_path = public as $$
declare r record; a record;
begin
  if exists (select 1 from achievements) then return; end if;
  for r in select id from matches where status = 'approved' order by created_at loop
    perform private.check_achievements(r.id, false);
  end loop;
  for a in
    select x.id from achievements x
    where x.value = (select case when x.kind = 'pair_conceded' then min(value) else max(value) end from achievements y where y.kind = x.kind)
    order by x.id
  loop
    perform private.achievement_pay(a.id);
  end loop;
end $$;
select private.backfill_achievements();

-- Onay: önce ödüller ve kiralar, sonra rekorlar, sonra kuponlar
create or replace function public.approve_match(p_match uuid, p_void_bets boolean default false, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare m matches; f record; s selections; b bets; v_res text; v_pay numeric;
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
    return;
  end if;
  select * into f from match_facts(p_match);
  for s in select * from selections where match_id = p_match loop
    update selections set result = settle_rule(s.rule, f.goals_a, f.goals_b, f.ht_a, f.ht_b, f.first_scorer, p_match)
    where id = s.id;
  end loop;
  for b in select * from bets where match_id = p_match and status = 'open' order by created_at for update loop
    select result into v_res from selections where id = b.selection_id;
    if v_res = 'won' then
      v_pay := round(b.stake * b.odds, 2);
      update bets set status = 'won', payout = v_pay, settled_at = now() where id = b.id;
      perform ledger(b.user_id, v_pay, 'payout', b.id, p_match, 'Kazanan kupon');
    elsif v_res = 'void' then
      update bets set status = 'void', payout = b.stake, settled_at = now() where id = b.id;
      perform ledger(b.user_id, b.stake, 'refund', b.id, p_match, 'Bahis iade (sonuç oluşmadı)');
    else
      update bets set status = 'lost', payout = 0, settled_at = now() where id = b.id;
    end if;
  end loop;
end $$;

revoke execute on function private.check_achievements(uuid, boolean), private.achievement_pay(bigint),
  private.win_streak(uuid, uuid), private.team_keeper(uuid, text), private.backfill_achievements() from public, anon, authenticated;

alter table public.achievements enable row level security;
create policy achievements_read on public.achievements for select to authenticated
  using (is_active() and private.my_visibility() <> 'none');
revoke all on public.achievements from anon, authenticated;
grant select on public.achievements to authenticated;
grant all on public.achievements to service_role;

alter publication supabase_realtime add table public.achievements;
