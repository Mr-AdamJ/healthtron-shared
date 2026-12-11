// A throwaway HealthTRON database for tests: real Postgres, in memory, gone when
// the test ends. Never touches Supabase.
import fs from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp'
import { at } from './lib.mjs'

const read = file => fs.readFileSync(at(file), 'utf8')

// pg_cron and pg_net don't exist outside Supabase; test-stubs.sql stands in.
const EXTENSIONS = /^create extension if not exists pg_(cron|net) .*$/gm
export const installSql = () => read('supabase/install/install.sql').replace(EXTENSIONS, '')

/** An empty "Supabase project". */
export async function emptyProject() {
  const db = new PGlite({ extensions: { pgcrypto, uuid_ossp } })
  await db.exec(read('supabase/install/test-stubs.sql'))
  return db
}

/** Run SQL the way the setup scripts do: one request, all or nothing. */
export async function request(db, sql) {
  try {
    return (await db.exec(sql)).at(-1)?.rows ?? []
  } catch (e) {
    await db.exec('rollback')
    throw e
  }
}

/** Do something as a signed-in person, or as a visitor (user = null). */
export async function as(db, user, sql) {
  await db.exec(`begin; set local role ${user ? 'authenticated' : 'anon'}; select set_config('request.jwt.claim.sub', '${user ?? ''}', true);`)
  try {
    const result = await db.query(sql)
    await db.exec('commit')
    return result
  } catch (e) {
    await db.exec('rollback')
    throw e
  }
}
