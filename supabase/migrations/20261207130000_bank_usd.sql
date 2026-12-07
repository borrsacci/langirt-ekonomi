-- Banka: dolar varlıklar kurla coin'e çevrilerek teminat sayılır; el koymada mülk Hazine'ye kurla satılır.
create or replace function public.bank_quote() returns jsonb
language plpgsql security definer set search_path = public as $$
declare me profiles; a bank_accounts; t record; v_assets numeric; v_limit numeric; v_rate numeric; v_kur numeric := coalesce(private.kur(), 100);
begin
  me := require_estate();
  a := private.bank_account(me.id);
  select * into t from private.bank_tier(a.credit_score);
  v_assets := round(coalesce((select sum(invested) from property_owners where user_id = me.id), 0) * v_kur, 2)
            + coalesce((select sum(price) from sponsorships where user_id = me.id), 0);
  v_limit := floor((private.bank_setting('base_limit') + v_assets * 0.5) * t.limit_mult / 10) * 10;
  v_rate := round(private.bank_setting('loan_rate') * t.rate_mult, 5);
  return jsonb_build_object('score', a.credit_score, 'tier', t.tier, 'limit', v_limit, 'rate', v_rate,
    'deposit_rate', private.bank_setting('deposit_rate'), 'enabled', private.bank_enabled(), 'assets', v_assets, 'kur', v_kur);
end $$;

create or replace function private.bank_seize_one(p_user uuid, p_match uuid) returns numeric
language plpgsql security definer set search_path = public as $$
declare o record; s record; v numeric;
begin
  select po.*, p.name into o from property_owners po join properties p on p.id = po.property_id
  where po.user_id = p_user order by po.invested, p.sort limit 1;
  if o.property_id is not null then
    -- mülk Hazine'ye satılır: harcanan doların %70'i, o anki kurla coin
    v := round(o.invested * 0.7 * coalesce(private.kur(), 100), 2);
    delete from property_owners where property_id = o.property_id;
    perform ledger(p_user, v, 'property', null, p_match, 'Banka el koydu: ' || o.name || ' satıldı');
    insert into bank_events (user_id, match_id, kind, amount, note) values (p_user, p_match, 'seize', v, o.name || ' satıldı');
    return v;
  end if;
  select sp.*, pl.name into s from sponsorships sp join players pl on pl.id = sp.player_id where sp.user_id = p_user order by sp.price limit 1;
  if s.player_id is not null then
    v := round(s.price * 0.7, 2);
    delete from sponsorships where player_id = s.player_id;
    perform ledger(p_user, v, 'sponsor', null, p_match, 'Banka el koydu: ' || s.name || ' sponsorluğu satıldı');
    insert into bank_events (user_id, match_id, kind, amount, note) values (p_user, p_match, 'seize', v, s.name || ' sponsorluğu satıldı');
    return v;
  end if;
  return 0;
end $$;
revoke execute on function private.bank_seize_one(uuid, uuid) from public, anon, authenticated;
