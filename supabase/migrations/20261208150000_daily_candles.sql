-- Günlük mumlar (TradingView tarzı): açılış bir önceki günün kapanışıdır (boşluksuz), hacim = o gün işlem gören lot.
-- Mevcut stock_prices/stock_trades verisi kullanılır, hiçbir veri değişmez.
create or replace function public.stock_candles_daily(p_stock text, p_days int default 180)
returns table (t date, o numeric, h numeric, l numeric, c numeric, volume int, matches int)
language sql stable security definer set search_path = public as $$
  with p as (
    select (created_at at time zone 'Europe/Istanbul')::date d, price, kind, id
    from stock_prices where stock_id = p_stock and is_active()
  ), g as (
    select d, (array_agg(price order by id))[1] first, max(price) hi, min(price) lo,
           (array_agg(price order by id desc))[1] last, count(*) filter (where kind = 'match')::int m
    from p group by d
  ), v as (
    select (created_at at time zone 'Europe/Istanbul')::date d, sum(shares)::int vol
    from stock_trades where stock_id = p_stock group by 1
  ), x as (
    select g.d, coalesce(lag(g.last) over (order by g.d), g.first) o, g.hi, g.lo, g.last, coalesce(v.vol, 0) vol, g.m
    from g left join v on v.d = g.d
  )
  select d, o, greatest(hi, o), least(lo, o), last, vol, m
  from x where d > (now() at time zone 'Europe/Istanbul')::date - greatest(least(p_days, 730), 1)
  order by d;
$$;

-- Döviz kuru günlük mumları (hacim: işlem gören dolar)
create or replace function public.fx_candles_daily(p_days int default 180)
returns table (t date, o numeric, h numeric, l numeric, c numeric, volume numeric)
language sql stable security definer set search_path = public as $$
  with g as (
    select (created_at at time zone 'Europe/Istanbul')::date d, (array_agg(rate order by id))[1] first, max(rate) hi, min(rate) lo,
           (array_agg(rate order by id desc))[1] last, sum(abs(volume_usd)) vol
    from fx_rates where is_active() group by 1
  ), x as (
    select d, coalesce(lag(last) over (order by d), first) o, hi, lo, last, vol from g
  )
  select d, o, greatest(hi, o), least(lo, o), last, vol
  from x where d > (now() at time zone 'Europe/Istanbul')::date - greatest(least(p_days, 730), 1)
  order by d;
$$;

revoke execute on function public.stock_candles_daily(text, int), public.fx_candles_daily(int) from public, anon;
grant execute on function public.stock_candles_daily(text, int), public.fx_candles_daily(int) to authenticated;

-- Günlük değişim aracı kurumdaki gibi: dünkü kapanışa göre (yoksa bugünün açılışına göre)
create or replace function public.stock_board() returns table (id text, kind text, name text, sector text, player_id uuid,
  price numeric, held int, change_1d numeric, halted boolean, my_shares int, my_cost numeric, description text)
language sql stable security definer set search_path = public as $$
  select s.id, s.kind, s.name, s.sector, s.player_id, private.stock_price(s.fundamental, s.held), s.held,
    round(private.stock_price(s.fundamental, s.held) / nullif(coalesce(
      (select p.price from stock_prices p where p.stock_id = s.id
         and p.created_at < (date_trunc('day', now() at time zone 'Europe/Istanbul') at time zone 'Europe/Istanbul')
       order by p.created_at desc limit 1),
      (select p.price from stock_prices p where p.stock_id = s.id order by p.created_at limit 1)), 0) - 1, 4),
    private.stock_halted(s),
    coalesce((select shares from stock_holdings h where h.user_id = auth.uid() and h.stock_id = s.id), 0),
    coalesce((select cost from stock_holdings h where h.user_id = auth.uid() and h.stock_id = s.id), 0),
    s.description
  from stocks s where s.active and is_active()
  order by s.kind, s.name;
$$;
