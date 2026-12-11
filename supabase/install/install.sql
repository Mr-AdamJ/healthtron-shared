-- HealthTRON database: everything a brand-new Supabase project needs.
--
-- Run it ONCE, on an EMPTY project: `npm run db:install` (docs/INSTALL.md), or
-- paste it into the SQL Editor. It stops without changing anything if the
-- database already has tables, so it can't overwrite an existing copy.
--
-- It stands in for every file in supabase/migrations up to and including
-- 20261115020000. Those files are the history of the original database: they can't
-- build a new one (four of them rely on changes once made by hand) and their
-- scheduled jobs call the original project. This file was exported from a
-- replay of them and checked against the live schema on 2026-12-10: tables,
-- columns, constraints, indexes, policies, triggers, functions, permissions.
--
-- DON'T EDIT IT to change the database. Add a migration; `npm run db:update`
-- applies migrations newer than 20261115020000 to every copy, new or old.
--
-- It contains no personal data. The scheduled jobs read this project's own
-- address and password from its vault ('project_url' and 'cron_shared_secret',
-- both set by `npm run db:secrets`), and fail harmlessly until they exist.

-- Stop here if this isn't an empty Supabase project.
do $guard$
begin
  if exists (
    select 1 from pg_class
    where relnamespace = 'public'::regnamespace and relkind in ('r', 'p', 'v', 'm')
  ) then
    raise exception 'HealthTRON install stopped: this database already has tables, so nothing was changed. Install only into a new, empty Supabase project. To update an existing copy, run: npm run db:update';
  end if;
  if to_regclass('vault.decrypted_secrets') is null then
    raise exception 'HealthTRON install stopped: the Supabase vault is missing, so nothing was changed. Turn on the "supabase_vault" extension (Database > Extensions) and run this again.';
  end if;
end
$guard$;

create extension if not exists pgcrypto with schema extensions;
create extension if not exists "uuid-ossp" with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

-- Functions below mention tables created after them. Applies to this run only.
select set_config('check_function_bodies', 'off', true);

-- ============================================================================
-- Functions
-- ============================================================================

