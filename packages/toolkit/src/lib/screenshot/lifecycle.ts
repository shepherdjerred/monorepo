export type SignalCleanupHandle = {
  registerCleanup: (cleanup: () => Promise<void>) => void;
  detach: () => void;
};

/**
 * Register a coordinated SIGINT/SIGTERM handler that runs teardown callbacks
 * in LIFO order before re-raising the signal with default disposition.
 */
export function attachSignalCleanups(label: string): SignalCleanupHandle {
  const cleanups: (() => Promise<void>)[] = [];
  function onSignal(signal: "SIGINT" | "SIGTERM"): void {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    void (async () => {
      for (const cleanup of [...cleanups].reverse()) {
        try {
          await cleanup();
        } catch (error) {
          console.error(
            `${label}: teardown during ${signal} failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      process.kill(process.pid, signal);
    })();
  }
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  return {
    registerCleanup: (cleanup) => {
      cleanups.push(cleanup);
    },
    detach: () => {
      process.removeListener("SIGINT", onSignal);
      process.removeListener("SIGTERM", onSignal);
    },
  };
}
