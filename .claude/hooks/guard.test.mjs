import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { commandsIn, judgeCommand, judgeConnector, judgeEdit } from './guard.mjs'

const on = (branch, published = true) => cmd => judgeCommand(cmd, { branch, published })?.decision ?? 'ok'
const work = on('my-change')
const main = on('main')

describe('reading commands', () => {
  it('splits them, and never takes quoted text for a command', () => {
    expect(commandsIn(`cd x && FOO=1 git commit -m "it's; git push -f" | cat`)).toEqual([['cd', 'x'], ['git', 'commit', '-m', `it's; git push -f`], ['cat']])
    expect(commandsIn(`git commit -m "$(cat <<'EOF'\nsay "hi"\ngit push --force\nEOF\n)"; ls`).at(-1)).toEqual(['ls'])
    expect(commandsIn('timeout 30 npm test')).toEqual([['npm', 'test']])
  })
})

describe('publishing', () => {
  it('is refused except through a pull request', () => {
    for (const c of ['git push origin main', 'git push origin HEAD:main', 'git push origin x:refs/heads/main', 'git push --all origin', 'cd . && git push -u origin main']) expect([c, work(c)]).toEqual([c, 'deny'])
    for (const c of ['git push', 'git push origin', 'git push origin HEAD', 'git commit -am x']) expect([c, main(c)]).toEqual([c, 'deny'])
  })
  it('asks the owner when the pull request is merged', () => {
    for (const c of ['gh pr merge 3 --merge', 'gh pr merge --merge --delete-branch', 'gh api -X PUT repos/a/b/pulls/3/merge', 'npx vercel --prod', 'vercel']) expect([c, work(c)]).toEqual([c, 'ask'])
    for (const c of ['gh pr merge 3 --squash', 'gh pr merge -r', 'gh pr merge --merge --auto', 'gh pr merge --admin']) expect([c, work(c)]).toEqual([c, 'deny'])
  })
  it('doesn’t get in the way of ordinary work', () => {
    for (const c of ['git push', 'git push -u origin my-change', 'git push origin HEAD', 'git push origin fix-main', 'git commit -m "fix main"', 'git merge origin/main', 'git fetch origin main', 'git reset HEAD~1', 'git stash', 'gh pr create --fill', 'gh pr checks 3', 'npm test', 'npm run build', 'vercel ls', 'git log --format=%B | grep -i co-authored-by:']) expect([c, work(c)]).toEqual([c, 'ok'])
    for (const c of ['git switch -c new && git commit -am x', 'git checkout -b new; git add . && git commit -m x && git push -u origin new', 'git pull', 'git switch my-change']) expect([c, main(c)]).toEqual([c, 'ok'])
    expect(work('git switch main && git commit -am x')).toBe('deny')
  })
  it('lets a brand-new copy make its first push', () => {
    expect(on('main', false)('git commit -am x && git push -u origin main')).toBe('ok')
  })
  it('keeps co-author lines out, which would stop Vercel', () => {
    expect(work(`git commit -m "$(cat <<'EOF'\nFix it\n\nCo-Authored-By: Claude <noreply@anthropic.com>\nEOF\n)"`)).toBe('deny')
    expect(work('git commit -m "Fix it"')).toBe('ok')
  })
})

describe('work that can’t be got back', () => {
  it('is refused or asked about', () => {
    for (const c of ['git push --force', 'git push -f origin x', 'git push --force-with-lease=x', 'git push origin +x', 'git add -f .env']) expect([c, work(c)]).toEqual([c, 'deny'])
    for (const c of ['git reset --hard', 'git clean -fd', 'git stash drop', 'git branch -D x', 'git -C . reset --hard HEAD~1']) expect([c, work(c)]).toEqual([c, 'ask'])
  })
})

describe('the live database and server functions', () => {
  it('are only changed after asking', () => {
    for (const c of ['npm run db:update -- --yes', 'npm run -s db:update -- --yes', 'npm run db:install', 'npm run db:secrets -- --rotate', 'node scripts/setup/database.mjs update --yes', 'node scripts/setup/secrets.mjs', 'bash scripts/deploy-functions.sh', './scripts/deploy-functions.sh', 'bash scripts/backup/setup.sh', 'npx --yes supabase@3.6.0 db query --remote=x "select 1"', 'npx supabase secrets set A=1', 'gh secret set X']) expect([c, work(c)]).toEqual([c, 'ask'])
  })
  it('can be looked at freely', () => {
    for (const c of ['npm run db:status', 'npm run db:update', 'npm run doctor -- --database', 'cat scripts/deploy-functions.sh', 'npx supabase db query --remote=x --read-only "select 1"', 'npx supabase login', 'gh secret list']) expect([c, work(c)]).toEqual([c, 'ok'])
  })
  it('are never reset or changed behind the migrations’ back', () => {
    for (const c of ['supabase db reset', 'npx supabase@3.6.0 db push --linked', 'npx supabase migration repair 1', 'supabase projects delete x', 'npx supabase functions deploy hevy']) expect([c, work(c)]).toEqual([c, 'deny'])
  })
  it('are covered through a connector too, whatever it’s called', () => {
    const at = (tool, input) => judgeConnector(tool, input, 'abcdefghijklmnopqrst')?.decision ?? 'ok'
    expect(at('mcp__supabase__execute_sql', { query: 'select 1' })).toBe('ok')
    expect(at('mcp__supabase__execute_sql', { query: '-- just looking\ndelete from meals' })).toBe('ask')
    expect(at('mcp__supabase__supabase-execute-sql', { query: 'with x as (delete from meals returning 1) select * from x' })).toBe('ask')
    expect(at('mcp__1a2b__apply_migration', { project_id: 'abcdefghijklmnopqrst' })).toBe('ask')
    expect(at('mcp__supabase__list_tables', {})).toBe('ok')
    expect(at('mcp__strava__strava-create-activity', {})).toBe('ok')
  })
})

describe('files that are finished', () => {
  it('can’t be edited', () => {
    const at = (file, published = true) => judgeEdit(file, () => published)?.decision ?? 'ok'
    expect(at('supabase/install/install.sql')).toBe('deny')
    expect(at('supabase/functions/_shared/site.ts')).toBe('deny')
    expect(at('supabase/migrations/20260101000000_old.sql')).toBe('deny')
    expect(at('supabase/migrations/20270101000000_new.sql', false)).toBe('ok')
    expect(at('src/App.tsx')).toBe('ok')
  })
})

it('answers Claude Code in the form it expects', () => {
  const run = input => spawnSync('node', [fileURLToPath(new URL('./guard.mjs', import.meta.url))], { input: JSON.stringify({ cwd: process.cwd(), ...input }), encoding: 'utf8' })
  const no = run({ tool_name: 'Bash', tool_input: { command: 'git push --force' } })
  expect(JSON.parse(no.stdout).hookSpecificOutput).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'deny' })
  const fine = run({ tool_name: 'Bash', tool_input: { command: 'ls' } })
  expect([fine.status, fine.stdout]).toEqual([0, ''])
})
