// Test double for src/lib/supabase — a programmable PostgREST stand-in for
// the store tests. Each store test file mocks the module with:
//
//   vi.mock('../lib/supabase', async () => (await import('../test/fakeSupabase')).supabaseModule)
//
// and steers responses with `fake.respond(call => …)`. A responder may return
// a Promise, which is how tests hold a query open to act inside a store's
// await window — the window in which logged sets were once lost
// (see workoutStore.writeCache). Every request a store issues is
// recorded in `fake.calls` so tests can assert on what was written.
//
// The instance lives on globalThis so vi.resetModules() — which the tests use
// to get a store with a cold module-level _cache — can't split the test's
// handle from the one the re-evaluated mock hands the store.

import { vi } from 'vitest'

export type FakeOp = 'select' | 'insert' | 'upsert' | 'update' | 'delete'

export interface FakeCall {
  table: string
  op: FakeOp
  /** Payload of insert / upsert / update. */
  values?: unknown
  /** Options of upsert / insert (onConflict, ignoreDuplicates, …). */
  options?: unknown
  /** Filters keyed "<method>:<column>", e.g. { 'eq:user_id': 'user-1' }. */
  filters: Record<string, unknown>
}

export interface FakeResult {
  data: unknown
  error: { message: string; code?: string } | null
}

type Responder = (call: FakeCall) => FakeResult | Promise<FakeResult> | undefined

const FILTERS = ['eq', 'neq', 'is', 'gt', 'gte', 'lt', 'lte', 'in', 'like', 'ilike', 'contains', 'not', 'or', 'order', 'limit', 'range'] as const

function createFakeSupabase() {
  const state = {
    calls: [] as FakeCall[],
    responder: (() => undefined) as Responder,
    userId: 'user-1' as string | null,
  }

  function from(table: string) {
    const call: FakeCall = { table, op: 'select', filters: {} }
    let result: Promise<FakeResult> | null = null
    // Resolve once, on first await — like PostgREST, the request goes out
    // when the builder is awaited (or .then'd by fire-and-forget callers).
    const run = () => {
      if (!result) {
        state.calls.push(call)
        result = Promise.resolve(state.responder(call)).then(r => r ?? { data: null, error: null })
      }
      return result
    }
    const q: Record<string, unknown> = {
      // select() after a write (insert().select().single()) keeps the write op.
      select: () => q,
      insert: (values: unknown, options?: unknown) => { Object.assign(call, { op: 'insert', values, options }); return q },
      upsert: (values: unknown, options?: unknown) => { Object.assign(call, { op: 'upsert', values, options }); return q },
      update: (values: unknown) => { Object.assign(call, { op: 'update', values }); return q },
      delete: () => { call.op = 'delete'; return q },
      single: run,
      maybeSingle: run,
      then: (onFulfilled?: (v: FakeResult) => unknown, onRejected?: (e: unknown) => unknown) =>
        run().then(onFulfilled, onRejected),
    }
    for (const m of FILTERS) {
      q[m] = (col: unknown, val?: unknown) => { call.filters[`${m}:${String(col)}`] = val ?? true; return q }
    }
    return q
  }

  return {
    get calls() { return state.calls },
    set userId(id: string | null) { state.userId = id },
    get userId() { return state.userId },

    /** Route every request through `fn`; returning undefined means
     *  { data: null, error: null } (PostgREST's "no row"). */
    respond(fn: Responder) { state.responder = fn },

    /** Requests of one kind against one table, in issue order. */
    callsTo(table: string, op?: FakeOp) {
      return state.calls.filter(c => c.table === table && (!op || c.op === op))
    },

    reset() {
      state.calls = []
      state.responder = () => undefined
      state.userId = 'user-1'
    },

    client: {
      from,
      auth: {
        getUser: async () => ({ data: { user: state.userId ? { id: state.userId } : null }, error: null }),
        getSession: async () => ({ data: { session: state.userId ? { user: { id: state.userId } } : null } }),
      },
      functions: { invoke: async () => ({ data: null, error: null }) },
    },
  }
}

type Fake = ReturnType<typeof createFakeSupabase>
const g = globalThis as { __healthtronFakeSupabase?: Fake }
export const fake: Fake = (g.__healthtronFakeSupabase ??= createFakeSupabase())

/** Drop-in replacement for the exports of src/lib/supabase. */
export const supabaseModule = {
  supabase: fake.client,
  getUserId: async () => fake.userId,
  ensureUser: async () => {
    if (!fake.userId) throw new Error('Not authenticated')
    return { id: fake.userId }
  },
  ensureFreshSession: async () => {},
}

/** A promise the test resolves by hand — hold a response open with
 *  `fake.respond(c => c.table === 'x' ? gate.promise : undefined)`. */
export function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>(r => { resolve = r })
  return { promise, resolve }
}

/** Map-backed localStorage. Vitest 4 on Node 25 exposes Node's experimental
 *  localStorage, which lacks methods the stores use; this shim is explicit
 *  and resets per test. Holds a home time zone, so a test's "today" doesn't
 *  depend on the machine it runs on. */
export function installLocalStorage(zone = 'America/Los_Angeles'): Map<string, string> {
  const store = new Map<string, string>([['healthtron_time_zone', JSON.stringify(zone)]])
  const shim = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, String(v)) },
    removeItem: (k: string) => { store.delete(k) },
    clear: () => { store.clear() },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() { return store.size },
  }
  vi.stubGlobal('localStorage', shim)
  return store
}

/** Let every already-resolved promise continuation run (the store's code up
 *  to its next genuinely pending await). */
export const flush = () => new Promise<void>(r => setTimeout(r, 0))