CREATE FUNCTION public.app_bootstrap(p_day date, p_week_start date DEFAULT NULL::date, p_week_end date DEFAULT NULL::date, p_strava_kinds text[] DEFAULT '{}'::text[], p_eight_sleep_kinds text[] DEFAULT '{}'::text[]) RETURNS json
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  with today_workouts as (
    select w.id, w.status, w.skip_reason, w.planned_type, w.updated_at, w.created_at, w.started_at
    from public.workouts w
    where w.user_id = auth.uid()
      and w.local_date = p_day
      and w.source = 'planned'
      and w.deleted_at is null
  )
  select json_build_object(
    'day', p_day,
    'week_start', p_week_start,
    'week_end', p_week_end,

    -- fitnessPlanStore.sync
    'plans_active', coalesce((
      select json_agg(t) from (
        select f.* from public.fitness_plans f
        where f.user_id = auth.uid() and f.status = 'active'
        limit 1
      ) t
    ), '[]'::json),
    'plans_completed', coalesce((
      select json_agg(t order by t.week_start desc) from (
        select f.* from public.fitness_plans f
        where f.user_id = auth.uid() and f.status = 'completed'
        order by f.week_start desc
        limit 12
      ) t
    ), '[]'::json),

    -- workoutStore.syncFromSupabase: today's planned rows, and the sets of
    -- each with the exercise name (the store picks the active row's sets)
    'workouts', coalesce((
      select json_agg(t order by t.created_at) from (
        select tw.id, tw.status, tw.skip_reason, tw.planned_type, tw.updated_at, tw.created_at, tw.started_at
        from today_workouts tw
      ) t
    ), '[]'::json),
    'workout_sets', coalesce((
      select json_agg(t order by t.workout_id, t.exercise_id, t.set_number) from (
        select s.workout_id, s.exercise_id, s.set_number, s.weight_kg, s.reps, s.completed_at,
               s.rpe, s.metadata ->> 'set_type' as set_type, s.source,
               e.name as exercise_name
        from public.workout_sets s
        left join public.exercises e on e.id = s.exercise_id
        where s.workout_id in (select tw.id from today_workouts tw)
      ) t
    ), '[]'::json),

    -- App: connection state for the header icons and settings
    'integrations', coalesce((
      select json_agg(t) from (
        select i.service, i.athlete_id
        from public.user_integrations i
        where i.user_id = auth.uid() and i.service in ('oura', 'strava', 'eight_sleep', 'hevy', 'whoop')
      ) t
    ), '[]'::json),

    -- Recovery card (recovery.RECOVERY_COLUMNS) + syncEightSleepRecent's
    -- freshness check (synced_at)
    'night', (
      select row_to_json(t) from (
        select n.day, n.score, n.quality_score, n.routine_score, n.hr, n.hr_baseline, n.hrv,
               n.hrv_baseline, n.respiratory_rate, n.sleep_duration_s, n.deep_s, n.rem_s, n.light_s,
               n.presence_start, n.presence_end, n.sleep_start, n.sleep_end, n.incomplete, n.raw,
               n.synced_at
        from public.eight_sleep_nights n
        where n.day = p_day
      ) t
    ),

    -- meals.getMealsForDate(today)
    'meals', coalesce((
      select json_agg(t order by t.created_at) from (
        select m.id, m.date, m.meal_type, m.name, m.description, m.calories, m.protein_g,
               m.carbs_g, m.fat_g, m.fiber_g, m.created_at
        from public.meals m
        where m.user_id = auth.uid() and m.date = p_day
      ) t
    ), '[]'::json),

    -- strava.getRecentStravaActivities
    'recent_activities', coalesce((
      select json_agg(t order by t.started_at desc) from (
        select a.id, a.external_ids, a.name, a.sport_type_raw, a.activity_type_id, a.started_at,
               a.distance_m, a.duration_s, a.kilojoules, a.calories
        from public.activities a
        where a.user_id = auth.uid() and a.deleted_at is null
        order by a.started_at desc
        limit 2
      ) t
    ), '[]'::json),

    -- weekDataCache.fetchWeekData for the plan's week
    'week', case when p_week_start is not null and p_week_end is not null then json_build_object(
      'sleep', coalesce((
        select json_agg(t) from (
          select n.day, n.score from public.eight_sleep_nights n
          where n.day >= p_week_start and n.day <= p_week_end
        ) t
      ), '[]'::json),
      'strength', coalesce((
        select json_agg(t) from (
          select a.local_date from public.activities a
          where a.user_id = auth.uid() and a.activity_type_id = 'strength_training'
            and a.local_date >= p_week_start and a.local_date <= p_week_end
            and a.deleted_at is null
        ) t
      ), '[]'::json),
      'hr_zones', coalesce((
        select json_agg(t) from (
          select a.hr_zones from public.activities a
          where a.user_id = auth.uid() and a.hr_zones is not null
            and a.local_date >= p_week_start and a.local_date <= p_week_end
            and a.deleted_at is null
        ) t
      ), '[]'::json)
    ) end,

    -- The past-day view: two weeks of sleep scores and each day's latest
    -- workout, kept on the device so past days show at once
    'recent_nights', coalesce((
      select json_agg(t order by t.day) from (
        select n.day, n.score from public.eight_sleep_nights n
        where n.day >= p_day - 13 and n.day <= p_day
      ) t
    ), '[]'::json),
    'recent_day_activities', coalesce((
      select json_agg(t order by t.local_date) from (
        select distinct on (a.local_date)
               a.local_date, a.id, a.external_ids, a.name, a.sport_type_raw, a.started_at,
               a.distance_m, a.duration_s
        from public.activities a
        where a.user_id = auth.uid() and a.deleted_at is null
          and a.local_date >= p_day - 13 and a.local_date <= p_day
        order by a.local_date, a.started_at desc
      ) t
    ), '[]'::json),

    -- Dashboard alert banners
    'deploy_event', (
      select row_to_json(t) from (
        select e.kind, e.created_at, e.payload from public.integration_events e
        where e.provider = 'vercel' and e.kind in ('deploy_ok', 'deploy_failed')
        order by e.created_at desc
        limit 1
      ) t
    ),
    'backup_events', coalesce((
      select json_agg(t order by t.created_at desc) from (
        select e.kind, e.created_at from public.integration_events e
        where e.provider = 'backup' and e.kind in ('backup_ok', 'backup_failed')
        order by e.created_at desc
        limit 20
      ) t
    ), '[]'::json),
    'strava_events', coalesce((
      select json_agg(t order by t.created_at desc) from (
        select e.kind, e.created_at from public.integration_events e
        where e.provider = 'strava' and e.kind = any(p_strava_kinds)
          and e.created_at >= now() - interval '7 days'
        order by e.created_at desc
        limit 200
      ) t
    ), '[]'::json),
    'eight_sleep_events', coalesce((
      select json_agg(t order by t.created_at desc) from (
        select e.kind, e.created_at, e.payload from public.integration_events e
        where e.provider = 'eight_sleep' and e.kind = any(p_eight_sleep_kinds)
          and e.created_at >= now() - interval '7 days'
        order by e.created_at desc
        limit 100
      ) t
    ), '[]'::json),
    'latest_night', (
      select row_to_json(t) from (
        select n.day, n.sleep_end, n.presence_end from public.eight_sleep_nights n
        order by n.day desc
        limit 1
      ) t
    )
  )
$$;

CREATE FUNCTION public.compute_hr_zones_from_streams(p_streams jsonb, p_max_hr integer DEFAULT 190) RETURNS jsonb
    LANGUAGE plpgsql IMMUTABLE
    AS $$
DECLARE
  time_data jsonb;
  hr_data jsonb;
  len int;
  hr int;
  dt int;
  z1_sec int := 0;
  z2_sec int := 0;
  z3_sec int := 0;
  z4_sec int := 0;
  z5_sec int := 0;
  z1_min int;
  z2_min int;
  z2_max int;
  z3_min int;
  z3_max int;
  z4_min int;
  z4_max int;
  z5_min int;
BEGIN
  -- Extract arrays
  time_data := p_streams->'time'->'data';
  hr_data   := p_streams->'heartrate'->'data';
  
  IF time_data IS NULL OR hr_data IS NULL THEN RETURN NULL; END IF;
  
  len := jsonb_array_length(hr_data);
  IF len = 0 THEN RETURN NULL; END IF;
  
  -- Zone boundaries (same as JS: Z1 50-60%, Z2 60-70%, Z3 70-80%, Z4 80-90%, Z5 90%+)
  z1_min := round(p_max_hr * 0.50);
  z2_min := round(p_max_hr * 0.60);
  z2_max := z2_min - 1;  -- z1 max
  z3_min := round(p_max_hr * 0.70);
  z3_max := z3_min - 1;  -- z2 max
  z4_min := round(p_max_hr * 0.80);
  z4_max := z4_min - 1;  -- z3 max
  z5_min := round(p_max_hr * 0.90);
  z5_sec := 0; -- z4 max = z5_min - 1

  FOR i IN 0..len-1 LOOP
    hr := (hr_data->i)::int;
    IF i < jsonb_array_length(time_data) - 1 THEN
      dt := (time_data->(i+1))::int - (time_data->i)::int;
    ELSE
      dt := 1;
    END IF;
    
    IF hr < z1_min THEN
      CONTINUE;
    ELSIF hr <= z2_max THEN
      z1_sec := z1_sec + dt;
    ELSIF hr <= z3_max THEN
      z2_sec := z2_sec + dt;
    ELSIF hr <= z4_max THEN
      z3_sec := z3_sec + dt;
    ELSIF hr <= z5_min - 1 THEN
      z4_sec := z4_sec + dt;
    ELSE
      z5_sec := z5_sec + dt;
    END IF;
  END LOOP;
  
  RETURN jsonb_build_array(
    jsonb_build_object('zone', 1, 'min', z1_min, 'max', z2_max, 'seconds', z1_sec),
    jsonb_build_object('zone', 2, 'min', z2_min, 'max', z3_max, 'seconds', z2_sec),
    jsonb_build_object('zone', 3, 'min', z3_min, 'max', z4_max, 'seconds', z3_sec),
    jsonb_build_object('zone', 4, 'min', z4_min, 'max', z5_min - 1, 'seconds', z4_sec),
    jsonb_build_object('zone', 5, 'min', z5_min, 'max', -1, 'seconds', z5_sec)
  );
END;
$$;

CREATE FUNCTION public.exercises_find_by_names_or_aliases(p_queries text[]) RETURNS TABLE(query_name text, id text, name text, aliases text[])
    LANGUAGE sql STABLE
    AS $$
  select
    q.query_name,
    e.id,
    e.name,
    e.aliases
  from unnest(p_queries) as q(query_name)
  join public.exercises e
    on lower(e.name) = lower(q.query_name)
    or exists (
      select 1
      from unnest(coalesce(e.aliases, '{}'::text[])) as a
      where lower(a) = lower(q.query_name)
    )
  where e.deleted_at is null
  order by q.query_name, e.is_custom asc, e.id;
$$;

CREATE FUNCTION public.increment_ai_usage(p_user_id uuid) RETURNS integer
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  insert into public.ai_usage (user_id, day, count)
  values (p_user_id, (now() at time zone 'utc')::date, 1)
  on conflict (user_id, day)
  do update set count = public.ai_usage.count + 1
  returning count;
$$;

CREATE FUNCTION public.promote_custom_journal_columns() RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $_$
declare
  reg record;
  col_type text;
  keys text[];
  key text;
  col_exists boolean;
  is_configured boolean;
  val_type text;
  promoted_count int := 0;
  swept_count int := 0;
  col_count int;
begin
  -- ── 1. Re-sweep: migrate already-registered keys still in custom_fields ──
  -- Operates only on columns that already exist (registry entries), so no DDL.
  -- The custom_fields JSONB key is the question_id; the target column is
  -- column_name (equal in current data, but kept distinct for correctness).
  for reg in select question_id, column_name from journal_column_registry loop
    select data_type into col_type
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'journal_entries'
      and column_name = reg.column_name;

    if col_type is null then
      -- Registry points at a column that doesn't exist — skip rather than guess.
      raise warning 're-sweep: registered column % missing, skipping', reg.column_name;
      continue;
    end if;

    -- Only fill where the column is still NULL and the key is present, so a
    -- correctly-written value is never clobbered.
    if col_type = 'ARRAY' then
      execute format(
        'update journal_entries set %I = array(select jsonb_array_elements_text(custom_fields->%L)) '
        || 'where custom_fields ? %L and %I is null',
        reg.column_name, reg.question_id, reg.question_id, reg.column_name
      );
    else
      execute format(
        'update journal_entries set %I = custom_fields->>%L where custom_fields ? %L and %I is null',
        reg.column_name, reg.question_id, reg.question_id, reg.column_name
      );
    end if;

    -- Strip the now-migrated key from custom_fields.
    execute format(
      'update journal_entries set custom_fields = custom_fields - %L where custom_fields ? %L',
      reg.question_id, reg.question_id
    );

    swept_count := swept_count + 1;
  end loop;
  update journal_entries set custom_fields = null where custom_fields = '{}'::jsonb;

  -- ── 2. Promote NEW keys (DDL — gated by the column ceiling) ──────────────
  select count(*) into col_count
  from information_schema.columns
  where table_schema = 'public' and table_name = 'journal_entries';
  if col_count >= 100 then
    raise warning 'journal_entries already has % columns — skipping promotion', col_count;
    return;
  end if;

  select array(
    select distinct jsonb_object_keys(custom_fields)
    from journal_entries
    where custom_fields is not null
  ) into keys;

  foreach key in array keys loop
    exit when promoted_count >= 5;

    -- Shape check: must look like the app's slugify() output.
    if key !~ '^[a-z][a-z0-9_]{0,62}$' then
      raise warning 'skipping custom_fields key with unexpected shape: %', key;
      continue;
    end if;

    -- Allowlist: only promote keys that exist as a configured question id in
    -- journal_settings. Keys that never came from Journal Setup stay in JSONB.
    select exists (
      select 1
      from journal_settings js,
           jsonb_array_elements(js.settings->'sections') s,
           jsonb_array_elements(s->'questions') q
      where q->>'id' = key
    ) into is_configured;
    if not is_configured then
      raise warning 'skipping custom_fields key not present in journal_settings: %', key;
      continue;
    end if;

    select exists (
      select 1 from information_schema.columns
      where table_name = 'journal_entries'
        and table_schema = 'public'
        and column_name = key
    ) into col_exists;

    if not col_exists then
      select jsonb_typeof(custom_fields->key)
      into val_type
      from journal_entries
      where custom_fields ? key
      limit 1;

      if val_type = 'array' then
        execute format('alter table journal_entries add column if not exists %I text[]', key);
        execute format(
          'update journal_entries set %I = array(select jsonb_array_elements_text(custom_fields->%L)) where custom_fields ? %L',
          key, key, key
        );
      elsif val_type = 'string' then
        execute format('alter table journal_entries add column if not exists %I text', key);
        execute format(
          'update journal_entries set %I = custom_fields->>%L where custom_fields ? %L',
          key, key, key
        );
      end if;

      insert into journal_column_registry (question_id, column_name)
      values (key, key)
      on conflict (question_id) do nothing;

      execute format(
        'update journal_entries set custom_fields = custom_fields - %L where custom_fields ? %L',
        key, key
      );
      update journal_entries set custom_fields = null where custom_fields = '{}'::jsonb;

      promoted_count := promoted_count + 1;
      raise notice 'Promoted column: %', key;
    end if;
  end loop;

  raise notice 'Done. Re-swept % registered key(s), promoted % new column(s).', swept_count, promoted_count;
end;
$_$;

CREATE FUNCTION public.recompute_hr_zones(target_max_hr integer) RETURNS integer
    LANGUAGE plpgsql
    AS $$
DECLARE
  rec RECORD;
  time_data jsonb;
  hr_data jsonb;
  zones jsonb;
  z1_sec int; z2_sec int; z3_sec int; z4_sec int; z5_sec int;
  hr int; dt int;
  z1_min int; z1_max int; z2_min int; z2_max int; z3_min int; z3_max int; z4_min int; z4_max int; z5_min int;
  i int;
  arr_len int;
  updated_count int := 0;
BEGIN
  z1_min := ROUND(target_max_hr * 0.50); z1_max := ROUND(target_max_hr * 0.60) - 1;
  z2_min := ROUND(target_max_hr * 0.60); z2_max := ROUND(target_max_hr * 0.70) - 1;
  z3_min := ROUND(target_max_hr * 0.70); z3_max := ROUND(target_max_hr * 0.80) - 1;
  z4_min := ROUND(target_max_hr * 0.80); z4_max := ROUND(target_max_hr * 0.90) - 1;
  z5_min := ROUND(target_max_hr * 0.90);

  FOR rec IN
    SELECT id, streams FROM strava_activities
    WHERE streams IS NOT NULL 
      AND streams->'time' IS NOT NULL 
      AND streams->'heartrate' IS NOT NULL
      AND hr_zones IS NOT NULL
  LOOP
    time_data := rec.streams->'time'->'data';
    hr_data := rec.streams->'heartrate'->'data';
    
    IF time_data IS NULL OR hr_data IS NULL THEN CONTINUE; END IF;
    
    arr_len := jsonb_array_length(hr_data);
    z1_sec := 0; z2_sec := 0; z3_sec := 0; z4_sec := 0; z5_sec := 0;
    
    FOR i IN 0..arr_len-1 LOOP
      hr := (hr_data->i)::int;
      IF i < jsonb_array_length(time_data) - 1 THEN
        dt := (time_data->(i+1))::int - (time_data->i)::int;
      ELSE
        dt := 1;
      END IF;
      
      IF hr < z1_min THEN
        CONTINUE;
      ELSIF hr <= z1_max THEN z1_sec := z1_sec + dt;
      ELSIF hr <= z2_max THEN z2_sec := z2_sec + dt;
      ELSIF hr <= z3_max THEN z3_sec := z3_sec + dt;
      ELSIF hr <= z4_max THEN z4_sec := z4_sec + dt;
      ELSE z5_sec := z5_sec + dt;
      END IF;
    END LOOP;
    
    zones := jsonb_build_array(
      jsonb_build_object('zone', 1, 'min', z1_min, 'max', z1_max, 'seconds', z1_sec),
      jsonb_build_object('zone', 2, 'min', z2_min, 'max', z2_max, 'seconds', z2_sec),
      jsonb_build_object('zone', 3, 'min', z3_min, 'max', z3_max, 'seconds', z3_sec),
      jsonb_build_object('zone', 4, 'min', z4_min, 'max', z4_max, 'seconds', z4_sec),
      jsonb_build_object('zone', 5, 'min', z5_min, 'max', -1, 'seconds', z5_sec)
    );
    
    UPDATE strava_activities SET hr_zones = zones, hr_zones_max_hr = target_max_hr WHERE id = rec.id;
    updated_count := updated_count + 1;
  END LOOP;
  
  RETURN updated_count;
END;
$$;

CREATE FUNCTION public.set_oura_token(p_token text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
begin
  -- SECURITY DEFINER bypasses RLS, so the ownership check RLS would have
  -- made is made here: a caller can only ever write their own row.
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_token is null or length(btrim(p_token)) = 0 or length(p_token) > 500 then
    raise exception 'invalid token' using errcode = '22023';
  end if;
  insert into public.user_integrations (user_id, service, access_token, updated_at)
  values (auth.uid(), 'oura', btrim(p_token), now())
  on conflict (user_id, service)
  do update set access_token = excluded.access_token, updated_at = excluded.updated_at;
end;
$$;

CREATE FUNCTION public.to_date_immutable(ts timestamp with time zone) RETURNS date
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$ select ts::date $$;

CREATE FUNCTION public.trg_compute_hr_zones() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.hr_zones IS NULL
     AND NEW.streams IS NOT NULL
     AND NEW.streams->'heartrate'->'data' IS NOT NULL
     AND NEW.streams->'time'->'data' IS NOT NULL
  THEN
    NEW.hr_zones := compute_hr_zones_from_streams(NEW.streams, COALESCE(NEW.hr_zones_max_hr, 190));
    NEW.hr_zones_max_hr := COALESCE(NEW.hr_zones_max_hr, 190);
  END IF;
  RETURN NEW;
END;
$$;

-- ============================================================================
-- Tables
-- ============================================================================

CREATE TABLE public.activities (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    workout_id uuid,
    provider text NOT NULL,
    external_ids jsonb DEFAULT '{}'::jsonb NOT NULL,
    activity_type_id text NOT NULL,
    sport_type_raw text,
    name text,
    description text,
    started_at timestamp with time zone NOT NULL,
    ended_at timestamp with time zone,
    local_date date NOT NULL,
    timezone text,
    utc_offset_s integer,
    duration_s integer DEFAULT 0 NOT NULL,
    elapsed_s integer,
    distance_m real,
    elevation_gain_m real,
    elev_high_m real,
    elev_low_m real,
    avg_speed_ms real,
    max_speed_ms real,
    avg_cadence real,
    avg_power_w real,
    max_power_w real,
    weighted_avg_power_w real,
    kilojoules real,
    calories real,
    avg_hr real,
    max_hr real,
    has_heartrate boolean DEFAULT false,
    hr_zones jsonb,
    hr_zones_max_hr_snapshot smallint,
    perceived_exertion numeric(3,1),
    temperature_c real,
    is_indoor boolean DEFAULT false,
    is_trainer boolean DEFAULT false,
    is_commute boolean DEFAULT false,
    gear_id text,
    device_name text,
    start_latlng jsonb,
    end_latlng jsonb,
    summary_polyline text,
    polyline text,
    location_city text,
    location_state text,
    location_country text,
    visibility text,
    summary jsonb DEFAULT '{}'::jsonb NOT NULL,
    source text DEFAULT 'provider'::text NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    synced_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    CONSTRAINT activities_perceived_exertion_check CHECK (((perceived_exertion IS NULL) OR ((perceived_exertion >= (0)::numeric) AND (perceived_exertion <= (10)::numeric)))),
    CONSTRAINT activities_provider_check CHECK ((provider = ANY (ARRAY['strava'::text, 'oura'::text, 'manual'::text, 'apple_health'::text, 'garmin'::text, 'whoop'::text, 'google_health'::text, 'hevy'::text]))),
    CONSTRAINT activities_source_check CHECK ((source = ANY (ARRAY['provider'::text, 'user'::text, 'imported'::text, 'computed'::text])))
);

CREATE TABLE public.activity_streams (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    activity_id uuid NOT NULL,
    user_id uuid NOT NULL,
    channel text NOT NULL,
    data jsonb NOT NULL,
    sample_count integer,
    sample_hz real,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT activity_streams_channel_check CHECK ((channel = ANY (ARRAY['time'::text, 'distance'::text, 'heartrate'::text, 'cadence'::text, 'watts'::text, 'altitude'::text, 'velocity_smooth'::text, 'latlng'::text, 'temp'::text, 'moving'::text, 'grade_smooth'::text, 'breathing'::text])))
);

CREATE TABLE public.activity_tag_definitions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    key text NOT NULL,
    label text NOT NULL,
    category text DEFAULT 'general'::text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    applies_to text[] DEFAULT ARRAY['*'::text] NOT NULL
);

CREATE TABLE public.activity_tags (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    strava_activity_id bigint,
    workout_log_id uuid,
    tag_key text NOT NULL,
    tag_label text NOT NULL,
    tag_category text NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    CONSTRAINT activity_tags_anchor_xor CHECK (((strava_activity_id IS NOT NULL) <> (workout_log_id IS NOT NULL)))
);

CREATE TABLE public.activity_types (
    id text NOT NULL,
    label text NOT NULL,
    internal_category text NOT NULL,
    provider_mappings jsonb DEFAULT '{}'::jsonb NOT NULL,
    default_metrics jsonb DEFAULT '{}'::jsonb NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT activity_types_internal_category_check CHECK ((internal_category = ANY (ARRAY['strength'::text, 'cardio'::text, 'mobility'::text, 'sport'::text, 'rest'::text, 'other'::text])))
);

CREATE TABLE public.ai_usage (
    user_id uuid NOT NULL,
    day date DEFAULT ((now() AT TIME ZONE 'utc'::text))::date NOT NULL,
    count integer DEFAULT 0 NOT NULL
);

CREATE TABLE public.eight_sleep_nights (
    user_id uuid NOT NULL,
    day date NOT NULL,
    tz text NOT NULL,
    score smallint,
    quality_score smallint,
    routine_score smallint,
    hr numeric(5,1),
    hr_baseline numeric(5,1),
    hrv numeric(5,1),
    hrv_baseline numeric(5,1),
    respiratory_rate numeric(4,1),
    sleep_duration_s integer,
    presence_duration_s integer,
    deep_s integer,
    rem_s integer,
    light_s integer,
    presence_start timestamp with time zone,
    presence_end timestamp with time zone,
    sleep_start timestamp with time zone,
    sleep_end timestamp with time zone,
    incomplete boolean,
    raw jsonb NOT NULL,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.journal_entries (
    date text NOT NULL,
    user_id uuid DEFAULT auth.uid() NOT NULL,
    sleep_rating text,
    sleep_location text,
    sleep_ease text,
    physical_symptoms text[] DEFAULT '{}'::text[],
    sleep_notes text DEFAULT ''::text,
    bed_activities text[] DEFAULT '{}'::text[],
    digestion text,
    alcohol text,
    recharge text,
    supplements text[] DEFAULT '{}'::text[],
    custom_fields jsonb,
    questions_presented jsonb,
    saved_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.exercise_logs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    day date NOT NULL,
    exercise_name text NOT NULL,
    planned_sets integer DEFAULT 0 NOT NULL,
    planned_reps text DEFAULT ''::text NOT NULL,
    rest text DEFAULT ''::text NOT NULL,
    weights_lbs numeric[] DEFAULT '{}'::numeric[],
    completed boolean DEFAULT false,
    notes text DEFAULT ''::text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    sets_completed jsonb,
    exercise_id text,
    reps_logged integer[]
);

CREATE TABLE public.exercises (
    id text NOT NULL,
    name text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    muscle_group text NOT NULL,
    is_custom boolean DEFAULT false NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now(),
    aliases text[] DEFAULT '{}'::text[] NOT NULL,
    modality text DEFAULT 'strength'::text NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    deleted_at timestamp with time zone,
    primary_muscle text,
    secondary_muscles text[] DEFAULT '{}'::text[] NOT NULL,
    equipment text,
    exercise_type text,
    CONSTRAINT exercises_equipment_check CHECK (((equipment IS NULL) OR (equipment = ANY (ARRAY['none'::text, 'barbell'::text, 'dumbbell'::text, 'kettlebell'::text, 'machine'::text, 'plate'::text, 'resistance_band'::text, 'suspension'::text, 'other'::text])))),
    CONSTRAINT exercises_modality_check CHECK ((modality = ANY (ARRAY['strength'::text, 'cardio'::text, 'mobility'::text, 'sport'::text, 'other'::text]))),
    CONSTRAINT exercises_primary_muscle_check CHECK (((primary_muscle IS NULL) OR (primary_muscle = ANY (ARRAY['abdominals'::text, 'shoulders'::text, 'biceps'::text, 'triceps'::text, 'forearms'::text, 'quadriceps'::text, 'hamstrings'::text, 'calves'::text, 'glutes'::text, 'abductors'::text, 'adductors'::text, 'lats'::text, 'upper_back'::text, 'traps'::text, 'lower_back'::text, 'chest'::text, 'cardio'::text, 'neck'::text, 'full_body'::text, 'other'::text])))),
    CONSTRAINT exercises_secondary_muscles_check CHECK ((secondary_muscles <@ ARRAY['abdominals'::text, 'shoulders'::text, 'biceps'::text, 'triceps'::text, 'forearms'::text, 'quadriceps'::text, 'hamstrings'::text, 'calves'::text, 'glutes'::text, 'abductors'::text, 'adductors'::text, 'lats'::text, 'upper_back'::text, 'traps'::text, 'lower_back'::text, 'chest'::text, 'cardio'::text, 'neck'::text, 'full_body'::text, 'other'::text]))
);

CREATE TABLE public.favorite_meals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    protein_g numeric,
    carbs_g numeric,
    fat_g numeric,
    fiber_g numeric,
    calories numeric,
    notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.fitness_plans (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    week_start date NOT NULL,
    week_end date NOT NULL,
    week_number integer DEFAULT 1 NOT NULL,
    selected_metrics jsonb DEFAULT '[]'::jsonb NOT NULL,
    selected_behaviors jsonb DEFAULT '[]'::jsonb NOT NULL,
    selected_activities jsonb DEFAULT '[]'::jsonb NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    goals_snapshot jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    targets jsonb DEFAULT '{}'::jsonb NOT NULL,
    program_id uuid,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT fitness_plans_status_check CHECK ((status = ANY (ARRAY['active'::text, 'completed'::text])))
);

CREATE TABLE public.food_products (
    user_id uuid NOT NULL,
    barcode text NOT NULL,
    name text NOT NULL,
    brand text,
    serving_label text,
    serving_g numeric,
    per_100g jsonb DEFAULT '{}'::jsonb NOT NULL,
    ingredients_text text,
    additives text[] DEFAULT '{}'::text[] NOT NULL,
    nova_group smallint,
    nutriscore_grade text,
    allergens text[] DEFAULT '{}'::text[] NOT NULL,
    is_beverage boolean DEFAULT false NOT NULL,
    source text NOT NULL,
    source_date date,
    alt_version jsonb,
    upstream jsonb DEFAULT '{}'::jsonb NOT NULL,
    fetched_at timestamp with time zone DEFAULT now() NOT NULL,
    last_scanned_at timestamp with time zone DEFAULT now() NOT NULL,
    scan_count integer DEFAULT 1 NOT NULL,
    CONSTRAINT food_products_barcode_check CHECK ((barcode ~ '^[0-9]{13}$'::text)),
    CONSTRAINT food_products_nova_group_check CHECK (((nova_group >= 1) AND (nova_group <= 4))),
    CONSTRAINT food_products_nutriscore_grade_check CHECK ((nutriscore_grade = ANY (ARRAY['a'::text, 'b'::text, 'c'::text, 'd'::text, 'e'::text]))),
    CONSTRAINT food_products_serving_g_check CHECK (((serving_g IS NULL) OR (serving_g > (0)::numeric))),
    CONSTRAINT food_products_source_check CHECK ((source = ANY (ARRAY['off'::text, 'usda'::text, 'label'::text])))
);

CREATE TABLE public.goals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    type text NOT NULL,
    target_value numeric NOT NULL,
    target_unit text,
    period_start date NOT NULL,
    period_end date,
    status text DEFAULT 'active'::text NOT NULL,
    current_value numeric,
    fitness_plan_id uuid,
    program_id uuid,
    notes text,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    CONSTRAINT goals_status_check CHECK ((status = ANY (ARRAY['active'::text, 'completed'::text, 'missed'::text, 'cancelled'::text, 'paused'::text])))
);

CREATE TABLE public.hevy_body_measurements (
    user_id uuid NOT NULL,
    date date NOT NULL,
    weight_kg numeric,
    lean_mass_kg numeric,
    fat_percent numeric,
    neck_cm numeric,
    shoulder_cm numeric,
    chest_cm numeric,
    left_bicep_cm numeric,
    right_bicep_cm numeric,
    left_forearm_cm numeric,
    right_forearm_cm numeric,
    abdomen_cm numeric,
    waist_cm numeric,
    hips_cm numeric,
    left_thigh_cm numeric,
    right_thigh_cm numeric,
    left_calf_cm numeric,
    right_calf_cm numeric,
    raw jsonb NOT NULL,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.hevy_exercise_templates (
    user_id uuid NOT NULL,
    id text NOT NULL,
    title text NOT NULL,
    type text,
    primary_muscle_group text,
    secondary_muscle_groups text[] DEFAULT '{}'::text[] NOT NULL,
    equipment text,
    is_custom boolean DEFAULT false NOT NULL,
    exercise_id text,
    raw jsonb,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.hevy_routines (
    id text NOT NULL,
    user_id uuid NOT NULL,
    title text,
    folder_id bigint,
    folder_title text,
    hevy_created_at timestamp with time zone,
    hevy_updated_at timestamp with time zone,
    deleted_at timestamp with time zone,
    raw jsonb NOT NULL,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.hevy_workouts (
    id text NOT NULL,
    user_id uuid NOT NULL,
    title text,
    start_time timestamp with time zone,
    end_time timestamp with time zone,
    routine_id text,
    hevy_created_at timestamp with time zone,
    hevy_updated_at timestamp with time zone,
    deleted_at timestamp with time zone,
    raw jsonb,
    workout_id uuid,
    activity_id uuid,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.integration_events (
    id bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    provider text NOT NULL,
    kind text NOT NULL,
    user_id uuid,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT integration_events_provider_check CHECK ((provider = ANY (ARRAY['strava'::text, 'oura'::text, 'whoop'::text, 'garmin'::text, 'vercel'::text, 'apple_health'::text, 'google_health'::text, 'backup'::text, 'eight_sleep'::text, 'hevy'::text])))
);

CREATE TABLE public.journal_column_registry (
    question_id text NOT NULL,
    column_name text NOT NULL,
    created_at timestamp with time zone DEFAULT now()
);

CREATE TABLE public.journal_settings (
    user_id uuid NOT NULL,
    settings jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.meals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    date date NOT NULL,
    logged_at timestamp with time zone DEFAULT now(),
    meal_type text NOT NULL,
    name text NOT NULL,
    description text,
    calories integer,
    protein_g numeric(6,1),
    carbs_g numeric(6,1),
    fat_g numeric(6,1),
    fiber_g numeric(6,1),
    ai_provider text,
    ai_raw jsonb,
    created_at timestamp with time zone DEFAULT now(),
    items jsonb,
    CONSTRAINT meals_meal_type_check CHECK ((meal_type = ANY (ARRAY['breakfast'::text, 'lunch'::text, 'dinner'::text, 'snack'::text])))
);

CREATE TABLE public.measurements (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    type text NOT NULL,
    value numeric NOT NULL,
    unit text,
    taken_at date NOT NULL,
    taken_at_time timestamp with time zone,
    source text DEFAULT 'user'::text NOT NULL,
    notes text,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT measurements_source_check CHECK ((source = ANY (ARRAY['user'::text, 'strava'::text, 'oura'::text, 'apple_health'::text, 'garmin'::text, 'whoop'::text, 'ai'::text, 'imported'::text, 'computed'::text])))
);

CREATE TABLE public.notes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    entity_type text NOT NULL,
    entity_id text NOT NULL,
    body text NOT NULL,
    author text DEFAULT 'user'::text NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    CONSTRAINT notes_author_check CHECK ((author = ANY (ARRAY['user'::text, 'ai'::text, 'coach'::text, 'system'::text, 'imported'::text]))),
    CONSTRAINT notes_body_check CHECK ((length(body) > 0)),
    CONSTRAINT notes_entity_type_check CHECK ((entity_type = ANY (ARRAY['workout'::text, 'workout_set'::text, 'exercise'::text, 'activity'::text, 'meal'::text, 'journal_entry'::text, 'measurement'::text, 'day'::text])))
);

CREATE TABLE public.oura_daily_activity (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    day date NOT NULL,
    oura_id text,
    score integer,
    active_calories integer,
    total_calories integer,
    steps integer,
    high_activity_met_minutes integer,
    medium_activity_met_minutes integer,
    low_activity_met_minutes integer,
    sedentary_met_minutes integer,
    average_met_minutes numeric(5,2),
    synced_at timestamp with time zone DEFAULT now()
);

CREATE TABLE public.oura_daily_sleep (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    day date NOT NULL,
    oura_id text,
    score integer,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.plan_templates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text DEFAULT 'Default Weekly Plan'::text NOT NULL,
    days_of_week jsonb DEFAULT '{}'::jsonb NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone
);

CREATE TABLE public.programs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    start_date date NOT NULL,
    end_date date,
    status text DEFAULT 'active'::text NOT NULL,
    notes text,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    CONSTRAINT programs_status_check CHECK ((status = ANY (ARRAY['active'::text, 'completed'::text, 'paused'::text, 'cancelled'::text])))
);

CREATE TABLE public.strava_activities (
    id bigint NOT NULL,
    user_id uuid NOT NULL,
    name text,
    sport_type text,
    start_date timestamp with time zone,
    start_date_local timestamp with time zone,
    timezone text,
    utc_offset integer,
    distance_m real,
    moving_time_s integer,
    elapsed_time_s integer,
    total_elevation_gain_m real,
    elev_high_m real,
    elev_low_m real,
    average_speed_ms real,
    max_speed_ms real,
    average_cadence real,
    average_watts real,
    max_watts real,
    weighted_average_watts real,
    kilojoules real,
    calories real,
    average_heartrate real,
    max_heartrate real,
    suffer_score real,
    device_name text,
    gear_id text,
    workout_type integer,
    description text,
    trainer boolean,
    commute boolean,
    kudos_count integer,
    achievement_count integer,
    pr_count integer,
    summary_polyline text,
    polyline text,
    start_latlng jsonb,
    end_latlng jsonb,
    location_city text,
    location_state text,
    location_country text,
    visibility text,
    flagged boolean DEFAULT false,
    manual boolean DEFAULT false,
    is_private boolean DEFAULT false,
    hide_from_home boolean DEFAULT false,
    comment_count integer DEFAULT 0,
    athlete_count integer DEFAULT 0,
    total_photo_count integer DEFAULT 0,
    has_heartrate boolean DEFAULT false,
    heartrate_opt_out boolean DEFAULT false,
    device_watts boolean DEFAULT false,
    average_temp real,
    upload_id bigint,
    external_id text,
    perceived_exertion real,
    prefer_perceived_exertion boolean,
    laps jsonb,
    segment_efforts jsonb,
    splits_metric jsonb,
    splits_imperial jsonb,
    best_efforts jsonb,
    photos jsonb,
    stats_visibility jsonb,
    available_zones jsonb,
    streams jsonb,
    hr_zones jsonb,
    hr_zones_max_hr integer,
    synced_at timestamp with time zone DEFAULT now()
);

CREATE TABLE public.strava_oauth_states (
    user_id uuid NOT NULL,
    state text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.tag_definitions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    key text NOT NULL,
    label text NOT NULL,
    category text DEFAULT 'general'::text NOT NULL,
    applies_to text[] DEFAULT ARRAY['*'::text] NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone
);

CREATE TABLE public.tags (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    entity_type text NOT NULL,
    entity_id text NOT NULL,
    tag_key text NOT NULL,
    tag_label text NOT NULL,
    tag_category text NOT NULL,
    source text DEFAULT 'user'::text NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT tags_entity_type_check CHECK ((entity_type = ANY (ARRAY['workout'::text, 'workout_set'::text, 'exercise'::text, 'activity'::text, 'meal'::text, 'journal_entry'::text, 'measurement'::text]))),
    CONSTRAINT tags_source_check CHECK ((source = ANY (ARRAY['user'::text, 'ai'::text, 'imported'::text, 'computed'::text])))
);

CREATE TABLE public.user_config_history (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    key text NOT NULL,
    value jsonb NOT NULL,
    valid_from timestamp with time zone DEFAULT now() NOT NULL,
    valid_to timestamp with time zone,
    source text DEFAULT 'user'::text NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT user_config_history_source_check CHECK ((source = ANY (ARRAY['user'::text, 'computed'::text, 'system'::text])))
);

CREATE TABLE public.user_integrations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    service text NOT NULL,
    access_token text,
    refresh_token text,
    expires_at timestamp with time zone,
    athlete_id text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);

CREATE TABLE public.user_settings (
    user_id uuid NOT NULL,
    personal_info jsonb DEFAULT '{}'::jsonb NOT NULL,
    macro_targets jsonb DEFAULT '{}'::jsonb NOT NULL,
    bedtime_items jsonb DEFAULT '[]'::jsonb NOT NULL,
    fitness_profile jsonb DEFAULT '{}'::jsonb,
    workout_plan jsonb DEFAULT '{}'::jsonb,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    tz text DEFAULT 'America/Los_Angeles'::text NOT NULL,
    weight_unit text DEFAULT 'lbs'::text NOT NULL,
    distance_unit text DEFAULT 'miles'::text NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT user_settings_distance_unit_check CHECK ((distance_unit = ANY (ARRAY['miles'::text, 'km'::text]))),
    CONSTRAINT user_settings_weight_unit_check CHECK ((weight_unit = ANY (ARRAY['lbs'::text, 'kg'::text])))
);

CREATE TABLE public.whoop_oauth_states (
    user_id uuid NOT NULL,
    state text NOT NULL,
    redirect_uri text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.whoop_workouts (
    id text NOT NULL,
    user_id uuid NOT NULL,
    sport_name text,
    start_time timestamp with time zone,
    end_time timestamp with time zone,
    score_state text,
    whoop_updated_at timestamp with time zone,
    deleted_at timestamp with time zone,
    raw jsonb,
    activity_id uuid,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.workout_logs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    day date NOT NULL,
    activity_type text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    checked_items integer[] DEFAULT '{}'::integer[],
    skip_reason text DEFAULT ''::text,
    workout_plan jsonb DEFAULT '{}'::jsonb,
    strava_activity_id bigint,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    logged_weights jsonb DEFAULT '{}'::jsonb
);

CREATE TABLE public.workout_sets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workout_id uuid NOT NULL,
    exercise_id text NOT NULL,
    set_number smallint NOT NULL,
    weight_kg numeric(7,2),
    reps smallint,
    duration_s integer,
    distance_m real,
    rpe numeric(3,1),
    rest_taken_s integer,
    completed_at timestamp with time zone,
    source text DEFAULT 'user'::text NOT NULL,
    notes text,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT workout_sets_distance_m_check CHECK (((distance_m IS NULL) OR (distance_m >= (0)::double precision))),
    CONSTRAINT workout_sets_duration_s_check CHECK (((duration_s IS NULL) OR (duration_s >= 0))),
    CONSTRAINT workout_sets_reps_check CHECK (((reps IS NULL) OR (reps >= 0))),
    CONSTRAINT workout_sets_rest_taken_s_check CHECK (((rest_taken_s IS NULL) OR (rest_taken_s >= 0))),
    CONSTRAINT workout_sets_rpe_check CHECK (((rpe IS NULL) OR ((rpe >= (0)::numeric) AND (rpe <= (10)::numeric)))),
    CONSTRAINT workout_sets_set_number_check CHECK ((set_number > 0)),
    CONSTRAINT workout_sets_source_check CHECK ((source = ANY (ARRAY['user'::text, 'imported'::text, 'computed'::text, 'ai'::text]))),
    CONSTRAINT workout_sets_weight_kg_check CHECK (((weight_kg IS NULL) OR (weight_kg >= (0)::numeric)))
);

CREATE TABLE public.workouts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    local_date date NOT NULL,
    started_at timestamp with time zone,
    ended_at timestamp with time zone,
    planned_type text NOT NULL,
    status text DEFAULT 'planned'::text NOT NULL,
    skip_reason text,
    source text DEFAULT 'planned'::text NOT NULL,
    rpe numeric(3,1),
    notes text,
    parent_workout_id uuid,
    program_id uuid,
    fitness_plan_id uuid,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    CONSTRAINT workouts_rpe_check CHECK (((rpe IS NULL) OR ((rpe >= (0)::numeric) AND (rpe <= (10)::numeric)))),
    CONSTRAINT workouts_source_check CHECK ((source = ANY (ARRAY['planned'::text, 'manual'::text, 'strava_only'::text, 'imported'::text, 'mixed'::text]))),
    CONSTRAINT workouts_status_check CHECK ((status = ANY (ARRAY['planned'::text, 'in_progress'::text, 'completed'::text, 'skipped'::text])))
);

-- ============================================================================
-- Sequences
-- ============================================================================

CREATE SEQUENCE public.integration_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.integration_events_id_seq OWNED BY public.integration_events.id;

ALTER TABLE ONLY public.integration_events ALTER COLUMN id SET DEFAULT nextval('public.integration_events_id_seq'::regclass);

-- ============================================================================
-- Views
-- ============================================================================

CREATE VIEW public.daily_analysis WITH (security_invoker='true') AS
 WITH days AS (
         SELECT journal_entries.user_id,
            (journal_entries.date)::date AS day
           FROM public.journal_entries
        UNION
         SELECT eight_sleep_nights.user_id,
            eight_sleep_nights.day
           FROM public.eight_sleep_nights
        UNION
         SELECT activities.user_id,
            (activities.local_date + 1)
           FROM public.activities
          WHERE (activities.deleted_at IS NULL)
        )
 SELECT d.user_id,
    d.day,
    (d.day - 1) AS activity_date,
    (j.user_id IS NOT NULL) AS has_journal,
    j.sleep_rating,
    j.sleep_location,
    j.sleep_ease,
    j.physical_symptoms,
    j.sleep_notes,
    j.bed_activities,
    j.digestion,
    j.alcohol,
    j.recharge,
    j.supplements,
    j.custom_fields,
    j.questions_presented,
    e.score AS eight_sleep_score,
    e.quality_score AS eight_sleep_quality_score,
    e.routine_score AS eight_sleep_routine_score,
    (round(((e.sleep_duration_s)::numeric / 60.0)))::integer AS eight_sleep_asleep_min,
    (round(((e.presence_duration_s)::numeric / 60.0)))::integer AS eight_sleep_in_bed_min,
    (round(((e.deep_s)::numeric / 60.0)))::integer AS eight_sleep_deep_min,
    (round(((e.rem_s)::numeric / 60.0)))::integer AS eight_sleep_rem_min,
    (round(((e.light_s)::numeric / 60.0)))::integer AS eight_sleep_light_min,
    e.hr AS eight_sleep_hr,
    e.hr_baseline AS eight_sleep_hr_baseline,
    e.hrv AS eight_sleep_hrv,
    e.hrv_baseline AS eight_sleep_hrv_baseline,
    e.respiratory_rate AS eight_sleep_respiratory_rate,
    ((e.sleep_start AT TIME ZONE e.tz))::time without time zone AS eight_sleep_asleep_at,
    ((e.sleep_end AT TIME ZONE e.tz))::time without time zone AS eight_sleep_awake_at,
    e.incomplete AS eight_sleep_incomplete,
    s.workout_count AS strava_workout_count,
    s.sport_types AS strava_sport_types,
    s.total_distance_m AS strava_total_distance_m,
    s.total_moving_time_s AS strava_total_moving_time_s,
    s.total_elevation_gain_m AS strava_total_elevation_m,
    s.total_calories AS strava_total_calories,
    s.avg_heartrate AS strava_avg_heartrate,
    s.max_heartrate AS strava_max_heartrate,
    s.total_suffer_score AS strava_total_suffer_score,
    z.zone_1_3_min AS strava_zone_1_3_min,
    z.zone_4_5_min AS strava_zone_4_5_min
   FROM ((((days d
     LEFT JOIN public.journal_entries j ON (((j.user_id = d.user_id) AND (j.date = (d.day)::text))))
     LEFT JOIN public.eight_sleep_nights e ON (((e.user_id = d.user_id) AND (e.day = d.day))))
     LEFT JOIN LATERAL ( SELECT (count(*))::integer AS workout_count,
            array_agg(DISTINCT a.sport_type_raw) AS sport_types,
            sum(a.distance_m) AS total_distance_m,
            sum(a.duration_s) AS total_moving_time_s,
            sum(a.elevation_gain_m) AS total_elevation_gain_m,
            sum(a.calories) AS total_calories,
            avg(a.avg_hr) FILTER (WHERE (a.avg_hr IS NOT NULL)) AS avg_heartrate,
            max(a.max_hr) AS max_heartrate,
            NULL::real AS total_suffer_score
           FROM public.activities a
          WHERE ((a.user_id = d.user_id) AND (a.local_date = (d.day - 1)) AND (a.deleted_at IS NULL))) s ON (true))
     LEFT JOIN LATERAL ( SELECT (round((sum(((zone.value ->> 'seconds'::text))::numeric) FILTER (WHERE (((zone.value ->> 'zone'::text))::integer < 4)) / 60.0)))::integer AS zone_1_3_min,
            (round((sum(((zone.value ->> 'seconds'::text))::numeric) FILTER (WHERE (((zone.value ->> 'zone'::text))::integer >= 4)) / 60.0)))::integer AS zone_4_5_min
           FROM (public.activities a
             CROSS JOIN LATERAL jsonb_array_elements(a.hr_zones) zone(value))
          WHERE ((a.user_id = d.user_id) AND (a.local_date = (d.day - 1)) AND (a.deleted_at IS NULL) AND (jsonb_typeof(a.hr_zones) = 'array'::text))) z ON (true));

-- ============================================================================
-- Primary keys, unique and check constraints
-- ============================================================================

ALTER TABLE ONLY public.activities ADD CONSTRAINT activities_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.activity_streams ADD CONSTRAINT activity_streams_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.activity_tag_definitions ADD CONSTRAINT activity_tag_definitions_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.activity_tags ADD CONSTRAINT activity_tags_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.activity_types ADD CONSTRAINT activity_types_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.ai_usage ADD CONSTRAINT ai_usage_pkey PRIMARY KEY (user_id, day);
ALTER TABLE ONLY public.eight_sleep_nights ADD CONSTRAINT eight_sleep_nights_pkey PRIMARY KEY (user_id, day);
ALTER TABLE ONLY public.exercise_logs ADD CONSTRAINT exercise_logs_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.exercises ADD CONSTRAINT exercises_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.favorite_meals ADD CONSTRAINT favorite_meals_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.fitness_plans ADD CONSTRAINT fitness_plans_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.food_products ADD CONSTRAINT food_products_pkey PRIMARY KEY (user_id, barcode);
ALTER TABLE ONLY public.goals ADD CONSTRAINT goals_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.hevy_body_measurements ADD CONSTRAINT hevy_body_measurements_pkey PRIMARY KEY (user_id, date);
ALTER TABLE ONLY public.hevy_exercise_templates ADD CONSTRAINT hevy_exercise_templates_pkey PRIMARY KEY (user_id, id);
ALTER TABLE ONLY public.hevy_routines ADD CONSTRAINT hevy_routines_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.hevy_workouts ADD CONSTRAINT hevy_workouts_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.integration_events ADD CONSTRAINT integration_events_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.journal_column_registry ADD CONSTRAINT journal_column_registry_pkey PRIMARY KEY (question_id);
ALTER TABLE ONLY public.journal_entries ADD CONSTRAINT journal_entries_pkey PRIMARY KEY (user_id, date);
ALTER TABLE ONLY public.journal_settings ADD CONSTRAINT journal_settings_pkey PRIMARY KEY (user_id);
ALTER TABLE ONLY public.meals ADD CONSTRAINT meals_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.measurements ADD CONSTRAINT measurements_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.notes ADD CONSTRAINT notes_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.oura_daily_activity ADD CONSTRAINT oura_daily_activity_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.oura_daily_activity ADD CONSTRAINT oura_daily_activity_user_id_day_key UNIQUE (user_id, day);
ALTER TABLE ONLY public.oura_daily_sleep ADD CONSTRAINT oura_daily_sleep_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.plan_templates ADD CONSTRAINT plan_templates_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.programs ADD CONSTRAINT programs_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.strava_activities ADD CONSTRAINT strava_activities_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.strava_oauth_states ADD CONSTRAINT strava_oauth_states_pkey PRIMARY KEY (user_id);
ALTER TABLE ONLY public.tag_definitions ADD CONSTRAINT tag_definitions_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.tags ADD CONSTRAINT tags_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.user_config_history ADD CONSTRAINT user_config_history_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.user_integrations ADD CONSTRAINT user_integrations_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.user_integrations ADD CONSTRAINT user_integrations_user_id_service_key UNIQUE (user_id, service);
ALTER TABLE ONLY public.user_settings ADD CONSTRAINT user_settings_pkey PRIMARY KEY (user_id);
ALTER TABLE ONLY public.whoop_oauth_states ADD CONSTRAINT whoop_oauth_states_pkey PRIMARY KEY (user_id);
ALTER TABLE ONLY public.whoop_workouts ADD CONSTRAINT whoop_workouts_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.workout_logs ADD CONSTRAINT workout_logs_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.workout_sets ADD CONSTRAINT workout_sets_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.workouts ADD CONSTRAINT workouts_pkey PRIMARY KEY (id);

-- ============================================================================
-- Indexes
-- ============================================================================

CREATE UNIQUE INDEX activities_apple_health_id_unique ON public.activities USING btree (((external_ids ->> 'apple_health'::text))) WHERE ((provider = 'apple_health'::text) AND ((external_ids ->> 'apple_health'::text) IS NOT NULL));
CREATE INDEX activities_external_ids_gin ON public.activities USING gin (external_ids);
CREATE UNIQUE INDEX activities_garmin_id_unique ON public.activities USING btree (((external_ids ->> 'garmin'::text))) WHERE ((provider = 'garmin'::text) AND ((external_ids ->> 'garmin'::text) IS NOT NULL));
CREATE UNIQUE INDEX activities_hevy_id_unique ON public.activities USING btree (((external_ids ->> 'hevy'::text))) WHERE ((external_ids ->> 'hevy'::text) IS NOT NULL);
CREATE UNIQUE INDEX activities_oura_id_unique ON public.activities USING btree (((external_ids ->> 'oura'::text))) WHERE ((provider = 'oura'::text) AND ((external_ids ->> 'oura'::text) IS NOT NULL));
CREATE UNIQUE INDEX activities_strava_id_unique ON public.activities USING btree (((external_ids ->> 'strava'::text))) WHERE ((provider = 'strava'::text) AND ((external_ids ->> 'strava'::text) IS NOT NULL));
CREATE INDEX activities_user_date_idx ON public.activities USING btree (user_id, local_date DESC) WHERE (deleted_at IS NULL);
CREATE INDEX activities_user_started_idx ON public.activities USING btree (user_id, started_at DESC) WHERE (deleted_at IS NULL);
CREATE INDEX activities_user_type_idx ON public.activities USING btree (user_id, activity_type_id, local_date DESC) WHERE (deleted_at IS NULL);
CREATE INDEX activities_user_type_started_idx ON public.activities USING btree (user_id, activity_type_id, started_at) WHERE (deleted_at IS NULL);
CREATE UNIQUE INDEX activities_whoop_id_unique ON public.activities USING btree (((external_ids ->> 'whoop'::text))) WHERE ((external_ids ->> 'whoop'::text) IS NOT NULL);
CREATE INDEX activities_workout_idx ON public.activities USING btree (workout_id) WHERE (workout_id IS NOT NULL);
CREATE UNIQUE INDEX activity_streams_unique ON public.activity_streams USING btree (activity_id, channel);
CREATE INDEX activity_streams_user_idx ON public.activity_streams USING btree (user_id);
CREATE UNIQUE INDEX activity_tag_definitions_user_key ON public.activity_tag_definitions USING btree (user_id, key);
CREATE INDEX activity_tag_definitions_user_sort ON public.activity_tag_definitions USING btree (user_id, sort_order);
CREATE UNIQUE INDEX activity_tags_strava_unique ON public.activity_tags USING btree (user_id, strava_activity_id, tag_key) WHERE (strava_activity_id IS NOT NULL);
CREATE INDEX activity_tags_user_category ON public.activity_tags USING btree (user_id, tag_category);
CREATE INDEX activity_tags_user_key ON public.activity_tags USING btree (user_id, tag_key);
CREATE INDEX activity_tags_user_strava ON public.activity_tags USING btree (user_id, strava_activity_id) WHERE (strava_activity_id IS NOT NULL);
CREATE INDEX activity_tags_user_workout ON public.activity_tags USING btree (user_id, workout_log_id) WHERE (workout_log_id IS NOT NULL);
CREATE UNIQUE INDEX activity_tags_workout_unique ON public.activity_tags USING btree (user_id, workout_log_id, tag_key) WHERE (workout_log_id IS NOT NULL);
CREATE INDEX activity_types_category_idx ON public.activity_types USING btree (internal_category, sort_order);
CREATE INDEX exercise_logs_exercise_id_progression ON public.exercise_logs USING btree (user_id, exercise_id, day) WHERE (exercise_id IS NOT NULL);
CREATE INDEX exercise_logs_progression ON public.exercise_logs USING btree (user_id, exercise_name, day);
CREATE UNIQUE INDEX exercise_logs_user_day_name ON public.exercise_logs USING btree (user_id, day, exercise_name);
CREATE INDEX exercises_aliases_idx ON public.exercises USING gin (aliases);
CREATE INDEX exercises_custom_owner_idx ON public.exercises USING btree (created_by) WHERE (is_custom = true);
CREATE INDEX exercises_name_idx ON public.exercises USING btree (lower(name));
CREATE INDEX exercises_primary_muscle_idx ON public.exercises USING btree (primary_muscle) WHERE (deleted_at IS NULL);
CREATE INDEX fitness_plans_program_idx ON public.fitness_plans USING btree (program_id) WHERE (program_id IS NOT NULL);
CREATE INDEX fitness_plans_user_active ON public.fitness_plans USING btree (user_id, status) WHERE (status = 'active'::text);
CREATE UNIQUE INDEX fitness_plans_user_week ON public.fitness_plans USING btree (user_id, week_start);
CREATE INDEX food_products_recent_idx ON public.food_products USING btree (user_id, last_scanned_at DESC);
CREATE INDEX goals_fitness_plan_idx ON public.goals USING btree (fitness_plan_id) WHERE (fitness_plan_id IS NOT NULL);
CREATE INDEX goals_user_period_idx ON public.goals USING btree (user_id, period_start, period_end) WHERE (deleted_at IS NULL);
CREATE INDEX goals_user_status_idx ON public.goals USING btree (user_id, status) WHERE (deleted_at IS NULL);
CREATE INDEX hevy_routines_user_idx ON public.hevy_routines USING btree (user_id) WHERE (deleted_at IS NULL);
CREATE INDEX hevy_workouts_user_deleted_idx ON public.hevy_workouts USING btree (user_id, deleted_at DESC) WHERE (deleted_at IS NOT NULL);
CREATE INDEX hevy_workouts_user_start_idx ON public.hevy_workouts USING btree (user_id, start_time DESC);
CREATE INDEX hevy_workouts_user_updated_idx ON public.hevy_workouts USING btree (user_id, hevy_updated_at DESC) WHERE (hevy_updated_at IS NOT NULL);
CREATE INDEX idx_favorite_meals_user_id ON public.favorite_meals USING btree (user_id);
CREATE INDEX idx_meals_user_date ON public.meals USING btree (user_id, date);
CREATE INDEX idx_strava_activities_user_date ON public.strava_activities USING btree (user_id, start_date DESC);
CREATE INDEX idx_strava_activities_user_local_date ON public.strava_activities USING btree (user_id, public.to_date_immutable(start_date_local));
CREATE INDEX idx_user_integrations_athlete ON public.user_integrations USING btree (service, athlete_id);
CREATE INDEX integration_events_created_desc ON public.integration_events USING btree (created_at DESC);
CREATE INDEX integration_events_provider_kind_created ON public.integration_events USING btree (provider, kind, created_at DESC);
CREATE INDEX integration_events_user_created ON public.integration_events USING btree (user_id, created_at DESC) WHERE (user_id IS NOT NULL);
CREATE INDEX journal_entries_date_idx ON public.journal_entries USING btree (date);
CREATE INDEX measurements_user_taken_idx ON public.measurements USING btree (user_id, taken_at DESC);
CREATE INDEX measurements_user_type_taken_idx ON public.measurements USING btree (user_id, type, taken_at DESC);
CREATE INDEX notes_user_created_idx ON public.notes USING btree (user_id, created_at DESC) WHERE (deleted_at IS NULL);
CREATE INDEX notes_user_entity_idx ON public.notes USING btree (user_id, entity_type, entity_id) WHERE (deleted_at IS NULL);
CREATE UNIQUE INDEX oura_daily_sleep_user_day ON public.oura_daily_sleep USING btree (user_id, day);
CREATE UNIQUE INDEX plan_templates_one_active_per_user ON public.plan_templates USING btree (user_id) WHERE ((is_active = true) AND (deleted_at IS NULL));
CREATE INDEX programs_user_dates_idx ON public.programs USING btree (user_id, start_date, end_date) WHERE (deleted_at IS NULL);
CREATE INDEX programs_user_status_idx ON public.programs USING btree (user_id, status) WHERE (deleted_at IS NULL);
CREATE UNIQUE INDEX tag_definitions_user_key ON public.tag_definitions USING btree (user_id, key) WHERE (deleted_at IS NULL);
CREATE INDEX tag_definitions_user_sort ON public.tag_definitions USING btree (user_id, sort_order) WHERE (deleted_at IS NULL);
CREATE UNIQUE INDEX tags_unique ON public.tags USING btree (user_id, entity_type, entity_id, tag_key);
CREATE INDEX tags_user_category_idx ON public.tags USING btree (user_id, tag_category);
CREATE INDEX tags_user_entity_idx ON public.tags USING btree (user_id, entity_type, entity_id);
CREATE INDEX tags_user_entity_key_idx ON public.tags USING btree (user_id, entity_type, tag_key);
CREATE INDEX tags_user_key_idx ON public.tags USING btree (user_id, tag_key);
CREATE UNIQUE INDEX user_config_history_current ON public.user_config_history USING btree (user_id, key) WHERE (valid_to IS NULL);
CREATE INDEX user_config_history_user_key_idx ON public.user_config_history USING btree (user_id, key, valid_from DESC);
CREATE INDEX whoop_workouts_user_start_idx ON public.whoop_workouts USING btree (user_id, start_time DESC);
CREATE UNIQUE INDEX workout_logs_user_day ON public.workout_logs USING btree (user_id, day);
CREATE INDEX workout_logs_user_status ON public.workout_logs USING btree (user_id, status);
CREATE INDEX workout_sets_exercise_progression_idx ON public.workout_sets USING btree (exercise_id, completed_at DESC) WHERE (completed_at IS NOT NULL);
CREATE INDEX workout_sets_hevy_workout_idx ON public.workout_sets USING btree (((metadata ->> 'hevy_workout_id'::text))) WHERE (metadata ? 'hevy_workout_id'::text);
CREATE UNIQUE INDEX workout_sets_unique ON public.workout_sets USING btree (workout_id, exercise_id, set_number);
CREATE INDEX workout_sets_workout_idx ON public.workout_sets USING btree (workout_id);
CREATE INDEX workouts_parent_idx ON public.workouts USING btree (parent_workout_id) WHERE (parent_workout_id IS NOT NULL);
CREATE UNIQUE INDEX workouts_planned_uniq ON public.workouts USING btree (user_id, local_date, planned_type) WHERE ((source = 'planned'::text) AND (deleted_at IS NULL));
CREATE INDEX workouts_program_idx ON public.workouts USING btree (program_id) WHERE (program_id IS NOT NULL);
CREATE INDEX workouts_user_date_idx ON public.workouts USING btree (user_id, local_date DESC) WHERE (deleted_at IS NULL);
CREATE INDEX workouts_user_status_idx ON public.workouts USING btree (user_id, status) WHERE (deleted_at IS NULL);
CREATE INDEX workouts_user_type_idx ON public.workouts USING btree (user_id, planned_type, local_date DESC) WHERE (deleted_at IS NULL);

-- ============================================================================
-- Triggers
-- ============================================================================

CREATE TRIGGER auto_compute_hr_zones BEFORE INSERT OR UPDATE ON public.strava_activities FOR EACH ROW EXECUTE FUNCTION public.trg_compute_hr_zones();

-- ============================================================================
-- Foreign keys
-- ============================================================================

ALTER TABLE ONLY public.activities ADD CONSTRAINT activities_activity_type_id_fkey FOREIGN KEY (activity_type_id) REFERENCES public.activity_types(id);
ALTER TABLE ONLY public.activities ADD CONSTRAINT activities_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.activities ADD CONSTRAINT activities_workout_id_fkey FOREIGN KEY (workout_id) REFERENCES public.workouts(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.activity_streams ADD CONSTRAINT activity_streams_activity_id_fkey FOREIGN KEY (activity_id) REFERENCES public.activities(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.activity_streams ADD CONSTRAINT activity_streams_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.activity_tag_definitions ADD CONSTRAINT activity_tag_definitions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.activity_tags ADD CONSTRAINT activity_tags_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.activity_tags ADD CONSTRAINT activity_tags_workout_log_id_fkey FOREIGN KEY (workout_log_id) REFERENCES public.workout_logs(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.ai_usage ADD CONSTRAINT ai_usage_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.eight_sleep_nights ADD CONSTRAINT eight_sleep_nights_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.exercise_logs ADD CONSTRAINT exercise_logs_exercise_id_fkey FOREIGN KEY (exercise_id) REFERENCES public.exercises(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.exercise_logs ADD CONSTRAINT exercise_logs_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.exercises ADD CONSTRAINT exercises_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.favorite_meals ADD CONSTRAINT favorite_meals_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.fitness_plans ADD CONSTRAINT fitness_plans_program_id_fkey FOREIGN KEY (program_id) REFERENCES public.programs(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.fitness_plans ADD CONSTRAINT fitness_plans_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.food_products ADD CONSTRAINT food_products_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.goals ADD CONSTRAINT goals_fitness_plan_id_fkey FOREIGN KEY (fitness_plan_id) REFERENCES public.fitness_plans(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.goals ADD CONSTRAINT goals_program_id_fkey FOREIGN KEY (program_id) REFERENCES public.programs(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.goals ADD CONSTRAINT goals_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.hevy_body_measurements ADD CONSTRAINT hevy_body_measurements_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.hevy_exercise_templates ADD CONSTRAINT hevy_exercise_templates_exercise_id_fkey FOREIGN KEY (exercise_id) REFERENCES public.exercises(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.hevy_exercise_templates ADD CONSTRAINT hevy_exercise_templates_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.hevy_routines ADD CONSTRAINT hevy_routines_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.hevy_workouts ADD CONSTRAINT hevy_workouts_activity_id_fkey FOREIGN KEY (activity_id) REFERENCES public.activities(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.hevy_workouts ADD CONSTRAINT hevy_workouts_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.hevy_workouts ADD CONSTRAINT hevy_workouts_workout_id_fkey FOREIGN KEY (workout_id) REFERENCES public.workouts(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.integration_events ADD CONSTRAINT integration_events_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.journal_entries ADD CONSTRAINT journal_entries_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.journal_settings ADD CONSTRAINT journal_settings_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.meals ADD CONSTRAINT meals_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.measurements ADD CONSTRAINT measurements_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.notes ADD CONSTRAINT notes_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.oura_daily_activity ADD CONSTRAINT oura_daily_activity_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.oura_daily_sleep ADD CONSTRAINT oura_daily_sleep_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.plan_templates ADD CONSTRAINT plan_templates_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.programs ADD CONSTRAINT programs_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.strava_activities ADD CONSTRAINT strava_activities_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.strava_oauth_states ADD CONSTRAINT strava_oauth_states_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.tag_definitions ADD CONSTRAINT tag_definitions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.tags ADD CONSTRAINT tags_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.user_config_history ADD CONSTRAINT user_config_history_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.user_integrations ADD CONSTRAINT user_integrations_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.user_settings ADD CONSTRAINT user_settings_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.whoop_oauth_states ADD CONSTRAINT whoop_oauth_states_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.whoop_workouts ADD CONSTRAINT whoop_workouts_activity_id_fkey FOREIGN KEY (activity_id) REFERENCES public.activities(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.whoop_workouts ADD CONSTRAINT whoop_workouts_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.workout_logs ADD CONSTRAINT workout_logs_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.workout_sets ADD CONSTRAINT workout_sets_exercise_id_fkey FOREIGN KEY (exercise_id) REFERENCES public.exercises(id);
ALTER TABLE ONLY public.workout_sets ADD CONSTRAINT workout_sets_workout_id_fkey FOREIGN KEY (workout_id) REFERENCES public.workouts(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.workouts ADD CONSTRAINT workouts_fitness_plan_id_fkey FOREIGN KEY (fitness_plan_id) REFERENCES public.fitness_plans(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.workouts ADD CONSTRAINT workouts_parent_workout_id_fkey FOREIGN KEY (parent_workout_id) REFERENCES public.workouts(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.workouts ADD CONSTRAINT workouts_planned_type_fkey FOREIGN KEY (planned_type) REFERENCES public.activity_types(id);
ALTER TABLE ONLY public.workouts ADD CONSTRAINT workouts_program_id_fkey FOREIGN KEY (program_id) REFERENCES public.programs(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.workouts ADD CONSTRAINT workouts_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

-- ============================================================================
-- Row-level security: every table is locked to its owner
-- ============================================================================

ALTER TABLE public.activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activity_streams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activity_tag_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activity_tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activity_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.eight_sleep_nights ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exercise_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exercises ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.favorite_meals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fitness_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.food_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.goals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hevy_body_measurements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hevy_exercise_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hevy_routines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hevy_workouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.integration_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_column_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.measurements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.oura_daily_activity ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.oura_daily_sleep ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.plan_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.programs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.strava_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.strava_oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tag_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_config_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_integrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whoop_oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whoop_workouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workout_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workout_sets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workouts ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Delete own custom exercises" ON public.exercises FOR DELETE USING (((is_custom = true) AND (created_by = auth.uid())));

CREATE POLICY "Insert own custom exercises" ON public.exercises FOR INSERT WITH CHECK (((is_custom = true) AND (created_by = auth.uid())));

CREATE POLICY "Read library and own custom exercises" ON public.exercises FOR SELECT TO authenticated USING (((is_custom = false) OR (created_by = auth.uid())));

CREATE POLICY "Update own custom exercises" ON public.exercises FOR UPDATE USING (((is_custom = true) AND (created_by = auth.uid()))) WITH CHECK (((is_custom = true) AND (created_by = auth.uid())));

CREATE POLICY "Users can delete own exercise logs" ON public.exercise_logs FOR DELETE USING ((auth.uid() = user_id));

CREATE POLICY "Users can delete own plans" ON public.fitness_plans FOR DELETE USING ((auth.uid() = user_id));

CREATE POLICY "Users can delete own sleep" ON public.oura_daily_sleep FOR DELETE USING ((auth.uid() = user_id));

CREATE POLICY "Users can delete own workout logs" ON public.workout_logs FOR DELETE USING ((auth.uid() = user_id));

CREATE POLICY "Users can insert own exercise logs" ON public.exercise_logs FOR INSERT WITH CHECK ((auth.uid() = user_id));

CREATE POLICY "Users can insert own plans" ON public.fitness_plans FOR INSERT WITH CHECK ((auth.uid() = user_id));

CREATE POLICY "Users can insert own settings" ON public.user_settings FOR INSERT WITH CHECK ((auth.uid() = user_id));

CREATE POLICY "Users can insert own sleep" ON public.oura_daily_sleep FOR INSERT WITH CHECK ((auth.uid() = user_id));

CREATE POLICY "Users can insert own workout logs" ON public.workout_logs FOR INSERT WITH CHECK ((auth.uid() = user_id));

CREATE POLICY "Users can manage their own favorite meals" ON public.favorite_meals USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));

CREATE POLICY "Users can read own plans" ON public.fitness_plans FOR SELECT USING ((auth.uid() = user_id));

CREATE POLICY "Users can read own settings" ON public.user_settings FOR SELECT USING ((auth.uid() = user_id));

CREATE POLICY "Users can read own sleep" ON public.oura_daily_sleep FOR SELECT USING ((auth.uid() = user_id));

CREATE POLICY "Users can update own exercise logs" ON public.exercise_logs FOR UPDATE USING ((auth.uid() = user_id));

CREATE POLICY "Users can update own plans" ON public.fitness_plans FOR UPDATE USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));

CREATE POLICY "Users can update own settings" ON public.user_settings FOR UPDATE USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));

CREATE POLICY "Users can update own sleep" ON public.oura_daily_sleep FOR UPDATE USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));

CREATE POLICY "Users can update own workout logs" ON public.workout_logs FOR UPDATE USING ((auth.uid() = user_id));

CREATE POLICY "Users can view own exercise logs" ON public.exercise_logs FOR SELECT USING ((auth.uid() = user_id));

CREATE POLICY "Users can view own workout logs" ON public.workout_logs FOR SELECT USING ((auth.uid() = user_id));

CREATE POLICY "Users delete own activity tags" ON public.activity_tags FOR DELETE USING ((auth.uid() = user_id));

CREATE POLICY "Users delete own tag defs" ON public.activity_tag_definitions FOR DELETE USING ((auth.uid() = user_id));

CREATE POLICY "Users insert own activity tags" ON public.activity_tags FOR INSERT WITH CHECK ((auth.uid() = user_id));

CREATE POLICY "Users insert own tag defs" ON public.activity_tag_definitions FOR INSERT WITH CHECK ((auth.uid() = user_id));

CREATE POLICY "Users update own activity tags" ON public.activity_tags FOR UPDATE USING ((auth.uid() = user_id));

CREATE POLICY "Users update own tag defs" ON public.activity_tag_definitions FOR UPDATE USING ((auth.uid() = user_id));

CREATE POLICY "Users view own activity tags" ON public.activity_tags FOR SELECT USING ((auth.uid() = user_id));

CREATE POLICY "Users view own tag defs" ON public.activity_tag_definitions FOR SELECT USING ((auth.uid() = user_id));

CREATE POLICY activities_delete_own ON public.activities FOR DELETE USING ((auth.uid() = user_id));

CREATE POLICY activities_insert_own ON public.activities FOR INSERT WITH CHECK ((auth.uid() = user_id));

CREATE POLICY activities_select_own ON public.activities FOR SELECT USING ((auth.uid() = user_id));

CREATE POLICY activities_update_own ON public.activities FOR UPDATE USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));

CREATE POLICY activity_streams_delete_own ON public.activity_streams FOR DELETE USING ((auth.uid() = user_id));

CREATE POLICY activity_streams_insert_own ON public.activity_streams FOR INSERT WITH CHECK ((auth.uid() = user_id));

CREATE POLICY activity_streams_select_own ON public.activity_streams FOR SELECT USING ((auth.uid() = user_id));

CREATE POLICY activity_streams_update_own ON public.activity_streams FOR UPDATE USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));

CREATE POLICY activity_types_select_all ON public.activity_types FOR SELECT TO authenticated USING (true);

CREATE POLICY allow_authenticated_select ON public.journal_column_registry FOR SELECT TO authenticated USING (true);

CREATE POLICY eight_sleep_nights_select_own ON public.eight_sleep_nights FOR SELECT TO authenticated USING ((auth.uid() = user_id));

CREATE POLICY food_products_select_own ON public.food_products FOR SELECT TO authenticated USING ((auth.uid() = user_id));

CREATE POLICY goals_delete_own ON public.goals FOR DELETE USING ((auth.uid() = user_id));

CREATE POLICY goals_insert_own ON public.goals FOR INSERT WITH CHECK ((auth.uid() = user_id));

CREATE POLICY goals_select_own ON public.goals FOR SELECT USING ((auth.uid() = user_id));

CREATE POLICY goals_update_own ON public.goals FOR UPDATE USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));

CREATE POLICY hevy_body_measurements_select_own ON public.hevy_body_measurements FOR SELECT TO authenticated USING ((auth.uid() = user_id));

CREATE POLICY hevy_exercise_templates_select_own ON public.hevy_exercise_templates FOR SELECT TO authenticated USING ((auth.uid() = user_id));

CREATE POLICY hevy_routines_select_own ON public.hevy_routines FOR SELECT TO authenticated USING ((auth.uid() = user_id));

CREATE POLICY hevy_workouts_select_own ON public.hevy_workouts FOR SELECT TO authenticated USING ((auth.uid() = user_id));

CREATE POLICY integration_events_select_own ON public.integration_events FOR SELECT TO authenticated USING ((user_id = auth.uid()));

CREATE POLICY measurements_delete_own ON public.measurements FOR DELETE USING ((auth.uid() = user_id));

CREATE POLICY measurements_insert_own ON public.measurements FOR INSERT WITH CHECK ((auth.uid() = user_id));

CREATE POLICY measurements_select_own ON public.measurements FOR SELECT USING ((auth.uid() = user_id));

CREATE POLICY measurements_update_own ON public.measurements FOR UPDATE USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));

