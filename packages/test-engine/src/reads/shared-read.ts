type InFlightRead<T> = {
  readonly result: Promise<T>;
  readonly controller: AbortController;
  waiters: number;
};

/**
 * Runs one copy of an expensive read however many callers ask for it at once,
 * and stops it when the last caller has gone.
 *
 * A dashboard that is reloaded, retried or opened twice while a query is slow
 * would otherwise start another copy each time and leave the first one running.
 * A caller that passes no signal never leaves, so its read always finishes.
 */
export class SharedRead<T> {
  private readonly inFlight = new Map<string, InFlightRead<T>>();

  async run(
    key: string,
    signal: AbortSignal | undefined,
    load: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (signal?.aborted === true) {
      throw new ReadAbandonedError();
    }
    const read = this.inFlight.get(key) ?? this.start(key, load);
    read.waiters += 1;

    const left = Promise.withResolvers<never>();
    const leave = () => {
      read.waiters -= 1;
      if (read.waiters === 0) {
        this.forget(key, read.controller);
        read.controller.abort();
      }
      left.reject(new ReadAbandonedError());
    };
    signal?.addEventListener("abort", leave, { once: true });
    try {
      return await Promise.race([read.result, left.promise]);
    } finally {
      signal?.removeEventListener("abort", leave);
    }
  }

  private start(
    key: string,
    load: (signal: AbortSignal) => Promise<T>,
  ): InFlightRead<T> {
    const controller = new AbortController();
    const read = {
      controller,
      waiters: 0,
      result: this.finish(key, controller, load),
    };
    this.inFlight.set(key, read);
    return read;
  }

  private async finish(
    key: string,
    controller: AbortController,
    load: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    try {
      return await load(controller.signal);
    } catch (error) {
      // One failed part fails the whole read, so its other parts must not go on
      // using the database for an answer nobody will get.
      controller.abort();
      throw error;
    } finally {
      this.forget(key, controller);
    }
  }

  /** Leaves a newer read of the same key alone. */
  private forget(key: string, controller: AbortController): void {
    if (this.inFlight.get(key)?.controller === controller) {
      this.inFlight.delete(key);
    }
  }
}

/** Every caller waiting for this read has gone, so there is no one to answer. */
export class ReadAbandonedError extends Error {
  override readonly name = "ReadAbandonedError";

  constructor() {
    super("The caller left before the read finished");
  }
}
