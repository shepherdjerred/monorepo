import type { GolinkChangeEvent } from "#shared/contract.ts";

class ChangeEvent extends Event {
  readonly payload: GolinkChangeEvent;

  constructor(payload: GolinkChangeEvent) {
    super("change");
    this.payload = payload;
  }
}

/** In-process broadcast hub for committed manual link writes (REST and tRPC). */
export class GolinkChangeBus {
  private readonly hub = new EventTarget();
  private nextSequence = 1;

  publish(input: Omit<GolinkChangeEvent, "sequence">): GolinkChangeEvent {
    const event: GolinkChangeEvent = {
      ...input,
      sequence: this.nextSequence++,
    };
    this.hub.dispatchEvent(new ChangeEvent(event));
    return event;
  }

  subscribe(handler: (event: GolinkChangeEvent) => void): () => void {
    const listener = (raw: Event): void => {
      if (raw instanceof ChangeEvent) {
        handler(raw.payload);
      }
    };
    this.hub.addEventListener("change", listener);
    return () => {
      this.hub.removeEventListener("change", listener);
    };
  }
}

/** Yields committed manual link changes until `signal` aborts. */
export async function* golinkChangeStream(
  bus: GolinkChangeBus,
  signal?: AbortSignal,
): AsyncGenerator<GolinkChangeEvent> {
  if (signal?.aborted === true) return;

  let detach: (() => void) | undefined;
  const readable = new ReadableStream<GolinkChangeEvent>({
    start(controller) {
      const close = (): void => {
        detach?.();
        try {
          controller.close();
        } catch {
          // Stream already closed or cancelled.
        }
      };
      const unsub = bus.subscribe((event) => {
        controller.enqueue(event);
      });
      signal?.addEventListener("abort", close, { once: true });
      detach = () => {
        signal?.removeEventListener("abort", close);
        unsub();
      };
    },
    cancel() {
      detach?.();
    },
  });

  const reader = readable.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    detach?.();
    reader.releaseLock();
  }
}
