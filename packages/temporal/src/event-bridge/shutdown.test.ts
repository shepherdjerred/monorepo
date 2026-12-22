import { Client, Connection } from "@temporalio/client";
import type {
  ConnectionStateListener,
  EventEnvelope,
} from "@shepherdjerred/home-assistant";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startEventBridge, type EventBridgeEventSource } from "./index.ts";
import { startEventBridgeSupervisor } from "./supervisor.ts";

function deferred<T = void>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const noopAsync = (): Promise<void> => Promise.resolve();

function makeFakeEventSource(): {
  readonly source: EventBridgeEventSource;
  readonly emitConnectionState: (
    state: Parameters<ConnectionStateListener>[0],
  ) => void;
  readonly triggerIosAction: (event: EventEnvelope) => Promise<void>;
  readonly triggerStateChanged: (event: EventEnvelope) => Promise<void>;
  readonly closeSpy: ReturnType<typeof vi.fn>;
} {
  const connectionListeners = new Set<ConnectionStateListener>();
  let iosHandler: ((event: EventEnvelope) => Promise<void>) | undefined;
  let stateChangedHandler:
    | ((event: EventEnvelope) => Promise<void>)
    | undefined;
  const closeSpy = vi.fn(noopAsync);

  const source: EventBridgeEventSource = {
    connect: noopAsync,
    close: closeSpy,
    onConnectionChange(listener) {
      connectionListeners.add(listener);
      return () => {
        connectionListeners.delete(listener);
      };
    },
    async subscribeEvents(eventType, handler) {
      if (eventType === "ios.action_fired") {
        iosHandler = handler;
      } else {
        stateChangedHandler = handler;
      }
      return noopAsync;
    },
  };

  return {
    source,
    closeSpy,
    emitConnectionState(state) {
      for (const listener of connectionListeners) {
        listener(state);
      }
    },
    triggerIosAction(event) {
      if (iosHandler === undefined) {
        throw new Error("ios.action_fired handler not registered");
      }
      return iosHandler(event);
    },
    triggerStateChanged(event) {
      if (stateChangedHandler === undefined) {
        throw new Error("state_changed handler not registered");
      }
      return stateChangedHandler(event);
    },
  };
}

const SAMPLE_EVENT: EventEnvelope = {
  event_type: "state_changed",
  data: {},
  origin: "LOCAL",
  time_fired: "2026-01-01T00:00:00Z",
  context: { id: "ctx-1", parent_id: null, user_id: null },
};

