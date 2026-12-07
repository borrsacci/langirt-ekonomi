-- Banka: kredi, mevduat ve kişiler arası coin transferi.
-- Faiz ve taksit, onaylanan HER maçta işler (kişi o maçta oynamasa da).
--   Kredi: tek açık kredi; limit = (taban + mülk ve sponsorluk değerinin yarısı) × kredi notu çarpanı.
--   Taksit: eşit taksit (anüite), maç başı faizle. Bakiye yetmezse önce mevduattan, o da yetmezse gecikme.
--   Art arda 3 gecikme: temerrüt. Banka en ucuz mülkü/sponsorluğu %70'ten satıp gecikmeyi kapatır.
--   Temerrütteyken kupon, emlak, sponsorluk, mevduat ve transfer yapılamaz.
--   Mevduat: maç başı faiz, istenince çekilir.
--   Transfer: kredisi olan, kalan parası (bakiye + mevduat) borcunu karşılamayacaksa gönderemez.

alter table public.transactions drop constraint if exists transactions_kind_check;
alter table public.transactions add constraint transactions_kind_check
  check (kind in ('signup', 'bet', 'payout', 'refund', 'admin', 'reward', 'property', 'rent', 'sponsor', 'sports',
                  'achievement', 'bank', 'transfer'));

insert into public.app_settings (key, value) values
  ('bank', '{"enabled": true, "loan_rate": 0.01, "deposit_rate": 0.001, "base_limit": 500}'::jsonb)
on conflict (key) do nothing;

create table public.bank_accounts (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  credit_score int not null default 600 check (credit_score between 0 and 1000),
  deposit numeric(14,2) not null default 0 check (deposit >= 0),
  deposit_interest numeric(14,2) not null default 0,
  updated_at timestamptz not null default now()
);

create table public.loans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  principal numeric(12,2) not null check (principal > 0),
  rate numeric(7,5) not null check (rate >= 0),          -- maç başı
  term int not null check (term in (10, 20, 30)),        -- maç
  installment numeric(12,2) not null,
  outstanding numeric(14,2) not null check (outstanding >= 0),
  arrears numeric(14,2) not null default 0 check (arrears >= 0),
  interest_total numeric(14,2) not null default 0,
  paid_total numeric(14,2) not null default 0,
  matches int not null default 0,
  missed int not null default 0,                         -- art arda kaçırılan taksit
  ever_missed boolean not null default false,
  status text not null default 'active' check (status in ('active', 'default', 'closed')),
  created_at timestamptz not null default now(),
  closed_at timestamptz
);
create unique index loans_one_open on public.loans (user_id) where status in ('active', 'default');

create table public.bank_events (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  loan_id uuid references public.loans (id) on delete cascade,
  match_id uuid references public.matches (id) on delete set null,
  kind text not null check (kind in ('loan', 'interest', 'payment', 'missed', 'seize', 'closed', 'deposit', 'withdraw', 'deposit_interest')),
  amount numeric(14,2) not null default 0,
  note text,
  created_at timestamptz not null default now()
);
create index bank_events_user on public.bank_events (user_id, id desc);

-- ---------- Ayarlar ve hesaplar ----------
create or replace function private.bank_setting(p_key text) returns numeric
language sql stable security definer set search_path = public as $$
  select (value ->> p_key)::numeric from app_settings where key = 'bank';
$$;
create or replace function private.bank_enabled() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select (value ->> 'enabled')::boolean from app_settings where key = 'bank'), true);
$$;

create or replace function private.bank_account(p_user uuid) returns bank_accounts
language plpgsql security definer set search_path = public as $$
declare a bank_accounts;
begin
  insert into bank_accounts (user_id) values (p_user) on conflict (user_id) do nothing;
  select * into a from bank_accounts where user_id = p_user for update;
  return a;
end $$;

