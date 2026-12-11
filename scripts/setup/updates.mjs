// Bring in what's new in the shared version of HealthTRON.
//
//   npm run updates               what's new? Changes nothing.
//   npm run updates -- --start    merge it on a new branch, to test and look at
//                                 before publishing
//
// Your own changes are kept. So are your addresses: healthtron.config.json
// stays yours, and the files written from it are written again.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { configText, siteFile, vercelFile } from './configure.mjs'
import { ROOT, SetupError, at, checkConfig, main, note, ok, readConfig } from './lib.mjs'

const CONFIG = 'healthtron.config.json'
const SITE = 'supabase/functions/_shared/site.ts'
const VERCEL = 'vercel.json'
const NEWEST = 'refs/healthtron/shared'

function tryGit(...args) {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (r.error) throw new SetupError('git isn’t installed, or isn’t on this computer’s path')
  return r
}
function git(...args) {
  const r = tryGit(...args)
  if (r.status !== 0) throw new SetupError(`git ${args[0]} said: ${(r.stderr || r.stdout).trim().slice(0, 800)}`)
  return r.stdout.trim()
}
const lines = text => text.split('\n').filter(Boolean)
/** A file as it is at a commit, or null if it isn't there. */
const fileAt = (commit, file) => { const r = tryGit('show', `${commit}:${file}`); return r.status === 0 ? r.stdout : null }

/** This copy's settings, plus any setting the shared version has added since. */
export const mergeConfig = (mine, theirs) => ({ ...theirs, ...mine })

/** What the owner will have to do besides publishing the app. */
export function alsoNeeded(files) {
  const some = test => files.some(f => test.test(f))
  return [
    some(/^supabase\/migrations\/\d.*\.sql$/) && 'database: npm run db:update (after a backup, before publishing the app)',
    some(/^supabase\/functions\//) && 'server functions: bash scripts/deploy-functions.sh',
    some(/^package-lock\.json$/) && 'packages: npm ci (on this computer)',
    some(/^\.claude\/|^CLAUDE\.md$/) && 'Claude’s own instructions changed: read those changes, then start a new session',
  ].filter(Boolean)
}

/** vercel.json differs between copies only in one address. Put ours in all three
 *  versions first, so only real changes are left to merge. */
function mergeVercel(config, base, mine, theirs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'healthtron-'))
  const files = [mine, base, theirs].map((text, i) => {
    const f = path.join(dir, String(i))
    fs.writeFileSync(f, vercelFile(text, config))
    return f
  })
  const r = spawnSync('git', ['merge-file', '-p', '-L', 'yours', '-L', 'before', '-L', 'shared version', ...files], { encoding: 'utf8' })
  files.forEach(f => fs.unlinkSync(f))
  fs.rmdirSync(dir)
  return { text: r.stdout, clean: r.status === 0 }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main(args => {
    const config = readConfig()
    if (!config.updatesFrom) throw new SetupError(`this copy doesn't follow a shared version. To follow one, set "updatesFrom" in ${CONFIG} to its GitHub name, like "someone/healthtron"`)
    git('fetch', '--quiet', '--no-tags', `https://github.com/${config.updatesFrom}.git`, `+refs/heads/main:${NEWEST}`)
    git('fetch', '--quiet', 'origin', 'main')

    if (tryGit('merge-base', 'origin/main', NEWEST).status !== 0) throw new SetupError(`${config.updatesFrom} and this copy don't share any history, so they can't be merged`)
    const base = git('merge-base', 'origin/main', NEWEST)
    const commits = lines(git('log', '--no-merges', '--format=%as  %s', `origin/main..${NEWEST}`))
    if (!commits.length) return ok('you have the newest shared version')

    const files = lines(git('diff', '--name-only', base, NEWEST))
    console.log(`${commits.length} change(s) since your last update, newest first:`)
    commits.slice(0, 40).forEach(c => console.log(`  ${c}`))
    if (commits.length > 40) console.log(`  … and ${commits.length - 40} more`)
    const also = alsoNeeded(files)
    if (also.length) console.log(`\nBesides publishing the app, this needs:\n${also.map(a => `  ${a}`).join('\n')}`)
    console.log('')
    if (!args.includes('--start')) return note('nothing has been changed. To bring these in on a branch: npm run updates -- --start')

    if (git('status', '--porcelain')) throw new SetupError('there are unsaved changes here. Commit them on their own branch first')
    const day = new Date().toISOString().slice(0, 10)
    let branch = `updates-${day}`
    for (let n = 2; tryGit('rev-parse', '--verify', '--quiet', `refs/heads/${branch}`).status === 0; n++) branch = `updates-${day}-${n}`
    git('switch', '--quiet', '--no-track', '-c', branch, 'origin/main')

    // Read before merging: the merge may leave conflict marks in these files.
    const mine = JSON.parse(fs.readFileSync(at(CONFIG), 'utf8'))
    const myVercel = fs.readFileSync(at(VERCEL), 'utf8')
    const merge = tryGit('merge', '--no-ff', '--no-commit', '-m', `Update from the shared version (${git('rev-parse', '--short', NEWEST)})`, NEWEST)
    if (tryGit('rev-parse', '--verify', '--quiet', 'MERGE_HEAD').status !== 0) {
      throw new SetupError(`the merge couldn't start: ${(merge.stderr || merge.stdout).trim().slice(0, 800)}`)
    }

    const next = checkConfig(mergeConfig(mine, JSON.parse(fileAt(NEWEST, CONFIG) ?? '{}')))
    fs.writeFileSync(at(CONFIG), configText(next))
    fs.writeFileSync(at(SITE), siteFile(next))
    const vercel = mergeVercel(next, fileAt(base, VERCEL) ?? myVercel, myVercel, fileAt(NEWEST, VERCEL) ?? myVercel)
    fs.writeFileSync(at(VERCEL), vercel.text)
    git('add', CONFIG, SITE, ...(vercel.clean ? [VERCEL] : []))

    const left = new Set(lines(git('diff', '--name-only', '--diff-filter=U')))
    if (!vercel.clean) left.add(VERCEL)
    ok(`on a new branch, ${branch}. The live app hasn't changed`)
    if (left.size) {
      note(`you and the shared version both changed: ${[...left].join(', ')}`)
      note('settle those files, keeping what both sides meant, then: git add them, and git commit --no-edit')
      process.exitCode = 2
    } else {
      git('commit', '--quiet', '--no-edit')
      ok('merged without conflicts. Next: npm ci, then npm run check')
    }
  })
}
