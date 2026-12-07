-- Emlak genişlemesi: çatı katının üstüne 8 yeni kat (24 mülk, toplam 36).
-- İlk yeni kat Patron Odası'nın iki katından başlar, her kat bir öncekinin 1,35 katı.
-- Kat (grup) tamamlama ödülü: bir katın bütün mülklerine ilk kez sahip olan kişi, o katın toplam
-- fiyatının %10'unu bir kerelik alır (kira ×1,5 bonusu ayrıca sürer).
-- Tapu: mülk sahibi mülkünü belli bir kişiye ya da herkese, istediği fiyata satışa çıkarır; alıcı kabul eder.

insert into public.properties (id, name, grp, grp_name, color, price, base_rent, sort) values
('teras_kafe','Teras Kafe','teras','Teras','#22c55e',25000,300,13),
('seyir_terasi','Seyir Terası','teras','Teras','#22c55e',28500,342,14),
('cati_bahcesi','Çatı Bahçesi','teras','Teras','#22c55e',32500,390,15),
('heliport','Heliport','helipad','Helikopter Pisti','#eab308',34000,408,16),
('kontrol_kulesi','Kontrol Kulesi','helipad','Helikopter Pisti','#eab308',39000,468,17),
('hangar','Helikopter Hangarı','helipad','Helikopter Pisti','#eab308',44000,528,18),
('gokyuzu_bari','Gökyüzü Barı','lounge','Gökyüzü Salonu','#f472b6',45500,546,19),
('cam_teras','Cam Seyir Odası','lounge','Gökyüzü Salonu','#f472b6',52500,630,20),
('vip_salon','VIP Salonu','lounge','Gökyüzü Salonu','#f472b6',59000,708,21),
('saat_kulesi','Saat Kulesi','kule','Kule','#a855f7',61500,738,22),
('radyo_kulesi','Radyo Kulesi','kule','Kule','#a855f7',70500,846,23),
('gozlem_kulesi','Gözlem Kulesi','kule','Kule','#a855f7',80000,960,24),
('bulut_ofis','Bulut Ofisi','bulut','Bulutlar','#e2e8f0',83000,996,25),
('zeplin','Zeplin İskelesi','bulut','Bulutlar','#e2e8f0',95500,1146,26),
('balon','Sıcak Hava Balonu','bulut','Bulutlar','#e2e8f0',108000,1296,27),
('uzay_asansoru','Uzay Asansörü','yorunge','Yörünge','#14b8a6',112000,1344,28),
('uydu','Uydu İstasyonu','yorunge','Yörünge','#14b8a6',129000,1548,29),
('yorunge_oteli','Yörünge Oteli','yorunge','Yörünge','#14b8a6',145500,1746,30),
('ay_kolonisi','Ay Kolonisi','ay','Ay Üssü','#94a3b8',151500,1818,31),
('ay_madeni','Ay Madeni','ay','Ay Üssü','#94a3b8',174000,2088,32),
('krater_ofis','Krater Ofisi','ay','Ay Üssü','#94a3b8',196500,2358,33),
('mars_kubbesi','Mars Kubbesi','mars','Mars','#ef4444',204500,2454,34),
('kizil_langirt','Kızıl Langırt Kulübü','mars','Mars','#ef4444',235000,2820,35),
('mars_merkez','Mars Genel Merkezi','mars','Mars','#ef4444',265500,3186,36)
on conflict (id) do nothing;

-- ---------- Kat tamamlama ödülü ----------
create table public.group_bonuses (
  user_id uuid not null references public.profiles (id) on delete cascade,
  grp text not null,
  amount numeric(12,2) not null,
  created_at timestamptz not null default now(),
  primary key (user_id, grp)
);
alter table public.group_bonuses enable row level security;
create policy group_bonuses_read on public.group_bonuses for select to authenticated using (is_active() and private.my_visibility() <> 'none');
revoke all on public.group_bonuses from anon, authenticated;
grant select on public.group_bonuses to authenticated;
grant all on public.group_bonuses to service_role;

