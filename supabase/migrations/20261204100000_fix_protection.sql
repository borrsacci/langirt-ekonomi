-- Şikeye karşı: maç bitince oyuncu onayı, şike bildirimi, admin şike kararı ve cezası.
--   Maç onaya gönderilince (pending) maçtaki 4 oyuncu (hesabı olanlar) sonucu onaylar ya da itiraz eder;
--   itirazda şike yapan oyuncu ve not girilebilir. Gerekli onay: 4 kişide 3 (hesaplı oyuncu azsa
--   ⌈¾⌉: 3→3, 2→2, 1→1). İtirazlar yüzünden gerekli onaya ulaşmak imkânsızlaşınca maç iptal olur,
--   kuponlar iade edilir. Admin, onay tamamlanmadan maçı ancak "yine de onayla" ile onaylayabilir.
--   Maça kupon yapanlar da "şike var" bildirebilir (oy sayılmaz, admin görür).
--   Admin şike kararı: maç iptal, bütün kuponlar iade, şikeciden ceza (varsayılan 1000 coin, bakiyesi kadar),
--   kayıt herkese görünür. 2. karardan itibaren her kararda şikecinin oynadığı sonraki 3 maç bahise kapalı.

alter table public.matches add column no_bets boolean not null default false;
alter table public.players add column bet_ban_matches int not null default 0 check (bet_ban_matches >= 0);

