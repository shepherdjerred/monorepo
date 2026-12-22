/**
 * Map `items` with at most `concurrency` in-flight async operations while
 * preserving input order.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = Array.from<R>({ length: items.length });
  let nextIndex = 0;
  let failed = false;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (!failed && nextIndex < items.length) {
        const index = nextIndex;
        nextIndex += 1;
        const item = items[index];
        if (item !== undefined) {
          try {
            results[index] = await mapper(item);
          } catch (error: unknown) {
            failed = true;
            throw error;
          }
        }
      }
    }),
  );
  return results;
}
