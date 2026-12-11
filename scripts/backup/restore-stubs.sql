-- Just enough of Supabase for public.dump to restore into plain Postgres, so
-- the nightly restore test can be STRICT: any pg_restore error fails the run.
-- (public depends on nothing else — no pg_net, pg_cron or
-- vault objects; policies use only auth.uid() and the authenticated role;
-- one column default is auth.uid(); every FK out of public targets
-- auth.users(id).) If a future migration adds a dependency, the test fails
-- with the missing object named — add it here.

-- pg_dump --schema=public emits CREATE SCHEMA public, which every fresh
-- database already has. Drop the empty one so that statement succeeds and the
-- restore stays at zero errors. No CASCADE: on a database whose public schema
-- holds anything, this fails and stops the script instead of destroying it.
drop schema public;

create role anon nologin;
create role authenticated nologin;
create role service_role nologin;

create schema auth;
-- The FK target. restore-test.sh fills it with every id the restored data
-- references, between the data and post-data sections, so the foreign keys
-- are created AND validated against real rows.
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create function auth.role() returns text language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.role', true), '') $$;
create function auth.jwt() returns jsonb language sql stable
  as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;

create schema extensions;
create extension if not exists "uuid-ossp" with schema extensions;
create extension if not exists pgcrypto with schema extensions;