CREATE POLICY notes_delete_own ON public.notes FOR DELETE USING ((auth.uid() = user_id));

CREATE POLICY notes_insert_own ON public.notes FOR INSERT WITH CHECK ((auth.uid() = user_id));

CREATE POLICY notes_select_own ON public.notes FOR SELECT USING ((auth.uid() = user_id));

CREATE POLICY notes_update_own ON public.notes FOR UPDATE USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));

CREATE POLICY plan_templates_delete_own ON public.plan_templates FOR DELETE USING ((auth.uid() = user_id));

CREATE POLICY plan_templates_insert_own ON public.plan_templates FOR INSERT WITH CHECK ((auth.uid() = user_id));

CREATE POLICY plan_templates_select_own ON public.plan_templates FOR SELECT USING ((auth.uid() = user_id));

CREATE POLICY plan_templates_update_own ON public.plan_templates FOR UPDATE USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));

CREATE POLICY programs_delete_own ON public.programs FOR DELETE USING ((auth.uid() = user_id));

CREATE POLICY programs_insert_own ON public.programs FOR INSERT WITH CHECK ((auth.uid() = user_id));

CREATE POLICY programs_select_own ON public.programs FOR SELECT USING ((auth.uid() = user_id));

CREATE POLICY programs_update_own ON public.programs FOR UPDATE USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));

