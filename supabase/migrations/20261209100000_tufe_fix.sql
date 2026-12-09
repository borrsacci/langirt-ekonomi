-- TÜFE düzeltmesi. Eski formül "kişi başı elde tutulan coin"e bakıyordu: oyuncular coinlerini hisse, dolar ve mülke
-- çevirince (para yok olmadığı halde) TÜFE 100'ün altına düşüyor, maç ücretleri ve görev ödülleri de bununla birlikte
-- azalıyordu (canlıda 9 Aralık: 77). Yeni ölçü sadece gerçek enflasyon kaynaklarına bakar:
--   TÜFE = 50 × kur / açılış kuru + 50 × toplam basılan para / açılıştaki para (1.350.000)
--   → para basılmadıkça ve kur sabitken 100; Merkez Bankası para bastıkça ya da dolar yükseldikçe artar.
-- Ücret ve ödüller TÜFE'ye bağlı kalır ama 100'ün altına inmez (ücretler düşmez).
update public.app_settings set value = value || jsonb_build_object('base_kur', 100,
  'base_minted', (select coalesce(sum(amount), 1350000) from public.system_transactions where from_code is null and currency = 'coin' and kind = 'mint' and note like 'Açılış%'))
where key = 'economy';

create or replace function private.tufe() returns numeric
language plpgsql stable security definer set search_path = public as $$
declare b jsonb; v_minted numeric;
begin
  select value into b from app_settings where key = 'economy';
  select coalesce(sum(amount), 0) into v_minted from system_transactions where from_code is null and currency = 'coin';
  return round(50 * coalesce(private.kur(), 100) / coalesce(nullif((b ->> 'base_kur')::numeric, 0), 100)
             + 50 * v_minted / coalesce(nullif((b ->> 'base_minted')::numeric, 0), 1350000), 2);
end $$;

create or replace function private.indexed(p_amount numeric) returns numeric
language sql stable security definer set search_path = public as $$
  -- günün TÜFE kaydı; ücretler 100'ün altına inmez
  select round(p_amount * greatest(coalesce((select tufe from economy_snapshots order by day desc limit 1), 100), 100) / 100, 2);
$$;


-- Günlük kayıt artık taban belirlemez (taban sabit: kur 100, açılış parası)
create or replace function private.snapshot_today() returns void
language plpgsql security definer set search_path = public as $$
declare v_users int;
begin
  select count(*) into v_users from profiles where status = 'active';
  insert into economy_snapshots (day, kur, tufe, money_supply, users, gini)
  values (private.istanbul_today(), coalesce(private.kur(), 100), private.tufe(), private.money_in_hands(), v_users, private.gini())
  on conflict (day) do update set kur = excluded.kur, tufe = excluded.tufe, money_supply = excluded.money_supply,
    users = excluded.users, gini = excluded.gini, created_at = now();
end $$;

-- bugünkü kaydı yeni ölçüyle yenile
select private.snapshot_today();
update public.economy_snapshots set tufe = private.tufe() where tufe < 100;
