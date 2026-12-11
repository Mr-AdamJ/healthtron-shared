// Point this copy at its own accounts.
//
//   npm run configure -- --app-url https://my-app.vercel.app --supabase <ref> --repo me/my-repo
//   npm run configure          (after editing healthtron.config.json by hand)
//
// healthtron.config.json is the only place these addresses are written. Two
// files can't read it when they run, so this writes the addresses into them:
// vercel.json (which sites the app may talk to) and _shared/site.ts (which
// sites the server functions answer). A test fails if they ever disagree.
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
import { SetupError, at, checkConfig, main, note, ok, readConfig, supabaseUrl } from './lib.mjs'

export const siteFile = c => `// Written by \`npm run configure\` from healthtron.config.json. Don't edit by hand.

/** The app's main address. */
export const APP_ORIGIN = '${c.appUrl}'

/** Other addresses the same app is served from. */
export const EXTRA_APP_ORIGINS: string[] = [${c.extraAppUrls.map(u => `'${u}'`).join(', ')}]
`

export const configText = c => `{\n${Object.entries(c).map(([k, v]) =>
  `  "${k}": ${Array.isArray(v) ? `[${v.map(x => JSON.stringify(x)).join(', ')}]` : JSON.stringify(v)}`).join(',\n')}\n}\n`

const SUPABASE_IN_CSP = /https:\/\/[a-z]{20}\.supabase\.co/g

export function vercelFile(text, c) {
  if ((text.match(SUPABASE_IN_CSP) ?? []).length !== 1) {
    throw new SetupError('vercel.json should mention exactly one Supabase address, in its Content-Security-Policy')
  }
  return text.replace(SUPABASE_IN_CSP, supabaseUrl(c))
}

function fromArgs(args, current) {
  const next = { ...current }
  const names = { '--app-url': 'appUrl', '--supabase': 'supabaseRef', '--repo': 'githubRepo' }
  for (let i = 0; i < args.length; i += 2) {
    const key = names[args[i]]
    if (!key || !args[i + 1]) throw new SetupError(`expected --app-url, --supabase and --repo, each followed by a value (got "${args[i]}")`)
    next[key] = key === 'appUrl' ? args[i + 1].replace(/\/+$/, '') : args[i + 1]
  }
  // Another copy's spare addresses must not keep access to this one.
  if (next.appUrl !== current.appUrl) next.extraAppUrls = []
  // A new database holds only the starting library, so that's all a good backup
  // of it must contain.
  if (next.supabaseRef !== current.supabaseRef) next.backupMustContain = ['activity_types', 'exercises']
  return checkConfig(next)
}

function write(file, text) {
  if (fs.existsSync(at(file)) && fs.readFileSync(at(file), 'utf8') === text) return note(`${file} already right`)
  fs.writeFileSync(at(file), text)
  ok(`wrote ${file}`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main(args => {
    const current = readConfig()
    const config = args.length ? fromArgs(args, current) : current
    if (args.length) write('healthtron.config.json', configText(config))
    write('vercel.json', vercelFile(fs.readFileSync(at('vercel.json'), 'utf8'), config))
    write('supabase/functions/_shared/site.ts', siteFile(config))
    if (fs.existsSync(at('.env'))) {
      const url = fs.readFileSync(at('.env'), 'utf8').match(/^VITE_SUPABASE_URL=(.*)$/m)?.[1].trim()
      if (url !== supabaseUrl(config)) note(`.env points at ${url || 'nothing'}, not ${supabaseUrl(config)}. Left alone: fix VITE_SUPABASE_URL there yourself`)
    } else {
      fs.writeFileSync(at('.env'), fs.readFileSync(at('.env.example'), 'utf8').replace(/^VITE_SUPABASE_URL=.*$/m, `VITE_SUPABASE_URL=${supabaseUrl(config)}`))
      ok('created .env: add your public Supabase key to it')
    }
  })
}
