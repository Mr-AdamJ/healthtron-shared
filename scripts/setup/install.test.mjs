// Does supabase/install/install.sql build a working, private database?
// Runs on an in-memory Postgres: no account, network or Docker needed.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { at, migrationFiles, migrationSql } from './lib.mjs'
import { vaultSql } from './secrets.mjs'
import { as, emptyProject, installSql, request } from './testdb.mjs'

const A = '00000000-0000-4000-8000-00000000000a'
const B = '00000000-0000-4000-8000-00000000000b'
const WORKOUT = '00000000-0000-4000-8000-0000000000aa'

// Readable by everyone signed in: the shared library, nothing about a person.
const SHARED = ['activity_types', 'exercises', 'journal_column_registry']

let db
const rows = async sql => (await db.query(sql)).rows

beforeAll(async () => {
  db = await emptyProject()
  await request(db, installSql())
  // Anything newer than the install file, as `npm run db:update` would add it.
  const have = new Set((await rows('select version from supabase_migrations.schema_migrations')).map(r => r.version))
  for (const m of migrationFiles()) if (!have.has(m.version)) await request(db, migrationSql(m))
  await db.exec(`insert into auth.users (id) values ('${A}'), ('${B}')`)
}, 60_000)
afterAll(() => db?.close())

describe('installing', () => {
  it('counts as having every migration it stands in for', async () => {
    const have = (await rows('select version from supabase_migrations.schema_migrations order by 1')).map(r => r.version)
    expect(have).toEqual(expect.arrayContaining(migrationFiles().map(m => m.version)))
  })

  it('comes with the exercise and activity library, and nobody’s data', async () => {
    const tables = (await rows(`select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'`)).map(r => r.relname)
    const filled = []
    for (const t of tables) if ((await rows(`select 1 from public.${t} limit 1`)).length) filled.push(t)
    expect(filled.sort()).toEqual(['activity_types', 'exercises'])
    expect(await rows('select 1 from public.exercises where is_custom or created_by is not null')).toEqual([])
  })

  it('refuses a database that already has tables, and leaves it alone', async () => {
    const other = await emptyProject()
    await other.exec('create table public.mine (n int); insert into public.mine values (7)')
    await expect(request(other, installSql())).rejects.toThrow('nothing was changed')
    expect((await other.query('select n from public.mine')).rows).toEqual([{ n: 7 }])
    expect((await other.query(`select count(*)::int n from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'`)).rows).toEqual([{ n: 1 }])
    await other.close()
  })
})

describe('privacy', () => {
  let personal
  beforeAll(async () => {
    const tables = await rows(`
      select c.relname as name, json_agg(json_build_object('name', a.attname, 'type', format_type(a.atttypid, null))) as cols
      from pg_class c join pg_attribute a on a.attrelid = c.oid
      where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped
        and (a.attname = 'user_id' or (a.attnotnull and not a.atthasdef))
      group by 1 order by 1`)
    personal = tables.filter(t => !SHARED.includes(t.name))
    // One row of A's in every table. Only who may see it matters here, so drop
    // the rules about what's in it.
    for (const c of await rows(`select conrelid::regclass::text t, conname from pg_constraint where connamespace = 'public'::regnamespace and contype in ('c', 'f')`)) {
      await db.exec(`alter table ${c.t} drop constraint "${c.conname}"`)
    }
    const value = { uuid: `'${A}'`, date: `'2026-01-01'`, jsonb: `'{}'`, 'timestamp with time zone': 'now()' }
    for (const t of personal) {
      const cols = t.cols.map(c => c.name)
      const values = t.cols.map(c => c.name === 'date' ? value.date : c.name === 'workout_id' ? `'${WORKOUT}'` : value[c.type] ?? (c.type === 'text' ? `'x'` : '1'))
      if (t.name === 'workouts') { cols.push('id'); values.push(`'${WORKOUT}'`) }
      await db.exec(`insert into public.${t.name} (${cols.join(', ')}) values (${values.join(', ')})`)
      t.overwrite = `${cols[0]} = ${values[0]}`
    }
  })

  it('locks every table', async () => {
    expect(await rows(`select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity`)).toEqual([])
  })

  const seen = async (user, table) => {
    try { return (await as(db, user, `select * from public.${table}`)).rows.length } catch (e) {
      if (/permission denied/.test(e.message)) return 0
      throw e
    }
  }

  it('shows one account’s rows to nobody else', async () => {
    expect(personal.length).toBeGreaterThan(30)
    for (const { name } of personal) {
      expect([name, await seen(B, name)]).toEqual([name, 0])
      expect([name, await seen(null, name)]).toEqual([name, 0])
    }
    expect(await seen(A, 'journal_entries')).toBe(1)
    expect(await seen(A, 'workout_sets')).toBe(1)
    expect(await seen(A, 'daily_analysis')).toBeGreaterThan(0)
    expect(await seen(B, 'daily_analysis')).toBe(0)
  })

  it('lets nobody else change or remove them', async () => {
    const attempt = async (user, sql) => {
      try { return (await as(db, user, sql)).affectedRows ?? 0 } catch (e) {
        if (/permission denied|row-level security/.test(e.message)) return 0
        throw e
      }
    }
    for (const { name, overwrite } of personal) {
      for (const user of [B, null]) {
        // A blind overwrite, reading nothing: Postgres checks that against the
        // update rules alone, so it finds holes an ordinary edit wouldn't.
        expect([name, await attempt(user, `update public.${name} set ${overwrite}`)]).toEqual([name, 0])
        expect([name, await attempt(user, `delete from public.${name}`)]).toEqual([name, 0])
      }
      expect([name, (await rows(`select count(*)::int n from public.${name}`))[0].n]).toEqual([name, 1])
    }
  })

  it('won’t let one account write as another', async () => {
    await expect(as(db, B, `insert into public.journal_entries (user_id, date, saved_at) values ('${A}', '2026-01-02', now())`)).rejects.toThrow('row-level security')
    await as(db, B, `insert into public.journal_entries (date, saved_at) values ('2026-01-02', now())`)
    expect(await seen(B, 'journal_entries')).toBe(1)
  })

  it('never shows the app a saved Strava or Whoop login', async () => {
    const hidden = (await rows(`select column_name c from information_schema.columns where table_name = 'user_integrations' and column_name like '%token%'`)).map(r => r.c)
    expect(hidden.length).toBeGreaterThan(0)
    for (const c of hidden) await expect(as(db, A, `select ${c} from public.user_integrations`)).rejects.toThrow('permission denied')
    expect((await as(db, A, 'select service from public.user_integrations')).rows).toHaveLength(1)
  })
})

