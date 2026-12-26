export type DaemonErrorPhase = "request" | "tick" | "shutdown";

export type DaemonErrorHandler = (
  error: unknown,
  phase: DaemonErrorPhase,
) => Promise<void> | void;

export async function reportDaemonError(
  onError: DaemonErrorHandler | undefined,
  error: unknown,
  phase: DaemonErrorPhase,
  log: (msg: string, extra?: Record<string, unknown>) => void,
): Promise<void> {
  if (onError === undefined) return;
  try {
    await onError(error, phase);
  } catch {
    log("error reporter failed", { phase });
  }
}

export async function flushDaemonErrors(
  flushErrors: (() => Promise<void>) | undefined,
  log: (msg: string, extra?: Record<string, unknown>) => void,
): Promise<void> {
  if (flushErrors === undefined) return;
  try {
    await flushErrors();
  } catch {
    log("error flush failed");
  }
}