create table public.match_votes (
  match_id uuid not null references public.matches (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  approve boolean not null,
  accused uuid references public.players (id),
  note text check (char_length(note) <= 200),
  created_at timestamptz not null default now(),
  primary key (match_id, user_id)
);
create table public.match_reports (
  match_id uuid not null references public.matches (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  accused uuid not null references public.players (id),
  note text check (char_length(note) <= 200),
  created_at timestamptz not null default now(),
  primary key (match_id, user_id)
);
create table public.fix_rulings (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references public.matches (id) on delete cascade,
  player_id uuid not null references public.players (id),
  user_id uuid references public.profiles (id) on delete set null,
  fine numeric(12,2) not null,
  note text,
  decided_by uuid references public.profiles (id),
  created_at timestamptz not null default now()
);
create index fix_rulings_player on public.fix_rulings (player_id);

alter table public.match_votes enable row level security;
alter table public.match_reports enable row level security;
alter table public.fix_rulings enable row level security;
create policy match_votes_read on public.match_votes for select to authenticated using (private.can_see_match_id(match_id));
create policy match_reports_read on public.match_reports for select to authenticated using (user_id = auth.uid() or is_admin());
create policy fix_rulings_read on public.fix_rulings for select to authenticated using (is_active() and private.my_visibility() <> 'none');
revoke all on public.match_votes, public.match_reports, public.fix_rulings from anon, authenticated;
grant select on public.match_votes, public.match_reports, public.fix_rulings to authenticated;
grant all on public.match_votes, public.match_reports, public.fix_rulings to service_role;

-- ---------- Oylama ----------
create or replace function private.match_voters(p_match uuid) returns table (user_id uuid, player_id uuid)
language sql stable security definer set search_path = public as $$
  select p.id, p.player_id from matches m join profiles p
    on p.player_id in (m.a_f, m.a_k, m.b_f, m.b_k) and p.status = 'active'
  where m.id = p_match;
$$;

create or replace function private.votes_tally(p_match uuid, out voters int, out needed int, out approvals int, out rejections int)
language sql stable security definer set search_path = public as $$
  select count(*)::int, ceil(count(*) * 0.75)::int,
    count(v.user_id) filter (where v.approve)::int, count(v.user_id) filter (where not v.approve)::int
  from private.match_voters(p_match) x left join match_votes v on v.match_id = p_match and v.user_id = x.user_id;
$$;

create or replace function private.votes_passed(p_match uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select t.approvals >= t.needed from private.votes_tally(p_match) t;
$$;
create or replace function private.votes_text(p_match uuid) returns text
language sql stable security definer set search_path = public as $$
  select t.approvals || '/' || t.needed || ' onay' || case when t.rejections > 0 then ', ' || t.rejections || ' itiraz' else '' end
  from private.votes_tally(p_match) t;
$$;

create or replace function public.vote_match(p_match uuid, p_approve boolean, p_accused uuid default null, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare me profiles; m matches; t record; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  me := require_active();
  select * into m from matches where id = p_match for update;
  if m.id is null then raise exception 'Maç bulunamadı' using errcode = 'P0001'; end if;
  if m.status <> 'pending' then raise exception 'Bu maç oylamaya açık değil' using errcode = 'P0001'; end if;
  if not exists (select 1 from private.match_voters(p_match) x where x.user_id = me.id) then
    raise exception 'Sadece maçta oynayanlar onaylayabilir' using errcode = 'P0001';
  end if;
  if p_approve and p_accused is not null then raise exception 'Onaylarken şike bildirilemez' using errcode = 'P0001'; end if;
  if p_accused is not null and (p_accused = me.player_id or p_accused not in (m.a_f, m.a_k, m.b_f, m.b_k)) then
    raise exception 'Şike bildirimi maçtaki diğer oyunculardan biri için yapılabilir' using errcode = 'P0001';
  end if;
  insert into match_votes (match_id, user_id, approve, accused, note) values (p_match, me.id, p_approve, p_accused, v_note)
  on conflict (match_id, user_id) do update set approve = excluded.approve, accused = excluded.accused, note = excluded.note, created_at = now();
  select * into t from private.votes_tally(p_match);
  -- gerekli onaya artık ulaşılamıyorsa maç iptal
  if t.rejections > t.voters - t.needed then
    update matches set status = 'rejected', decided_at = now(), bets_voided = true,
      decision_note = 'Oyuncular onaylamadı (' || t.approvals || ' onay, ' || t.rejections || ' itiraz)', version = version + 1
    where id = p_match;
    update selections set result = 'void' where match_id = p_match;
    perform refund_match_bets(p_match, 'Oyuncular maçı onaylamadı, bahis iade');
    return jsonb_build_object('status', 'rejected') || to_jsonb(t);
  end if;
  return jsonb_build_object('status', m.status) || to_jsonb(t);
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
  if not exists (select 1 from bets where match_id = p_match and user_id = me.id) and not exists (select 1 from private.match_voters(p_match) x where x.user_id = me.id) then
    raise exception 'Sadece bu maça kupon yapanlar ve oyuncular bildirebilir' using errcode = 'P0001';
  end if;
  insert into match_reports (match_id, user_id, accused, note) values (p_match, me.id, p_accused, v_note)
  on conflict (match_id, user_id) do update set accused = excluded.accused, note = excluded.note, created_at = now();
end $$;

-- ---------- Admin ----------
create or replace function public.admin_force_approve(p_match uuid, p_void_bets boolean default false, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform require_admin();
  perform set_config('app.force_approve', 'on', true);
  perform approve_match(p_match, p_void_bets, p_note);
  perform set_config('app.force_approve', 'off', true);
end $$;

create or replace function public.admin_rule_fix(p_match uuid, p_player uuid, p_fine numeric default 1000, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare m matches; pl players; v_user uuid; v_bal numeric; v_take numeric := 0; v_count int; v_ban int := 0;
begin
  perform require_admin();
  select * into m from matches where id = p_match for update;
  if m.id is null then raise exception 'Maç bulunamadı' using errcode = 'P0001'; end if;
  if m.status not in ('review', 'pending') then raise exception 'Şike kararı maç onaylanmadan verilebilir' using errcode = 'P0001'; end if;
  if p_player not in (m.a_f, m.a_k, m.b_f, m.b_k) then raise exception 'Oyuncu bu maçta oynamadı' using errcode = 'P0001'; end if;
  if p_fine is null or p_fine < 0 or p_fine > 100000 then raise exception 'Ceza 0 ile 100.000 arasında olmalı' using errcode = 'P0001'; end if;
  select * into pl from players where id = p_player;
  -- maç iptal, bütün kuponlar iade
  update matches set status = 'rejected', decided_at = now(), decided_by = auth.uid(), bets_voided = true,
    decision_note = 'Şike: ' || pl.name || coalesce(' · ' || nullif(btrim(p_note), ''), ''), version = version + 1
  where id = p_match;
  update selections set result = 'void' where match_id = p_match;
  perform refund_match_bets(p_match, 'Maçta şike tespit edildi, bahis iade');
  -- ceza (bakiyesi kadar)
  select id into v_user from profiles where player_id = p_player;
  if v_user is not null and p_fine > 0 then
    select balance into v_bal from profiles where id = v_user for update;
    v_take := least(p_fine, v_bal);
    if v_take > 0 then perform ledger(v_user, -v_take, 'admin', null, p_match, 'Şike cezası'); end if;
  end if;
  insert into fix_rulings (match_id, player_id, user_id, fine, note, decided_by)
  values (p_match, p_player, v_user, v_take, nullif(btrim(p_note), ''), auth.uid());
  select count(*) into v_count from fix_rulings where player_id = p_player;
  if v_count >= 2 then
    update players set bet_ban_matches = bet_ban_matches + 3 where id = p_player returning bet_ban_matches into v_ban;
  end if;
  return jsonb_build_object('fine', v_take, 'count', v_count, 'bet_ban_matches', v_ban);
end $$;

-- ---------- Bahis yasağı ----------
-- Kura çekilince (maç açılırken) kadroda bahis yasaklı oyuncu varsa maç bahise kapalı açılır, yasak 1 azalır.
create or replace function private.on_match_created() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from players where id in (new.a_f, new.a_k, new.b_f, new.b_k) and bet_ban_matches > 0) then
    new.no_bets := true;
    update players set bet_ban_matches = bet_ban_matches - 1 where id in (new.a_f, new.a_k, new.b_f, new.b_k) and bet_ban_matches > 0;
  end if;
  return new;
end $$;
create trigger matches_bet_ban before insert on public.matches for each row execute function private.on_match_created();

create or replace function private.block_no_bets() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from matches where id = new.match_id and no_bets) then
    raise exception 'Bu maçta bahis kapalı (şike cezası)' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger bets_no_bets before insert on public.bets for each row execute function private.block_no_bets();

create or replace function public.approve_match(p_match uuid, p_void_bets boolean default false, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare m matches; f record; s selections; b bets; v_res text; v_pay numeric; v_lost boolean; v_void boolean;
begin
  perform require_admin();
  select * into m from matches where id = p_match for update;
  if m.id is null then raise exception 'Maç bulunamadı' using errcode = 'P0001'; end if;
  if m.status not in ('review', 'pending') then raise exception 'Bu maç onaylanamaz (%)', m.status using errcode = 'P0001'; end if;
  -- oyuncu onayı (admin "yine de onayla" ile geçebilir)
  if not private.votes_passed(p_match) and current_setting('app.force_approve', true) is distinct from 'on' then
    raise exception 'Oyuncuların onayı bekleniyor (%)', private.votes_text(p_match) using errcode = 'P0001';
  end if;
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

revoke execute on function private.match_voters(uuid), private.votes_tally(uuid), private.votes_passed(uuid), private.votes_text(uuid),
  private.on_match_created(), private.block_no_bets() from public, anon, authenticated;
revoke execute on function public.vote_match(uuid, boolean, uuid, text), public.report_fix(uuid, uuid, text),
  public.admin_force_approve(uuid, boolean, text), public.admin_rule_fix(uuid, uuid, numeric, text) from public, anon;
grant execute on function public.vote_match(uuid, boolean, uuid, text), public.report_fix(uuid, uuid, text),
  public.admin_force_approve(uuid, boolean, text), public.admin_rule_fix(uuid, uuid, numeric, text) to authenticated;

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.match_votes, public.fix_rulings;
  end if;
end $$;
