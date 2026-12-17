-- Oyuncu hisseleri: 300 coin sınırı.
--   Fiyatı 300'ü bir kez geçen oyuncu hissesi "300+" kurallarına geçer ve bir daha geri dönmez (fiyat 300'ün altına
--   düşse bile). 300+ kuralları (maç başına, yüzdeler toplanır):
--     galibiyet +%3, beraberlik +%1, mağlubiyet −%4, kaleden attığı her gol +%1,5, forvetten attığı her gol +%0,5,
--     takımın yediği her gol −%0,25. Maçlardan gelen yükseliş günde en fazla +%10 (gün başındaki değere göre); düşüşte sınır yok.
--   Alım-satımın fiyat eğrisi ve haftalık hareketsizlik (−%2) değişmez.
--   Geçişte fiyatı 300'ü aşan oyuncu hisseleri 300'e indirilir.
alter table public.stocks add column premium boolean not null default false,
  add column day date, add column day_f numeric(14, 4);

alter table public.stock_prices drop constraint stock_prices_kind_check;
alter table public.stock_prices add constraint stock_prices_kind_check
  check (kind in ('open', 'trade', 'match', 'news', 'decay', 'admin'));

create or replace function private.premium_desc() returns text language sql immutable as $$
  select 'Oyuncu hissesi (300+ kuralları): galibiyet +%3, beraberlik +%1, mağlubiyet −%4; kaleden attığı gol +%1,5, '
      || 'forvetten attığı gol +%0,5; takımın yediği gol başına −%0,25. Maçlarla günde en fazla +%10 yükselir.';
$$;

-- her fiyat değişiminden sonra çağrılır: 300'ü geçen oyuncu hissesi kalıcı olarak 300+ kurallarına geçer
create or replace function private.stock_log(p_stock text, p_kind text, p_match uuid default null, p_note text default null) returns void
language sql security definer set search_path = public as $$
  insert into stock_prices (stock_id, price, kind, match_id, note)
  select id, private.stock_price(fundamental, held), p_kind, p_match, p_note from stocks where id = p_stock;
  update stocks set premium = true, description = private.premium_desc()
  where id = p_stock and kind = 'player' and not premium and private.stock_price(fundamental, held) >= 300;
$$;

create or replace function private.stocks_on_match(p_match uuid) returns void
language plpgsql security definer set search_path = public as $$
declare m matches; f record; pid uuid; v_team text; v_res text; v_goals int; v_gk int; v_gf int; v_conc int;
  v_mult numeric; v_pct numeric; v_base numeric; v_new numeric; v_note text; s stocks;
  v_today date := (now() at time zone 'Europe/Istanbul')::date;
begin
  select * into m from matches where id = p_match;
  select * into f from match_facts(p_match);
  for pid, v_team in select * from (values (m.a_f, 'A'), (m.a_k, 'A'), (m.b_f, 'B'), (m.b_k, 'B')) v(p, t) loop
    select * into s from stocks where player_id = pid for update;
    continue when s.id is null;
    v_res := case when f.goals_a = f.goals_b then 'D'
                  when (f.goals_a > f.goals_b) = (v_team = 'A') then 'W' else 'L' end;
    select count(*), count(*) filter (where e.role = 'K'), count(*) filter (where e.role = 'F')
      into v_goals, v_gk, v_gf
      from match_events e where e.match_id = p_match and e.kind = 'goal' and e.player_id = pid and e.team = v_team and e.deleted_at is null;
    v_note := case v_res when 'W' then 'Galibiyet' when 'D' then 'Beraberlik' else 'Mağlubiyet' end;
    if s.premium then
      v_conc := case when v_team = 'A' then f.goals_b else f.goals_a end;
      v_pct := (case v_res when 'W' then 3 when 'D' then 1 else -4 end) + 1.5 * v_gk + 0.5 * v_gf - 0.25 * v_conc;
      if s.day is distinct from v_today then
        update stocks set day = v_today, day_f = fundamental where id = s.id returning * into s;
      end if;
      v_base := s.day_f;
      v_new := s.fundamental * (1 + v_pct / 100);
      -- maçlardan gelen yükseliş günde en fazla %10
      if v_new > s.fundamental then v_new := least(v_new, greatest(v_base * 1.10, s.fundamental)); end if;
      update stocks set fundamental = least(greatest(round(v_new, 4), 2), 500) where id = s.id;
      v_note := v_note
        || case when v_gk > 0 then ', kaleden ' || v_gk || ' gol' else '' end
        || case when v_gf > 0 then ', forvetten ' || v_gf || ' gol' else '' end
        || case when v_conc > 0 then ', takım ' || v_conc || ' gol yedi' else '' end
        || case when v_new < s.fundamental * (1 + v_pct / 100) then ' (günlük +%10 sınırı)' else '' end;
    else
      v_mult := (case v_res when 'W' then 1.04 when 'D' then 1.01 else 0.97 end) * (1 + 0.01 * v_goals);
      update stocks set fundamental = least(greatest(fundamental * v_mult, 2), 500) where id = s.id;
      v_note := v_note || case when v_goals > 0 then ', ' || v_goals || ' gol' else '' end;
    end if;
    perform private.stock_log(s.id, 'match', p_match, v_note);
  end loop;
end $$;

-- geçiş: fiyatı 300'ü aşan oyuncu hisseleri 300'e indirilir ve 300+ kurallarına geçer
do $$
declare s stocks;
begin
  for s in select * from stocks where kind = 'player' and private.stock_price(fundamental, held) > 300 for update loop
    update stocks set fundamental = round(300 / (0.6 + 0.8 * held / 1000.0), 4) where id = s.id;
    perform private.stock_log(s.id, 'admin', null, 'Fiyat sınırı: 300''e indirildi, 300+ kurallarına geçti');
  end loop;
end $$;
