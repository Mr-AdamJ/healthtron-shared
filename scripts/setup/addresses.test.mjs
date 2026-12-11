// This copy's addresses live in healthtron.config.json and nowhere else.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { corsHeaders } from '../../supabase/functions/_shared/cors.ts'
import { keyHeaders, pickKey } from '../../supabase/functions/_shared/keys.ts'
import { siteFile, vercelFile } from './configure.mjs'
import { databaseCheck } from './doctor.mjs'
import { NO_ADDRESSES, ROOT, at, checkConfig, migrationFiles, readConfig, reason, requireSetUp, runSql } from './lib.mjs'

const config = readConfig()
const read = file => fs.readFileSync(at(file), 'utf8')
const other = { ...config, appUrl: 'https://copy-in-a-test.vercel.app', extraAppUrls: [], supabaseRef: 'abcdefghijklmnopqrst' }

describe('addresses', () => {
  it('are the same everywhere (if this fails, run: npm run configure)', () => {
    expect(vercelFile(read('vercel.json'), config)).toBe(read('vercel.json'))
    expect(siteFile(config)).toBe(read('supabase/functions/_shared/site.ts'))
  })

  it('aren’t written into anything else', () => {
    const last = read('supabase/install/install.sql').match(/including\n-- (\d+)\./)[1]
    const history = new Set(migrationFiles().filter(m => m.version <= last).map(m => m.file))
    const allowed = new Set(['healthtron.config.json', 'vercel.json', 'supabase/functions/_shared/site.ts'])
    const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', 'src', 'supabase', 'scripts', '.github', '.claude', 'CLAUDE.md', 'README.md', 'docs', 'index.html', 'public', 'package.json'], { cwd: ROOT, encoding: 'utf8' })
      .split('\n').filter(f => f && fs.existsSync(at(f)) && !allowed.has(f) && !history.has(at(f)))
    // The shared version's stand-in addresses are named in lib.mjs. Those are nobody's.
    const addressesOf = c => [c.supabaseRef, c.githubRepo, ...[c.appUrl, ...c.extraAppUrls].map(u => u.replace('https://', ''))]
    const mine = addressesOf(config).filter(a => !addressesOf(NO_ADDRESSES).includes(a))
    expect(files.filter(f => mine.some(m => read(f).includes(m)))).toEqual([])
  })

  it('and nothing personal go into new migrations', () => {
    const last = read('supabase/install/install.sql').match(/including\n-- (\d+)\./)[1]
    for (const m of migrationFiles().filter(m => m.version > last)) {
      const sql = fs.readFileSync(m.file, 'utf8').replace(/--.*$/gm, '')
      expect([m.name, sql.match(/[a-z]{20}\.supabase\.co|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[\w.+-]+@[\w-]+\.[a-z]{2,}/i)]).toEqual([m.name, null])
      expect([m.name, sql.match(/^\s*(begin|commit|rollback)\s*;/im)]).toEqual([m.name, null])
    }
  })

  it('change together', () => {
    const vercel = vercelFile(read('vercel.json'), other)
    expect(vercel).toContain('https://abcdefghijklmnopqrst.supabase.co')
    expect(vercel).not.toContain(config.supabaseRef)
    expect(JSON.parse(vercel).headers).toHaveLength(JSON.parse(read('vercel.json')).headers.length)
    expect(siteFile(other)).toContain(`APP_ORIGIN = 'https://copy-in-a-test.vercel.app'`)
  })

  it('are checked for typos', () => {
    expect(checkConfig(other)).toEqual(other)
    for (const bad of [{ appUrl: 'https://x.app/' }, { appUrl: 'http://x.app' }, { supabaseRef: 'short' }, { supabaseRef: `abcdefghijklmnopqrs'` }, { githubRepo: 'x' }, { extraAppUrls: ['*'] }, { updatesFrom: 'https://x.example/y' }]) {
      expect(() => checkConfig({ ...other, ...bad })).toThrow('healthtron.config.json')
    }
  })
})

