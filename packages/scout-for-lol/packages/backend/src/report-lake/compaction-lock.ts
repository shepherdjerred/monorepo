let compactionTail: Promise<unknown> = Promise.resolve();

/**
 * Run one lake writer at a time in this process, in the order they asked.
 * A fold, a rebuild and each catch-up pass hold it for their whole build.
 */
export async function withCompactionLock<T>(fn: () => Promise<T>): Promise<T> {
  const previous = compactionTail;
  const release = Promise.withResolvers<boolean>();
  compactionTail = release.promise;
  await previous;
  try {
    return await fn();
  } finally {
    release.resolve(true);
  }
}
