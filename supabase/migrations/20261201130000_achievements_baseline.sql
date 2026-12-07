-- Geçmiş maçlardan çıkan rekorlar sadece taban sayılır: o rekorlar için dağıtılan ödüller geri alınır.
-- Bundan sonra rekor kırılınca ödeme aynen sürer.
-- Geçmiş işlemi tek bir veritabanı işleminde yapıldığından o kayıtların hepsi aynı zamana sahiptir.

alter table public.achievements add column baseline boolean not null default false;

do $$
declare t0 timestamptz; r record; v_bal numeric; v_take numeric;
begin
  select min(created_at) into t0 from achievements;
  if t0 is null then return; end if;
  update achievements set baseline = true where created_at = t0;
  for r in
    select user_id, sum(amount) amt from transactions
    where kind = 'achievement' and created_at = t0
    group by user_id
  loop
    select balance into v_bal from profiles where id = r.user_id for update;
    v_take := least(r.amt, v_bal);
    if v_take > 0 then
      perform ledger(r.user_id, -v_take, 'achievement', null, null, 'Rekor ödülü geri alındı (geçmiş maçlar taban sayıldı)');
    end if;
  end loop;
  update achievements set paid = 0 where baseline;
end $$;

-- Geçmiş işleme artık ödeme yapmaz (yeni kurulumlar için)
create or replace function private.backfill_achievements() returns void
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  if exists (select 1 from achievements) then return; end if;
  for r in select id from matches where status = 'approved' order by created_at loop
    perform private.check_achievements(r.id, false);
  end loop;
  update achievements set baseline = true;
end $$;
revoke execute on function private.backfill_achievements() from public, anon, authenticated;
