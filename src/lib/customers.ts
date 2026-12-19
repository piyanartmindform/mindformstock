// Customer list helpers shared by the customer list (server) and its add/import toolbar (client).

export type CustomerType = "juristic" | "individual";

export const CUSTOMER_TYPE_LABEL: Record<CustomerType, string> = {
  juristic: "นิติบุคคล",
  individual: "บุคคลธรรมดา",
};

export function isCustomerType(v: unknown): v is CustomerType {
  return v === "juristic" || v === "individual";
}

// the list has always shown names without a leading "บริษัท" so the real name is easy to scan
export function displayCustomerName(name: string): string {
  return name.replace(/^บริษัท\s*/, "").trim() || name;
}

// PostgREST returns at most 1000 rows per request; page through so counts never silently stop at 1000.
export async function fetchAllRows<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>
): Promise<{ data: T[]; error: { message: string } | null }> {
  const SIZE = 1000;
  const out: T[] = [];
  for (let from = 0; ; from += SIZE) {
    const { data, error } = await page(from, from + SIZE - 1);
    if (error) return { data: out, error };
    out.push(...(data ?? []));
    if (!data || data.length < SIZE) return { data: out, error: null };
  }
}

export function countBy<T>(rows: T[], key: (r: T) => string | null | undefined): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rows) {
    const k = key(r);
    if (k) m.set(k, (m.get(k) ?? 0) + 1);
  }
  return m;
}
