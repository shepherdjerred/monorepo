import { reportError } from "#infrastructure/log.ts";

/**
 * Passes a body through unchanged but reports a failure of the stream (an
 * object store read that breaks, an `HTMLRewriter` error) as a structured
 * line naming the version. The URL and token are never logged.
 *
 * Client disconnects can cancel the stream while a `pull()` read is already
 * in flight; checking `isCancelled()` prevents closing or enqueuing on an
 * already-closed controller (`8da25f66`).
 */
export function watchStream(
  stream: ReadableStream<Uint8Array>,
  fields: { versionId: string; op: string },
): ReadableStream<Uint8Array> {
  const reader = stream.getReader();
  const abort = new AbortController();
  const isCancelled = (): boolean => abort.signal.aborted;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (isCancelled()) return;
      try {
        const next = await reader.read();
        if (isCancelled()) return;
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      } catch (error) {
        if (isCancelled()) return;
        reportError(error, "artifacts_content_stream_failed", fields);
        controller.error(error);
      }
    },
    cancel(reason) {
      abort.abort(reason);
      return reader.cancel(reason);
    },
  });
}
