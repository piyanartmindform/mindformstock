// The API returns at most max_rows (1,000) rows per request and cuts the rest off silently. These load everything in parts
// and throw when a part is missing, so a short list or total is never shown as if it were complete.

type Page<T> = { data: T[] | null; error: unknown; count: number | null };

/** All rows of a query, page by page. The query must have a fixed order (end it with the id) and ask for an exact count. */
export async function loadAllPages<T extends { id: string }>(page: (from: number, to: number) => PromiseLike<Page<T>>, size = 1000): Promise<T[]> {
  const rows = new Map<string, T>();
  let from = 0;
  for (;;) {
    const { data, error, count } = await page(from, from + size - 1);
    if (error || !data || count == null) throw new Error("โหลดข้อมูลไม่สำเร็จ");
    data.forEach((r) => rows.set(r.id, r));
    from += data.length; // what really came back: the server's own limit may be lower than `size`
    if (from >= count || !data.length) {
      // fewer different ids than counted: a row was cut off, or the list changed between two pages
      if (rows.size !== count) throw new Error("โหลดข้อมูลไม่ครบ");
      return Array.from(rows.values());
    }
  }
}

/** One value per id, asked for in batches. Every id must get an answer. */
export async function loadByIds<V>(ids: string[], batch: (ids: string[]) => Promise<[string, V][]>, size = 500): Promise<Map<string, V>> {
  const unique = Array.from(new Set(ids));
  const parts: string[][] = [];
  for (let i = 0; i < unique.length; i += size) parts.push(unique.slice(i, i + size));
  const found = new Map((await Promise.all(parts.map(batch))).flat());
  if (unique.some((id) => !found.has(id))) throw new Error("โหลดข้อมูลไม่ครบ");
  return found;
}
