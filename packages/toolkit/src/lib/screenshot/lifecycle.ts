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

/** Terminate a detached child process group gracefully with a SIGKILL fallback. */
export async function terminateProcessGroup(
  proc: Bun.Subprocess<"ignore", "pipe", "pipe">,
): Promise<void> {
  if (process.platform === "win32") {
    try {
      const killer = Bun.spawn(
        ["taskkill", "/T", "/F", "/PID", String(proc.pid)],
        { stdout: "ignore", stderr: "ignore", windowsHide: true },
      );
      await killer.exited;
    } catch {
      proc.kill();
    }
  } else {
    try {
      process.kill(-proc.pid, "SIGTERM");
    } catch {
      proc.kill();
    }
  }

  let killTimer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    proc.exited,
    new Promise((resolve) => {
      killTimer = setTimeout(resolve, 5000);
    }),
  ]);
  if (killTimer !== undefined) {
    clearTimeout(killTimer);
  }

  if (proc.exitCode === null && process.platform !== "win32") {
    try {
      process.kill(-proc.pid, "SIGKILL");
    } catch {
      proc.kill("SIGKILL");
    }
  }
}
