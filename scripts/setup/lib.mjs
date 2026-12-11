// Shared by the setup scripts. Node only, no dependencies, so they run the same
// on a Mac, Windows or Linux.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const at = (...p) => path.join(ROOT, ...p)

// Pinned, because the tool's options change between major versions (3 replaced
// --project-ref with --remote). scripts/deploy-functions.sh uses the same one.
const SUPABASE_CLI = 'supabase@3.6.0'

/** A problem to explain to the person, not a crash to print a stack trace for. */
export class SetupError extends Error {}

export const ok = msg => console.log(`✓ ${msg}`)
export const note = msg => console.log(`– ${msg}`)

/** Run a script's main function, printing a SetupError as one plain line. */
export async function main(fn) {
  try {
    await fn(process.argv.slice(2))
  } catch (e) {
    if (!(e instanceof SetupError)) throw e
    console.error(`✗ ${e.message}`)
    process.exitCode = 1
  }
}

// ── healthtron.config.json: this copy's own addresses ────────────────────────

const ORIGIN = /^https:\/\/[a-z0-9.-]+$/

export function checkConfig(c) {
  const problems = []
  if (!ORIGIN.test(c.appUrl ?? '')) problems.push('appUrl must look like https://my-app.vercel.app, with nothing after the domain')
  if (!Array.isArray(c.extraAppUrls) || !c.extraAppUrls.every(u => ORIGIN.test(u))) problems.push('extraAppUrls must be a list of addresses like appUrl (or [])')
  if (!/^[a-z]{20}$/.test(c.supabaseRef ?? '')) problems.push('supabaseRef must be the 20-letter project ref from your Supabase dashboard address')
  if (!/^[\w.-]+\/[\w.-]+$/.test(c.githubRepo ?? '')) problems.push('githubRepo must look like your-name/your-repo')
  if (!Array.isArray(c.backupMustContain) || !c.backupMustContain.every(t => /^[a-z_]+$/.test(t))) problems.push('backupMustContain must be a list of table names')
  if (typeof c.updatesFrom !== 'string' || (c.updatesFrom && !/^[\w.-]+\/[\w.-]+$/.test(c.updatesFrom))) problems.push('updatesFrom must look like someone/their-repo, or "" to follow no shared version')
  if (problems.length) throw new SetupError(`healthtron.config.json: ${problems.join('; ')}`)
  return c
}

export const readConfig = () => checkConfig(JSON.parse(fs.readFileSync(at('healthtron.config.json'), 'utf8')))
export const supabaseUrl = c => `https://${c.supabaseRef}.supabase.co`

/** What the shared version holds in place of addresses. `.invalid` is reserved:
 *  nobody can ever own such an address. */
export const NO_ADDRESSES = {
  appUrl: 'https://healthtron.invalid', extraAppUrls: [], supabaseRef: 'yourprojectreference', githubRepo: 'nobody/not-set-up',
  updatesFrom: '', backupMustContain: ['activity_types', 'exercises'],
}

/** Stop unless this copy has been pointed at its owner's accounts. */
export function requireSetUp(c) {
  if (c.appUrl.endsWith('.invalid') || c.supabaseRef === NO_ADDRESSES.supabaseRef) {
    throw new SetupError('this copy isn’t set up yet, so it has no app or database. Follow docs/INSTALL.md, or type /setup-healthtron in Claude Code')
  }
}

// ── Supabase, through its own command-line tool and sign-in ──────────────────

/** The useful line of a failed command: the database's own message if there is
 *  one, without the tool's surrounding advice. */
export function reason(text) {
  const message = text.match(/"message":\s*("(?:[^"\\]|\\.)*")/)?.[1]
  return (message ? JSON.parse(message).replace(/^Failed to run sql query: /, '') : text).replace(/^(ERROR:\s*)+/, '').slice(0, 1500)
}

function supabase(args) {
  const win = process.platform === 'win32'
  const r = spawnSync(win ? 'npx.cmd' : 'npx', ['--yes', SUPABASE_CLI, ...args], {
    cwd: os.tmpdir(), encoding: 'utf8', shell: win, maxBuffer: 64 * 1024 * 1024, timeout: 180_000,
  })
  if (r.error?.code === 'ETIMEDOUT') {
    throw new SetupError('the Supabase tool didn’t finish. If your computer is asking whether “supabase” may use your saved sign-in, allow it, then try again. Check what was changed first: npm run db:status')
  }
  if (r.error) throw new SetupError(`couldn't start the Supabase tool: ${r.error.message}`)
  if (r.status !== 0) {
    const why = `${r.stderr}\n${r.stdout}`.trim()
    if (/access token not provided|supabase login/i.test(why)) {
      throw new SetupError(`you're not signed in to Supabase on this computer. Run: npx ${SUPABASE_CLI} login`)
    }
    throw new SetupError(`Supabase said: ${reason(why)}`)
  }
  return r.stdout
}

/** Hand a command a private file holding `text`, then delete it. Keeps secrets
 *  and long SQL out of the command line, where other programs could see them. */
export function withPrivateFile(name, text, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'healthtron-'))
  const file = path.join(dir, name)
  try {
    fs.writeFileSync(file, text, { mode: 0o600 })
    return fn(file)
  } finally {
    fs.unlinkSync(file)
    fs.rmdirSync(dir)
  }
}

/** Run SQL on this copy's database. The whole text is one request, so it either
 *  all applies or none of it does. Returns the last statement's rows. Pass
 *  { readOnly: true } when only looking: the database then refuses any change. */
export function runSql(config, sql, { readOnly = false } = {}) {
  requireSetUp(config)
  const out = withPrivateFile('query.sql', sql, file =>
    supabase(['db', 'query', `--remote=${config.supabaseRef}`, readOnly ? '--read-only' : '--yes', '--file', file, '--agent', 'no', '--output', 'json']))
  const text = out.trim()
  if (!text) return []
  try {
    const parsed = JSON.parse(text)
    return Array.isArray(parsed) ? parsed : parsed.rows ?? []
  } catch {
    throw new SetupError(`couldn't read Supabase's answer: ${text.slice(0, 300)}`)
  }
}

export function setFunctionSecrets(config, values) {
  requireSetUp(config)
  const text = Object.entries(values).map(([k, v]) => `${k}=${v}`).join('\n') + '\n'
  withPrivateFile('secrets.env', text, file =>
    supabase(['secrets', 'set', `--remote=${config.supabaseRef}`, '--env-file', file, '--yes']))
}

// ── Migrations ───────────────────────────────────────────────────────────────

export function migrationFiles(dir = at('supabase/migrations')) {
  return fs.readdirSync(dir).filter(f => /^\d+_.*\.sql$/.test(f)).sort().map(f => {
    const [, version, name] = f.match(/^(\d+)_(.*)\.sql$/)
    return { version, name, file: path.join(dir, f) }
  })
}

/** A migration plus the line that records it, to run as one request. */
export const migrationSql = m =>
  `${fs.readFileSync(m.file, 'utf8')}\n;\ninsert into supabase_migrations.schema_migrations (version, name) values ('${m.version}', '${m.name.replace(/'/g, "''")}');\n`
