-- Hız: görünürlük kontrolü satır başına değil sorgu başına bir kez.
-- Kurallar aynı (bkz. 20261126120000_visibility, 20261202110000_bets_hidden_until_end): kullanıcının görebildiği maçların
-- listesi bir kez hesaplanır, politikalar bu listeye bakar. "(select ...)" kalıbı Postgres'in bunu sorgu başında bir kez
-- çalıştırmasını sağlar (her satırda fonksiyon çağrısı ve alt sorgu yerine).

create or replace function private.visible_match_ids() returns uuid[]
language sql stable security definer set search_path = public as $$
  with v as (select private.my_visibility() vis, (select player_id from profiles where id = auth.uid()) pid)
  select coalesce(array_agg(m.id), '{}') from matches m, v
  where case v.vis
    when 'full' then true
    when 'no_live' then m.status in ('approved', 'rejected', 'cancelled') or v.pid in (m.a_f, m.a_k, m.b_f, m.b_k)
    when 'none' then v.pid in (m.a_f, m.a_k, m.b_f, m.b_k)
    else false
  end;
$$;

-- kuponları herkese açılan maçlar: görebildiği ve bitmiş (açık veya oynanıyor değil)
create or replace function private.revealed_match_ids() returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(m.id), '{}') from matches m
  where m.id = any (private.visible_match_ids()) and m.status not in ('open', 'live');
$$;

revoke execute on function private.visible_match_ids(), private.revealed_match_ids() from public;
grant execute on function private.visible_match_ids(), private.revealed_match_ids() to authenticated, service_role;

drop policy matches_read on public.matches;
create policy matches_read on public.matches for select to authenticated using (id = any ((select private.visible_match_ids())::uuid[]));
drop policy events_read on public.match_events;
create policy events_read on public.match_events for select to authenticated using (match_id = any ((select private.visible_match_ids())::uuid[]));
drop policy markets_read on public.markets;
create policy markets_read on public.markets for select to authenticated using (match_id = any ((select private.visible_match_ids())::uuid[]));
drop policy selections_read on public.selections;
create policy selections_read on public.selections for select to authenticated using (match_id = any ((select private.visible_match_ids())::uuid[]));
drop policy bets_read on public.bets;
create policy bets_read on public.bets for select to authenticated using (
  user_id = (select auth.uid()) or match_id = any ((select private.revealed_match_ids())::uuid[])
);

create index if not exists bets_created_idx on public.bets (created_at desc);
