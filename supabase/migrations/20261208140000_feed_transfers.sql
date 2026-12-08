-- Piyasa akışına kişiler arası coin ve dolar gönderimleri de eklenir (gönderen adına; alıcı ve not görünür).
create or replace function public.market_feed(p_kind text default null, p_user uuid default null, p_before timestamptz default null, p_limit int default 60)
returns table (at timestamptz, user_id uuid, name text, kind text, action text, subject text, qty numeric, price numeric, amount numeric, unit text, note text)
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_active();
  if private.my_visibility() = 'none' then return; end if;
  return query
  select * from (
    select t.created_at, t.user_id, p.display_name, 'stock'::text, t.side, s.name, t.shares::numeric,
      round(t.amount / t.shares, 2), case t.side when 'buy' then -(t.amount + t.fee) else t.amount - t.fee end, 'coin'::text, null::text
    from stock_trades t join profiles p on p.id = t.user_id join stocks s on s.id = t.stock_id
    union all
    select u.created_at, u.user_id, p.display_name, 'fx'::text, case when u.amount > 0 then 'buy' else 'sell' end, 'Dolar',
      abs(u.amount), round(abs(c.amount) / abs(u.amount), 2), c.amount, 'coin'::text, null::text
    from usd_transactions u join profiles p on p.id = u.user_id
    join lateral (select x.amount from transactions x where x.user_id = u.user_id and x.kind = 'fx' and x.created_at = u.created_at limit 1) c on true
    where u.kind = 'fx'
    union all
    select e.created_at, e.user_id, p.display_name, 'bank'::text, e.kind, null::text, null::numeric, null::numeric,
      e.amount, 'coin'::text, e.note
    from bank_events e join profiles p on p.id = e.user_id
    where e.kind in ('loan', 'seize', 'closed', 'deposit', 'withdraw') and coalesce(e.note, '') not in ('Taksit için', 'Vergi için')
    union all
    select u.created_at, u.user_id, p.display_name, 'estate'::text, 'property', null::text, null::numeric, null::numeric,
      u.amount, 'usd'::text, u.note
    from usd_transactions u join profiles p on p.id = u.user_id
    where u.kind = 'property'
    union all
    select f.decided_at, f.decided_by, b.display_name, 'estate'::text, 'deed', pr.name, null::numeric, f.price,
      -f.price, 'usd'::text, s.display_name
    from property_offers f join profiles b on b.id = f.decided_by join profiles s on s.id = f.seller join properties pr on pr.id = f.property_id
    where f.status = 'accepted'
    union all
    -- coin gönderimi
    select t.created_at, t.user_id, p.display_name, 'transfer'::text, 'coin', r.display_name, null::numeric, null::numeric,
      t.amount, 'coin'::text, nullif(substring(t.note from ': (.*)$'), '')
    from transactions t join profiles p on p.id = t.user_id
    join lateral (select x.user_id from transactions x where x.kind = 'transfer' and x.created_at = t.created_at
                  and x.amount = -t.amount and x.user_id <> t.user_id limit 1) rx on true
    join profiles r on r.id = rx.user_id
    where t.kind = 'transfer' and t.amount < 0
    union all
    -- dolar gönderimi (tapu ödemeleri hariç)
    select t.created_at, t.user_id, p.display_name, 'transfer'::text, 'usd', r.display_name, null::numeric, null::numeric,
      t.amount, 'usd'::text, nullif(substring(t.note from ': (.*)$'), '')
    from usd_transactions t join profiles p on p.id = t.user_id
    join lateral (select x.user_id from usd_transactions x where x.kind = 'transfer' and x.created_at = t.created_at
                  and x.amount = -t.amount and x.user_id <> t.user_id limit 1) rx on true
    join profiles r on r.id = rx.user_id
    where t.kind = 'transfer' and t.amount < 0 and t.note not like 'Tapu:%'
  ) z (at, user_id, name, kind, action, subject, qty, price, amount, unit, note)
  where (p_kind is null or z.kind = p_kind) and (p_user is null or z.user_id = p_user)
    and (p_before is null or z.at < p_before)
  order by z.at desc
  limit least(greatest(coalesce(p_limit, 60), 1), 200);
end $$;
