-- =====================================================================
-- EMLAK: coinle mülk alınır; onaylanan her maçta mülk sahiplerine kira ödenir.
-- Kurallar (Monopoly'den):
--  * Her mülkün tek sahibi olur; kişi başı en fazla 4 mülk.
--  * Bir renk grubunun tamamına sahip olana o gruptaki kiralar ×1,5.
--  * Geliştirme: 3 seviye (çay ocağı → langırt masası → turnuva salonu); kira ×1,6 / ×2,3 / ×3,2.
--    Seviye bedeli: mülk fiyatının %50, %75, %100'ü.
--  * Bankaya satış: harcanan toplamın (fiyat + geliştirmeler) %70'i.
--  * Oyuncu sponsorluğu: her oyuncunun tek sponsoru; kişi başı en fazla 2. Fiyat 3000.
--    Sponsor, oyuncusunun her galibiyetinde 60, beraberliğinde 20 coin alır.
--  * Admin, tüm kiralar için çarpan belirleyebilir (coin enflasyonunu dengelemek için).
--  * "Maçları hiç görmez" ayarlı kullanıcılar emlak alamaz ve kira almaz.
-- =====================================================================

alter table public.transactions drop constraint if exists transactions_kind_check;
alter table public.transactions add constraint transactions_kind_check
  check (kind in ('signup', 'bet', 'payout', 'refund', 'admin', 'reward', 'property', 'rent', 'sponsor'));

create table public.properties (
  id text primary key,
  name text not null,
  grp text not null,
  grp_name text not null,
  color text not null,
  price numeric(14, 2) not null check (price > 0),
  base_rent numeric(14, 2) not null check (base_rent > 0),
  sort integer not null
);

insert into public.properties (id, name, grp, grp_name, color, price, base_rent, sort) values
  ('otopark',       'Otopark',         'kahve',   'Bahçe',          '#8b5e3c', 1500,  15, 1),
  ('sigara',        'Sigara Alanı',    'kahve',   'Bahçe',          '#8b5e3c', 1750,  18, 2),
  ('cay_ocagi',     'Çay Ocağı',       'mavi',    'Mutfak katı',    '#38bdf8', 2500,  25, 3),
  ('mutfak',        'Mutfak',          'mavi',    'Mutfak katı',    '#38bdf8', 2750,  28, 4),
  ('yemekhane',     'Yemekhane',       'mavi',    'Mutfak katı',    '#38bdf8', 3000,  31, 5),
  ('arsiv',         'Arşiv',           'turuncu', 'Ofis katı',      '#fb923c', 4000,  42, 6),
  ('muhasebe',      'Muhasebe',        'turuncu', 'Ofis katı',      '#fb923c', 4500,  48, 7),
  ('ik',            'İnsan Kaynakları','turuncu', 'Ofis katı',      '#fb923c', 5000,  54, 8),
  ('toplanti',      'Toplantı Odası',  'kirmizi', 'Yönetim katı',   '#f43f5e', 7000,  78, 9),
  ('egitim',        'Eğitim Salonu',   'kirmizi', 'Yönetim katı',   '#f43f5e', 7500,  84, 10),
  ('mudur',         'Müdür Odası',     'lacivert','Çatı katı',      '#818cf8', 10000, 115, 11),
  ('patron',        'Patron Odası',    'lacivert','Çatı katı',      '#818cf8', 12500, 145, 12);

create table public.property_owners (
  property_id text primary key references public.properties (id),
  user_id uuid not null references public.profiles (id) on delete cascade,
  level smallint not null default 0 check (level between 0 and 3),
  invested numeric(14, 2) not null,
  bought_at timestamptz not null default now()
);
create index property_owners_user_idx on public.property_owners (user_id);

create table public.sponsorships (
  player_id uuid primary key references public.players (id),
  user_id uuid not null references public.profiles (id) on delete cascade,
  price numeric(14, 2) not null,
  bought_at timestamptz not null default now()
);
create index sponsorships_user_idx on public.sponsorships (user_id);

create table public.app_settings (
  key text primary key,
  value jsonb not null
);
insert into public.app_settings (key, value) values ('rent_multiplier', '1'::jsonb);

-- Kiranın tek tanımı (arayüzdeki hesap bununla aynı; testler karşılaştırır)
create or replace function public.estate_rent(p_property text, p_level int, p_group_complete boolean, p_mult numeric)
returns numeric language sql stable as $$
  select round(p.base_rent
    * (array[1, 1.6, 2.3, 3.2])[p_level + 1]
    * case when p_group_complete then 1.5 else 1 end
    * p_mult, 2)
  from properties p where p.id = p_property;
$$;

create or replace function public.rent_multiplier() returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce((select (value #>> '{}')::numeric from app_settings where key = 'rent_multiplier'), 1);
$$;

create or replace function public.require_estate() returns profiles
language plpgsql stable security definer set search_path = public as $$
declare p profiles;
begin
  p := require_active();
  if private.my_visibility() = 'none' then raise exception 'Bu bölüm kullanılamıyor' using errcode = 'P0001'; end if;
  return p;
end $$;

create or replace function public.buy_property(p_property text) returns numeric
language plpgsql security definer set search_path = public as $$
declare me profiles; pr properties; nb numeric;
begin
  me := require_estate();
  select * into pr from properties where id = p_property;
  if pr.id is null then raise exception 'Mülk bulunamadı' using errcode = 'P0001'; end if;
  select * into me from profiles where id = me.id for update;
  if me.balance < pr.price then raise exception 'Yetersiz bakiye' using errcode = 'P0001'; end if;
  if (select count(*) from property_owners where user_id = me.id) >= 4 then
    raise exception 'En fazla 4 mülkün olabilir' using errcode = 'P0001';
  end if;
  begin
    insert into property_owners (property_id, user_id, invested) values (pr.id, me.id, pr.price);
  exception when unique_violation then
    raise exception 'Bu mülkün zaten bir sahibi var' using errcode = 'P0001';
  end;
  nb := ledger(me.id, -pr.price, 'property', null, null, 'Mülk alındı: ' || pr.name);
  return nb;
end $$;

create or replace function public.upgrade_property(p_property text) returns numeric
language plpgsql security definer set search_path = public as $$
declare me profiles; o property_owners; pr properties; v_cost numeric; nb numeric;
begin
  me := require_estate();
  perform 1 from profiles where id = me.id for update;
  select * into o from property_owners where property_id = p_property and user_id = me.id for update;
  if o.property_id is null then raise exception 'Bu mülk senin değil' using errcode = 'P0001'; end if;
  if o.level >= 3 then raise exception 'Mülk en üst seviyede' using errcode = 'P0001'; end if;
  select * into pr from properties where id = p_property;
  v_cost := round(pr.price * (array[0.5, 0.75, 1.0])[o.level + 1], 2);
  if (select balance from profiles where id = me.id) < v_cost then raise exception 'Yetersiz bakiye' using errcode = 'P0001'; end if;
  update property_owners set level = level + 1, invested = invested + v_cost where property_id = p_property;
  nb := ledger(me.id, -v_cost, 'property', null, null,
    pr.name || ' geliştirildi: ' || (array['Çay ocağı', 'Langırt masası', 'Turnuva salonu'])[o.level + 1]);
  return nb;
end $$;

create or replace function public.sell_property(p_property text) returns numeric
language plpgsql security definer set search_path = public as $$
declare me profiles; o property_owners; pr properties; v_back numeric;
begin
  me := require_active();
  perform 1 from profiles where id = me.id for update;
  select * into o from property_owners where property_id = p_property and user_id = me.id for update;
  if o.property_id is null then raise exception 'Bu mülk senin değil' using errcode = 'P0001'; end if;
  select * into pr from properties where id = p_property;
  v_back := round(o.invested * 0.7, 2);
  delete from property_owners where property_id = p_property;
  return ledger(me.id, v_back, 'property', null, null, 'Mülk bankaya satıldı: ' || pr.name);
end $$;

create or replace function public.buy_sponsorship(p_player uuid) returns numeric
language plpgsql security definer set search_path = public as $$
declare me profiles; pl players;
begin
  me := require_estate();
  select * into pl from players where id = p_player and active;
  if pl.id is null then raise exception 'Oyuncu bulunamadı' using errcode = 'P0001'; end if;
  select * into me from profiles where id = me.id for update;
  if me.balance < 3000 then raise exception 'Yetersiz bakiye' using errcode = 'P0001'; end if;
  if (select count(*) from sponsorships where user_id = me.id) >= 2 then
    raise exception 'En fazla 2 oyuncuya sponsor olabilirsin' using errcode = 'P0001';
  end if;
  begin
    insert into sponsorships (player_id, user_id, price) values (pl.id, me.id, 3000);
  exception when unique_violation then
    raise exception 'Bu oyuncunun zaten bir sponsoru var' using errcode = 'P0001';
  end;
  return ledger(me.id, -3000, 'sponsor', null, null, 'Sponsor olundu: ' || pl.name);
end $$;

create or replace function public.sell_sponsorship(p_player uuid) returns numeric
language plpgsql security definer set search_path = public as $$
declare me profiles; s sponsorships; pl players;
begin
  me := require_active();
  perform 1 from profiles where id = me.id for update;
  select * into s from sponsorships where player_id = p_player and user_id = me.id for update;
  if s.player_id is null then raise exception 'Bu sponsorluk senin değil' using errcode = 'P0001'; end if;
  select * into pl from players where id = p_player;
  delete from sponsorships where player_id = p_player;
  return ledger(me.id, round(s.price * 0.7, 2), 'sponsor', null, null, 'Sponsorluk bırakıldı: ' || pl.name);
end $$;

-- Onaylanan maç başına kira ve sponsor gelirleri
create or replace function public.pay_estate(p_match uuid) returns void
language plpgsql security definer set search_path = public as $$
declare m matches; f record; w text; r record; v_mult numeric := rent_multiplier(); v_amt numeric; v_team text;
begin
  select * into m from matches where id = p_match;
  -- kira: kullanıcı başına tek hareket
  for r in
    select o.user_id, sum(estate_rent(o.property_id, o.level,
             (select count(*) from properties p2 where p2.grp = p.grp)
               = (select count(*) from property_owners o2 join properties p3 on p3.id = o2.property_id
                  where p3.grp = p.grp and o2.user_id = o.user_id),
             v_mult)) as amount,
           count(*) as n
    from property_owners o
    join properties p on p.id = o.property_id
    join profiles u on u.id = o.user_id and u.status = 'active'
    left join profile_settings st on st.user_id = o.user_id
    where coalesce(st.visibility, 'full') <> 'none' or u.is_admin
    group by o.user_id
  loop
    if r.amount > 0 then
      perform ledger(r.user_id, r.amount, 'rent', null, p_match, 'Emlak kirası (' || r.n || ' mülk)');
    end if;
  end loop;
  -- sponsorluk: oyuncusu kazanırsa 60, berabere kalırsa 20
  select * into f from match_facts(p_match);
  w := case when f.goals_a > f.goals_b then 'A' when f.goals_a < f.goals_b then 'B' else 'D' end;
  for r in
    select s.user_id, s.player_id, pl.name
    from sponsorships s
    join players pl on pl.id = s.player_id
    join profiles u on u.id = s.user_id and u.status = 'active'
    left join profile_settings st on st.user_id = s.user_id
    where s.player_id in (m.a_f, m.a_k, m.b_f, m.b_k)
      and (coalesce(st.visibility, 'full') <> 'none' or u.is_admin)
  loop
    v_team := case when r.player_id in (m.a_f, m.a_k) then 'A' else 'B' end;
    v_amt := case when w = 'D' then 20 when w = v_team then 60 else 0 end;
    v_amt := round(v_amt * v_mult, 2);
    if v_amt > 0 then
      perform ledger(r.user_id, v_amt, 'sponsor', null, p_match,
        'Sponsor geliri: ' || r.name || case when w = 'D' then ' berabere kaldı' else ' kazandı' end);
    end if;
  end loop;
end $$;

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
  if p_void_bets then
    update selections set result = 'void' where match_id = p_match;
    perform refund_match_bets(p_match, 'Bahisler admin tarafından iade edildi');
    return;
  end if;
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
end $$;

create or replace function public.admin_set_rent_multiplier(p_value numeric) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_admin();
  if p_value is null or p_value < 0 or p_value > 5 then raise exception 'Çarpan 0 ile 5 arasında olmalı' using errcode = 'P0001'; end if;
  insert into app_settings (key, value) values ('rent_multiplier', to_jsonb(p_value))
  on conflict (key) do update set value = excluded.value;
end $$;

-- "Maçları hiç görmez" ayarlı kişiler emlak bölümünü göremez
create or replace function public.my_access() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'can_create_match', coalesce(private.my_visibility() = 'full', false),
    'can_see_estate', coalesce(private.my_visibility() <> 'none', false));
$$;

alter table public.properties enable row level security;
alter table public.property_owners enable row level security;
alter table public.sponsorships enable row level security;
alter table public.app_settings enable row level security;
create policy properties_read on public.properties for select to authenticated using (is_active() and private.my_visibility() <> 'none');
create policy owners_read on public.property_owners for select to authenticated using (is_active() and private.my_visibility() <> 'none');
create policy sponsorships_read on public.sponsorships for select to authenticated using (is_active() and private.my_visibility() <> 'none');
create policy settings_read on public.app_settings for select to authenticated using (is_active() and private.my_visibility() <> 'none');
revoke all on public.properties, public.property_owners, public.sponsorships, public.app_settings from anon, authenticated;
grant select on public.properties, public.property_owners, public.sponsorships, public.app_settings to authenticated;
grant select on public.properties, public.property_owners, public.sponsorships, public.app_settings to service_role;

revoke execute on function public.estate_rent(text, int, boolean, numeric), public.rent_multiplier(), public.require_estate(),
  public.pay_estate(uuid) from public, anon, authenticated;
revoke execute on function public.buy_property(text), public.upgrade_property(text), public.sell_property(text),
  public.buy_sponsorship(uuid), public.sell_sponsorship(uuid), public.admin_set_rent_multiplier(numeric) from public, anon;
grant execute on function public.buy_property(text), public.upgrade_property(text), public.sell_property(text),
  public.buy_sponsorship(uuid), public.sell_sponsorship(uuid), public.admin_set_rent_multiplier(numeric) to authenticated;

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.property_owners, public.sponsorships;
  end if;
end $$;