-- Kredi notu kademesi: faiz ve limit çarpanı (TypeScript'teki bank.ts ile aynı)
create or replace function private.bank_tier(p_score int, out tier text, out rate_mult numeric, out limit_mult numeric)
language sql immutable as $$
  select * from (values
    (case when p_score >= 800 then 'A' when p_score >= 650 then 'B' when p_score >= 500 then 'C' when p_score >= 350 then 'D' else 'E' end)
  ) t(x)
  cross join lateral (select
    case x when 'A' then 0.7 when 'B' then 0.85 when 'C' then 1 when 'D' then 1.4 else 2 end::numeric,
    case x when 'A' then 1.5 when 'B' then 1.2 when 'C' then 1 when 'D' then 0.6 else 0.3 end::numeric) m(r, l);
$$;

create or replace function private.bank_installment(p_principal numeric, p_rate numeric, p_term int) returns numeric
language sql immutable as $$
  select case when p_rate = 0 then ceil(p_principal / p_term * 100) / 100
    else ceil(p_principal * p_rate / (1 - power(1 + p_rate, -p_term)) * 100) / 100 end;
$$;

create or replace function private.add_score(p_user uuid, p_delta int) returns void
language sql security definer set search_path = public as $$
  update bank_accounts set credit_score = greatest(0, least(1000, credit_score + p_delta)), updated_at = now() where user_id = p_user;
$$;

-- Kişinin kredi teklifi
create or replace function public.bank_quote() returns jsonb
language plpgsql security definer set search_path = public as $$
declare me profiles; a bank_accounts; t record; v_assets numeric; v_limit numeric; v_rate numeric;
begin
  me := require_estate();
  a := private.bank_account(me.id);
  select * into t from private.bank_tier(a.credit_score);
  v_assets := coalesce((select sum(invested) from property_owners where user_id = me.id), 0)
            + coalesce((select sum(price) from sponsorships where user_id = me.id), 0);
  v_limit := floor((private.bank_setting('base_limit') + v_assets * 0.5) * t.limit_mult / 10) * 10;
  v_rate := round(private.bank_setting('loan_rate') * t.rate_mult, 5);
  return jsonb_build_object('score', a.credit_score, 'tier', t.tier, 'limit', v_limit, 'rate', v_rate,
    'deposit_rate', private.bank_setting('deposit_rate'), 'enabled', private.bank_enabled(), 'assets', v_assets);
end $$;

-- ---------- Kredi ----------
create or replace function public.take_loan(p_amount numeric, p_term int) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me profiles; q jsonb; v_inst numeric; l loans;
begin
  me := require_estate();
  if not private.bank_enabled() then raise exception 'Banka şu an kapalı' using errcode = 'P0001'; end if;
  perform private.bank_account(me.id);
  if exists (select 1 from loans where user_id = me.id and status in ('active', 'default')) then
    raise exception 'Önce mevcut krediyi kapatın' using errcode = 'P0001';
  end if;
  if p_term not in (10, 20, 30) then raise exception 'Vade 10, 20 veya 30 maç olabilir' using errcode = 'P0001'; end if;
  if p_amount is null or p_amount < 50 or p_amount <> round(p_amount, 2) then raise exception 'En az 50 coin kredi çekilebilir' using errcode = 'P0001'; end if;
  q := bank_quote();
  if p_amount > (q ->> 'limit')::numeric then raise exception 'Limitiniz %', (q ->> 'limit') using errcode = 'P0001'; end if;
  v_inst := private.bank_installment(p_amount, (q ->> 'rate')::numeric, p_term);
  insert into loans (user_id, principal, rate, term, installment, outstanding)
  values (me.id, p_amount, (q ->> 'rate')::numeric, p_term, v_inst, p_amount) returning * into l;
  perform ledger(me.id, p_amount, 'bank', null, null, 'Kredi: ' || p_term || ' maç vadeli');
  insert into bank_events (user_id, loan_id, kind, amount, note) values (me.id, l.id, 'loan', p_amount, p_term || ' maç, taksit ' || v_inst);
  return to_jsonb(l);
end $$;

create or replace function private.loan_pay(l loans, p_amount numeric, p_match uuid, p_note text) returns loans
language plpgsql security definer set search_path = public as $$
declare v numeric := least(p_amount, l.outstanding);
begin
  if v <= 0 then return l; end if;
  perform ledger(l.user_id, -v, 'bank', null, p_match, p_note);
  update loans set outstanding = outstanding - v, arrears = greatest(0, arrears - v), paid_total = paid_total + v
  where id = l.id returning * into l;
  insert into bank_events (user_id, loan_id, match_id, kind, amount, note) values (l.user_id, l.id, p_match, 'payment', v, p_note);
  if l.arrears = 0 and l.status = 'default' then
    update loans set status = 'active', missed = 0 where id = l.id returning * into l;
  end if;
  if l.outstanding = 0 then
    update loans set status = 'closed', closed_at = now(), arrears = 0 where id = l.id returning * into l;
    insert into bank_events (user_id, loan_id, match_id, kind, note) values (l.user_id, l.id, p_match, 'closed', 'Kredi kapandı');
    if not l.ever_missed then perform private.add_score(l.user_id, 25); end if;
  end if;
  return l;
end $$;

create or replace function public.repay_loan(p_amount numeric) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me profiles; l loans;
begin
  me := require_estate();
  select * into l from loans where user_id = me.id and status in ('active', 'default') for update;
  if l.id is null then raise exception 'Açık krediniz yok' using errcode = 'P0001'; end if;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then raise exception 'Geçerli bir tutar girin' using errcode = 'P0001'; end if;
  select * into me from profiles where id = me.id for update;
  if me.balance < least(p_amount, l.outstanding) then raise exception 'Yetersiz bakiye' using errcode = 'P0001'; end if;
  l := private.loan_pay(l, p_amount, null, 'Kredi ödemesi');
  return to_jsonb(l);
end $$;

-- ---------- Mevduat ----------
create or replace function private.require_not_default(p_user uuid) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if exists (select 1 from loans where user_id = p_user and status = 'default') then
    raise exception 'Kredi taksitlerin gecikmede. Önce Banka''dan gecikmiş borcu öde.' using errcode = 'P0001';
  end if;
end $$;

create or replace function public.bank_deposit(p_amount numeric) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me profiles; a bank_accounts;
begin
  me := require_estate();
  if not private.bank_enabled() then raise exception 'Banka şu an kapalı' using errcode = 'P0001'; end if;
  perform private.require_not_default(me.id);
  if p_amount is null or p_amount < 1 or p_amount <> round(p_amount, 2) then raise exception 'En az 1 coin yatırılabilir' using errcode = 'P0001'; end if;
  a := private.bank_account(me.id);
  perform ledger(me.id, -p_amount, 'bank', null, null, 'Mevduata yatırıldı');
  update bank_accounts set deposit = deposit + p_amount, updated_at = now() where user_id = me.id returning * into a;
  insert into bank_events (user_id, kind, amount) values (me.id, 'deposit', p_amount);
  return to_jsonb(a);
end $$;

create or replace function public.bank_withdraw(p_amount numeric) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me profiles; a bank_accounts;
begin
  me := require_estate();
  a := private.bank_account(me.id);
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then raise exception 'Geçerli bir tutar girin' using errcode = 'P0001'; end if;
  if p_amount > a.deposit then raise exception 'Mevduatta % coin var', a.deposit using errcode = 'P0001'; end if;
  update bank_accounts set deposit = deposit - p_amount, updated_at = now() where user_id = me.id returning * into a;
  perform ledger(me.id, p_amount, 'bank', null, null, 'Mevduattan çekildi');
  insert into bank_events (user_id, kind, amount) values (me.id, 'withdraw', p_amount);
  return to_jsonb(a);
end $$;

-- ---------- Transfer ----------
create or replace function public.transfer_coins(p_to uuid, p_amount numeric, p_note text default null) returns numeric
language plpgsql security definer set search_path = public as $$
declare me profiles; them profiles; v_debt numeric; v_dep numeric; v_note text := nullif(btrim(coalesce(p_note, '')), ''); nb numeric;
begin
  me := require_estate();
  perform private.require_not_default(me.id);
  if p_to = me.id then raise exception 'Kendinize gönderemezsiniz' using errcode = 'P0001'; end if;
  select * into them from profiles where id = p_to and status = 'active';
  if them.id is null then raise exception 'Kullanıcı bulunamadı' using errcode = 'P0001'; end if;
  if p_amount is null or p_amount < 1 or p_amount <> round(p_amount, 2) then raise exception 'En az 1 coin gönderilebilir' using errcode = 'P0001'; end if;
  if v_note is not null and char_length(v_note) > 80 then raise exception 'Not en fazla 80 karakter' using errcode = 'P0001'; end if;
  -- iki hesabı sabit sırayla kilitle (karşılıklı eşzamanlı transferde kilitlenme olmasın)
  perform 1 from profiles where id in (me.id, p_to) order by id for update;
  select * into me from profiles where id = me.id;
  if me.balance < p_amount then raise exception 'Yetersiz bakiye' using errcode = 'P0001'; end if;
  v_debt := coalesce((select outstanding from loans where user_id = me.id and status = 'active'), 0);
  v_dep := coalesce((select deposit from bank_accounts where user_id = me.id), 0);
  if v_debt > 0 and me.balance + v_dep - p_amount < v_debt then
    raise exception 'Kredi borcun var: gönderdikten sonra en az % coin (bakiye + mevduat) kalmalı', v_debt using errcode = 'P0001';
  end if;
  nb := ledger(me.id, -p_amount, 'transfer', null, null, them.display_name || ' adlı kişiye gönderildi' || coalesce(': ' || v_note, ''));
  perform ledger(them.id, p_amount, 'transfer', null, null, me.display_name || ' gönderdi' || coalesce(': ' || v_note, ''));
  return nb;
end $$;

-- ---------- Her onaylı maçta ----------
create or replace function private.bank_seize_one(p_user uuid, p_match uuid) returns numeric
language plpgsql security definer set search_path = public as $$
declare o record; s record; v numeric;
begin
  select po.*, p.name into o from property_owners po join properties p on p.id = po.property_id
  where po.user_id = p_user order by po.invested, p.sort limit 1;
  if o.property_id is not null then
    v := round(o.invested * 0.7, 2);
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

create or replace function private.bank_on_match(p_match uuid) returns void
language plpgsql security definer set search_path = public as $$
declare a record; l loans; v_int numeric; v_reg numeric; v_due numeric; v_bal numeric; v_from_dep numeric; v_pay numeric; v_drate numeric;
begin
  -- mevduat faizi
  v_drate := coalesce(private.bank_setting('deposit_rate'), 0);
  for a in select * from bank_accounts where deposit > 0 for update loop
    v_int := round(a.deposit * v_drate, 2);
    if v_int > 0 then
      update bank_accounts set deposit = deposit + v_int, deposit_interest = deposit_interest + v_int, updated_at = now() where user_id = a.user_id;
      insert into bank_events (user_id, match_id, kind, amount) values (a.user_id, p_match, 'deposit_interest', v_int);
    end if;
  end loop;

  -- kredi faizi ve taksit
  for l in select * from loans where status in ('active', 'default') order by created_at for update loop
    v_int := round(l.outstanding * l.rate, 2);
    v_reg := case when l.matches < l.term then least(l.installment, l.outstanding + v_int - l.arrears)
                  else l.outstanding + v_int - l.arrears end;
    update loans set outstanding = outstanding + v_int, interest_total = interest_total + v_int, matches = matches + 1,
                     arrears = arrears + greatest(v_reg, 0)
    where id = l.id returning * into l;
    if v_int > 0 then insert into bank_events (user_id, loan_id, match_id, kind, amount) values (l.user_id, l.id, p_match, 'interest', v_int); end if;
    v_due := l.arrears;

    -- bakiye yetmezse mevduattan
    select balance into v_bal from profiles where id = l.user_id for update;
    if v_bal < v_due then
      select least(deposit, v_due - v_bal) into v_from_dep from bank_accounts where user_id = l.user_id;
      if coalesce(v_from_dep, 0) > 0 then
        update bank_accounts set deposit = deposit - v_from_dep where user_id = l.user_id;
        perform ledger(l.user_id, v_from_dep, 'bank', null, p_match, 'Taksit için mevduattan alındı');
        insert into bank_events (user_id, loan_id, match_id, kind, amount, note) values (l.user_id, l.id, p_match, 'withdraw', v_from_dep, 'Taksit için');
        v_bal := v_bal + v_from_dep;
      end if;
    end if;
    v_pay := least(v_due, v_bal);
    if v_pay > 0 then l := private.loan_pay(l, v_pay, p_match, 'Kredi taksiti'); end if;
    continue when l.status = 'closed';

    if l.arrears > 0 then
      update loans set missed = missed + 1, ever_missed = true where id = l.id returning * into l;
      perform private.add_score(l.user_id, -40);
      insert into bank_events (user_id, loan_id, match_id, kind, amount, note) values (l.user_id, l.id, p_match, 'missed', l.arrears, 'Taksit ödenemedi');
      if l.missed >= 3 then
        if l.status <> 'default' then perform private.add_score(l.user_id, -100); end if;
        update loans set status = 'default' where id = l.id returning * into l;
        -- el koyma: gecikme kapanana kadar en ucuz varlıktan başlayarak sat
        while l.arrears > 0 loop
          v_pay := private.bank_seize_one(l.user_id, p_match);
          exit when v_pay = 0;
          l := private.loan_pay(l, least(l.arrears, v_pay), p_match, 'Kredi taksiti (el konulan varlıktan)');
        end loop;
      end if;
    elsif v_reg > 0 then
      update loans set missed = 0 where id = l.id;
      perform private.add_score(l.user_id, 4);
    end if;
  end loop;
end $$;

-- Temerrütteki kişi kupon, emlak ve sponsorluk alamaz
create or replace function private.block_if_default() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    -- sadece geliştirme (kademe artışı) engellenir
    if (to_jsonb(new) ->> 'level')::int <= (to_jsonb(old) ->> 'level')::int then return new; end if;
  end if;
  perform private.require_not_default(new.user_id);
  return new;
end $$;
create trigger bets_block_default before insert on public.bets for each row execute function private.block_if_default();
create trigger sports_block_default before insert on public.sports_coupons for each row execute function private.block_if_default();
create trigger owners_block_default before insert or update on public.property_owners for each row execute function private.block_if_default();
create trigger sponsors_block_default before insert on public.sponsorships for each row execute function private.block_if_default();

-- Onay: ödüller, kira, rekorlar, kuponlar, en son banka (o maçta kazanılan para taksite yetişsin)
create or replace function public.approve_match(p_match uuid, p_void_bets boolean default false, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare m matches; f record; s selections; b bets; v_res text; v_pay numeric;
begin
  perform require_admin();
  select * into m from matches where id = p_match for update;
  if m.id is null then raise exception 'Maç bulunamadı' using errcode = 'P0001'; end if;
  if m.status not in ('review', 'pending') then raise exception 'Bu maç onaylanamaz (%)', m.status using errcode = 'P0001'; end if;
  update matches set status = 'approved', decided_at = now(), decided_by = auth.uid(), bets_voided = p_void_bets,
    decision_note = p_note, submitted_at = coalesce(submitted_at, now()), version = version + 1 where id = p_match;
  perform pay_match_rewards(p_match);
  perform pay_estate(p_match);
  perform private.check_achievements(p_match, true);
  if p_void_bets then
    update selections set result = 'void' where match_id = p_match;
    perform refund_match_bets(p_match, 'Bahisler admin tarafından iade edildi');
  else
    select * into f from match_facts(p_match);
    for s in select * from selections where match_id = p_match loop
      update selections set result = settle_rule(s.rule, f.goals_a, f.goals_b, f.ht_a, f.ht_b, f.first_scorer, p_match)
      where id = s.id;
    end loop;
    for b in select * from bets where match_id = p_match and status = 'open' order by created_at for update loop
      select result into v_res from selections where id = b.selection_id;
      if v_res = 'won' then
        v_pay := round(b.stake * b.odds, 2);
        update bets set status = 'won', payout = v_pay, settled_at = now() where id = b.id;
        perform ledger(b.user_id, v_pay, 'payout', b.id, p_match, 'Kazanan kupon');
      elsif v_res = 'void' then
        update bets set status = 'void', payout = b.stake, settled_at = now() where id = b.id;
        perform ledger(b.user_id, b.stake, 'refund', b.id, p_match, 'Bahis iade (sonuç oluşmadı)');
      else
        update bets set status = 'lost', payout = 0, settled_at = now() where id = b.id;
      end if;
    end loop;
  end if;
  perform private.bank_on_match(p_match);
end $$;

-- ---------- Admin ----------
create or replace function public.admin_set_bank(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  perform require_admin();
  select value into v from app_settings where key = 'bank';
  v := coalesce(v, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
    'enabled', (p ->> 'enabled')::boolean,
    'loan_rate', (p ->> 'loan_rate')::numeric,
    'deposit_rate', (p ->> 'deposit_rate')::numeric,
    'base_limit', (p ->> 'base_limit')::numeric));
  if (v ->> 'loan_rate')::numeric not between 0 and 0.1 then raise exception 'Kredi faizi maç başı %%0 ile %%10 arasında olmalı' using errcode = 'P0001'; end if;
  if (v ->> 'deposit_rate')::numeric not between 0 and 0.02 then raise exception 'Mevduat faizi maç başı %%0 ile %%2 arasında olmalı' using errcode = 'P0001'; end if;
  if (v ->> 'base_limit')::numeric not between 0 and 100000 then raise exception 'Taban limit 0 ile 100.000 arasında olmalı' using errcode = 'P0001'; end if;
  update app_settings set value = v where key = 'bank';
end $$;

create or replace function public.admin_house_stats() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb;
begin
  perform require_admin();
  select jsonb_build_object(
    'staked', coalesce(sum(stake) filter (where status in ('won', 'lost')), 0),
    'paid', coalesce(sum(payout) filter (where status = 'won'), 0),
    'open_stake', coalesce(sum(stake) filter (where status = 'open'), 0),
    'bets', count(*) filter (where status <> 'cancelled'),
    'coins_in_play', (select coalesce(sum(balance), 0) from profiles where status = 'active'),
    'loans_outstanding', (select coalesce(sum(outstanding), 0) from loans where status in ('active', 'default')),
    'loans_default', (select coalesce(sum(outstanding), 0) from loans where status = 'default'),
    'loan_interest', (select coalesce(sum(interest_total), 0) from loans),
    'deposits', (select coalesce(sum(deposit), 0) from bank_accounts),
    'deposit_interest', (select coalesce(sum(deposit_interest), 0) from bank_accounts)
  ) into r from bets;
  return r;
end $$;

-- Sıralama: net varlık (bakiye + mevduat − kredi borcu) ve temerrüt rozeti
drop function if exists public.get_leaderboard();
create function public.get_leaderboard()
returns table (user_id uuid, display_name text, balance numeric, bets_total int, bets_won int, bets_settled int,
               staked numeric, returned numeric, profit numeric, biggest_win numeric, best_odds numeric,
               net_worth numeric, in_default boolean)
language sql stable security definer set search_path = public as $$
  select p.id, p.display_name, p.balance,
    count(b.id)::int,
    count(b.id) filter (where b.status = 'won')::int,
    count(b.id) filter (where b.status in ('won', 'lost'))::int,
    coalesce(sum(b.stake) filter (where b.status in ('won', 'lost')), 0),
    coalesce(sum(b.payout) filter (where b.status = 'won'), 0),
    coalesce(sum(b.payout) filter (where b.status = 'won'), 0) - coalesce(sum(b.stake) filter (where b.status in ('won', 'lost')), 0),
    coalesce(max(b.payout - b.stake) filter (where b.status = 'won'), 0),
    coalesce(max(b.odds) filter (where b.status = 'won'), 0),
    p.balance + coalesce((select deposit from bank_accounts a where a.user_id = p.id), 0)
      - coalesce((select sum(outstanding) from loans l where l.user_id = p.id and l.status in ('active', 'default')), 0),
    exists (select 1 from loans l where l.user_id = p.id and l.status = 'default')
  from profiles p left join bets b on b.user_id = p.id
  where p.status = 'active' and is_active()
    and (private.my_visibility() <> 'none' or p.id = auth.uid())
  group by p.id
  order by p.balance desc;
$$;

-- ---------- Yetkiler ----------
alter table public.bank_accounts enable row level security;
alter table public.loans enable row level security;
alter table public.bank_events enable row level security;
create policy bank_accounts_read on public.bank_accounts for select to authenticated using (user_id = auth.uid() or is_admin());
create policy loans_read on public.loans for select to authenticated using (user_id = auth.uid() or is_admin());
create policy bank_events_read on public.bank_events for select to authenticated using (user_id = auth.uid() or is_admin());
revoke all on public.bank_accounts, public.loans, public.bank_events from anon, authenticated;
grant select on public.bank_accounts, public.loans, public.bank_events to authenticated;
grant all on public.bank_accounts, public.loans, public.bank_events to service_role;

revoke execute on function private.bank_setting(text), private.bank_enabled(), private.bank_account(uuid), private.add_score(uuid, int),
  private.loan_pay(loans, numeric, uuid, text), private.require_not_default(uuid), private.bank_seize_one(uuid, uuid),
  private.bank_on_match(uuid), private.bank_installment(numeric, numeric, int), private.bank_tier(int) from public, anon, authenticated;
revoke execute on function public.bank_quote(), public.take_loan(numeric, int), public.repay_loan(numeric), public.bank_deposit(numeric),
  public.bank_withdraw(numeric), public.transfer_coins(uuid, numeric, text), public.admin_set_bank(jsonb), public.get_leaderboard() from public, anon;
grant execute on function public.bank_quote(), public.take_loan(numeric, int), public.repay_loan(numeric), public.bank_deposit(numeric),
  public.bank_withdraw(numeric), public.transfer_coins(uuid, numeric, text), public.admin_set_bank(jsonb), public.get_leaderboard() to authenticated;

alter publication supabase_realtime add table public.loans, public.bank_accounts;
