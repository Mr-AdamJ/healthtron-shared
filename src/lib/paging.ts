/** PostgREST hands back at most this many rows per request — the project's
 *  max_rows (1000, checked 2026-11-15). A longer result is cut off with no
 *  error, so a read that can outgrow it pages (same loop as exerciseStats). */
export const PAGE_ROWS = 1000

interface PageResult<T> {
  data: T[] | null
  error: { message: string } | null
}

/**
 * Every row of a query, read PAGE_ROWS at a time. `page(from, to)` builds the
 * query for one page (`.range(from, to)`), which needs a total order (e.g. by
 * id) so pages neither overlap nor skip rows. Stops at the first error and
 * returns it, with no rows: a partial read must not pass for a whole one.
 */
export async function selectAllPages<T>(
  page: (from: number, to: number) => PromiseLike<PageResult<T>>,
): Promise<PageResult<T>> {
  const rows: T[] = []
  for (let from = 0; ; from += PAGE_ROWS) {
    const { data, error } = await page(from, from + PAGE_ROWS - 1)
    if (error) return { data: null, error }
    const batch = data ?? []
    rows.push(...batch)
    if (batch.length < PAGE_ROWS) return { data: rows, error: null }
  }
}
