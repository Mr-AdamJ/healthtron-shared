// Safety rails for Claude Code in this repo. Claude Code runs this before every
// command and file edit (.claude/settings.json). It can:
//
//   ask    stop and let the owner decide: publishing, changing the live
//          database or server functions, throwing away unsaved work
//   deny   refuse, and tell Claude the right way: publishing without a pull
//          request, rewriting history, editing a migration that already ran
//
// The permission rules in settings.json repeat the most important ones, for a
// computer where Claude Code can't find Node to run this.
//
// It catches honest mistakes. It isn't a lock: anything the owner wants to do
// anyway, they can do in their own terminal. The rules are explained in
// CLAUDE.md and tested in guard.test.mjs.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const deny = reason => ({ decision: 'deny', reason })
const ask = reason => ({ decision: 'ask', reason })

// ── Reading a command ────────────────────────────────────────────────────────

/** "cd x && git push 'a b'" → [["cd","x"],["git","push","a b"]]. Good enough to
 *  tell what a command does; text inside quotes is never taken for a command. */
export function commandsIn(text) {
  const src = text
    .replace(/(<<-?\s*(['"]?)(\w+)\2[^\n]*)\n[\s\S]*?\n[ \t]*\3(?=[\s)"']|$)/g, '$1')
    .replace(/\\\r?\n/g, ' ')
  const all = []
  let words = []
  let word = null
  const endWord = () => { if (word !== null) words.push(word); word = null }
  const endCommand = () => { endWord(); if (words.length) all.push(words); words = [] }
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (c === "'" || c === '"') {
      word ??= ''
      for (i++; i < src.length && src[i] !== c; i++) {
        if (c === '"' && src[i] === '\\') i++
        word += src[i] ?? ''
      }
    } else if (c === '\\') word = (word ?? '') + (src[++i] ?? '')
    else if (/[;&|\n(){}`]/.test(c)) endCommand()
    else if (/\s/.test(c)) endWord()
    else word = (word ?? '') + c
  }
  endCommand()
  return all.map(withoutWrappers).filter(w => w.length)
}

function withoutWrappers(words) {
  let w = words
  for (;;) {
    if (/^\w+=/.test(w[0] ?? '') || /^(command|builtin|time|nohup|sudo|env|exec|then|do|else|if|while|!|\$)$/.test(w[0] ?? '')) w = w.slice(1)
    else if (w[0] === 'timeout') w = w.slice(w.findIndex((x, i) => i > 0 && /^\d/.test(x)) + 1 || 1)
    else return w
  }
}

const name = word => path.posix.basename((word ?? '').replaceAll('\\', '/')).replace(/\.(exe|cmd)$/i, '')
const has = (args, ...flags) => args.some(a => flags.includes(a) || flags.some(f => f.startsWith('--') && a.startsWith(`${f}=`)))
/** -fd has the short flag f. */
const short = (args, letter) => args.some(a => /^-[a-zA-Z]+$/.test(a) && a.includes(letter))

// ── The rules ────────────────────────────────────────────────────────────────

const PUBLISH = 'This publishes the change: the live app updates a few minutes later.'
const HOW_TO_PUBLISH = 'Publishing always goes through a pull request, so it’s tested and can be undone. Follow the publish skill (.claude/skills/publish).'
const THEMSELVES = 'If the owner really wants this, they can run it themselves in a terminal.'

/** repo: { branch, published } — the current branch, and whether the online repo
 *  has a main yet (a brand-new copy doesn't, and its first push has to be main). */
export function judgeCommand(text, repo) {
  let branch = repo.branch
  let question = null
  for (const words of commandsIn(text)) {
    const verdict = judgeOne(words, text, { ...repo, branch })
    if (verdict?.decision === 'deny') return verdict
    question ??= verdict
    if (name(words[0]) === 'git' && ['switch', 'checkout'].includes(words[1])) {
      const at = words.findIndex(w => ['-c', '-C', '-b', '-B', '--create'].includes(w))
      const to = at > 0 ? words[at + 1] : words.slice(2).find(w => !w.startsWith('-'))
      if (to) branch = to
    }
  }
  return question
}

function judgeOne(words, text, repo) {
  const program = name(words[0])
  const args = words.slice(1)
  if (program === 'git') return judgeGit(args, text, repo)
  if (program === 'gh') return judgeGh(args)
  if (program === 'npm' || program === 'pnpm' || program === 'yarn') return judgeNpm(args)
  if (program === 'node') return judgeSetup(args.map(name), args)
  if (program === 'npx' || program === 'bunx') {
    const at = args.findIndex(a => !a.startsWith('-'))
    const tool = (args[at] ?? '').replace(/(?<=.)@.*$/, '')
    if (tool === 'supabase') return judgeSupabase(args.slice(at + 1))
    if (tool === 'vercel') return judgeVercel(args.slice(at + 1))
    return null
  }
  if (program === 'supabase') return judgeSupabase(args)
  if (program === 'vercel') return judgeVercel(args)
  const script = ['bash', 'sh', 'zsh'].includes(program) ? args.find(a => !a.startsWith('-')) ?? '' : words[0]
  if (/(^|\/)deploy-functions\.sh$/.test(script)) return ask('This replaces the live server functions with the ones on this computer.')
  if (/(^|\/)register-strava-webhook\.sh$/.test(script)) return ask('This changes how the live Strava connection delivers activities.')
  if (/(^|\/)backup\/setup\.sh$/.test(script)) return ask('This creates or replaces the nightly backup’s password.')
  return null
}

function judgeGit(all, text, repo) {
  let i = 0
  while (all[i]?.startsWith('-')) i += ['-C', '-c', '--git-dir', '--work-tree'].includes(all[i]) ? 2 : 1
  const [sub, ...args] = all.slice(i)
  const onMain = repo.branch === 'main' && repo.published

  if (sub === 'commit') {
    if (/co-authored-by\s*:/i.test(text)) return deny('Leave out the Co-Authored-By line. Vercel’s free plan refuses to publish a private repo’s commit when someone else is named on it, and the app silently stops updating.')
    if (onMain) return deny('This is main, which is the live app. Make a branch first: git switch -c <short-name>')
  }
  if (sub === 'push') {
    const targets = args.filter(a => !a.startsWith('-')).slice(1)
    if (has(args, '--force', '--force-with-lease', '--mirror') || short(args, 'f') || targets.some(t => t.startsWith('+'))) {
      return deny(`A forced push can erase published work. Add a new commit instead. ${THEMSELVES}`)
    }
    const main = t => /(^|:)(refs\/heads\/)?main$/.test(t)
    if (repo.published && (has(args, '--all') || targets.some(main) || (repo.branch === 'main' && (!targets.length || targets.includes('HEAD'))))) return deny(HOW_TO_PUBLISH)
  }
  if (sub === 'add' && (has(args, '--force') || short(args, 'f')) && args.some(a => /(^|\/)\.env/.test(a))) return deny('.env stays on this computer.')
  if ((sub === 'reset' && has(args, '--hard')) || (sub === 'clean' && (has(args, '--force') || short(args, 'f')))
    || (sub === 'stash' && ['drop', 'clear'].includes(args[0])) || (sub === 'branch' && short(args, 'D'))) {
    return ask('This throws away work that may not be saved anywhere else.')
  }
  return null
}

function judgeGh(args) {
  const [area, action] = args
  if (area === 'pr' && action === 'merge') {
    if (has(args, '--squash', '--rebase') || short(args, 's') || short(args, 'r')) return deny('Use: gh pr merge --merge. The other ways rewrite the commits, so the next update from the shared version would conflict with itself.')
    if (has(args, '--auto')) return deny('--auto publishes at once here, without waiting for the tests. Wait until gh pr checks passes, then use --merge.')
    if (has(args, '--admin')) return deny(`That skips the checks. ${THEMSELVES}`)
    return ask(PUBLISH)
  }
  if (area === 'api' && args.some(a => /\/merges?$/.test(a))) return ask(PUBLISH)
  if (area === 'repo' && ['edit', 'delete', 'create', 'rename', 'archive'].includes(action)) return ask('This creates, changes or deletes a repo on GitHub, or who can see it.')
  if ((area === 'secret' || area === 'variable') && action !== 'list') return ask('This changes a setting the live app’s nightly jobs depend on.')
  return null
}

function judgeNpm(args) {
  const run = args.filter(a => !a.startsWith('-'))
  return judgeSetup(['run', 'run-script'].includes(run[0]) ? run.slice(1) : [], args)
}

/** The setup scripts, by npm name ("db:update") or file ("database.mjs update"). */
function judgeSetup([script, action], args) {
  const does = script === 'database.mjs' ? `db:${action}` : script === 'secrets.mjs' ? 'db:secrets' : script
  if (does === 'db:install') return ask('This builds HealthTRON’s tables in the database named in healthtron.config.json.')
  if (does === 'db:update' && args.includes('--yes')) return ask('This changes the live database. Check there’s a recent backup first.')
  if (does === 'db:secrets') return ask('This sets the password the overnight jobs use.')
  return null
}

function judgeSupabase(all) {
  const args = all.filter(a => !a.startsWith('-'))
  const [area, action] = args
  const does = `${area} ${action}`
  if (/^(db (reset|push)|migration (up|down|repair|squash)|projects (delete|pause)|branches )/.test(does)) {
    return deny(`That isn’t how this project changes its database, and it can destroy data. Add a migration and use: npm run db:update. ${THEMSELVES}`)
  }
  if (does === 'functions deploy') return deny('Use: bash scripts/deploy-functions.sh. It sets options that sign-in and the overnight jobs need.')
  if (does === 'functions delete') return ask('This removes a live server function.')
  if (does === 'db query' && !has(all, '--read-only')) return ask('This runs SQL on the live database and could change it. To only look, add --read-only.')
  if (area === 'secrets' && ['set', 'unset'].includes(action)) return ask('This changes a password or key the live server functions use.')
  return null
}

const judgeVercel = args =>
  /^(ls|list|inspect|logs?|whoami|login|help|--version|--help)$/.test(args[0] ?? 'deploy') ? null : ask('This changes the live app or its settings at Vercel.')

const READS = /^\s*(select|explain|show)\b/i
const WRITES = /\b(insert|update|delete|drop|alter|create|truncate|grant|revoke|call|do)\b/i

/** A connected Supabase tool, under whatever name the connection has. */
export function judgeConnector(tool, input, ref) {
  if (!/supabase/i.test(tool) && !Object.values(input).includes(ref)) return null
  const action = tool.split('__').pop().replaceAll('_', '-')
  if (/execute-sql|run-sql|query$/.test(action)) {
    const sql = String(input.query ?? input.sql ?? '').replace(/--.*$/gm, '').trim()
    return READS.test(sql) && !WRITES.test(sql) ? null : ask('This runs SQL that could change the live database. Changes belong in a migration: npm run db:update.')
  }
  return /(^|-)(get|list|select|search|status)(-|$)/.test(action) ? null : ask('This changes the live Supabase project.')
}

/** file: relative to the repo, with forward slashes. onMain(file): is it published? */
export function judgeEdit(file, onMain) {
  if (file === 'supabase/install/install.sql') return deny('This file builds new databases and is finished. Change the database with a new file in supabase/migrations instead.')
  if (file === 'supabase/functions/_shared/site.ts') return deny('Written from healthtron.config.json. Change it there, then run: npm run configure')
  if (/^supabase\/migrations\/.*\.sql$/.test(file) && onMain(file)) return deny('This migration is published, so databases have already run it and won’t run it again. Add a new migration instead.')
  return null
}

// ── Called by Claude Code ────────────────────────────────────────────────────

function judge({ tool_name: tool, tool_input: input = {}, cwd }) {
  const root = process.env.CLAUDE_PROJECT_DIR ?? cwd
  const git = (dir, ...args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' })
  if (tool === 'Bash' || tool === 'PowerShell' || tool === 'Monitor') {
    if (!input.command) return null
    return judgeCommand(input.command, {
      branch: git(cwd, 'branch', '--show-current').stdout?.trim(),
      published: git(cwd, 'rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main').status === 0,
    })
  }
  if (tool.startsWith('mcp__')) {
    const config = JSON.parse(fs.readFileSync(path.join(root, 'healthtron.config.json'), 'utf8'))
    return judgeConnector(tool, input, config.supabaseRef)
  }
  const file = input.file_path ?? input.notebook_path
  if (!file) return null
  return judgeEdit(path.relative(root, path.resolve(cwd, file)).replaceAll('\\', '/'),
    f => git(root, 'cat-file', '-e', `refs/remotes/origin/main:${f}`).status === 0)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const verdict = judge(JSON.parse(fs.readFileSync(0, 'utf8')))
  if (verdict) {
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: verdict.decision, permissionDecisionReason: `HealthTRON: ${verdict.reason}` } }))
  }
}
