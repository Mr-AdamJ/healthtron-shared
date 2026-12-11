// Is this copy healthy? Looks, and changes nothing.
//
//   npm run doctor                 what can be seen from outside
//   npm run doctor -- --database   also looks inside the database (needs the
//                                  Supabase sign-in; reads settings, not entries)
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { at, main, migrationFiles, readConfig, requireSetUp, runSql, supabaseUrl } from './lib.mjs'
import { siteFile, vercelFile } from './configure.mjs'
import { waiting } from './database.mjs'

export const databaseCheck = ref => `select
  (select json_agg(version) from supabase_migrations.schema_migrations) as versions,
  (select json_agg(jobname) from cron.job where active) as jobs,
  (select json_agg(jobname) from cron.job where command like '%supabase.co%' and command not like '%${ref}%') as foreign_jobs,
  (select json_agg(jobname) from cron.job where command like '%project_url%') as jobs_needing_url,
  (select json_agg(name) from vault.secrets where name in ('project_url', 'cron_shared_secret')) as vault,
  (select json_agg(relname) from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity) as unprotected,
  (select count(*)::int from auth.users) as accounts,
  (select extract(epoch from now() - max(created_at))::int / 3600 from public.integration_events where provider = 'backup' and kind = 'backup_ok') as backup_hours`

async function get(url, options = {}) {
  try {
    return await fetch(url, { ...options, signal: AbortSignal.timeout(15_000) })
  } catch {
    return null
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main(async flags => {
    const config = readConfig()
    requireSetUp(config)
    let failed = 0
    const check = (good, yes, no) => { console.log(good ? `✓ ${yes}` : `✗ ${no}`); if (!good) failed++ }
    const info = text => console.log(`– ${text}`)

    console.log(`This copy: ${config.appUrl}, database ${config.supabaseRef}, repo ${config.githubRepo}\n`)

    const vercel = fs.readFileSync(at('vercel.json'), 'utf8')
    check(vercelFile(vercel, config) === vercel && fs.readFileSync(at('supabase/functions/_shared/site.ts'), 'utf8') === siteFile(config),
      'addresses agree everywhere', 'vercel.json or _shared/site.ts has different addresses. Run: npm run configure')
    const env = fs.existsSync(at('.env')) ? fs.readFileSync(at('.env'), 'utf8') : ''
    const envValue = name => env.match(new RegExp(`^${name}=(.*)$`, 'm'))?.[1].trim() ?? ''
    const key = envValue('VITE_SUPABASE_ANON_KEY')
    check(envValue('VITE_SUPABASE_URL') === supabaseUrl(config), '.env points at the same database', '.env is missing, or points at a different database')

    const version = await get(`${config.appUrl}/version.json?t=${Date.now()}`)
    const live = version?.ok ? (await version.json().catch(() => ({}))).sha ?? '' : ''
    check(!!live, `the app is up (version ${live.slice(0, 7)})`, `no HealthTRON app answered at ${config.appUrl}`)
    const newest = spawnSync('git', ['rev-parse', 'origin/main'], { cwd: at(), encoding: 'utf8' }).stdout?.trim()
    if (live && newest) info(live === newest ? 'it’s the newest version of main' : 'it’s not the version of main last fetched here (a deploy may be running, or run: git fetch)')

    const policy = version?.headers.get('content-security-policy') ?? ''
    if (live) check(policy.includes(supabaseUrl(config)), 'the app is allowed to reach its database', 'the live app’s security policy names a different database. Run npm run configure, then publish')

    const settings = key && await get(`${supabaseUrl(config)}/auth/v1/settings`, { headers: { apikey: key } })
    if (!key) info('no VITE_SUPABASE_ANON_KEY in .env, so sign-in wasn’t checked')
    else {
      check(settings?.ok, 'the database answers', 'the database didn’t answer. Free projects pause after a quiet week: open the Supabase dashboard to wake it')
      if (settings?.ok) {
        if ((await settings.json()).disable_signup) console.log('✓ nobody else can create an account')
        else info('anyone who finds the app can create an account (they’d see only their own data, but use your AI allowance). To stop that: Supabase dashboard > Authentication > Sign In / Providers > turn off "Allow new users to sign up"')
      }
    }

    // Only functions the app itself calls: they answer a browser's OPTIONS
    // request before doing anything. The others would log a stray call.
    const callable = fs.readdirSync(at('supabase/functions')).filter(f => {
      const file = at('supabase/functions', f, 'index.ts')
      return fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('_shared/cors.ts')
    })
    const answers = await Promise.all(callable.map(async fn => {
      const r = await get(`${supabaseUrl(config)}/functions/v1/${fn}`, { method: 'OPTIONS', headers: { Origin: config.appUrl, 'Access-Control-Request-Method': 'POST' } })
      return { fn, up: !!r?.ok, allowed: r?.headers.get('access-control-allow-origin') === config.appUrl }
    }))
    const down = answers.filter(a => !a.up).map(a => a.fn)
    const refusing = answers.filter(a => a.up && !a.allowed).map(a => a.fn)
    check(!down.length, `all ${callable.length} server functions the app calls are up`, `not deployed, or not answering: ${down.join(', ')}. Run: scripts/deploy-functions.sh`)
    if (refusing.length) check(false, '', `these don’t accept ${config.appUrl}: ${refusing.join(', ')}. Run npm run configure, then scripts/deploy-functions.sh`)

    if (!flags.includes('--database')) {
      info('database not looked at. To include it: npm run doctor -- --database')
    } else {
      const [d] = runSql(config, databaseCheck(config.supabaseRef), { readOnly: true })
      const todo = waiting(migrationFiles(), new Set(d.versions ?? []))
      check(!todo.length, 'the database is up to date', `${todo.length} migration(s) waiting. See: npm run db:status`)
      check(!d.unprotected, 'every table is private to its owner', `tables without row-level security: ${d.unprotected?.join(', ')}`)
      check((d.jobs ?? []).length > 0, `${(d.jobs ?? []).length} scheduled jobs are on`, 'no scheduled jobs: nothing will sync overnight')
      check(!d.foreign_jobs, 'scheduled jobs call this copy', `these jobs call someone else’s project: ${d.foreign_jobs?.join(', ')}`)
      const vault = new Set(d.vault ?? [])
      check(vault.has('cron_shared_secret') && (vault.has('project_url') || !d.jobs_needing_url), 'scheduled jobs have their password and address', 'scheduled jobs are missing their password or address. Run: npm run db:secrets')
      info(`${d.accounts} account(s)`)
      if (d.backup_hours === null) info('no backup has ever reported in. Set it up: docs/BACKUPS.md')
      else check(d.backup_hours < 48, `last good backup ${d.backup_hours} hours ago`, `no good backup for ${d.backup_hours} hours. See docs/BACKUPS.md`)
    }
    console.log(failed ? `\n${failed} thing(s) to fix.` : '\nHealthy.')
    if (failed) process.exitCode = 1
  })
}
