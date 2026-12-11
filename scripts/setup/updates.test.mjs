// Updating a copy from the shared version, with real git repos in a temp folder.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { configText, siteFile, vercelFile } from './configure.mjs'
import { at } from './lib.mjs'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'healthtron-updates-'))
const shared = path.join(dir, 'shared')
const online = path.join(dir, 'online.git')
const copy = path.join(dir, 'copy')
// No network: GitHub's address leads to the folder above. No personal git settings either.
const env = {
  ...process.env, GIT_CONFIG_GLOBAL: path.join(dir, 'none'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: `url.${shared}.insteadOf`, GIT_CONFIG_VALUE_0: 'https://github.com/shared/healthtron.git',
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
}
const run = (cwd, program, ...args) => {
  const r = spawnSync(program, args, { cwd, env, encoding: 'utf8' })
  return { status: r.status, out: `${r.stdout}${r.stderr}` }
}
const git = (cwd, ...args) => {
  const r = run(cwd, 'git', ...args)
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.out}`)
  return r.out.trim()
}
const write = (repo, file, text) => {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true })
  fs.writeFileSync(path.join(repo, file), text)
}
const read = (repo, file) => fs.readFileSync(path.join(repo, file), 'utf8')
const save = (repo, message) => { git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', message) }
const updates = (...args) => run(copy, 'node', 'scripts/setup/updates.mjs', ...args)

const addresses = (appUrl, ref, extra = {}) => ({ appUrl, extraAppUrls: [], supabaseRef: ref, githubRepo: 'x/y', updatesFrom: 'shared/healthtron', backupMustContain: [], ...extra })
const THEIRS = addresses('https://shared.vercel.app', 'a'.repeat(20))
const MINE = addresses('https://copy-in-a-test.vercel.app', 'b'.repeat(20), { githubRepo: 'a-test/healthtron-copy' })
const vercelJson = fs.readFileSync(at('vercel.json'), 'utf8')
const point = (repo, config) => {
  write(repo, 'healthtron.config.json', configText(config))
  write(repo, 'supabase/functions/_shared/site.ts', siteFile(config))
  write(repo, 'vercel.json', vercelFile(fs.existsSync(path.join(repo, 'vercel.json')) ? read(repo, 'vercel.json') : vercelJson, config))
}

beforeAll(() => {
  fs.mkdirSync(shared)
  git(shared, 'init', '-q', '-b', 'main')
  for (const f of ['lib', 'configure', 'updates']) write(shared, `scripts/setup/${f}.mjs`, fs.readFileSync(at(`scripts/setup/${f}.mjs`), 'utf8'))
  write(shared, '.env.example', 'VITE_SUPABASE_URL=\n')
  write(shared, 'src/home.txt', 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n')
  point(shared, THEIRS)
  save(shared, 'Start')

  git(dir, 'clone', '-q', '--bare', shared, online)
  git(dir, 'clone', '-q', online, copy)
  point(copy, MINE)
  write(copy, 'src/home.txt', read(copy, 'src/home.txt').replace('one', 'ONE, my way'))
  save(copy, 'My addresses and my change')
  git(copy, 'push', '-q', 'origin', 'main')
}, 30_000)
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

it('says when there’s nothing new', () => {
  expect(updates()).toMatchObject({ status: 0, out: expect.stringContaining('you have the newest shared version') })
})

it('lists what’s new without changing anything', () => {
  write(shared, 'src/home.txt', read(shared, 'src/home.txt').replace('seven', 'SEVEN, improved'))
  write(shared, 'supabase/migrations/20270101000000_new.sql', 'select 1;')
  point(shared, { ...THEIRS, supabaseRef: 'c'.repeat(20), newSetting: 'default' })
  write(shared, 'vercel.json', read(shared, 'vercel.json').replace('"headers": [', '"trailingSlash": false,\n  "headers": ['))
  save(shared, 'Improve home')
  const before = git(copy, 'rev-parse', 'HEAD')
  const { status, out } = updates()
  expect(status).toBe(0)
  expect(out).toContain('Improve home')
  expect(out).toContain('npm run db:update')
  expect(out).not.toContain('npm ci')
  expect([git(copy, 'rev-parse', 'HEAD'), git(copy, 'branch', '--show-current'), git(copy, 'status', '--porcelain')]).toEqual([before, 'main', ''])
})

it('won’t start over unsaved work', () => {
  write(copy, 'src/draft.txt', 'not saved yet')
  expect(updates('--start')).toMatchObject({ status: 1, out: expect.stringContaining('unsaved changes') })
  expect(read(copy, 'src/draft.txt')).toBe('not saved yet')
  fs.unlinkSync(path.join(copy, 'src/draft.txt'))
})

it('keeps my addresses and my changes, and adds theirs', () => {
  const { status, out } = updates('--start')
  expect([status, out]).toEqual([0, expect.stringContaining('merged without conflicts')])
  expect(git(copy, 'branch', '--show-current')).toMatch(/^updates-\d{4}-\d\d-\d\d$/)
  expect(git(copy, 'status', '--porcelain')).toBe('')
  expect(JSON.parse(read(copy, 'healthtron.config.json'))).toEqual({ ...MINE, newSetting: 'default' })
  expect(read(copy, 'supabase/functions/_shared/site.ts')).toBe(siteFile(MINE))
  const vercel = read(copy, 'vercel.json')
  expect(vercel).toContain(`https://${MINE.supabaseRef}.supabase.co`)
  expect(JSON.parse(vercel)).toMatchObject({ trailingSlash: false })
  expect(read(copy, 'src/home.txt')).toBe('ONE, my way\ntwo\nthree\nfour\nfive\nsix\nSEVEN, improved\n')
  // The live version is untouched until the branch is published.
  expect(git(copy, 'rev-parse', 'main')).toBe(git(copy, 'rev-parse', 'origin/main'))
})

it('names the files that need a decision, and finishes once they’re settled', () => {
  git(copy, 'switch', '-q', 'main')
  git(copy, 'merge', '-q', '--ff-only', git(copy, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/updates-*'))
  git(copy, 'push', '-q', 'origin', 'main')
  write(shared, 'src/home.txt', read(shared, 'src/home.txt').replace('one', 'uno'))
  save(shared, 'Translate')
  const { status, out } = updates('--start')
  expect([status, out]).toEqual([2, expect.stringContaining('both changed: src/home.txt')])
  expect(git(copy, 'branch', '--show-current')).toMatch(/-2$/)
  write(copy, 'src/home.txt', read(copy, 'src/home.txt').replace(/<<<<<<<[\s\S]*>>>>>>>.*\n/, 'UNO, my way\n'))
  git(copy, 'add', 'src/home.txt')
  git(copy, 'commit', '-q', '--no-edit')
  expect(git(copy, 'log', '-1', '--format=%s')).toMatch(/^Update from the shared version/)
  git(copy, 'switch', '-q', 'main')
  git(copy, 'merge', '-q', '--ff-only', git(copy, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/updates-*-2'))
  git(copy, 'push', '-q', 'origin', 'main')
  expect(updates().out).toContain('you have the newest shared version')
})
