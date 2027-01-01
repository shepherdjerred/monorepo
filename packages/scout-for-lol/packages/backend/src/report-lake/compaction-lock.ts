let compactionTail: Promise<unknown> = Promise.resolve();
/** Writers that hold the lock or wait for it. */
let compactionsPending = 0;

/**
 * Run one lake writer at a time in this process, in the order they asked.
 * A fold, a rebuild and each catch-up pass hold it for their whole build.
 */
export async function withCompactionLock<T>(fn: () => Promise<T>): Promise<T> {
  const previous = compactionTail;
  const release = Promise.withResolvers<boolean>();
  compactionTail = release.promise;
  compactionsPending += 1;
  try {
    await previous;
    return await fn();
  } finally {
    compactionsPending -= 1;
    release.resolve(true);
  }
}

function compactionWanted(): boolean {
  return compactionsPending > 0;
}

/**
 * Run one short step under the same lock, but only once no other writer holds
 * it or waits for it. A build that takes the lock a step at a time holds up
 * the main build by one step at most, and never runs beside it.
 */
export async function withIdleCompactionLock<T>(
  fn: () => Promise<T>,
  abortSignal?: AbortSignal,
): Promise<T> {
  const aborted = Promise.withResolvers<boolean>();
  const onAbort = () => {
    aborted.resolve(true);
  };
  abortSignal?.addEventListener("abort", onAbort, { once: true });
  try {
    abortSignal?.throwIfAborted();
    while (compactionWanted()) {
      await Promise.race([compactionTail, aborted.promise]);
      abortSignal?.throwIfAborted();
    }
    return await withCompactionLock(fn);
  } finally {
    abortSignal?.removeEventListener("abort", onAbort);
  }
}
