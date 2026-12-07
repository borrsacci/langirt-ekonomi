-- Haftalık ve aylık ödüller (langırt). Onaylı maçlardan, İstanbul saatine göre:
--   Hafta: pazartesi–cuma (cumartesi/pazar sayılmaz); ilk hafta 7 Aralık 2026.
--   Ay: takvim ayı; ilk ay Aralık 2026.
-- Kategoriler (ilk üç):
--   winrate  maç kazanma yüzdesi              hafta 1000/500/250, ay 3000/2000/1000
--   scorer   dakika başı gol (mevki fark etmez) hafta 500/250/150,  ay 1500/1000/500
--   keeper   kalecide dakika başı en az gol     hafta 500/250/150,  ay 1500/1000/500
-- Uygunluk: kazanma yüzdesi ve gol için en az N maç (ayar, hafta 5 / ay 15); kaleci için o mevkide
-- en az 30 dk (hafta) / 60 dk (ay). Dönem bitince ve o dönemin bütün maçları sonuçlanınca bir kez ödenir.
-- Ayrıca: rekor ödülü 500'den 2500'e.

alter table public.transactions drop constraint if exists transactions_kind_check;
alter table public.transactions add constraint transactions_kind_check
  check (kind in ('signup', 'bet', 'payout', 'refund', 'admin', 'reward', 'property', 'rent', 'sponsor', 'sports',
                  'achievement', 'bank', 'transfer', 'award'));

create or replace function private.achievement_reward() returns numeric language sql immutable as $$ select 2500::numeric $$;

insert into public.app_settings (key, value) values
  ('period_awards', '{"week_min_matches": 5, "month_min_matches": 15, "week_keeper_min": 30, "month_keeper_min": 60}'::jsonb)
on conflict (key) do nothing;

create table public.period_awards (
  kind text not null check (kind in ('week', 'month')),
  period_start date not null,
  category text not null check (category in ('winrate', 'scorer', 'keeper')),
  rank int not null check (rank between 1 and 3),
  player_id uuid not null references public.players (id),
  user_id uuid references public.profiles (id) on delete set null,
  value numeric not null,
  amount numeric(12,2) not null,
  paid boolean not null,
  created_at timestamptz not null default now(),
  primary key (kind, period_start, category, rank)
);
create table public.periods_done (
  kind text not null,
  period_start date not null,
  finalized_at timestamptz not null default now(),
  primary key (kind, period_start)
);
alter table public.period_awards enable row level security;
alter table public.periods_done enable row level security;
create policy period_awards_read on public.period_awards for select to authenticated using (is_active() and private.my_visibility() <> 'none');
create policy periods_done_read on public.periods_done for select to authenticated using (is_active() and private.my_visibility() <> 'none');
revoke all on public.period_awards, public.periods_done from anon, authenticated;
grant select on public.period_awards, public.periods_done to authenticated;
grant all on public.period_awards, public.periods_done to service_role;

-- ---------- Dönem sınırları (İstanbul saati) ----------
create or replace function private.period_bounds(p_kind text, p_start date, out t_from timestamptz, out t_to timestamptz)
language sql immutable as $$
  select (p_start::timestamp at time zone 'Europe/Istanbul'),
         ((p_start + case when p_kind = 'week' then 5 else 0 end)::timestamp
           + case when p_kind = 'month' then interval '1 month' else interval '0' end) at time zone 'Europe/Istanbul';
$$;

create or replace function private.period_first(p_kind text) returns date language sql immutable as $$
  select case when p_kind = 'week' then date '2026-12-07' else date '2026-12-01' end;
$$;

-- İçinde bulunulan (ya da verilen andaki) dönemin başı
create or replace function private.period_of(p_kind text, p_at timestamptz) returns date
language sql stable as $$
  select case when p_kind = 'week' then date_trunc('week', p_at at time zone 'Europe/Istanbul')::date
              else date_trunc('month', p_at at time zone 'Europe/Istanbul')::date end;
$$;

