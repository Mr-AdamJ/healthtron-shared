// Stamp the build with its git commit so the deployed site is externally
// verifiable: .github/workflows/verify-deploy.yml polls /version.json after
// every push and alerts (via the report-deploy edge function) if production
// never starts serving the pushed SHA. Runs as the last step of `npm run
// build`, so dist/ already exists.
//
// Vercel exposes the commit as VERCEL_GIT_COMMIT_SHA during builds; local
// builds fall back to `git rev-parse` so dev output stays truthful.

import { writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

let sha = process.env.VERCEL_GIT_COMMIT_SHA ?? ''
if (!sha) {
  try {
    sha = execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  } catch {
    sha = 'unknown'
  }
}

const version = { sha, builtAt: new Date().toISOString() }
writeFileSync('dist/version.json', JSON.stringify(version) + '\n')
console.log(`[write-version] dist/version.json → ${sha}`)
