-- Langırt Ekonomi: kapalı ekonomi çekirdeği.
-- Her coin hareketinin bir karşı hesabı vardır: ya başka bir kullanıcı ya da bir sistem hesabı.
--   merkez     Merkez Bankası: parayı basar (başlangıç arzı ve hazine açığı), döviz rezervi tutar
--   hazine     ödüller, maç ücretleri, kira, görevler buradan ödenir; emlak satışları buraya girer
--   kasa       İddaa A.Ş.: kuponlar buraya yatar, kazançlar buradan ödenir (sermayeli şirket)
--   banka      kredi verir, mevduat toplar
--   sosyal_fon vergiler buraya girer, her hafta halka dağıtılır
--   borsa      piyasa yapıcı: hisse alım-satımında karşı taraf
--   doviz      döviz bürosu havuzu (coin + dolar)
-- Toplam coin = kullanıcı bakiyeleri + sistem hesapları = basılan toplam. Para sadece Merkez Bankası
-- basınca artar; her basım kayıtlıdır (enflasyonun kaynağı).

create table public.system_accounts (
  code text primary key,
  name text not null,
  balance numeric(18,2) not null default 0,
  usd numeric(18,2) not null default 0,
  sort int not null default 0
);
insert into public.system_accounts (code, name, sort) values
  ('merkez', 'Merkez Bankası', 1), ('hazine', 'Hazine', 2), ('kasa', 'İddaa A.Ş.', 3), ('banka', 'Langırt Bankası', 4),
  ('sosyal_fon', 'Sosyal Fon', 5), ('borsa', 'Borsa Piyasa Yapıcı', 6), ('doviz', 'Döviz Bürosu', 7);

-- Sistem hesapları arası hareketler ve para basımı
create table public.system_transactions (
  id bigint generated always as identity primary key,
  from_code text references public.system_accounts (code),   -- null: Merkez Bankası basımı
  to_code text not null references public.system_accounts (code),
  amount numeric(18,2) not null,
  currency text not null default 'coin' check (currency in ('coin', 'usd')),
  kind text not null,
  note text,
  created_at timestamptz not null default now()
);

alter table public.transactions add column counterparty text not null default 'hazine';
alter table public.transactions drop constraint if exists transactions_kind_check;
alter table public.transactions add constraint transactions_kind_check
  check (kind in ('signup', 'bet', 'payout', 'refund', 'admin', 'reward', 'property', 'rent', 'sponsor', 'sports',
                  'achievement', 'bank', 'transfer', 'award', 'tax', 'social', 'fx', 'stock', 'dividend', 'quest'));

-- Hareket türünün karşı hesabı
create or replace function private.counterparty(p_kind text) returns text
language sql immutable as $$
  select case
    when p_kind in ('bet', 'payout', 'refund', 'sports') then 'kasa'
    when p_kind = 'bank' then 'banka'
    when p_kind = 'transfer' then 'user'
    when p_kind in ('tax', 'social') then 'sosyal_fon'
    when p_kind = 'fx' then 'doviz'
    when p_kind = 'stock' then 'borsa'
    else 'hazine' end;  -- signup, reward, award, achievement, admin, property, rent, sponsor, dividend, quest
$$;

