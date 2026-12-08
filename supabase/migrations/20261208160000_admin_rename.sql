-- Admin kullanıcının görünen adını değiştirebilir; istenirse bağlı oyuncu da aynı adı alır.
-- Oyuncu adı değişince (buradan ya da Oyuncular ekranından) borsadaki oyuncu hissesinin adı da güncellenir.
create or replace function public.admin_rename_user(p_user uuid, p_name text, p_with_player boolean default true) returns void
language plpgsql security definer set search_path = public as $$
declare v text := btrim(coalesce(p_name, '')); v_player uuid;
begin
  perform require_admin();
  if char_length(v) not between 2 and 24 then raise exception 'İsim 2-24 karakter olmalı' using errcode = 'P0001'; end if;
  update profiles set display_name = v where id = p_user returning player_id into v_player;
  if not found then raise exception 'Kullanıcı bulunamadı' using errcode = 'P0001'; end if;
  if p_with_player and v_player is not null then
    begin
      update players set name = v where id = v_player;
    exception when unique_violation then
      raise exception 'Bu isimde başka bir oyuncu var' using errcode = 'P0001';
    end;
  end if;
end $$;

create or replace function private.player_stock_rename() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update stocks set name = new.name where player_id = new.id;
  return null;
end $$;
create trigger players_stock_rename after update of name on public.players
  for each row when (new.name is distinct from old.name) execute function private.player_stock_rename();

revoke execute on function private.player_stock_rename() from public, anon, authenticated;
revoke execute on function public.admin_rename_user(uuid, text, boolean) from public, anon;
grant execute on function public.admin_rename_user(uuid, text, boolean) to authenticated;
