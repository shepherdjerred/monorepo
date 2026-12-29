import type { HighlightedLine } from "./shiki-highlighter.ts";
import type { HighlightReply, HighlightRequest } from "./shiki-worker.ts";

type HighlightResult = readonly HighlightedLine[];
type PendingHighlight = {
  readonly resolve: (result: HighlightResult) => void;
  readonly reject: (reason: unknown) => void;
};

const pending = new Map<number, PendingHighlight>();
let worker: Worker | undefined;
let lastId = 0;

function getWorker(): Worker {
  if (worker !== undefined) return worker;
  const active = new Worker(new URL("shiki-worker.ts", import.meta.url), {
    type: "module",
  });
  active.addEventListener("message", (event: MessageEvent<HighlightReply>) => {
    const reply = event.data;
    const request = pending.get(reply.id);
    if ("lines" in reply) request?.resolve(reply.lines);
    else request?.reject(new Error(reply.error));
  });
  active.addEventListener("error", (event) => {
    if (worker !== active) return;
    active.terminate();
    worker = undefined;
    const error = new Error(event.message || "Code highlighting worker failed");
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  });
  worker = active;
  return active;
}

/** Shiki tokenizes each line synchronously, so keep it off the UI thread. */
export async function highlightCodeInWorker(
  code: string,
  language: string,
  signal: AbortSignal,
): Promise<HighlightResult> {
  signal.throwIfAborted();
  const active = getWorker();
  const id = ++lastId;
  function onAbort(): void {
    pending.get(id)?.reject(signal.reason);
  }
  try {
    return await new Promise<HighlightResult>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      signal.addEventListener("abort", onAbort, { once: true });
      active.postMessage({ id, code, language } satisfies HighlightRequest);
    });
  } finally {
    signal.removeEventListener("abort", onAbort);
    pending.delete(id);
  }
}
