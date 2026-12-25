/**
 * Runs every step in order, each whether or not an earlier one failed, so a
 * database that will not close cannot cost the last errors and spans or the
 * process's exit. Resolves false when a step failed.
 */
export async function runShutdown(
  steps: Readonly<Record<string, () => Promise<unknown>>>,
): Promise<boolean> {
  let clean = true;
  for (const [step, run] of Object.entries(steps)) {
    try {
      await run();
    } catch (error) {
      clean = false;
      console.error(
        JSON.stringify({
          message: "delivery_shutdown_step_failed",
          step,
          errorType: error instanceof Error ? error.name : typeof error,
        }),
      );
    }
  }
  return clean;
}

type Step = () => Promise<unknown>;

/** What `shutdownSteps` stops, waits for or closes. */
export type ShutdownParts = {
  readonly drain: { untilDrained: Step };
  readonly imageRefreshListener: Step;
  /** Aborting it ends every open change stream. */
  readonly streams: AbortController;
  readonly server: { stop: Step };
  readonly changeFeed: { stop: Step };
  readonly database: { $disconnect: Step };
  readonly featureFlags: Step;
  readonly errorReporting: Step;
  readonly tracing: { shutdown: Step };
};

/**
 * Delivery's shutdown, in order: everything a request uses outlives the
 * requests, and errors and spans are sent once nothing can add another.
 */
export function shutdownSteps(parts: ShutdownParts) {
  return {
    // Stop only once proxies have stopped routing here (drain.ts); a pod that
    // stops listening at once refuses its own rollout's readbacks.
    drain: () => parts.drain.untilDrained(),
    imageRefreshListener: () => parts.imageRefreshListener(),
    // Waits for each request whose client is still connected. An open change
    // stream never finishes, so it ends here and its browser reconnects to the
    // next pod.
    listener: () => {
      parts.streams.abort();
      return parts.server.stop();
    },
    changeFeed: () => parts.changeFeed.stop(),
    database: () => parts.database.$disconnect(),
    featureFlags: () => parts.featureFlags(),
    errorReporting: () => parts.errorReporting(),
    tracing: () => parts.tracing.shutdown(),
  };
}
