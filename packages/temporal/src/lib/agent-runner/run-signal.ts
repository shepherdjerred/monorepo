/**
 * Follow a caller's cancellation only while one provider turn runs.
 *
 * The Codex SDK passes its signal to `child_process.spawn`. When a consumer
 * stops reading early (for example after `turn.failed`), the SDK removes every
 * child listener, including its own `error` handler and Node's `exit` hook
 * that unregisters the abort listener, before killing the child. A later abort
 * of that signal makes Node emit an unhandled `AbortError` on the child, which
 * terminates the worker process. Detaching after the turn keeps the SDK's
 * signal quiet once nothing can handle it.
 */
export function runScopedSignal(caller: AbortSignal): {
  signal: AbortSignal;
  detach: () => void;
} {
  const controller = new AbortController();
  const forward = (): void => {
    controller.abort(caller.reason);
  };
  if (caller.aborted) forward();
  else caller.addEventListener("abort", forward, { once: true });
  return {
    signal: controller.signal,
    detach: () => {
      caller.removeEventListener("abort", forward);
    },
  };
}
