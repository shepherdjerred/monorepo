export type WatchExecution = {
  signal: AbortSignal;
  checkpoint: () => Promise<void>;
};

export function assertWatchActive(execution: WatchExecution): void {
  execution.signal.throwIfAborted();
}

export async function watchCheckpoint(
  execution: WatchExecution,
): Promise<void> {
  assertWatchActive(execution);
  await execution.checkpoint();
  assertWatchActive(execution);
}

/** Check cancellation around awaited work. */
export async function watchAwait<T>(
  execution: WatchExecution,
  work: PromiseLike<T>,
): Promise<T> {
  assertWatchActive(execution);
  const result = await work;
  assertWatchActive(execution);
  return result;
}
