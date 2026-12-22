import type { PublicationExecution } from "#automation/publication-proof/invocation.ts";

/** Disposable invocation capability for publication activities. */
export function testPublicationExecution(
  signal: AbortSignal = new AbortController().signal,
): PublicationExecution {
  return {
    signal,
    checkpoint: () => {
      signal.throwIfAborted();
      return Promise.resolve();
    },
  };
}
