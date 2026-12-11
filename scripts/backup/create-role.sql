-- The login the nightly backup uses: it can read every HealthTRON table and
-- change nothing. Read this, then run it once in the Supabase SQL Editor (or:
-- npx supabase@3.6.0 db query --remote=<ref> --file scripts/backup/create-role.sql).
-- It has no password, so nobody can use it until scripts/backup/setup.sh sets one.
create role backup_reader login bypassrls noinherit connection limit 3;

alter role backup_reader set default_transaction_read_only = on;
alter role backup_reader set statement_timeout = '10min';
alter role backup_reader set idle_in_transaction_session_timeout = '5min';

grant usage on schema public to backup_reader;
grant select on all tables in schema public to backup_reader;
grant select on all sequences in schema public to backup_reader;

-- Tables added by later migrations.
alter default privileges for role postgres in schema public grant select on tables to backup_reader;
alter default privileges for role postgres in schema public grant select on sequences to backup_reader;