CREATE POLICY strava_oauth_states_delete_own ON public.strava_oauth_states FOR DELETE TO authenticated USING ((user_id = auth.uid()));

CREATE POLICY strava_oauth_states_insert_own ON public.strava_oauth_states FOR INSERT TO authenticated WITH CHECK ((user_id = auth.uid()));

CREATE POLICY strava_oauth_states_select_own ON public.strava_oauth_states FOR SELECT TO authenticated USING ((user_id = auth.uid()));

CREATE POLICY strava_oauth_states_update_own ON public.strava_oauth_states FOR UPDATE TO authenticated USING ((user_id = auth.uid())) WITH CHECK ((user_id = auth.uid()));

CREATE POLICY tag_definitions_delete_own ON public.tag_definitions FOR DELETE USING ((auth.uid() = user_id));

CREATE POLICY tag_definitions_insert_own ON public.tag_definitions FOR INSERT WITH CHECK ((auth.uid() = user_id));

CREATE POLICY tag_definitions_select_own ON public.tag_definitions FOR SELECT USING ((auth.uid() = user_id));

CREATE POLICY tag_definitions_update_own ON public.tag_definitions FOR UPDATE USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));

CREATE POLICY tags_delete_own ON public.tags FOR DELETE USING ((auth.uid() = user_id));

