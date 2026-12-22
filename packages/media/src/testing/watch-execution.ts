import type { WatchExecution } from "#automation/plex-events/execution.ts";

/** Disposable fixture capability for watch activities. */
export function testWatchExecution(): WatchExecution {
  const signal = new AbortController().signal;
  return {
    signal,
    checkpoint: () => {
      signal.throwIfAborted();
      return Promise.resolve();
    },
  };
}
