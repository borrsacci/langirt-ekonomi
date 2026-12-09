-- Oyuncu gol bahisleri mevkiye bağlı: "Okan kaleciyken gol atar" bahsinde sadece Okan kaleciyken attığı goller sayılır.
-- Böylece kalecide başlayıp (düşük beklenti → yüksek oran) sonra forvete geçerek bahsi kazanmak mümkün olmaz.
-- Eski bahislerin kuralında mevki yok, onlar eskisi gibi tüm golleri sayar.
-- Not: sonuçlandırma TypeScript'teki settleRule ile birebir aynı kalmalı.
create or replace function public.settle_rule(p_rule jsonb, ga int, gb int, ha int, hb int, p_first uuid, p_match uuid)
returns text language plpgsql stable security definer set search_path = public as $$
declare k text := p_rule ->> 'k'; o text; ft text; ht text; t int := ga + gb; won boolean; pg int; tg int;
begin
  ft := case when ga > gb then 'A' when ga < gb then 'B' else 'D' end;
  ht := case when ha > hb then 'A' when ha < hb then 'B' else 'D' end;
  case k
    when 'ms' then won := ft = (p_rule ->> 'o');
    when 'dc' then won := ft in (p_rule -> 'o' ->> 0, p_rule -> 'o' ->> 1);
    when 'ht' then won := ht = (p_rule ->> 'o');
    when 'h2' then
      won := (case when ga - ha > gb - hb then 'A' when ga - ha < gb - hb then 'B' else 'D' end) = (p_rule ->> 'o');
    when 'htft' then won := ht = (p_rule ->> 'ht') and ft = (p_rule ->> 'ft');
    when 'htou' then
      won := case when p_rule ->> 'side' = 'over' then ha + hb > (p_rule ->> 'line')::numeric else ha + hb < (p_rule ->> 'line')::numeric end;
    when 'ou' then
      won := case when p_rule ->> 'side' = 'over' then t > (p_rule ->> 'line')::numeric else t < (p_rule ->> 'line')::numeric end;
    when 'tg' then
      tg := case when p_rule ->> 'team' = 'A' then ga else gb end;
      won := case when p_rule ->> 'side' = 'over' then tg > (p_rule ->> 'line')::numeric else tg < (p_rule ->> 'line')::numeric end;
    when 'btts' then won := (ga > 0 and gb > 0) = (p_rule ->> 'yes')::boolean;
    when 'pg' then
      select count(*) into pg from match_events
        where match_id = p_match and kind = 'goal' and deleted_at is null and player_id = (p_rule ->> 'player')::uuid
          and (p_rule ->> 'role' is null or role = p_rule ->> 'role');
      won := (pg > 0) = (p_rule ->> 'yes')::boolean;
    when 'pgl' then
      select count(*) into pg from match_events
        where match_id = p_match and kind = 'goal' and deleted_at is null and player_id = (p_rule ->> 'player')::uuid
          and (p_rule ->> 'role' is null or role = p_rule ->> 'role');
      won := case when p_rule ->> 'side' = 'over' then pg > (p_rule ->> 'line')::numeric else pg < (p_rule ->> 'line')::numeric end;
    when 'fg' then
      if p_first is null then return 'void'; end if;
      won := p_first = (p_rule ->> 'player')::uuid;
      if won and p_rule ->> 'role' is not null then
        -- ilk gol, o oyuncu belirtilen mevkideyken atılmış olmalı
        won := coalesce((select e.role from match_events e where e.match_id = p_match and e.kind = 'goal' and e.deleted_at is null
                         order by e.half, e.seq limit 1), '') = p_rule ->> 'role';
      end if;
    else raise exception 'Bilinmeyen bahis kuralı: %', k;
  end case;
  return case when won then 'won' else 'lost' end;
end $$;
