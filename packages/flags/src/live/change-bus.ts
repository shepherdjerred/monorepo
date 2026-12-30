/** One committed flag mutation broadcast to live management subscribers. */
export type FlagsChangeEvent = {
  readonly sequence: number;
  readonly deployment: string;
  readonly revision: number;
  readonly kind: "apply" | "create-missing" | "retire";
  readonly keys: readonly string[];
};

type FlagsChangeListener = (event: FlagsChangeEvent) => void;

/** In-process fan-out for committed management writes (REST and tRPC). */
export class FlagsChangeBus {
  private readonly listeners = new Set<FlagsChangeListener>();
  private sequence = 0;

  publish(input: Omit<FlagsChangeEvent, "sequence">): FlagsChangeEvent {
    this.sequence += 1;
    const event: FlagsChangeEvent = {
      sequence: this.sequence,
      deployment: input.deployment,
      revision: input.revision,
      kind: input.kind,
      keys: [...input.keys],
    };
    for (const listener of this.listeners) {
      listener(event);
    }
    return event;
  }

  subscribe(listener: FlagsChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

/** Yields committed flag changes until `signal` aborts. */
export async function* flagsChangeStream(
  bus: FlagsChangeBus,
  signal?: AbortSignal,
): AsyncGenerator<FlagsChangeEvent> {
  const activeSignal = signal ?? new AbortController().signal;
  const buffered: FlagsChangeEvent[] = [];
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
