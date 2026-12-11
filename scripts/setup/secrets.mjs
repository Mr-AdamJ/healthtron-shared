// Give this copy its own internal password, and tell the database its address.
//
//   npm run db:secrets              fill in whatever is missing
//   npm run db:secrets -- --rotate  replace the password everywhere
//
// The scheduled jobs prove who they are to the server functions with
// CRON_SHARED_SECRET. It's made here, goes to the three places that need it
// (the database's vault, the functions, GitHub Actions) and is never shown.
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { SetupError, main, note, ok, readConfig, runSql, setFunctionSecrets, supabaseUrl } from './lib.mjs'

/** SQL that stores a vault entry, replacing any of the same name. Values are
 *  ours (hex, or an address checked by checkConfig), so quoting is safe. */
export const vaultSql = (name, value) => `do $vault$
declare existing uuid := (select id from vault.secrets where name = '${name}');
begin
  if existing is null then
    perform vault.create_secret('${value}', '${name}');
  else
    perform vault.update_secret(existing, '${value}');
  end if;
end
$vault$;`

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main(flags => {
    const config = readConfig()
    console.log(`Database: ${config.supabaseRef} (${config.appUrl})`)
    const names = new Set(runSql(config, `select name from vault.secrets where name in ('project_url', 'cron_shared_secret')`, { readOnly: true }).map(r => r.name))

    if (names.has('project_url')) note('the database already knows its address')
    else {
      runSql(config, vaultSql('project_url', supabaseUrl(config)))
      ok('told the database its address')
    }

    if (names.has('cron_shared_secret') && !flags.includes('--rotate')) {
      return note('the internal password is already set. To replace it everywhere: npm run db:secrets -- --rotate')
    }
    const password = randomBytes(32).toString('hex')
    setFunctionSecrets(config, { CRON_SHARED_SECRET: password })
    ok('gave the password to the server functions')
    runSql(config, vaultSql('cron_shared_secret', password))
    ok('gave the password to the database')

    const gh = spawnSync('gh', ['secret', 'set', 'CRON_SHARED_SECRET', '--repo', config.githubRepo], { encoding: 'utf8', input: password })
    if (gh.status === 0) ok('gave the password to GitHub Actions')
    else {
      throw new SetupError(`GitHub didn’t take the password${gh.error ? ' (the gh tool isn’t installed)' : `: ${gh.stderr.trim()}`}. The app works without it, but deploys and backups can’t report back. Sign in with "gh auth login", then run: npm run db:secrets -- --rotate`)
    }
  })
}
