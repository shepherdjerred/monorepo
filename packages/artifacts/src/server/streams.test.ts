import { describe, expect, it, vi } from "vitest";
import { ArtifactsError } from "#application/errors.ts";
import { CLEANUP_EVENT } from "#application/maintenance.ts";
import { createServices } from "#application/services.ts";
import { createTokenCache } from "#application/token-cache.ts";
import {
  createChangeHub,
  type ChangeHub,
  type HubMessage,
  type HubSubscriber,
} from "#infrastructure/change-hub.ts";
import { behaviorConfig } from "#infrastructure/config.ts";
import { createDatabase, type Database } from "#infrastructure/database.ts";
import { createMetrics } from "#infrastructure/metrics.ts";
import { memoryObjectStore } from "#testing/memory-object-store.ts";
import { liveEvents, type StreamOptions, type StreamStats } from "./streams.ts";

function fakeHub(): ChangeHub {
  const subscribers = new Set<HubSubscriber>();
  let stopped = false;
  return {
    subscribe(subscriber) {
      if (stopped) {
        subscriber.closed();
        return vi.fn();
      }
      subscribers.add(subscriber);
      return () => {
        subscribers.delete(subscriber);
      };
    },
    start: () => Promise.resolve(undefined),
    stop: () => {
      stopped = true;
      for (const subscriber of subscribers) subscriber.closed();
      subscribers.clear();
      return Promise.resolve();
    },
    announce(message) {
      for (const subscriber of subscribers) subscriber.message(message);
    },
    subscriberCount: () => subscribers.size,
    listening: () => !stopped,
  };
}

function makeStreamOptions(
  hub: ChangeHub,
  eventsBySeq: ReadonlyMap<
    bigint,
    {
      boardId: string | null;
      kind: string;
      entityId: string;
      payload: Record<string, unknown>;
    }
  >,
): { options: StreamOptions; stats: StreamStats } {
  const stats: StreamStats = { feedback: 0, events: 0 };
  const base = createDatabase("postgres://unused:unused@127.0.0.1:1/unused");
  const overrides: Record<string, unknown> = {
    board: {
      findUnique: ({ where }: { where: { slug: string } }) =>
        Promise.resolve(
          where.slug === "alpha"
            ? { id: "board-alpha" }
            : where.slug === "beta"
              ? { id: "board-beta" }
              : null,
        ),
    },
    event: {
      findUnique: ({ where }: { where: { seq: bigint } }) =>
        Promise.resolve(eventsBySeq.get(where.seq) ?? null),
    },
  };
  const db: Database = new Proxy(base, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && prop in overrides) {
        return overrides[prop];
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  const services = createServices({
    db,
    store: memoryObjectStore(),
    origins: { app: "https://app.test", content: "https://content.test" },
    settings: behaviorConfig("test"),
    tokens: createTokenCache(),
    metrics: createMetrics(),
    now: () => new Date("2026-01-01T00:00:00.000Z"),
  });
  return {
    options: { services, hub, stats, heartbeatMs: 60_000 },
    stats,
  };
}

describe("change-hub fan-out and lifecycle", () => {
  it("fans out announced messages to all subscribers and cleans up on unsubscribe and stop", async () => {
    const hub = createChangeHub("postgresql://unused.invalid/artifacts");
    const first: HubMessage[] = [];
    const second: HubMessage[] = [];
    let closedCount = 0;

    const unsub1 = hub.subscribe({
      message: (msg) => first.push(msg),
      closed: () => {
        closedCount += 1;
      },
    });
    hub.subscribe({
      message: (msg) => second.push(msg),
      closed: () => {
        closedCount += 1;
      },
    });
    expect(hub.subscriberCount()).toBe(2);

    const notice: HubMessage = {
      type: "waiter",
      boardId: "b1",
      entityId: "conn-1",
    };
    hub.announce(notice);
    expect(first).toEqual([notice]);
    expect(second).toEqual([notice]);

    unsub1();
    expect(hub.subscriberCount()).toBe(1);
    hub.announce({ type: "resync" });
    expect(first).toHaveLength(1);
    expect(second).toEqual([notice, { type: "resync" }]);

    await hub.stop();
    expect(hub.subscriberCount()).toBe(0);
    expect(closedCount).toBe(1);

    // Late subscriber on a stopped hub is closed immediately.
    let lateClosed = false;
    hub.subscribe({
      message: vi.fn(),
      closed: () => {
        lateClosed = true;
      },
    });
    expect(lateClosed).toBe(true);
  });
});

describe("liveEvents stream translation, scoping, and abort cleanup", () => {
  it("emits resync, filters by board, translates board.changed + waiter notices, and cleans up on abort", async () => {
    const hub = fakeHub();
    const eventsBySeq = new Map([
      [
        1n,
        {
          boardId: "board-alpha",
          kind: "board.changed",
          entityId: "board-alpha",
          payload: { revision: 4 },
        },
      ],
      [
        2n,
        {
          boardId: "board-beta",
          kind: "comment.created",
          entityId: "c-2",
          payload: {},
        },
      ],
      [
        3n,
        {
          boardId: "board-alpha",
          kind: CLEANUP_EVENT,
          entityId: "cleanup",
          payload: {},
        },
      ],
    ]);
    const { options, stats } = makeStreamOptions(hub, eventsBySeq);
    const abort = new AbortController();
    const stream = liveEvents(options, "alpha", abort.signal);

    // First message is always resync.
    const first = await stream.next();
    expect(first.value).toEqual({ type: "resync" });
    expect(stats.events).toBe(1);
    expect(hub.subscriberCount()).toBe(1);

    // Other-board event and cleanup event are ignored; alpha board.changed yields change + board.
    hub.announce({
      type: "event",
      seq: 2,
      boardId: "board-beta",
      kind: "comment.created",
    });
    hub.announce({
      type: "event",
      seq: 3,
      boardId: "board-alpha",
      kind: CLEANUP_EVENT,
    });
    hub.announce({
      type: "event",
      seq: 1,
      boardId: "board-alpha",
      kind: "board.changed",
    });

    const changeMsg = await stream.next();
    const boardMsg = await stream.next();
    expect([changeMsg.value, boardMsg.value]).toEqual([
      {
        type: "change",
        boardId: "board-alpha",
        kind: "board.changed",
        entityId: "board-alpha",
        seq: 1,
      },
      { type: "board", boardId: "board-alpha", revision: 4 },
    ]);

    // Board-scoped waiter for beta is ignored; owner-scoped waiter (boardId: null) is forwarded.
    hub.announce({ type: "waiter", boardId: "board-beta", entityId: "w-beta" });
    hub.announce({ type: "waiter", boardId: null, entityId: "w-owner" });
    const waiterMsg = await stream.next();
    expect(waiterMsg.value).toEqual({
      type: "change",
      boardId: null,
      kind: "waiter",
      entityId: "w-owner",
      seq: null,
    });

    // Aborting ends the generator and decrements stream stats + unsubscribes.
    abort.abort();
    const done = await stream.next();
    expect(done.done).toBe(true);
    expect(stats.events).toBe(0);
    expect(hub.subscriberCount()).toBe(0);
  });

  it("rejects an unknown board slug with NOT_FOUND before subscribing", async () => {
    const hub = fakeHub();
    const { options, stats } = makeStreamOptions(hub, new Map());
    const abort = new AbortController();
    const stream = liveEvents(options, "no-such-board", abort.signal);
    await expect(stream.next()).rejects.toThrow(ArtifactsError);
    expect(stats.events).toBe(0);
    expect(hub.subscriberCount()).toBe(0);
  });
});