CREATE POLICY tags_insert_own ON public.tags FOR INSERT WITH CHECK ((auth.uid() = user_id));

CREATE POLICY tags_select_own ON public.tags FOR SELECT USING ((auth.uid() = user_id));

CREATE POLICY tags_update_own ON public.tags FOR UPDATE USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));

CREATE POLICY uch_delete_own ON public.user_config_history FOR DELETE USING ((auth.uid() = user_id));

CREATE POLICY uch_insert_own ON public.user_config_history FOR INSERT WITH CHECK ((auth.uid() = user_id));

CREATE POLICY uch_select_own ON public.user_config_history FOR SELECT USING ((auth.uid() = user_id));

CREATE POLICY uch_update_own ON public.user_config_history FOR UPDATE USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));

CREATE POLICY "users read own strava activities" ON public.strava_activities FOR SELECT USING ((auth.uid() = user_id));

CREATE POLICY users_delete_own ON public.journal_entries FOR DELETE TO authenticated USING ((user_id = auth.uid()));

CREATE POLICY users_delete_own ON public.journal_settings FOR DELETE TO authenticated USING ((user_id = auth.uid()));

CREATE POLICY users_delete_own_strava ON public.strava_activities FOR DELETE TO authenticated USING ((auth.uid() = user_id));

