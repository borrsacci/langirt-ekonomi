-- İlk yarıyı elle bitirme (ör. süre bitimine yakın atılan gol yarıyı bitirmesi gerekirken
-- süre içinde sayıldıysa ya da son top beklenmek istenmiyorsa). Yanlışlıkla basılırsa,
-- ikinci yarı başlamadan geri alınabilir.
alter table public.matches add column half1_manual boolean not null default false;

create or replace function public.end_first_half(p_match uuid) returns matches
language plpgsql security definer set search_path = public as $$
declare m matches;
begin
  m := lock_controlled(p_match, array['live']);
  if m.half <> 1 then raise exception 'İlk yarı zaten bitti' using errcode = 'P0001'; end if;
  update matches set half = 2, half1_ms = 180000 - clock_remaining(m), half1_manual = true, last_ball = false,
    clock_running = false, clock_remaining_ms = 180000, clock_updated_at = now(), version = version + 1
  where id = p_match returning * into m;
  return m;
end $$;

create or replace function public.reopen_first_half(p_match uuid) returns matches
language plpgsql security definer set search_path = public as $$
declare m matches; v_rem int;
begin
  m := lock_controlled(p_match, array['live']);
  if m.half <> 2 or not m.half1_manual then raise exception 'Geri alınacak yarı sonu yok' using errcode = 'P0001'; end if;
  if m.clock_running or m.clock_remaining_ms <> 180000
     or exists (select 1 from match_events where match_id = p_match and half = 2 and deleted_at is null) then
    raise exception 'İkinci yarı başladıktan sonra ilk yarıya dönülemez' using errcode = 'P0001';
  end if;
  v_rem := 180000 - coalesce(m.half1_ms, 180000);
  update matches set half = 1, half1_ms = null, half1_manual = false, last_ball = (v_rem = 0),
    clock_running = false, clock_remaining_ms = v_rem, clock_updated_at = now() - interval '1 hour', version = version + 1
  where id = p_match returning * into m;
  return m;
end $$;

revoke execute on function public.end_first_half(uuid), public.reopen_first_half(uuid) from public, anon;
grant execute on function public.end_first_half(uuid), public.reopen_first_half(uuid) to authenticated;
