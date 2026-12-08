-- Futbol kuponu kazancına da %10 stopaj (kâr üzerinden, Sosyal Fon'a).
-- Ödeme, kupon "kazandı" yapıldıktan sonra aynı işlemde yapıldığı için vergi işlem sonunda (ertelenmiş) kesilir.
create or replace function private.sports_stopaj() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_tax numeric;
begin
  v_tax := round(greatest(coalesce(new.payout, 0) - new.stake, 0) * coalesce(private.econ('stopaj'), 0.1), 2);
  if v_tax > 0 then
    perform ledger(new.user_id, -v_tax, 'tax', null, null, 'Futbol kuponu kazanç stopajı (%10)');
  end if;
  return null;
end $$;
create constraint trigger sports_coupons_stopaj after update of status on public.sports_coupons
  deferrable initially deferred for each row
  when (new.status = 'won' and old.status is distinct from 'won')
  execute function private.sports_stopaj();
revoke execute on function private.sports_stopaj() from public, anon, authenticated;
