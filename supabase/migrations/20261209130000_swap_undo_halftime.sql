-- Mevki değişikliği sadece devre arasında geri alınabilir (ikinci yarı başladıysa alınamaz)
create or replace function public.undo_event(p_match uuid, p_event uuid) returns matches
language plpgsql security definer set search_path = public as $$
declare m matches; e match_events; v_latest bigint;
begin
  m := lock_controlled(p_match, array['live', 'review']);
  select * into e from match_events where id = p_event and match_id = p_match and deleted_at is null for update;
  if e.id is null then raise exception 'Kayıt bulunamadı' using errcode = 'P0001'; end if;
  select max(seq) into v_latest from match_events where match_id = p_match and deleted_at is null;

  if e.kind = 'swap' then
    -- devre arasında (ikinci yarı hiç başlamadan) geri alınabilir; saat 1 an bile çalıştıysa alınamaz
    if m.status <> 'live' or m.half <> 2 or m.clock_running or m.clock_remaining_ms <> 180000
       or exists (select 1 from match_events where match_id = p_match and half = 2 and kind = 'goal' and deleted_at is null) then
      raise exception 'Mevki değişikliği sadece devre arasında, ikinci yarı başlamadan geri alınabilir' using errcode = 'P0001';
    end if;
  elsif e.ends_half then
    if e.seq <> v_latest then raise exception 'Yarıyı bitiren gol sadece son işlemse geri alınabilir' using errcode = 'P0001'; end if;
    if e.half = 1 then
      if m.half <> 2 or m.status <> 'live' or m.clock_running or m.clock_remaining_ms <> 180000 then
        raise exception 'İkinci yarı başladıktan sonra ilk yarıyı bitiren gol geri alınamaz' using errcode = 'P0001';
      end if;
      update matches set half = 1, half1_ms = null, last_ball = true, clock_remaining_ms = 0,
        clock_updated_at = now() - interval '1 hour' where id = p_match;
    else
      update matches set status = 'live', half2_ms = null, finished_at = null, last_ball = true,
        clock_running = false, clock_remaining_ms = 0, clock_updated_at = now() - interval '1 hour' where id = p_match;
    end if;
  end if;
  update match_events set deleted_at = now() where id = p_event;
  update matches set version = version + 1 where id = p_match returning * into m;
  return m;
end $$;

