import type { Change } from "#account/contract.ts";
import type { AccountStore } from "./store.ts";

export class ChangeQueue {
  readonly #events = new EventTarget();
  #waiting = 0;

  constructor(readonly store: AccountStore) {}

  wake(): void {
    this.#events.dispatchEvent(new Event("change"));
  }

  async poll(
    seconds: number,
    request: AbortSignal,
    afterSequence: number,
  ): Promise<Change[] | null> {
    const changes = this.store.pending(afterSequence);
    if (seconds === 0 || request.aborted || changes.length > 0) return changes;
    if (this.#waiting >= 16) return null;
    this.#waiting++;
    try {
      const stop = AbortSignal.any([
        request,
        AbortSignal.timeout(seconds * 1000),
      ]);
      await new Promise<void>((resolve) => {
        if (stop.aborted) {
          resolve();
          return;
        }
        const wake = () => {
          stop.removeEventListener("abort", wake);
          this.#events.removeEventListener("change", wake);
          resolve();
        };
        stop.addEventListener("abort", wake, { once: true });
        this.#events.addEventListener("change", wake, { once: true });
      });
      return this.store.pending(afterSequence);
    } finally {
      this.#waiting--;
    }
  }
}