CREATE POLICY users_insert_own ON public.journal_entries FOR INSERT TO authenticated WITH CHECK ((user_id = auth.uid()));

CREATE POLICY users_insert_own ON public.journal_settings FOR INSERT WITH CHECK ((user_id = auth.uid()));

CREATE POLICY users_insert_own_strava ON public.strava_activities FOR INSERT TO authenticated WITH CHECK ((auth.uid() = user_id));

CREATE POLICY users_manage_own_integrations ON public.user_integrations USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));

CREATE POLICY users_manage_own_meals ON public.meals USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));

CREATE POLICY users_read_own_activity ON public.oura_daily_activity USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));

CREATE POLICY users_select_own ON public.journal_entries FOR SELECT TO authenticated USING ((user_id = auth.uid()));

CREATE POLICY users_select_own ON public.journal_settings FOR SELECT USING ((user_id = auth.uid()));

CREATE POLICY users_update_own ON public.journal_entries FOR UPDATE TO authenticated USING ((user_id = auth.uid())) WITH CHECK ((user_id = auth.uid()));

CREATE POLICY users_update_own ON public.journal_settings FOR UPDATE USING ((user_id = auth.uid())) WITH CHECK ((user_id = auth.uid()));

CREATE POLICY users_update_own_strava ON public.strava_activities FOR UPDATE TO authenticated USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));

CREATE POLICY whoop_workouts_select_own ON public.whoop_workouts FOR SELECT TO authenticated USING ((auth.uid() = user_id));

CREATE POLICY workout_sets_delete_own ON public.workout_sets FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public.workouts w
  WHERE ((w.id = workout_sets.workout_id) AND (w.user_id = auth.uid())))));

CREATE POLICY workout_sets_insert_own ON public.workout_sets FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public.workouts w
  WHERE ((w.id = workout_sets.workout_id) AND (w.user_id = auth.uid())))));

CREATE POLICY workout_sets_select_own ON public.workout_sets FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public.workouts w
  WHERE ((w.id = workout_sets.workout_id) AND (w.user_id = auth.uid())))));

CREATE POLICY workout_sets_update_own ON public.workout_sets FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public.workouts w
  WHERE ((w.id = workout_sets.workout_id) AND (w.user_id = auth.uid())))));

CREATE POLICY workouts_delete_own ON public.workouts FOR DELETE USING ((auth.uid() = user_id));

CREATE POLICY workouts_insert_own ON public.workouts FOR INSERT WITH CHECK ((auth.uid() = user_id));

CREATE POLICY workouts_select_own ON public.workouts FOR SELECT USING ((auth.uid() = user_id));

CREATE POLICY workouts_update_own ON public.workouts FOR UPDATE USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));

-- ============================================================================
-- Permissions, stated in full so they don't depend on the project's defaults
-- ============================================================================

revoke all on table
  public.activities, public.activity_streams, public.activity_tag_definitions,
  public.activity_tags, public.activity_types, public.ai_usage, public.daily_analysis,
  public.eight_sleep_nights, public.exercise_logs, public.exercises, public.favorite_meals,
  public.fitness_plans, public.food_products, public.goals, public.hevy_body_measurements,
  public.hevy_exercise_templates, public.hevy_routines, public.hevy_workouts,
  public.integration_events, public.journal_column_registry, public.journal_entries,
  public.journal_settings, public.meals, public.measurements, public.notes,
  public.oura_daily_activity, public.oura_daily_sleep, public.plan_templates, public.programs,
  public.strava_activities, public.strava_oauth_states, public.tag_definitions, public.tags,
  public.user_config_history, public.user_integrations, public.user_settings,
  public.whoop_oauth_states, public.whoop_workouts, public.workout_logs, public.workout_sets,
  public.workouts
from public, anon, authenticated, service_role;

grant all on table
  public.activities, public.activity_streams, public.activity_tag_definitions,
  public.activity_tags, public.activity_types, public.ai_usage, public.exercise_logs,
  public.exercises, public.favorite_meals, public.fitness_plans, public.goals,
  public.integration_events, public.journal_column_registry, public.journal_entries,
  public.journal_settings, public.meals, public.measurements, public.notes,
  public.oura_daily_activity, public.oura_daily_sleep, public.plan_templates, public.programs,
  public.strava_activities, public.strava_oauth_states, public.tag_definitions, public.tags,
  public.user_config_history, public.user_settings, public.workout_logs, public.workout_sets,
  public.workouts
to anon, authenticated, service_role;

grant select on table
  public.daily_analysis, public.food_products, public.hevy_body_measurements,
  public.hevy_exercise_templates, public.hevy_routines, public.hevy_workouts,
  public.whoop_workouts
to authenticated;

