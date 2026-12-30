export type Hit = {
  id: string; title: string; location: string; price_amount: string; is_sold: boolean;
};
export type Filters = {
  state?: string; min_price?: number; max_price?: number; min_year?: number; max_year?: number;
  sedan_only?: boolean; exclude_sold?: boolean;
};

export function matches(hit: Hit, filters: Filters): boolean {
  const state = hit.location.split(',').at(-1)?.trim().toUpperCase();
  if (filters.state && state !== filters.state.toUpperCase()) return false;
  if (filters.exclude_sold && hit.is_sold) return false;
  if (filters.sedan_only && !/\bsedan\b/i.test(hit.title)) return false;
  const year = Number(hit.title.match(/^(\d{4})\b/)?.[1]);
  const price = hit.price_amount.trim() ? Number(hit.price_amount) : NaN;
  for (const [value, min, max] of [[year, filters.min_year, filters.max_year], [price, filters.min_price, filters.max_price]] as const) {
    if (min !== undefined && !(value >= min)) return false;
    if (max !== undefined && !(value <= max)) return false;
  }
  return true;
}

export async function batch<T>(ids: string[], read: (id:string, signal:AbortSignal)=>Promise<T>, pause:()=>Promise<void>, budgetMs=19000) {
  // OpenTabs terminates scripts after 25 seconds. Leave room for parsing and returning partial results.
  const deadline = Date.now() + budgetMs;
  const signal = AbortSignal.timeout(budgetMs);
  const remaining = [...new Set(ids)];
  const items: T[] = [];
  while (remaining.length) {
    if (items.length && deadline - Date.now() < 5000) break;
    try {
      items.push(await read(remaining[0]!, signal));
      remaining.shift();
    } catch (e) {
      if (signal.aborted) return {items, remaining, error: 'Batch time limit reached'};
      return {items, remaining, error: e instanceof Error ? e.message : 'Read failed'};
    }
    if (remaining.length) await pause();
  }
  return {items, remaining};
}
