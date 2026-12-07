-- Maç ücreti ve günlük görevler. İkisi de Hazine'den ödenir ve TÜFE'ye endekslidir
-- (fiyatlar artınca ücretler de artar; Hazine açık verirse Merkez Bankası basar → enflasyon döngüsü).

insert into public.app_settings (key, value) values
  ('wages', '{"base": 10, "win": 20, "draw": 15}'::jsonb)
on conflict (key) do nothing;

create or replace function private.indexed(p_amount numeric) returns numeric
language sql stable security definer set search_path = public as $$
  -- günün TÜFE kaydı kullanılır: gün içinde ücretler sabit kalır
  select round(p_amount * greatest(coalesce((select tufe from economy_snapshots order by day desc limit 1), 100), 50) / 100, 2);
$$;

create or replace function public.pay_match_rewards(p_match uuid) returns void
language plpgsql security definer set search_path = public as $$
declare m matches; f record; w text; pid uuid; team text; u uuid; amt numeric; note text; c jsonb;
  v_base numeric; v_win numeric; v_draw numeric;
begin
  select * into m from matches where id = p_match;
  select * into f from match_facts(p_match);
  select value into c from app_settings where key = 'wages';
  v_base := private.indexed(coalesce((c ->> 'base')::numeric, 10));
  v_win := private.indexed(coalesce((c ->> 'win')::numeric, 20));
  v_draw := private.indexed(coalesce((c ->> 'draw')::numeric, 15));
  w := case when f.goals_a > f.goals_b then 'A' when f.goals_a < f.goals_b then 'B' else 'D' end;
  for pid, team in select * from (values (m.a_f, 'A'), (m.a_k, 'A'), (m.b_f, 'B'), (m.b_k, 'B')) v(p, t) loop
    select id into u from profiles where player_id = pid and status = 'active';
    if u is null then continue; end if;
    if w = 'D' then amt := v_base + v_draw; note := 'Maç ücreti: katılım ' || v_base || ' + beraberlik ' || v_draw;
    elsif w = team then amt := v_base + v_win; note := 'Maç ücreti: katılım ' || v_base || ' + galibiyet ' || v_win;
    else amt := v_base; note := 'Maç ücreti: katılım ' || v_base;
    end if;
    perform ledger(u, amt, 'reward', null, p_match, note);
  end loop;
end $$;

create or replace function public.admin_set_wages(p_base numeric, p_win numeric, p_draw numeric) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_admin();
  if p_base not between 0 and 1000 or p_win not between 0 and 1000 or p_draw not between 0 and 1000 then
    raise exception 'Ücretler 0-1000 arasında olmalı' using errcode = 'P0001';
  end if;
  update app_settings set value = jsonb_build_object('base', p_base, 'win', p_win, 'draw', p_draw) where key = 'wages';
end $$;

-- ---------- Günlük görevler ----------
create table public.quest_defs (
  id text primary key,
  title text not null,
  metric text not null check (metric in ('play', 'win', 'goals', 'bet', 'stock', 'fx', 'deposit', 'transfer')),
  target int not null check (target > 0),
  reward numeric(10, 2) not null check (reward > 0),
  needs_player boolean not null default false,
  active boolean not null default true
);
insert into public.quest_defs (id, title, metric, target, reward, needs_player) values
  ('play1', 'Bugün 1 maç oyna', 'play', 1, 60, true),
  ('play3', 'Bugün 3 maç oyna', 'play', 3, 150, true),
  ('win1', 'Bugün 1 maç kazan', 'win', 1, 80, true),
  ('goals3', 'Bugün 3 gol at', 'goals', 3, 100, true),
  ('bet1', 'Bir langırt maçına kupon yap', 'bet', 1, 40, false),
  ('stock1', 'Borsada bir işlem yap', 'stock', 1, 40, false),
  ('fx1', 'Döviz bürosunda işlem yap', 'fx', 1, 30, false),
  ('dep1', 'Bankaya mevduat yatır', 'deposit', 1, 30, false),
  ('send1', 'Bir arkadaşına coin ya da dolar gönder', 'transfer', 1, 25, false);

create table public.quest_claims (
  user_id uuid not null references public.profiles (id) on delete cascade,
  day date not null,
  quest_id text not null references public.quest_defs (id),
  amount numeric(10, 2) not null,
  created_at timestamptz not null default now(),
  primary key (user_id, day, quest_id)
);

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
      select count(*) into v from bets where user_id = p_user and created_at >= v_from and created_at < v_to;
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

-- Bugünün 3 görevi (kişiye ve güne göre sabit seçim)
create or replace function public.my_quests() returns table (id text, title text, target int, progress int, reward numeric, claimed boolean)
language plpgsql stable security definer set search_path = public as $$
declare me profiles; v_day date := private.istanbul_today();
begin
  me := require_active();
  return query
    select q.id, q.title, q.target, least(private.quest_progress(me.id, q.metric, v_day), q.target),
           coalesce(c.amount, private.indexed(q.reward)), c.user_id is not null
    from (select * from quest_defs d where d.active and (not d.needs_player or me.player_id is not null)
          order by md5(me.id::text || v_day::text || d.id) limit 3) q
    left join quest_claims c on c.user_id = me.id and c.day = v_day and c.quest_id = q.id
    order by q.reward;
end $$;

create or replace function public.claim_quest(p_quest text) returns numeric
language plpgsql security definer set search_path = public as $$
declare me profiles; v_day date := private.istanbul_today(); q record; v numeric;
begin
  me := require_active();
  select * into q from my_quests() where id = p_quest;
  if q.id is null then raise exception 'Bu görev bugün sende yok' using errcode = 'P0001'; end if;
  if q.claimed then raise exception 'Bu görevin ödülünü zaten aldın' using errcode = 'P0001'; end if;
  if q.progress < q.target then raise exception 'Görev henüz tamamlanmadı (%/%)', q.progress, q.target using errcode = 'P0001'; end if;
  v := q.reward;
  begin
    insert into quest_claims (user_id, day, quest_id, amount) values (me.id, v_day, p_quest, v);
  exception when unique_violation then
    raise exception 'Bu görevin ödülünü zaten aldın' using errcode = 'P0001';
  end;
  return ledger(me.id, v, 'quest', null, null, 'Görev: ' || q.title);
end $$;

alter table public.quest_defs enable row level security;
alter table public.quest_claims enable row level security;
create policy quest_defs_read on public.quest_defs for select to authenticated using (is_active());
create policy quest_claims_read on public.quest_claims for select to authenticated using (user_id = auth.uid() or is_admin());
revoke all on public.quest_defs, public.quest_claims from anon, authenticated;
grant select on public.quest_defs, public.quest_claims to authenticated;
grant all on public.quest_defs, public.quest_claims to service_role;

revoke execute on function private.indexed(numeric), private.quest_progress(uuid, text, date) from public, anon, authenticated;
revoke execute on function public.my_quests(), public.claim_quest(text), public.admin_set_wages(numeric, numeric, numeric) from public, anon;
grant execute on function public.my_quests(), public.claim_quest(text), public.admin_set_wages(numeric, numeric, numeric) to authenticated;