-- Merkez Bankası para basar (hazine açığı ya da başlangıç arzı)
create or replace function private.mint(p_to text, p_amount numeric, p_note text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_amount <= 0 then return; end if;
  update system_accounts set balance = balance + p_amount where code = p_to;
  insert into system_transactions (from_code, to_code, amount, kind, note) values (null, p_to, p_amount, 'mint', p_note);
end $$;

create or replace function private.sys_transfer(p_from text, p_to text, p_amount numeric, p_kind text, p_note text, p_currency text default 'coin')
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_amount = 0 then return; end if;
  if p_currency = 'usd' then
    update system_accounts set usd = usd - p_amount where code = p_from;
    update system_accounts set usd = usd + p_amount where code = p_to;
  else
    update system_accounts set balance = balance - p_amount where code = p_from;
    update system_accounts set balance = balance + p_amount where code = p_to;
  end if;
  insert into system_transactions (from_code, to_code, amount, currency, kind, note) values (p_from, p_to, p_amount, p_currency, p_kind, p_note);
end $$;

-- Hazine eksiye düşerse Merkez Bankası açığı basarak kapatır (kayıtlı; enflasyon yaratır)
create or replace function private.cover_hazine() returns void
language plpgsql security definer set search_path = public as $$
declare v numeric;
begin
  select balance into v from system_accounts where code = 'hazine' for update;
  if v < 0 then perform private.mint('hazine', -v, 'Hazine açığı için para basıldı'); end if;
end $$;

-- Defter: kullanıcı bakiyesi + karşı hesap birlikte değişir
create or replace function public.ledger(p_user uuid, p_amount numeric, p_kind text, p_bet uuid, p_match uuid, p_note text)
returns numeric language plpgsql security definer set search_path = public as $$
declare nb numeric; v_cp text := private.counterparty(p_kind);
begin
  update profiles set balance = balance + p_amount where id = p_user returning balance into nb;
  if nb is null then raise exception 'Kullanıcı bulunamadı'; end if;
  if nb < 0 then raise exception 'Yetersiz bakiye' using errcode = 'P0001'; end if;
  if v_cp <> 'user' then
    update system_accounts set balance = balance - p_amount where code = v_cp;
    if v_cp = 'hazine' and p_amount > 0 then perform private.cover_hazine(); end if;
  end if;
  insert into transactions (user_id, amount, balance_after, kind, bet_id, match_id, note, counterparty)
  values (p_user, p_amount, nb, p_kind, p_bet, p_match, p_note, v_cp);
  return nb;
end $$;

-- Başlangıç para arzı: hazine 200.000, kasa 50.000, banka 50.000, borsa 50.000,
-- döviz bürosu 1.000.000 coin + 10.000 dolar (açılış kuru 100). Toplam dolar sabit: 10.000.
do $$ begin
  perform private.mint('hazine', 200000, 'Açılış: hazine');
  perform private.mint('kasa', 50000, 'Açılış: İddaa A.Ş. sermayesi');
  perform private.mint('banka', 50000, 'Açılış: banka sermayesi');
  perform private.mint('borsa', 50000, 'Açılış: piyasa yapıcı sermayesi');
  perform private.mint('doviz', 1000000, 'Açılış: döviz bürosu');
  update system_accounts set usd = 10000 where code = 'doviz';
  insert into system_transactions (from_code, to_code, amount, currency, kind, note) values
    (null, 'doviz', 10000, 'usd', 'mint', 'Açılış: döviz bürosu dolar');
end $$;

-- Para arzı özeti (herkese açık; ekonomi ekranı)
create or replace function public.money_supply() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'users_coin', (select coalesce(sum(balance), 0) from profiles),
    'system', (select jsonb_object_agg(code, jsonb_build_object('name', name, 'coin', balance, 'usd', usd)) from system_accounts),
    'printed', (select coalesce(sum(amount), 0) from system_transactions where from_code is null and currency = 'coin'),
    'printed_after_open', (select coalesce(sum(amount), 0) from system_transactions where from_code is null and currency = 'coin' and kind = 'mint' and note like 'Hazine açığı%')
  );
$$;

alter table public.system_accounts enable row level security;
alter table public.system_transactions enable row level security;
create policy system_accounts_read on public.system_accounts for select to authenticated using (is_active());
create policy system_transactions_read on public.system_transactions for select to authenticated using (is_admin());
revoke all on public.system_accounts, public.system_transactions from anon, authenticated;
grant select on public.system_accounts, public.system_transactions to authenticated;
grant all on public.system_accounts, public.system_transactions to service_role;

revoke execute on function private.counterparty(text), private.mint(text, numeric, text), private.sys_transfer(text, text, numeric, text, text, text),
  private.cover_hazine() from public, anon, authenticated;
revoke execute on function public.money_supply() from public, anon;
grant execute on function public.money_supply() to authenticated;
