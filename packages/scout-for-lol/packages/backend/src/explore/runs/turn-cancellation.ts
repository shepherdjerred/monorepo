type CancellationOutcome = "stopped" | "interrupted";

export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new Error("Explore turn aborted.");
}

export function createTurnCancellation(input: {
  abortSignal?: AbortSignal | undefined;
  abortOutcome?: (() => CancellationOutcome) | undefined;
  timeoutMs: number;
}) {
  const controller = new AbortController();
  let cancellationOutcome: CancellationOutcome | null = null;
  const abort = (outcome: CancellationOutcome, reason: unknown): void => {
    if (controller.signal.aborted) return;
    cancellationOutcome = outcome;
    controller.abort(reason);
  };
  const timeout = setTimeout(() => {
    abort("interrupted", "Explore turn timed out.");
  }, input.timeoutMs);
  const abortFromCaller = () => {
    abort(input.abortOutcome?.() ?? "stopped", input.abortSignal?.reason);
  };
  input.abortSignal?.addEventListener("abort", abortFromCaller);
  if (input.abortSignal?.aborted === true) abortFromCaller();
  return {
    signal: controller.signal,
    outcome: () => cancellationOutcome ?? "interrupted",
    cleanup: () => {
      clearTimeout(timeout);
      input.abortSignal?.removeEventListener("abort", abortFromCaller);
    },
  };
}