-- ---------- Oyuncunun maçtaki mevki süreleri ----------
create or replace function private.match_role_ms(p_match uuid)
returns table (player_id uuid, role text, ms int)
language plpgsql stable security definer set search_path = public as $$
declare m matches; t text; f uuid; k uuid; x uuid; e record; h1 int; h2 int; v_at int; v_last int;
begin
  select * into m from matches where id = p_match;
  h1 := greatest(0, least(180000, coalesce(m.half1_ms, 0)));
  h2 := greatest(0, least(180000, coalesce(m.half2_ms, 0)));
  foreach t in array array['A', 'B'] loop
    f := case when t = 'A' then m.a_f else m.b_f end;
    k := case when t = 'A' then m.a_k else m.b_k end;
    v_last := 0;
    -- mevki değişiminde forvet ve kaleci yer değiştirir; her aralık o anki mevkiye yazılır
    for e in select half, clock_ms from match_events where match_id = p_match and kind = 'swap' and team = t and deleted_at is null order by seq loop
      v_at := case when e.half = 1 then least(e.clock_ms, h1) else h1 + least(e.clock_ms, h2) end;
      player_id := k; role := 'K'; ms := greatest(0, v_at - v_last); return next;
      player_id := f; role := 'F'; ms := greatest(0, v_at - v_last); return next;
      x := f; f := k; k := x;
      v_last := greatest(v_last, v_at);
    end loop;
    player_id := k; role := 'K'; ms := greatest(0, h1 + h2 - v_last); return next;
    player_id := f; role := 'F'; ms := greatest(0, h1 + h2 - v_last); return next;
  end loop;
end $$;

-- ---------- Dönem istatistikleri ----------
create or replace function private.period_stats(p_kind text, p_start date)
returns table (player_id uuid, matches int, wins int, goals int, ms int, keeper_ms int, conceded int)
language sql stable security definer set search_path = public as $$
  with b as (select * from private.period_bounds(p_kind, p_start)),
  m as (
    select mt.*, f.goals_a, f.goals_b from matches mt cross join lateral match_facts(mt.id) f, b
    where mt.status = 'approved' and mt.created_at >= b.t_from and mt.created_at < b.t_to
  ),
  part as (
    select m.id, x.p, (x.p in (m.a_f, m.a_k)) as team_a, m.goals_a, m.goals_b
    from m cross join lateral unnest(array[m.a_f, m.a_k, m.b_f, m.b_k]) as x(p)
  ),
  roles as (select r.player_id, r.role, sum(r.ms)::int ms from m cross join lateral private.match_role_ms(m.id) r group by 1, 2),
  ev as (select e.* from match_events e join m on m.id = e.match_id where e.kind = 'goal' and e.deleted_at is null)
  select pa.p,
    count(*)::int,
    count(*) filter (where (pa.team_a and pa.goals_a > pa.goals_b) or (not pa.team_a and pa.goals_b > pa.goals_a))::int,
    coalesce((select count(*) from ev where ev.player_id = pa.p), 0)::int,
    coalesce((select sum(r.ms) from roles r where r.player_id = pa.p), 0)::int,
    coalesce((select r.ms from roles r where r.player_id = pa.p and r.role = 'K'), 0)::int,
    coalesce((select count(*) from ev where ev.keeper_id = pa.p), 0)::int
  from part pa group by pa.p;
$$;

-- Kategori sıralaması (uygunlar önde, sonra değere göre). value: oran / dk başı gol / dk başı yenilen
create or replace function private.period_rank(p_kind text, p_start date, p_category text)
returns table (player_id uuid, value numeric, eligible boolean, matches int, wins int, goals int, ms int, keeper_ms int, conceded int)
language plpgsql stable security definer set search_path = public as $$
declare s jsonb; v_min int; v_kmin int;
begin
  select a.value into s from app_settings a where a.key = 'period_awards';
  v_min := coalesce((s ->> (p_kind || '_min_matches'))::int, case when p_kind = 'week' then 5 else 15 end);
  v_kmin := coalesce((s ->> (p_kind || '_keeper_min'))::int, case when p_kind = 'week' then 30 else 60 end) * 60000;
  return query
  select st.player_id,
    case p_category
      when 'winrate' then round(st.wins::numeric / nullif(st.matches, 0), 6)
      when 'scorer' then round(st.goals::numeric / nullif(st.ms / 60000.0, 0), 6)
      else round(st.conceded::numeric / nullif(st.keeper_ms / 60000.0, 0), 6) end,
    case p_category when 'keeper' then st.keeper_ms >= v_kmin else st.matches >= v_min end,
    st.matches, st.wins, st.goals, st.ms, st.keeper_ms, st.conceded
  from private.period_stats(p_kind, p_start) st
  order by
    (case p_category when 'keeper' then st.keeper_ms >= v_kmin else st.matches >= v_min end) desc,
    case when p_category = 'keeper' then -st.conceded::numeric / nullif(st.keeper_ms, 0)
         when p_category = 'scorer' then st.goals::numeric / nullif(st.ms, 0)
         else st.wins::numeric / nullif(st.matches, 0) end desc nulls last,
    case when p_category = 'keeper' then st.keeper_ms when p_category = 'scorer' then st.goals else st.wins end desc,
    st.matches desc, st.player_id;
end $$;

