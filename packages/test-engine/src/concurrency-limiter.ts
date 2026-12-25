/** Runs at most `maxConcurrent` tasks at once; the rest wait in order. */
export function createConcurrencyLimiter(maxConcurrent: number) {
  const limit = Math.max(1, Math.floor(maxConcurrent));
  let active = 0;
  const queue: (() => void)[] = [];

  const acquire = (): Promise<void> => {
    if (active < limit) {
      active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      queue.push(resolve);
    });
  };

  const release = (): void => {
    const next = queue.shift();
    if (next !== undefined) {
      // Transfer the active slot directly to the queued waiter so no
      // concurrent arrival can jump the queue or exceed `limit`.
      next();
      return;
    }
    active -= 1;
  };

  return async function run<T>(task: () => Promise<T>): Promise<T> {
    await acquire();
    try {
      return await task();
    } finally {
      release();
    }
  };
}