grant all on table
  public.daily_analysis, public.food_products, public.hevy_body_measurements,
  public.hevy_exercise_templates, public.hevy_routines, public.hevy_workouts,
  public.whoop_workouts
to service_role;

grant select, truncate, references, trigger, maintain on table
  public.eight_sleep_nights
to authenticated;

grant all on table
  public.eight_sleep_nights
to service_role;

grant delete, truncate, references, trigger, maintain on table
  public.user_integrations
to authenticated;

grant all on table
  public.user_integrations
to service_role;

grant all on table
  public.whoop_oauth_states
to service_role;

-- The saved logins for Strava, Whoop and the rest stay on the server: the app can
-- see that a connection exists, never its tokens.
grant select (id, user_id, service, expires_at, athlete_id, created_at, updated_at)
  on table public.user_integrations to authenticated;

revoke all on sequence public.integration_events_id_seq from public, anon, authenticated, service_role;
grant all on sequence public.integration_events_id_seq to anon, authenticated, service_role;

revoke all on function public.app_bootstrap(date,date,date,text[],text[]) from public, anon, authenticated, service_role;
grant execute on function public.app_bootstrap(date,date,date,text[],text[]) to authenticated, service_role;
revoke all on function public.compute_hr_zones_from_streams(jsonb,integer) from public, anon, authenticated, service_role;
grant execute on function public.compute_hr_zones_from_streams(jsonb,integer) to service_role;
revoke all on function public.exercises_find_by_names_or_aliases(text[]) from public, anon, authenticated, service_role;
grant execute on function public.exercises_find_by_names_or_aliases(text[]) to authenticated, service_role;
revoke all on function public.increment_ai_usage(uuid) from public, anon, authenticated, service_role;
grant execute on function public.increment_ai_usage(uuid) to service_role;
revoke all on function public.promote_custom_journal_columns() from public, anon, authenticated, service_role;
grant execute on function public.promote_custom_journal_columns() to service_role;
revoke all on function public.recompute_hr_zones(integer) from public, anon, authenticated, service_role;
grant execute on function public.recompute_hr_zones(integer) to service_role;
revoke all on function public.set_oura_token(text) from public, anon, authenticated, service_role;
grant execute on function public.set_oura_token(text) to authenticated, service_role;
revoke all on function public.to_date_immutable(timestamp with time zone) from public, anon, authenticated, service_role;
grant execute on function public.to_date_immutable(timestamp with time zone) to public, anon, authenticated, service_role;
revoke all on function public.trg_compute_hr_zones() from public, anon, authenticated, service_role;
grant execute on function public.trg_compute_hr_zones() to service_role;

-- Tables added later by a migration get the same starting permissions as on the
-- original project. Row-level security is what protects them: every migration
-- that adds a table must also turn it on (the tests check).
alter default privileges for role postgres in schema public
  grant all on tables to anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  grant all on sequences to anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  grant execute on functions to anon, authenticated, service_role;

-- ============================================================================
-- Starting library: activity types and exercises
-- ============================================================================

insert into public.activity_types
  (id, label, internal_category, provider_mappings, default_metrics, sort_order, metadata)
values
  ('strength_training', 'Strength Training', 'strength', '{"strava":["WeightTraining","Workout","Crossfit"]}', '{}', 10, '{}'),
  ('run', 'Run', 'cardio', '{"strava":["Run","TrailRun","VirtualRun"]}', '{}', 20, '{}'),
  ('cycling', 'Cycling', 'cardio', '{"strava":["Ride","VirtualRide","MountainBikeRide","GravelRide","EBikeRide","Velomobile","Handcycle"]}', '{}', 30, '{}'),
  ('swimming', 'Swimming', 'cardio', '{"strava":["Swim","OpenWaterSwim"]}', '{}', 40, '{}'),
  ('yoga_mobility', 'Yoga / Mobility', 'mobility', '{"strava":["Yoga","Pilates","Stretching"]}', '{}', 50, '{}'),
  ('cardio', 'Cardio', 'cardio', '{"strava":["Walk","Hike","Elliptical","StairStepper","Rowing","IceSkate","RollerSki"]}', '{}', 60, '{}'),
  ('sport', 'Sport', 'sport', '{"strava":["Soccer","Tennis","Basketball","Pickleball","Golf","Ski","BackcountrySki","NordicSki","Snowboard","Surfing","Kayaking","Canoeing","StandUpPaddling","Skateboard","AlpineSki","Sailing","Wheelchair","Windsurf","Kitesurf","RockClimbing","Squash","Badminton","TableTennis","InlineSkate"]}', '{}', 70, '{}'),
  ('rest', 'Rest', 'rest', '{}', '{}', 80, '{}'),
  ('other', 'Other', 'other', '{}', '{}', 90, '{}');

insert into public.exercises
  (id, name, description, muscle_group, modality, primary_muscle, secondary_muscles, equipment, exercise_type, aliases, metadata)
