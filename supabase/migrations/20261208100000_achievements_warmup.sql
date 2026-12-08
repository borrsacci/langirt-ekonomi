-- Rekorlar: ilk 20 onaylı maç taban sayılır (yeni ligde ilk maçlarda neredeyse her şey rekor olur;
-- ödenirse Hazine boşalır ve erken enflasyon olur). Bu maçlarda kırılan rekorlar kaydedilir ama ödül verilmez.
insert into public.app_settings (key, value) values ('achievements_warmup', '20'::jsonb) on conflict (key) do nothing;

create or replace function private.achievement_pay(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
declare a achievements; pid uuid; u uuid; amt numeric; total numeric := 0; title text; v_warm int; v_n int;
begin
  select * into a from achievements where id = p_id for update;
  v_warm := coalesce((select value::text::int from app_settings where key = 'achievements_warmup'), 0);
  -- bu maç dahil, bu maça kadar onaylanan maç sayısı
  select count(*) into v_n from matches m where m.status = 'approved'
    and m.decided_at <= coalesce((select decided_at from matches where id = a.match_id), now());
  if v_n <= v_warm then
    update achievements set baseline = true, paid = 0 where id = p_id;
    return;
  end if;
  title := case a.kind
    when 'pair_goals' then 'Bir maçta en çok gol atan ikili (' || a.value || ' gol)'
    when 'player_goals' then 'Bir maçta en çok gol (' || a.value || ' gol)'
    when 'win_streak' then 'En uzun galibiyet serisi (' || a.value || ' maç)'
    when 'pair_conceded' then 'Bir maçta en az gol yiyen ikili (' || a.value || ' gol)'
    when 'margin' then 'En farklı galibiyet (' || a.value || ' fark)' end;
  foreach pid in array a.players loop
    amt := private.achievement_reward();
    if a.kind = 'pair_conceded' and pid = a.keeper then amt := amt * 2; end if;
    select id into u from profiles where player_id = pid and status = 'active';
    if u is null then continue; end if;
    perform ledger(u, amt, 'achievement', null, a.match_id,
      'Rekor: ' || title || case when amt > private.achievement_reward() then ' + kaleci ödülü' else '' end);
    total := total + amt;
  end loop;
  update achievements set paid = total where id = p_id;
end $$;
revoke execute on function private.achievement_pay(bigint) from public, anon, authenticated;