describe('scheduled jobs', () => {
  it('call this copy’s own server, with its own password', async () => {
    const jobs = await rows(`select jobname, command from cron.job where command like '%http_post%' order by 1`)
    expect(jobs.map(j => j.jobname)).toEqual(expect.arrayContaining(['sync-eight-sleep-0700', 'sync-eight-sleep-1000', 'sync-hevy-daily', 'sync-oura-daily', 'sync-strava-daily', 'sync-whoop-daily']))
    await request(db, vaultSql('project_url', 'https://wrong.example'))
    await request(db, vaultSql('project_url', 'https://mine.example'))
    await request(db, vaultSql('cron_shared_secret', 'pass'))
    for (const j of jobs) {
      expect(j.command).not.toContain('supabase.co')
      // The Eight Sleep jobs only act at one hour of the day: drop that part.
      await db.exec('truncate net.calls')
      await db.exec(j.command.replace(/where extract\(hour[\s\S]*$/, ''))
      const [call] = await rows('select url, headers from net.calls')
      expect(call.url).toMatch(/^https:\/\/mine\.example\/functions\/v1\/[a-z-]+$/)
      const name = call.url.split('/').pop()
      expect([name, fs.existsSync(at('supabase/functions', name, 'index.ts'))]).toEqual([name, true])
      expect(call.headers['x-cron-secret'] ?? call.headers.Authorization).toMatch(/^(Bearer )?pass$/)
    }
  })

  it('include jobs that run inside the database, and they work', async () => {
    const jobs = await rows(`select jobname, command from cron.job where command not like '%http_post%'`)
    expect(jobs.length).toBeGreaterThanOrEqual(5)
    for (const j of jobs) await db.exec(j.command)
  })
})

describe('updating', () => {
  it('applies a migration and its record together, or neither', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'healthtron-test-'))
    fs.writeFileSync(path.join(dir, '29990101000000_fine.sql'), 'create table public.fine (id int)')
    fs.writeFileSync(path.join(dir, '29990102000000_broken.sql'), 'create table public.half (id int); select * from public.missing;')
    const [fine, broken] = migrationFiles(dir)
    await request(db, migrationSql(fine))
    await expect(request(db, migrationSql(broken))).rejects.toThrow('missing')
    fs.unlinkSync(fine.file); fs.unlinkSync(broken.file); fs.rmdirSync(dir)
    expect(await rows(`select to_regclass('public.fine') is not null fine, to_regclass('public.half') is not null half`)).toEqual([{ fine: true, half: false }])
    expect(await rows(`select version from supabase_migrations.schema_migrations where version like '2999%'`)).toEqual([{ version: '29990101000000' }])
  })
})

describe('the backup login', () => {
  it('can read everything and change nothing', async () => {
    await request(db, fs.readFileSync(at('scripts/backup/create-role.sql'), 'utf8'))
    const [r] = await rows(`select bool_and(has_table_privilege('backup_reader', oid, 'select')) reads, bool_or(has_table_privilege('backup_reader', oid, 'insert, update, delete, truncate')) writes from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r', 'v')`)
    expect(r).toEqual({ reads: true, writes: false })
  })
})
