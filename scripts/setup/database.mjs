// Build or update this copy's database.
//
//   npm run db:install          fill a brand-new, empty Supabase project (once)
//   npm run db:status           which migrations are waiting (changes nothing)
//   npm run db:update -- --yes  apply the waiting migrations, oldest first
//
// Works on the project named in healthtron.config.json, through the Supabase
// tool's own sign-in. No passwords or keys pass through here.
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
import { SetupError, at, main, migrationFiles, migrationSql, note, ok, readConfig, runSql } from './lib.mjs'

/** Versions this database already has, or null if HealthTRON isn't installed. */
export function appliedVersions(query) {
  const [{ ready }] = query(`select to_regclass('supabase_migrations.schema_migrations') is not null
    and to_regclass('public.journal_entries') is not null as ready`, { readOnly: true })
  if (!ready) return null
  return new Set(query('select version from supabase_migrations.schema_migrations', { readOnly: true }).map(r => r.version))
}

export const waiting = (files, applied) => files.filter(m => !applied.has(m.version))

export function install(query, sql = fs.readFileSync(at('supabase/install/install.sql'), 'utf8')) {
  query(sql)
  const applied = appliedVersions(query)
  if (!applied) throw new SetupError('the install ran but HealthTRON’s tables aren’t there. Nothing else was changed.')
  return applied
}

/** Each migration is its own all-or-nothing step, so a failure leaves the
 *  database exactly as the last successful one left it. */
export function update(query, files, log = ok) {
  const applied = appliedVersions(query)
  if (!applied) throw new SetupError('HealthTRON isn’t installed in this database yet. Run: npm run db:install')
  const todo = waiting(files, applied)
  for (const m of todo) {
    try {
      query(migrationSql(m))
    } catch (e) {
      throw new SetupError(`${m.version}_${m.name} failed, so it changed nothing, and later ones weren’t tried. ${e.message}`)
    }
    log(`applied ${m.version}_${m.name}`)
  }
  return todo
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main(([command, ...flags]) => {
    const config = readConfig()
    const query = (sql, options) => runSql(config, sql, options)
    console.log(`Database: ${config.supabaseRef} (${config.appUrl})`)

    if (command === 'install') {
      const applied = install(query)
      ok(`installed, including ${applied.size} migrations`)
      const todo = waiting(migrationFiles(), applied)
      if (todo.length) note(`${todo.length} newer migration(s) to add. Run: npm run db:update -- --yes`)
      note('next: npm run db:secrets')
      return
    }
    if (command !== 'status' && command !== 'update') throw new SetupError('use install, status or update')

    const applied = appliedVersions(query)
    if (!applied) throw new SetupError('HealthTRON isn’t installed in this database yet. Run: npm run db:install')
    const todo = waiting(migrationFiles(), applied)
    if (!todo.length) return ok('up to date')
    for (const m of todo) note(`waiting: ${m.version}_${m.name}`)
    if (command === 'status') return
    if (!flags.includes('--yes')) {
      throw new SetupError('this changes your live data’s database. Check last night’s backup worked, then run: npm run db:update -- --yes')
    }
    update(query, migrationFiles())
    ok('up to date')
  })
}