values
  ('ab-wheel-rollout', 'Ab Wheel Rollout', 'From knees, roll a wheel forward and back; advanced anti-extension move.', 'core', 'strength', 'abdominals', array['lats', 'shoulders'], 'other', 'bodyweight_reps', '{}', '{"muscles_source":"seed","default_loading":"bodyweight"}'),
  ('arnold-press', 'Arnold Press', 'Dumbbell press that rotates from palms-in to palms-out; hits all three deltoid heads.', 'shoulders', 'strength', 'shoulders', array['triceps'], 'dumbbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('back-extension', 'Hyperextension / Back Extension', 'On a 45° bench, hinge down and back up; strengthens spinal erectors and glutes.', 'hips_lower_back', 'strength', 'lower_back', array['glutes', 'hamstrings'], 'other', 'bodyweight_reps', '{}', '{"muscles_source":"seed","default_loading":"bodyweight"}'),
  ('barbell-back-squat', 'Barbell Back Squat', 'Bar across upper back; squat down and stand. The cornerstone lower-body lift.', 'quads', 'strength', 'quadriceps', array['glutes', 'hamstrings', 'lower_back'], 'barbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('barbell-bench-press', 'Barbell Bench Press', 'Lying flat on a bench, press a barbell from chest to lockout. The benchmark horizontal-push lift for overall chest mass.', 'chest', 'strength', 'chest', array['triceps', 'shoulders'], 'barbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('barbell-curl', 'Barbell Curl', 'Standing curl with a straight or EZ bar; the standard mass-builder for biceps.', 'biceps', 'strength', 'biceps', array['forearms'], 'barbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('barbell-overhead-press', 'Overhead Press (Barbell)', 'Standing, press a barbell overhead. Foundational vertical-push lift for delts and triceps.', 'shoulders', 'strength', 'shoulders', array['triceps', 'upper_back'], 'barbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('bent-over-barbell-row', 'Bent-Over Barbell Row', 'Hinge at the hips and row a barbell to the lower chest; builds mid/upper-back thickness.', 'back', 'strength', 'upper_back', array['lats', 'biceps', 'lower_back'], 'barbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('bent-over-dumbbell-row', 'Bent-Over Dumbbell Row', 'Hinge at the hips and row dumbbells to the lower ribs — single-arm (with one knee/hand braced on a bench) or two-arm (both at once). Builds lat and mid-back thickness.', 'back', 'strength', 'lats', array['upper_back', 'biceps', 'forearms'], 'dumbbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('bird-dog', 'Bird Dog', 'On all fours, extend opposite arm and leg; complements dead bug, trains anti-rotation.', 'core', 'strength', 'abdominals', array['lower_back', 'glutes'], 'none', 'bodyweight_reps', '{}', '{"muscles_source":"seed","default_loading":"bodyweight"}'),
  ('bulgarian-split-squat', 'Bulgarian Split Squat', 'Rear foot elevated on a bench, single-leg squat with the front leg; heavy unilateral quad/glute work.', 'quads', 'strength', 'quadriceps', array['glutes', 'hamstrings', 'adductors'], 'dumbbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('burpee', 'Burpee', 'Drop to push-up, jump back up; full-body conditioning move.', 'full_body', 'strength', 'full_body', array['chest', 'quadriceps', 'shoulders'], 'none', 'bodyweight_reps', '{}', '{"muscles_source":"seed","default_loading":"bodyweight"}'),
  ('cable-fly', 'Cable Fly', 'Standing between two cables, pull handles across the body to contract the chest.', 'chest', 'strength', 'chest', array['shoulders'], 'machine', 'weight_reps', array['Cable Crossover / Fly', 'Cable Flys'], '{"muscles_source":"seed"}'),
  ('cable-woodchopper', 'Cable Woodchopper', 'Cable pull diagonally across the body; trains rotational core power.', 'core', 'strength', 'abdominals', array['shoulders'], 'machine', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('chest-dip', 'Chest Dip', 'Leaning forward on parallel bars, lower and press up; emphasizes lower chest and triceps.', 'chest', 'strength', 'chest', array['triceps', 'shoulders'], 'none', 'bodyweight_reps', array['Dips (Chest Focused)'], '{"muscles_source":"seed","default_loading":"bodyweight"}'),
  ('chin-up', 'Chin-Up', 'Same as pull-up but underhand; hits lats and biceps harder.', 'back', 'strength', 'lats', array['biceps', 'upper_back'], 'none', 'bodyweight_reps', '{}', '{"muscles_source":"seed","default_loading":"bodyweight"}'),
  ('clean-and-press', 'Clean & Press', 'Lift a bar from floor to shoulders and then overhead; explosive full-body power lift.', 'full_body', 'strength', 'full_body', array['shoulders', 'quadriceps', 'glutes', 'traps'], 'barbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('close-grip-bench-press', 'Close-Grip Bench Press', 'Bench press with hands shoulder-width; primary compound triceps builder.', 'triceps', 'strength', 'triceps', array['chest', 'shoulders'], 'barbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('concentration-curl', 'Concentration Curl', 'Seated, single-arm curl with elbow braced on inner thigh; pure biceps peak work.', 'biceps', 'strength', 'biceps', '{}', 'dumbbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('crunch', 'Crunch', 'Lying on the back, curl the upper torso toward the knees; classic upper-ab move.', 'core', 'strength', 'abdominals', '{}', 'none', 'bodyweight_reps', '{}', '{"muscles_source":"seed","default_loading":"bodyweight"}'),
  ('dead-bug', 'Dead Bug', 'Lying on back, alternately extend opposite arm and leg; teaches core stability without strain.', 'core', 'strength', 'abdominals', '{}', 'none', 'bodyweight_reps', '{}', '{"muscles_source":"seed","default_loading":"bodyweight"}'),
  ('deadlift', 'Deadlift', 'Lift a loaded barbell from the floor to a standing position. Trains the entire posterior chain — back, glutes, hamstrings.', 'back', 'strength', 'glutes', array['hamstrings', 'quadriceps', 'lower_back', 'upper_back', 'lats', 'traps'], 'barbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('decline-push-up', 'Decline Push-Up', 'Push-up with feet on a bench or box; shifts load toward upper chest and front delts.', 'chest', 'strength', 'chest', array['shoulders', 'triceps'], 'none', 'bodyweight_reps', array['Push-Up with Feet Elevated (Decline Push-Up)', 'Pushup with Feet Up'], '{"muscles_source":"seed","default_loading":"bodyweight"}'),
  ('dumbbell-bench-press', 'Dumbbell Bench Press', 'Bench press with two dumbbells; allows a deeper stretch and corrects side-to-side imbalances.', 'chest', 'strength', 'chest', array['triceps', 'shoulders'], 'dumbbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('dumbbell-curl', 'Dumbbell Curl', 'Alternating or simultaneous curls with dumbbells; allows wrist rotation (supination).', 'biceps', 'strength', 'biceps', array['forearms'], 'dumbbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('dumbbell-fly', 'Dumbbell Fly', 'Lying flat, arms slightly bent, lower dumbbells out in an arc and squeeze back together. Isolation move for chest stretch.', 'chest', 'strength', 'chest', array['shoulders'], 'dumbbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('dumbbell-shoulder-press', 'Dumbbell Shoulder Press', 'Seated or standing press with dumbbells; greater range of motion than barbell.', 'shoulders', 'strength', 'shoulders', array['triceps'], 'dumbbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('dumbbell-squat', 'Dumbbell Squat', 'Squat with a dumbbell held in each hand at the sides; lighter-loading alternative to a barbell back squat, easy on the spine.', 'quads', 'strength', 'quadriceps', array['glutes', 'hamstrings'], 'dumbbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('face-pull', 'Face Pull', 'Cable pull to the face with elbows high; targets rear delts, traps, and rotator cuff for posture.', 'back', 'strength', 'shoulders', array['upper_back', 'traps'], 'machine', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('farmers-carry', 'Farmer''s Carry', 'Walk with heavy dumbbells/kettlebells at your sides; builds grip, traps, and core.', 'forearms', 'strength', 'forearms', array['traps', 'upper_back', 'abdominals'], 'dumbbell', 'weight_duration', '{}', '{"muscles_source":"seed","default_loading":"bodyweight"}'),
  ('front-raise', 'Front Raise', 'Raise dumbbells in front to shoulder height; targets the front delt.', 'shoulders', 'strength', 'shoulders', '{}', 'dumbbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('front-squat', 'Front Squat', 'Bar racked across front shoulders; emphasizes quads and upright torso.', 'quads', 'strength', 'quadriceps', array['glutes', 'abdominals', 'upper_back'], 'barbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('glute-bridge', 'Glute Bridge', 'Floor version of the hip thrust; bodyweight or loaded glute activation.', 'hamstrings_glutes', 'strength', 'glutes', array['hamstrings'], 'none', 'bodyweight_reps', '{}', '{"muscles_source":"seed","default_loading":"bodyweight"}'),
  ('goblet-squat', 'Goblet Squat', 'Squat holding a single dumbbell or kettlebell at the chest; ideal for learning the pattern.', 'quads', 'strength', 'quadriceps', array['glutes', 'adductors'], 'dumbbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('good-morning', 'Good Morning', 'Bar on upper back, hinge forward keeping the back flat; loads hamstrings and lower back.', 'hamstrings_glutes', 'strength', 'hamstrings', array['lower_back', 'glutes'], 'barbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('hammer-curl', 'Hammer Curl', 'Dumbbell curl with palms facing each other; emphasizes the brachialis and forearm.', 'biceps', 'strength', 'biceps', array['forearms'], 'dumbbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('hamstring-curl', 'Hamstring Curl', 'Lying or seated, curl a pad with the heels; isolates the hamstrings.', 'hamstrings_glutes', 'strength', 'hamstrings', array['calves'], 'machine', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('hanging-leg-raise', 'Hanging Leg Raise', 'Hang from a bar and raise legs to parallel or higher; lower-ab and hip-flexor builder.', 'core', 'strength', 'abdominals', array['forearms'], 'none', 'bodyweight_reps', '{}', '{"muscles_source":"seed","default_loading":"bodyweight"}'),
  ('hip-abduction', 'Hip Abduction', 'Push knees outward against resistance (machine or band); targets glute medius.', 'hips_lower_back', 'strength', 'abductors', array['glutes'], 'machine', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('hip-adduction', 'Hip Adduction', 'Squeeze knees inward against resistance; targets inner thigh.', 'hips_lower_back', 'strength', 'adductors', '{}', 'machine', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('hip-thrust', 'Hip Thrust', 'Upper back on a bench, drive a barbell across the hips upward; the top glute mass-builder.', 'hamstrings_glutes', 'strength', 'glutes', array['hamstrings', 'quadriceps'], 'barbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('incline-bench-press', 'Incline Bench Press', 'Bench press on a 30–45° incline; biases the upper chest and front delts.', 'chest', 'strength', 'chest', array['shoulders', 'triceps'], 'barbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('kettlebell-swing', 'Kettlebell Swing', 'Hip-hinge swing of a kettlebell to chest height; conditioning + posterior chain.', 'full_body', 'strength', 'glutes', array['hamstrings', 'lower_back', 'shoulders'], 'kettlebell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('lat-pulldown', 'Lat Pulldown', 'Seated, pull a bar down to the upper chest; vertical pulling for those who can''t yet do pull-ups.', 'back', 'strength', 'lats', array['biceps', 'upper_back'], 'machine', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('lateral-raise', 'Lateral Raise', 'Raise dumbbells out to the sides to shoulder height; isolates the side delt for width.', 'shoulders', 'strength', 'shoulders', '{}', 'dumbbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('leg-extension', 'Leg Extension', 'Seated, extend the knees against a pad; isolates the quads.', 'quads', 'strength', 'quadriceps', '{}', 'machine', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('leg-press', 'Leg Press', 'Seated, press a sled away with the feet; allows heavy quad loading with low-back support.', 'quads', 'strength', 'quadriceps', array['glutes', 'hamstrings'], 'machine', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('overhead-triceps-extension', 'Overhead Triceps Extension', 'Press a dumbbell or rope cable from behind the head; stretches and loads the long head.', 'triceps', 'strength', 'triceps', '{}', 'dumbbell', 'weight_reps', array['Overhead Tricep Extension'], '{"muscles_source":"seed"}'),
  ('plank', 'Plank', 'Hold a forearm/toes position with a straight body; total core anti-extension hold.', 'core', 'strength', 'abdominals', array['shoulders'], 'none', 'duration', '{}', '{"muscles_source":"seed","default_loading":"bodyweight"}'),
  ('preacher-curl', 'Preacher Curl', 'Curl with the upper arm braced on a pad; isolates the lower biceps and removes momentum.', 'biceps', 'strength', 'biceps', array['forearms'], 'barbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('pull-up', 'Pull-Up', 'Hang from a bar (overhand) and pull chin above it; primary lat-width exercise.', 'back', 'strength', 'lats', array['upper_back', 'biceps', 'forearms'], 'none', 'bodyweight_reps', '{}', '{"muscles_source":"seed","default_loading":"bodyweight"}'),
  ('push-up', 'Push-Up', 'Bodyweight horizontal press; scalable to any level and great for shoulder stability.', 'chest', 'strength', 'chest', array['triceps', 'shoulders', 'abdominals'], 'none', 'bodyweight_reps', array['Pushups'], '{"muscles_source":"seed","default_loading":"bodyweight"}'),
  ('rear-delt-fly', 'Rear Delt Fly', 'Bent-over reverse fly with dumbbells or cables; develops the rear delt and upper back.', 'shoulders', 'strength', 'shoulders', array['upper_back'], 'dumbbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('reverse-wrist-curl', 'Reverse Wrist Curl', 'Same setup but palms down; trains wrist extensors.', 'forearms', 'strength', 'forearms', '{}', 'barbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('romanian-deadlift', 'Romanian Deadlift (RDL)', 'Hinge at the hips with slightly bent knees, lower the bar along the legs; isolates hamstrings and glutes.', 'hamstrings_glutes', 'strength', 'hamstrings', array['glutes', 'lower_back'], 'barbell', 'weight_reps', array['Romanian Deadlift'], '{"muscles_source":"seed"}'),
  ('russian-twist', 'Russian Twist', 'Seated leaned back, rotate a weight side to side; targets the obliques.', 'core', 'strength', 'abdominals', '{}', 'none', 'bodyweight_reps', '{}', '{"muscles_source":"seed","default_loading":"bodyweight"}'),
  ('seated-cable-row', 'Seated Cable Row', 'Seated, pull a cable handle to the torso. Emphasizes mid-back with controlled form.', 'back', 'strength', 'upper_back', array['lats', 'biceps'], 'machine', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('seated-calf-raise', 'Seated Calf Raise', 'Same motion seated; biases the soleus.', 'calves', 'strength', 'calves', '{}', 'machine', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('shrug', 'Shrug', 'Hold dumbbells or a barbell at the sides and lift the shoulders straight up toward the ears; isolates the upper traps.', 'shoulders', 'strength', 'traps', array['forearms'], 'dumbbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('single-leg-deadlift', 'Single-Leg Deadlift', 'Hinge on one leg with weight in the opposite hand; trains balance and posterior chain.', 'hamstrings_glutes', 'strength', 'hamstrings', array['glutes', 'lower_back'], 'dumbbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('sit-up', 'Sit-Up', 'Full torso lift from the floor; trains abs through a longer range.', 'core', 'strength', 'abdominals', '{}', 'none', 'bodyweight_reps', '{}', '{"muscles_source":"seed","default_loading":"bodyweight"}'),
  ('skull-crusher', 'Skull Crusher (Lying Tricep Extension)', 'Lying on a bench, lower an EZ bar to the forehead and extend; classic mass move.', 'triceps', 'strength', 'triceps', '{}', 'barbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('snatch', 'Snatch', 'Lift a bar from floor to overhead in one motion; Olympic lift training power and coordination.', 'full_body', 'strength', 'full_body', array['shoulders', 'quadriceps', 'glutes', 'traps'], 'barbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('split-squat', 'Split Squat (Static Lunge)', 'Staggered stance with both feet on the floor; lower the back knee toward the ground and stand. The standing-still version of a lunge.', 'quads', 'strength', 'quadriceps', array['glutes', 'hamstrings'], 'dumbbell', 'weight_reps', array['Split Squats'], '{"muscles_source":"seed"}'),
  ('standing-calf-raise', 'Standing Calf Raise', 'Rise onto the toes against load; targets the gastrocnemius.', 'calves', 'strength', 'calves', '{}', 'machine', 'weight_reps', array['Calf Raises'], '{"muscles_source":"seed"}'),
  ('t-bar-row', 'T-Bar Row', 'Row a landmine-loaded bar between the legs. Heavy mid-back builder.', 'back', 'strength', 'upper_back', array['lats', 'biceps', 'lower_back'], 'barbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('thruster', 'Thruster', 'Front squat into an overhead press; full-body strength + cardio.', 'full_body', 'strength', 'full_body', array['quadriceps', 'shoulders', 'glutes', 'triceps'], 'barbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('triceps-dip', 'Triceps Dip', 'On parallel bars or a bench, lower and press; bodyweight tricep + chest builder.', 'triceps', 'strength', 'triceps', array['chest', 'shoulders'], 'none', 'bodyweight_reps', '{}', '{"muscles_source":"seed","default_loading":"bodyweight"}'),
  ('triceps-pushdown', 'Triceps Pushdown', 'Standing cable pushdown with a bar or rope; isolates all three triceps heads.', 'triceps', 'strength', 'triceps', '{}', 'machine', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('turkish-get-up', 'Turkish Get-Up', 'Lie down with weight overhead, stand up while keeping it locked out; full-body stability.', 'full_body', 'strength', 'full_body', array['shoulders', 'abdominals', 'glutes'], 'kettlebell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('upright-row', 'Upright Row', 'Pull a bar or dumbbells straight up under the chin; works delts and traps.', 'shoulders', 'strength', 'shoulders', array['traps', 'biceps'], 'barbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('walking-lunge', 'Walking Lunge', 'Step forward into a lunge alternating legs; trains quads, glutes, and balance.', 'quads', 'strength', 'quadriceps', array['glutes', 'hamstrings'], 'dumbbell', 'weight_reps', '{}', '{"muscles_source":"seed"}'),
  ('wrist-curl', 'Wrist Curl', 'Seated, curl a barbell or dumbbells with palms up; isolates wrist flexors.', 'forearms', 'strength', 'forearms', '{}', 'barbell', 'weight_reps', '{}', '{"muscles_source":"seed"}');

-- ============================================================================
-- Scheduled jobs (times are UTC)
-- ============================================================================

-- The Eight Sleep jobs run at both possible UTC hours and act only when it's
-- 07:00 or 10:00 Pacific, so they follow daylight saving.
select cron.schedule('sync-eight-sleep-0700', '0 14,15 * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url')
           || '/functions/v1/sync-eight-sleep',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_shared_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  )
  where extract(hour from now() at time zone 'America/Los_Angeles') = 7
  $job$);

select cron.schedule('sync-eight-sleep-1000', '0 17,18 * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url')
           || '/functions/v1/sync-eight-sleep',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_shared_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  )
  where extract(hour from now() at time zone 'America/Los_Angeles') = 10
  $job$);

select cron.schedule('sync-oura-daily', '0 8 * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url')
           || '/functions/v1/sync-oura-nightly',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_shared_secret')
    ),
    body := '{}'::jsonb
  )
  $job$);

select cron.schedule('sync-strava-daily', '13 10 * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url')
           || '/functions/v1/sync-strava',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_shared_secret')
    ),
    body := '{}'::jsonb
  )
  $job$);

select cron.schedule('sync-whoop-daily', '27 11 * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url')
           || '/functions/v1/sync-whoop',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_shared_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  )
  $job$);

select cron.schedule('sync-hevy-daily', '41 11 * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url')
           || '/functions/v1/sync-hevy',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_shared_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  )
  $job$);

select cron.schedule('promote-journal-columns', '0 11 * * 0', $job$ select public.promote_custom_journal_columns() $job$);

select cron.schedule('cleanup-ai-usage', '0 4 1 * *', $job$ delete from public.ai_usage where day < (current_date - interval '90 days') $job$);

select cron.schedule('cleanup-integration-events', '0 4 1 * *', $job$ delete from public.integration_events where created_at < (now() - interval '90 days') $job$);

select cron.schedule('cleanup-strava-oauth-states', '0 4 1 * *', $job$ delete from public.strava_oauth_states where created_at < now() - interval '1 day' $job$);

select cron.schedule('cleanup-whoop-oauth-states', '5 4 1 * *', $job$ delete from public.whoop_oauth_states where created_at < now() - interval '1 day' $job$);

-- ============================================================================
-- Migration history: everything up to here is already included
-- ============================================================================

create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (
  version text primary key,
  statements text[],
  name text
);
insert into supabase_migrations.schema_migrations (version, name) values
  ('20260101', 'baseline'),
  ('20260330000000', 'create_fitness_plans'),
  ('20260330010000', 'create_oura_daily_sleep'),
  ('20260408', 'add_fitness_profile'),
  ('20260409', 'create_workout_logs'),
  ('20260410', 'add_workout_plan'),
  ('20260411', 'add_logged_weights'),
  ('20260412000000', 'add_sets_completed'),
  ('20260412010000', 'create_exercise_logs'),
  ('20260417000000', 'add_fitness_plan_targets'),
  ('20260417010000', 'create_ai_usage'),
  ('20260417020000', 'drop_redundant_strava_policy'),
  ('20260417030000', 'pg_cron_vault'),
  ('20260418', 'schedule_promote_journal_columns'),
  ('20260422', 'cleanup_ai_usage'),
  ('20260501000000', 'create_exercises_table'),
  ('20260501010000', 'add_exercise_id_to_exercise_logs'),
  ('20260501020000', 'create_activity_tags'),
  ('20260501030000', 'create_activity_tag_definitions'),
  ('20260501040000', 'alter_activity_tag_definitions_applies_to'),
  ('20260513000000', 'v2_schema'),
  ('20260513010000', 'v2_port'),
  ('20260514000000', 'create_integration_events'),
  ('20260514010000', 'schedule_monitor_strava_health'),
  ('20260514020000', 'oura_cron_shared_secret'),
  ('20260515000000', 'add_shrug_exercise'),
  ('20260515010000', 'merge_bent_over_dumbbell_rows'),
  ('20260518000000', 'seed_exercise_aliases'),
  ('20260518010000', 'rename_cable_fly_and_decline_push_up'),
  ('20260518020000', 'exercises_find_helper'),
  ('20260610180000', 'harden_view_and_function_grants'),
  ('20260610181000', 'harden_promote_journal_columns'),
  ('20260610182000', 'dedupe_planned_workouts_unique_idx'),
  ('20260610190000', 'journal_resweep_registered_columns'),
  ('20260610191000', 'journal_settings_delete_policy'),
  ('20260610192000', 'strava_oauth_states'),
  ('20260702000000', 'integration_events_vercel_provider'),
  ('20260705000000', 'daily_analysis_from_activities'),
  ('20260721000000', 'monitor_apple_health'),
  ('20260721010000', 'remove_strava_integration'),
  ('20260722000000', 'google_health_integration'),
  ('20260722010000', 'schedule_sync_google_health'),
  ('20260926000000', 'restore_strava_integration'),
  ('20260926010000', 'drop_public_daily_summaries'),
  ('20260926015000', 'set_oura_token'),
  ('20260926020000', 'hide_integration_tokens_from_clients'),
  ('20260927000000', 'integration_events_backup_provider'),
  ('20260927010000', 'eight_sleep_nights'),
  ('20260927020000', 'eight_sleep_monitoring'),
  ('20260927030000', 'retire_oura_from_app'),
  ('20261004000000', 'eight_sleep_twice_daily'),
  ('20261004010000', 'eight_sleep_first_sync_7am'),
  ('20261010000000', 'app_bootstrap'),
  ('20261114000000', 'hevy_integration'),
  ('20261114010000', 'exercise_catalog'),
  ('20261114020000', 'food_products'),
  ('20261114030000', 'gym_mode'),
  ('20261115000000', 'bootstrap_set_source'),
  ('20261115010000', 'signed_in_only_reads'),
  ('20261115020000', 'whoop_integration')
on conflict (version) do nothing;