create or replace function private.period_prize(p_kind text, p_category text, p_rank int) returns numeric
language sql immutable as $$
  select (case
    when p_kind = 'week' and p_category = 'winrate' then array[1000, 500, 250]
    when p_kind = 'month' and p_category = 'winrate' then array[3000, 2000, 1000]
    when p_kind = 'week' then array[500, 250, 150]
    else array[1500, 1000, 500] end)[p_rank]::numeric;
$$;

-- Bitmiş ve bütün maçları sonuçlanmış dönemleri bir kez öder. Herkes çağırabilir; tekrar ödemez.
create or replace function private.finalize_periods_at(p_now timestamptz) returns int
language plpgsql security definer set search_path = public as $$
declare v_kind text; d date; b record; c text; r record; n int := 0; i int; v_user uuid; title text;
begin
  if not pg_try_advisory_xact_lock(hashtext('finalize_periods')) then return 0; end if;
  foreach v_kind in array array['week', 'month'] loop
    d := private.period_first(v_kind);
    loop
      select * into b from private.period_bounds(v_kind, d);
      exit when b.t_to > p_now;
      if not exists (select 1 from periods_done where kind = v_kind and period_start = d)
         and not exists (select 1 from matches where created_at >= b.t_from and created_at < b.t_to and status in ('open', 'live', 'review', 'pending')) then
        foreach c in array array['winrate', 'scorer', 'keeper'] loop
          i := 0;
          for r in select * from private.period_rank(v_kind, d, c) where eligible limit 3 loop
            i := i + 1;
            select id into v_user from profiles where player_id = r.player_id and status = 'active';
            insert into period_awards (kind, period_start, category, rank, player_id, user_id, value, amount, paid)
            values (v_kind, d, c, i, r.player_id, v_user, r.value, private.period_prize(v_kind, c, i), v_user is not null);
            if v_user is not null then
              title := case v_kind when 'week' then to_char(d, 'DD.MM') || ' haftası' else to_char(d, 'MM.YYYY') || ' ayı' end
                || ' · ' || case c when 'winrate' then 'kazanma yüzdesi' when 'scorer' then 'dakika başı gol' else 'en az gol yiyen kaleci' end
                || ' ' || i || '.';
              perform ledger(v_user, private.period_prize(v_kind, c, i), 'award', null, null, title);
            end if;
            n := n + 1;
          end loop;
        end loop;
        insert into periods_done (kind, period_start) values (v_kind, d);
      end if;
      d := case when v_kind = 'week' then d + 7 else (d + interval '1 month')::date end;
    end loop;
  end loop;
  return n;
end $$;

create or replace function public.finalize_periods() returns int
language sql security definer set search_path = public as $$ select private.finalize_periods_at(now()); $$;

-- Uygulama için sıralama: dönem bilgisi + üç kategori (ilk 10) + verilmişse ödüller
create or replace function public.period_standings(p_kind text, p_start date default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare d date; b record; s jsonb; v_cur date;
begin
  perform require_active();
  if private.my_visibility() = 'none' then raise exception 'Yetkiniz yok' using errcode = 'P0001'; end if;
  if p_kind not in ('week', 'month') then raise exception 'Geçersiz dönem' using errcode = 'P0001'; end if;
  v_cur := greatest(private.period_of(p_kind, now()), private.period_first(p_kind));
  d := coalesce(p_start, v_cur);
  select * into b from private.period_bounds(p_kind, d);
  select value into s from app_settings where key = 'period_awards';
  return jsonb_build_object(
    'kind', p_kind, 'start', d, 'from', b.t_from, 'to', b.t_to, 'current', v_cur,
    'first', private.period_first(p_kind), 'started', now() >= b.t_from, 'ended', now() >= b.t_to,
    'done', exists (select 1 from periods_done where kind = p_kind and period_start = d),
    'settings', s,
    'categories', (select jsonb_object_agg(c, (
        select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (select * from private.period_rank(p_kind, d, c) limit 10) x))
      from unnest(array['winrate', 'scorer', 'keeper']) c),
    'awards', (select coalesce(jsonb_agg(to_jsonb(a) order by a.category, a.rank), '[]') from period_awards a where a.kind = p_kind and a.period_start = d)
  );
end $$;

revoke execute on function private.period_bounds(text, date), private.period_first(text), private.period_of(text, timestamptz),
  private.match_role_ms(uuid), private.period_stats(text, date), private.period_rank(text, date, text), private.period_prize(text, text, int), private.finalize_periods_at(timestamptz)
  from public, anon, authenticated;
revoke execute on function public.finalize_periods(), public.period_standings(text, date) from public, anon;
grant execute on function public.finalize_periods(), public.period_standings(text, date) to authenticated;
