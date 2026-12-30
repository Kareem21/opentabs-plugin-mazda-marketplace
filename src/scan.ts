export async function batch<T>(
  ids: string[],
  read: (id: string, signal: AbortSignal) => Promise<T>,
  pause: () => Promise<void>,
  budgetMs = 19000,
) {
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
      if (signal.aborted) return { items, remaining, error: 'Batch time limit reached' };
      return { items, remaining, error: e instanceof Error ? e.message : 'Read failed' };
    }
    if (remaining.length) await pause();
  }
  return { items, remaining };
}
