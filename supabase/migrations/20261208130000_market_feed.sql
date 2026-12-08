-- Piyasa akışı: herkesin ekonomik işlemleri tek listede (şeffaflık).
--   borsa: hisse alım-satımı (lot, ortalama fiyat)      döviz: dolar alım-satımı (miktar, kur)
--   banka: kredi, el koyma, kredi kapama, mevduat       emlak: mülk alım/geliştirme/satış, tapu satışı
-- Kuponlar burada yok (maç bitene kadar gizli kalma kuralı Kuponlar sekmesinde). Kişiler arası transferler de yok.
-- "Hiçbir maçı" görünürlüğündeki kullanıcı akışı görmez.

create or replace function public.market_feed(p_kind text default null, p_user uuid default null, p_before timestamptz default null, p_limit int default 60)
returns table (at timestamptz, user_id uuid, name text, kind text, action text, subject text, qty numeric, price numeric, amount numeric, unit text, note text)
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_active();
  if private.my_visibility() = 'none' then return; end if;
  return query
  select * from (
    -- borsa: lot ve lot başı fiyat
    select t.created_at, t.user_id, p.display_name, 'stock'::text, t.side, s.name, t.shares::numeric,
      round(t.amount / t.shares, 2), case t.side when 'buy' then -(t.amount + t.fee) else t.amount - t.fee end, 'coin'::text, null::text
    from stock_trades t join profiles p on p.id = t.user_id join stocks s on s.id = t.stock_id
    union all
    -- döviz: dolar miktarı ve ödenen/alınan kur (komisyon dahil)
    select u.created_at, u.user_id, p.display_name, 'fx'::text, case when u.amount > 0 then 'buy' else 'sell' end, 'Dolar',
      abs(u.amount), round(abs(c.amount) / abs(u.amount), 2), c.amount, 'coin'::text, null::text
    from usd_transactions u join profiles p on p.id = u.user_id
    join lateral (select x.amount from transactions x where x.user_id = u.user_id and x.kind = 'fx' and x.created_at = u.created_at limit 1) c on true
    where u.kind = 'fx'
    union all
    -- banka
    select e.created_at, e.user_id, p.display_name, 'bank'::text, e.kind, null::text, null::numeric, null::numeric,
      e.amount, 'coin'::text, e.note
    from bank_events e join profiles p on p.id = e.user_id
    where e.kind in ('loan', 'seize', 'closed', 'deposit', 'withdraw') and coalesce(e.note, '') not in ('Taksit için', 'Vergi için')
    union all
    -- emlak: bankadan alım, geliştirme, bankaya satış
    select u.created_at, u.user_id, p.display_name, 'estate'::text, 'property', null::text, null::numeric, null::numeric,
      u.amount, 'usd'::text, u.note
    from usd_transactions u join profiles p on p.id = u.user_id
    where u.kind = 'property'
    union all
    -- tapu satışları (alıcı adına)
    select f.decided_at, f.decided_by, b.display_name, 'estate'::text, 'deed', pr.name, null::numeric, f.price,
      -f.price, 'usd'::text, s.display_name
    from property_offers f join profiles b on b.id = f.decided_by join profiles s on s.id = f.seller join properties pr on pr.id = f.property_id
    where f.status = 'accepted'
  ) z (at, user_id, name, kind, action, subject, qty, price, amount, unit, note)
  where (p_kind is null or z.kind = p_kind) and (p_user is null or z.user_id = p_user)
    and (p_before is null or z.at < p_before)
  order by z.at desc
  limit least(greatest(coalesce(p_limit, 60), 1), 200);
end $$;

-- Herkesin açık kredisi, mevduatı ve hisseleri (kim neye sahip)
create or replace function public.market_positions()
returns table (user_id uuid, name text, loan numeric, deposit numeric, usd numeric, stocks jsonb)
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_active();
  if private.my_visibility() = 'none' then return; end if;
  return query
  select p.id, p.display_name,
    coalesce((select sum(l.outstanding) from loans l where l.user_id = p.id and l.status in ('active', 'default')), 0),
    coalesce((select a.deposit from bank_accounts a where a.user_id = p.id), 0),
    p.usd,
    coalesce((select jsonb_agg(jsonb_build_object('name', s.name, 'shares', h.shares) order by h.shares desc)
              from stock_holdings h join stocks s on s.id = h.stock_id where h.user_id = p.id), '[]'::jsonb)
  from profiles p where p.status = 'active'
  order by p.display_name;
end $$;

create index if not exists usd_transactions_time on public.usd_transactions (created_at desc);
create index if not exists stock_trades_time on public.stock_trades (created_at desc);
create index if not exists bank_events_time on public.bank_events (created_at desc);

revoke execute on function public.market_feed(text, uuid, timestamptz, int), public.market_positions() from public, anon;
grant execute on function public.market_feed(text, uuid, timestamptz, int), public.market_positions() to authenticated;