create or replace function private.group_bonus_rate() returns numeric language sql immutable as $$ select 0.10::numeric $$;

create or replace function private.check_group_bonus(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare g record; v numeric;
begin
  for g in
    select p.grp, min(p.grp_name) grp_name, sum(p.price) total
    from properties p
    group by p.grp
    having bool_and(exists (select 1 from property_owners o where o.property_id = p.id and o.user_id = p_user))
  loop
    continue when exists (select 1 from group_bonuses where user_id = p_user and grp = g.grp);
    v := round(g.total * private.group_bonus_rate(), 2);
    insert into group_bonuses (user_id, grp, amount) values (p_user, g.grp, v);
    perform ledger(p_user, v, 'property', null, null, 'Kat tamamlama ödülü: ' || g.grp_name);
  end loop;
end $$;

create or replace function private.on_owner_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform private.check_group_bonus(new.user_id);
  -- sahibi değişen mülkün eski satış teklifleri geçersiz
  if tg_op = 'UPDATE' and new.user_id is distinct from old.user_id then
    update property_offers set status = 'cancelled', decided_at = now() where property_id = new.property_id and status = 'open' and seller <> new.user_id;
  end if;
  return new;
end $$;

-- ---------- Tapu: kişiler arası satış ----------
create table public.property_offers (
  id uuid primary key default gen_random_uuid(),
  property_id text not null references public.properties (id),
  seller uuid not null references public.profiles (id) on delete cascade,
  buyer uuid references public.profiles (id) on delete cascade,  -- boşsa herkese açık
  price numeric(12,2) not null check (price >= 1),
  status text not null default 'open' check (status in ('open', 'accepted', 'cancelled', 'declined')),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid
);
create unique index property_offers_one_open on public.property_offers (property_id) where status = 'open';
create index property_offers_buyer on public.property_offers (buyer) where status = 'open';
alter table public.property_offers enable row level security;
-- herkese açık teklifleri herkes; özel teklifleri satıcı ve alıcı görür
create policy property_offers_read on public.property_offers for select to authenticated
  using (is_active() and private.my_visibility() <> 'none' and (buyer is null or buyer = auth.uid() or seller = auth.uid()));
revoke all on public.property_offers from anon, authenticated;
grant select on public.property_offers to authenticated;
grant all on public.property_offers to service_role;

create trigger owners_change after insert or update of user_id on public.property_owners
  for each row execute function private.on_owner_change();

-- bankaya satılan / el konulan mülkün teklifleri de kapanır
create or replace function private.on_owner_delete() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update property_offers set status = 'cancelled', decided_at = now() where property_id = old.property_id and status = 'open';
  return old;
end $$;
create trigger owners_delete after delete on public.property_owners for each row execute function private.on_owner_delete();

create or replace function public.offer_property(p_property text, p_buyer uuid, p_price numeric) returns uuid
language plpgsql security definer set search_path = public as $$
declare me profiles; o property_owners; v_id uuid;
begin
  me := require_estate();
  select * into o from property_owners where property_id = p_property for update;
  if o.user_id is distinct from me.id then raise exception 'Bu mülk senin değil' using errcode = 'P0001'; end if;
  if p_price is null or p_price < 1 or p_price <> round(p_price, 2) then raise exception 'Geçerli bir fiyat girin' using errcode = 'P0001'; end if;
  if p_buyer = me.id then raise exception 'Kendine satamazsın' using errcode = 'P0001'; end if;
  if p_buyer is not null and not exists (select 1 from profiles where id = p_buyer and status = 'active') then
    raise exception 'Kullanıcı bulunamadı' using errcode = 'P0001';
  end if;
  update property_offers set status = 'cancelled', decided_at = now(), decided_by = me.id where property_id = p_property and status = 'open';
  insert into property_offers (property_id, seller, buyer, price) values (p_property, me.id, p_buyer, p_price) returning id into v_id;
  return v_id;
end $$;

create or replace function public.cancel_offer(p_offer uuid) returns void
language plpgsql security definer set search_path = public as $$
declare me profiles; f property_offers;
begin
  me := require_estate();
  select * into f from property_offers where id = p_offer for update;
  if f.id is null or f.status <> 'open' then raise exception 'Teklif bulunamadı' using errcode = 'P0001'; end if;
  if f.seller = me.id then
    update property_offers set status = 'cancelled', decided_at = now(), decided_by = me.id where id = p_offer;
  elsif f.buyer = me.id then
    update property_offers set status = 'declined', decided_at = now(), decided_by = me.id where id = p_offer;
  else
    raise exception 'Bu teklif sana ait değil' using errcode = 'P0001';
  end if;
end $$;

create or replace function public.accept_offer(p_offer uuid, p_price numeric) returns numeric
language plpgsql security definer set search_path = public as $$
declare me profiles; seller profiles; f property_offers; o property_owners; pr properties; nb numeric;
begin
  me := require_estate();
  perform private.require_not_default(me.id);
  select * into f from property_offers where id = p_offer for update;
  if f.id is null or f.status <> 'open' then raise exception 'Bu teklif artık geçerli değil' using errcode = 'P0001'; end if;
  if f.seller = me.id then raise exception 'Kendi teklifini kabul edemezsin' using errcode = 'P0001'; end if;
  if f.buyer is not null and f.buyer <> me.id then raise exception 'Bu teklif sana yapılmadı' using errcode = 'P0001'; end if;
  if f.price is distinct from p_price then raise exception 'Fiyat değişti, teklifi kontrol edin' using errcode = 'P0001'; end if;
  select * into o from property_owners where property_id = f.property_id for update;
  if o.user_id is distinct from f.seller then
    update property_offers set status = 'cancelled', decided_at = now() where id = f.id;
    raise exception 'Satıcı bu mülkü artık elinde tutmuyor' using errcode = 'P0001';
  end if;
  select * into pr from properties where id = f.property_id;
  if (select count(*) from property_owners where user_id = me.id) >= 4 then raise exception 'En fazla 4 mülkün olabilir' using errcode = 'P0001'; end if;
  -- iki hesabı sabit sırayla kilitle
  perform 1 from profiles where id in (me.id, f.seller) order by id for update;
  select * into me from profiles where id = me.id;
  select * into seller from profiles where id = f.seller;
  if me.balance < f.price then raise exception 'Yetersiz bakiye' using errcode = 'P0001'; end if;
  update property_offers set status = 'accepted', decided_at = now(), decided_by = me.id where id = f.id;
  nb := ledger(me.id, -f.price, 'property', null, null, 'Tapu: ' || pr.name || ' alındı (' || seller.display_name || ')');
  perform ledger(f.seller, f.price, 'property', null, null, 'Tapu: ' || pr.name || ' satıldı (' || me.display_name || ')');
  -- yeni sahibin maliyeti ödediği fiyattır (bankaya satışta %70'i döner); geliştirmeler mülkle birlikte gider
  update property_owners set user_id = me.id, invested = f.price where property_id = f.property_id;
  return nb;
end $$;

revoke execute on function public.offer_property(text, uuid, numeric), public.cancel_offer(uuid), public.accept_offer(uuid, numeric) from public, anon;
grant execute on function public.offer_property(text, uuid, numeric), public.cancel_offer(uuid), public.accept_offer(uuid, numeric) to authenticated;
revoke execute on function private.check_group_bonus(uuid), private.on_owner_change(), private.on_owner_delete(), private.group_bonus_rate() from public, anon, authenticated;

-- bugün bir katın tamamına sahip olanlar da ödülünü alır
do $$ declare u record; begin
  for u in select distinct user_id from property_owners loop perform private.check_group_bonus(u.user_id); end loop;
end $$;

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.property_offers, public.group_bonuses;
  end if;
end $$;
