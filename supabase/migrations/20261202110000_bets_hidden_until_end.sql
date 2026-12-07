-- Kuponlar maç bitene kadar gizli: herkes sadece kendi kuponunu görür. Maç bitince (onaya gönderilince,
-- onaylanınca, reddedilince veya iptal edilince) o maçın bütün kuponları görünür. Admin de dahil.

drop policy bets_read on public.bets;
create policy bets_read on public.bets for select to authenticated using (
  user_id = auth.uid()
  or (private.can_see_match_id(match_id) and exists (select 1 from matches m where m.id = match_id and m.status not in ('open', 'live')))
);

-- Sıralamadaki kupon sayıları da bitmemiş maçlardaki başkalarının kuponlarını içermez
drop function if exists public.get_leaderboard();
create function public.get_leaderboard()
returns table (user_id uuid, display_name text, balance numeric, bets_total int, bets_won int, bets_settled int,
               staked numeric, returned numeric, profit numeric, biggest_win numeric, best_odds numeric,
               net_worth numeric, in_default boolean)
language sql stable security definer set search_path = public as $$
  select p.id, p.display_name, p.balance,
    count(b.id)::int,
    count(b.id) filter (where b.status = 'won')::int,
    count(b.id) filter (where b.status in ('won', 'lost'))::int,
    coalesce(sum(b.stake) filter (where b.status in ('won', 'lost')), 0),
    coalesce(sum(b.payout) filter (where b.status = 'won'), 0),
    coalesce(sum(b.payout) filter (where b.status = 'won'), 0) - coalesce(sum(b.stake) filter (where b.status in ('won', 'lost')), 0),
    coalesce(max(b.payout - b.stake) filter (where b.status = 'won'), 0),
    coalesce(max(b.odds) filter (where b.status = 'won'), 0),
    p.balance + coalesce((select deposit from bank_accounts a where a.user_id = p.id), 0)
      - coalesce((select sum(outstanding) from loans l where l.user_id = p.id and l.status in ('active', 'default')), 0),
    exists (select 1 from loans l where l.user_id = p.id and l.status = 'default')
  from profiles p left join bets b on b.user_id = p.id
    -- başkasının bitmemiş maçtaki kuponu sayılmaz (maç bitene kadar gizli)
    and (b.user_id = auth.uid() or exists (select 1 from matches mm where mm.id = b.match_id and mm.status not in ('open', 'live')))
  where p.status = 'active' and is_active()
    and (private.my_visibility() <> 'none' or p.id = auth.uid())
  group by p.id
  order by p.balance desc;
$$;


revoke execute on function public.get_leaderboard() from public, anon;
grant execute on function public.get_leaderboard() to authenticated;
