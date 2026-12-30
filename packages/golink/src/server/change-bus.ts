import type { GolinkChangeEvent } from "#shared/contract.ts";

type GolinkChangeListener = (event: GolinkChangeEvent) => void;

/** In-process fan-out for committed manual link writes (REST and tRPC). */
export class GolinkChangeBus {
  private readonly listeners = new Set<GolinkChangeListener>();
  private sequence = 0;

  publish(input: Omit<GolinkChangeEvent, "sequence">): GolinkChangeEvent {
    this.sequence += 1;
    const event: GolinkChangeEvent = {
      sequence: this.sequence,
      kind: input.kind,
      short: input.short,
      actor: input.actor,
      occurredAt: input.occurredAt,
    };
    for (const listener of this.listeners) {
      listener(event);
    }
    return event;
  }

  subscribe(listener: GolinkChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

/** Yields committed manual link changes until `signal` aborts. */
export async function* golinkChangeStream(
  bus: GolinkChangeBus,
  signal?: AbortSignal,
): AsyncGenerator<GolinkChangeEvent> {
  const activeSignal = signal ?? new AbortController().signal;
  const buffered: GolinkChangeEvent[] = [];
  let wake: (() => void) | undefined;

  const notify = (): void => {
    const resolve = wake;
    wake = undefined;
    resolve?.();
  };

  const unsubscribe = bus.subscribe((event) => {
    buffered.push(event);
    notify();
  });
  activeSignal.addEventListener("abort", notify, { once: true });

  try {
    while (!activeSignal.aborted) {
      const next = buffered.shift();
      if (next !== undefined) {
        yield next;
        continue;
      }
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
  } finally {
    activeSignal.removeEventListener("abort", notify);
    unsubscribe();
  }
}