describe("event bridge shutdown drain", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("drains in-flight event handlers and state sync before close() resolves and ignores new events", async () => {
    const connection = Connection.lazy({ address: "127.0.0.1:1" });
    const client = new Client({ connection });
    const fakeEvents = makeFakeEventSource();

    const iosGate = deferred();
    const stateGate = deferred();
    const reconnectPetCareGate = deferred();
    let syncPetCareCalls = 0;
    let syncRoborockCalls = 0;
    let iosCalls = 0;
    let stateCalls = 0;

    try {
      const handle = await startEventBridge(client, {
        events: fakeEvents.source,
        drainTimeoutMs: 2000,
        onIosAction: async () => {
          iosCalls += 1;
          await iosGate.promise;
        },
        onStateChanged: async () => {
          stateCalls += 1;
          await stateGate.promise;
        },
        syncPetCare: async () => {
          syncPetCareCalls += 1;
          if (syncPetCareCalls >= 2) {
            await reconnectPetCareGate.promise;
          }
        },
        syncRoborock: async () => {
          syncRoborockCalls += 1;
        },
        syncHueSync: noopAsync,
        signalClimate: noopAsync,
        signalChristmasTree: noopAsync,
      });

      // Kick off in-flight event handlers and a reconnect state sync (+ a queued rerun).
      const iosPromise = fakeEvents.triggerIosAction(SAMPLE_EVENT);
      const statePromise = fakeEvents.triggerStateChanged(SAMPLE_EVENT);
      fakeEvents.emitConnectionState("ready");
      fakeEvents.emitConnectionState("ready"); // sets stateSyncAgain = true

      let closeFinished = false;
      const closePromise = (async () => {
        await handle.close();
        closeFinished = true;
      })();

      // Allow events.close() to complete; handle.close() must still wait on in-flight work.
      await Promise.resolve();
      await Promise.resolve();
      expect(fakeEvents.closeSpy).toHaveBeenCalledOnce();
      expect(closeFinished).toBe(false);

      // Events arriving after close() starts must be ignored.
      await fakeEvents.triggerIosAction(SAMPLE_EVENT);
      await fakeEvents.triggerStateChanged(SAMPLE_EVENT);
      expect(iosCalls).toBe(1);
      expect(stateCalls).toBe(1);

      // Release all in-flight work.
      iosGate.resolve();
      stateGate.resolve();
      reconnectPetCareGate.resolve();

      await Promise.all([iosPromise, statePromise, closePromise]);
      expect(closeFinished).toBe(true);
      // Initial startup ran syncPetCare (1) + syncRoborock (1). Reconnect ran
      // syncPetCare (2), then observed closing=true so it skipped syncRoborock
      // and suppressed the queued stateSyncAgain rerun.
      expect(syncPetCareCalls).toBe(2);
      expect(syncRoborockCalls).toBe(1);
    } finally {
      await connection.close();
    }
  });

  it("bounds draining by drainTimeoutMs when an in-flight handler hangs", async () => {
    vi.useFakeTimers();
    const connection = Connection.lazy({ address: "127.0.0.1:1" });
    const client = new Client({ connection });
    const fakeEvents = makeFakeEventSource();
    const neverResolves = deferred();

    try {
      const handle = await startEventBridge(client, {
        events: fakeEvents.source,
        drainTimeoutMs: 250,
        onIosAction: async () => {
          await neverResolves.promise;
        },
        onStateChanged: noopAsync,
        syncPetCare: noopAsync,
        syncRoborock: noopAsync,
        syncHueSync: noopAsync,
        signalClimate: noopAsync,
        signalChristmasTree: noopAsync,
      });

      void fakeEvents.triggerIosAction(SAMPLE_EVENT);

      let closeFinished = false;
      const closePromise = (async () => {
        await handle.close();
        closeFinished = true;
      })();

      await vi.advanceTimersByTimeAsync(200);
      expect(closeFinished).toBe(false);

      await vi.advanceTimersByTimeAsync(100);
      await closePromise;
      expect(closeFinished).toBe(true);
    } finally {
      neverResolves.resolve();
      await connection.close();
    }
  });

  it("awaits an in-flight supervisor startup and closes the resulting bridge handle", async () => {
    const connection = Connection.lazy({ address: "127.0.0.1:1" });
    const client = new Client({ connection });
    const startupGate = deferred();
    const innerClose = vi.fn(noopAsync);

    try {
      const supervisor = startEventBridgeSupervisor(client, {
        drainTimeoutMs: 2000,
        startBridge: async () => {
          await startupGate.promise;
          return { close: innerClose };
        },
      });

      let closeFinished = false;
      const closePromise = (async () => {
        await supervisor.close();
        closeFinished = true;
      })();

      await Promise.resolve();
      expect(closeFinished).toBe(false);

      startupGate.resolve();
      await closePromise;

      expect(closeFinished).toBe(true);
      expect(innerClose).toHaveBeenCalledOnce();
    } finally {
      await connection.close();
    }
  });

  it("bounds supervisor close() by drainTimeoutMs if startup hangs", async () => {
    vi.useFakeTimers();
    const connection = Connection.lazy({ address: "127.0.0.1:1" });
    const client = new Client({ connection });
    const neverStarts = deferred();

    try {
      const supervisor = startEventBridgeSupervisor(client, {
        drainTimeoutMs: 300,
        startBridge: async () => {
          await neverStarts.promise;
          return { close: noopAsync };
        },
      });

      let closeFinished = false;
      const closePromise = (async () => {
        await supervisor.close();
        closeFinished = true;
      })();

      await vi.advanceTimersByTimeAsync(250);
      expect(closeFinished).toBe(false);

      await vi.advanceTimersByTimeAsync(100);
      await closePromise;
      expect(closeFinished).toBe(true);
    } finally {
      neverStarts.resolve();
      await connection.close();
    }
  });
});
