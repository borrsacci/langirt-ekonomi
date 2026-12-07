-- Yerel test için Supabase'in auth şemasının asgari taklidi
-- (paralel test dosyaları aynı anda oluşturmaya çalışabilir: çakışma yok sayılır)
do $$ declare r text; begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    begin
      if not exists (select 1 from pg_roles where rolname = r) then
        execute format('create role %I nologin%s', r, case when r = 'service_role' then ' bypassrls' else '' end);
      end if;
    exception when unique_violation or duplicate_object then null;
    end;
  end loop;
end $$;
create schema auth;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb, created_at timestamptz default now());
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create function auth.role() returns text language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'anon') $$;
grant usage on schema auth, public to anon, authenticated, service_role;
grant execute on all functions in schema auth to public;
create publication supabase_realtime;
