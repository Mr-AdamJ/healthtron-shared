-- Row count per public table, as "table<TAB>count". Run against the live
-- database at dump time and against the scratch restore, so the two can be
-- compared with the counts read out of the dump itself.
select c.relname,
       (xpath('/row/n/text()',
              query_to_xml(format('select count(*) as n from public.%I', c.relname), false, true, '')))[1]::text::bigint
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind in ('r', 'p')
order by 1;
