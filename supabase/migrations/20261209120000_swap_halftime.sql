-- Mevki değişikliği sadece devre arasında: ilk yarı bitti, ikinci yarı henüz başlamadı (saat durmuş, süre dolu,
-- ikinci yarıda gol yok). Devre arasında değiştirilmezse maç sonuna kadar değişiklik yapılamaz.
-- Oranlar buna göre: ilk yarı girilen mevkilerle, ikinci yarı takımın en iyi dizilişiyle fiyatlanır.
create or replace function public.swap_roles(p_match uuid, p_event uuid, p_team text) returns matches
language plpgsql security definer set search_path = public as $$
declare m matches;
begin
  if exists (select 1 from match_events where id = p_event) then
    select * into m from matches where id = p_match; return m;
  end if;
  m := lock_controlled(p_match, array['live']);
  if p_team not in ('A', 'B') then raise exception 'Geçersiz takım'; end if;
  if m.half <> 2 or m.clock_running or m.clock_remaining_ms <> 180000
     or exists (select 1 from match_events where match_id = p_match and half = 2 and kind = 'goal' and deleted_at is null) then
    raise exception 'Mevki sadece devre arasında değiştirilebilir' using errcode = 'P0001';
  end if;
  if exists (select 1 from match_events where match_id = p_match and kind = 'swap' and team = p_team and deleted_at is null) then
    raise exception 'Bu takım mevki değişikliği hakkını kullandı' using errcode = 'P0001';
  end if;
  insert into match_events (id, match_id, kind, half, clock_ms, team, created_by)
  values (p_event, p_match, 'swap', 2, 0, p_team, auth.uid());
  update matches set version = version + 1 where id = p_match returning * into m;
  return m;
end $$;

-- Kombine kupon için ikinci yarı (en iyi diziliş) örnekleri
alter table public.match_sims add column draws2 text, add column lineup2 jsonb;
