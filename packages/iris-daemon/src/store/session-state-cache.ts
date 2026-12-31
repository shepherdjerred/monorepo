import type { StreamEvent } from "@shepherdjerred/iris-protocol/events";
import {
  applyStreamEvent,
  createInitialSessionStreamState,
} from "@shepherdjerred/iris-protocol/reducer";

export type SessionStreamState = ReturnType<
  typeof createInitialSessionStreamState
>;

/** One shared read of a chat's log, plus events saved while it was running. */
type StateLoad = {
  readonly appended: StreamEvent[];
  readonly result: Promise<SessionStreamState>;
};

/** Holds the current state of each chat, built from its event log. */
export class SessionStateCache {
  private readonly states = new Map<string, SessionStreamState>();
  private readonly loads = new Map<string, StateLoad>();

  peek(sessionId: string): SessionStreamState | undefined {
    return this.states.get(sessionId);
  }

  /** Apply an event that is already saved in the log. */
  apply(event: StreamEvent): void {
    const cached = this.states.get(event.sessionId);
    if (cached !== undefined) {
      this.states.set(event.sessionId, applyStreamEvent(cached, event));
    }
    this.loads.get(event.sessionId)?.appended.push(event);
  }

  async load(
    sessionId: string,
    readLog: () => Promise<readonly StreamEvent[]>,
  ): Promise<SessionStreamState> {
    const cached = this.states.get(sessionId);
    if (cached !== undefined) return cached;
    const running = this.loads.get(sessionId);
    if (running !== undefined) return running.result;

    const appended: StreamEvent[] = [];
    const read = async (): Promise<SessionStreamState> => {
      try {
        const saved = await readLog();
        let state = createInitialSessionStreamState();
        // The reducer skips any event that is in both lists.
        for (const event of [...saved, ...appended]) {
          state = applyStreamEvent(state, event);
        }
        if (this.loads.get(sessionId) === load) {
          this.states.set(sessionId, state);
        }
        return state;
      } finally {
        if (this.loads.get(sessionId) === load) this.loads.delete(sessionId);
      }
    };
    const load: StateLoad = { appended, result: Promise.resolve().then(read) };
    this.loads.set(sessionId, load);
    return load.result;
  }

  delete(sessionId: string): void {
    this.states.delete(sessionId);
    this.loads.delete(sessionId);
  }

  clear(): void {
    this.states.clear();
    this.loads.clear();
  }
}
