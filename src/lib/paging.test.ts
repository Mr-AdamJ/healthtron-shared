import { describe, it, expect } from 'vitest'
import { PAGE_ROWS, selectAllPages } from './paging'

const rowsFrom = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ id: from + i }))

describe('selectAllPages', () => {
  it('reads past the 1000-row cap, one page at a time', async () => {
    const asked: Array<[number, number]> = []
    const total = 2 * PAGE_ROWS + 7
    const { data, error } = await selectAllPages(async (from, to) => {
      asked.push([from, to])
      return { data: rowsFrom(from, Math.max(0, Math.min(to + 1, total) - from)), error: null }
    })
    expect(error).toBeNull()
    expect(data).toHaveLength(total)
    expect(data!.at(-1)).toEqual({ id: total - 1 })
    expect(asked).toEqual([[0, 999], [1000, 1999], [2000, 2999]])
  })

  it('reads once when the first page is short', async () => {
    let calls = 0
    const { data } = await selectAllPages(async () => { calls++; return { data: rowsFrom(0, 3), error: null } })
    expect(data).toHaveLength(3)
    expect(calls).toBe(1)
  })

  it('a failed page fails the whole read — no partial rows', async () => {
    const { data, error } = await selectAllPages(async from =>
      from === 0 ? { data: rowsFrom(0, PAGE_ROWS), error: null } : { data: null, error: { message: 'timeout' } })
    expect(data).toBeNull()
    expect(error).toEqual({ message: 'timeout' })
  })
})