describe('a copy that isn’t set up yet', () => {
  it('has valid stand-in addresses, but never reaches for a database', () => {
    expect(checkConfig(NO_ADDRESSES)).toEqual(NO_ADDRESSES)
    expect(() => requireSetUp(NO_ADDRESSES)).toThrow('isn’t set up yet')
    expect(() => runSql({ ...NO_ADDRESSES, appUrl: other.appUrl }, 'select 1')).toThrow('isn’t set up yet')
    expect(() => requireSetUp(other)).not.toThrow()
  })
})

describe('the server functions', () => {
  const allowed = origin => corsHeaders(new Request('https://x.example', { headers: { Origin: origin } }))['Access-Control-Allow-Origin']

  it('answer this app and local development, nobody else', () => {
    for (const url of [config.appUrl, ...config.extraAppUrls, 'http://localhost:5173', 'http://localhost:5174']) expect(allowed(url)).toBe(url)
    for (const url of ['https://evil.example', `${config.appUrl}.evil.example`, '']) expect(allowed(url)).toBeUndefined()
  })

  it('use the new kind of key, and the old one only where there is no new one', () => {
    expect(pickKey('{"default":"sb_secret_new"}', 'eyJold')).toBe('sb_secret_new')
    expect(pickKey('{"other":"sb_secret_other","default":"sb_secret_new"}', 'eyJold')).toBe('sb_secret_new')
    expect(pickKey('{"server":"sb_secret_named"}', undefined)).toBe('sb_secret_named')
    for (const none of [undefined, '', '{}', 'null', '{"default":""}', 'not json']) {
      expect(pickKey(none, 'eyJold')).toBe('eyJold')
      expect(pickKey(none, undefined)).toBe('')
    }
  })

  it('send a new-style key as a key, not as a sign-in', () => {
    expect(keyHeaders('eyJold')).toEqual({ apikey: 'eyJold', Authorization: 'Bearer eyJold' })
    expect(keyHeaders('sb_secret_new')).toEqual({ apikey: 'sb_secret_new' })
  })
})

describe('the guides', () => {
  const skills = fs.readdirSync(at('.claude/skills'))
  const guides = ['CLAUDE.md', 'README.md', 'docs/INSTALL.md', 'docs/BACKUPS.md', 'supabase/migrations/README.md', ...skills.map(s => `.claude/skills/${s}/SKILL.md`)]

  it('only name commands, skills and files that exist', () => {
    const scripts = JSON.parse(read('package.json')).scripts
    const missing = []
    for (const g of guides) {
      const text = read(g)
      for (const [, s] of text.matchAll(/npm run ([a-z][\w:-]*)/g)) if (!scripts[s]) missing.push(`${g}: npm run ${s}`)
      for (const [, s] of text.matchAll(/`\/([a-z][\w-]+)`/g)) if (!skills.includes(s)) missing.push(`${g}: /${s}`)
      for (const [, f] of text.matchAll(/`((?:src|docs|scripts|supabase|\.claude|\.github)\/[\w./-]*)`/g)) if (!fs.existsSync(at(f))) missing.push(`${g}: ${f}`)
    }
    expect(missing).toEqual([])
  })

  it('say when each skill is for', () => {
    for (const s of skills) expect([s, /^---\ndescription: .{40,}\n---\n/.test(read(`.claude/skills/${s}/SKILL.md`))]).toEqual([s, true])
  })
})

describe('the setup scripts', () => {
  it('use the same Supabase tool version everywhere', () => {
    const versions = ['scripts/setup/lib.mjs', 'scripts/deploy-functions.sh', 'scripts/backup/setup.sh', 'scripts/backup/create-role.sql', 'docs/BACKUPS.md', 'docs/INSTALL.md', '.claude/skills/setup-healthtron/SKILL.md']
      .flatMap(f => read(f).match(/supabase@[\d.]+\d/g) ?? [`none in ${f}`])
    expect(new Set(versions).size).toBe(1)
  })

  it('show the database’s own words when something fails', () => {
    expect(reason('Target: project x\nunexpected status 400: {"message":"Failed to run sql query: ERROR:  relation \\"a\\" does not exist"}\nTry --debug')).toBe('relation "a" does not exist')
    expect(reason('something else')).toBe('something else')
  })

  it('look for jobs that call another project', () => {
    expect(databaseCheck('abcdefghijklmnopqrst')).toContain(`not like '%abcdefghijklmnopqrst%'`)
  })
})
