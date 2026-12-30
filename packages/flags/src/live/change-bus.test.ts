import { describe, expect, test } from "vitest";
import { FlagsChangeBus, flagsChangeStream } from "./change-bus.ts";

describe("FlagsChangeBus", () => {
  test("assigns monotonic sequences, fans out to subscribers, and honors unsubscribe", () => {
    const bus = new FlagsChangeBus();
    const first: number[] = [];
    const second: number[] = [];
    const stopFirst = bus.subscribe((event) => {
      first.push(event.sequence);
    });
    const stopSecond = bus.subscribe((event) => {
      second.push(event.sequence);
    });

    const e1 = bus.publish({
      deployment: "scout/prod",
      revision: 2,
      kind: "apply",
      keys: ["dares_enabled"],
    });
    stopFirst();
    const e2 = bus.publish({
      deployment: "scout/prod",
      revision: 3,
      kind: "retire",
      keys: ["dares_enabled"],
    });
    stopSecond();

    expect(e1).toEqual({
      sequence: 1,
      deployment: "scout/prod",
      revision: 2,
      kind: "apply",
      keys: ["dares_enabled"],
    });
    expect(e2.sequence).toBe(2);
    expect(first).toEqual([1]);
    expect(second).toEqual([1, 2]);
  });
});

describe("flagsChangeStream", () => {
  test("yields buffered and live events in order and stops cleanly on abort", async () => {
    const bus = new FlagsChangeBus();
    const controller = new AbortController();
    const stream = flagsChangeStream(bus, controller.signal);

    // Start consuming so the subscription is registered before publishing.
    const firstNext = stream.next();
    bus.publish({
      deployment: "scout/prod",
      revision: 2,
      kind: "apply",
      keys: ["a"],
    });
    bus.publish({
      deployment: "delivery/prod",
      revision: 4,
      kind: "create-missing",
      keys: ["b", "c"],
    });

    const r1 = await firstNext;
    expect(r1).toEqual({
      done: false,
      value: {
        sequence: 1,
        deployment: "scout/prod",
        revision: 2,
        kind: "apply",
        keys: ["a"],
      },
    });

    // Second event was buffered while awaiting r1.
    const r2 = await stream.next();
    expect(r2).toEqual({
      done: false,
      value: {
        sequence: 2,
        deployment: "delivery/prod",
        revision: 4,
        kind: "create-missing",
        keys: ["b", "c"],
      },
    });

    const pending = stream.next();
    controller.abort();
    expect(await pending).toEqual({ done: true, value: undefined });
  });

  test("returns immediately when signal is already aborted", async () => {
    const bus = new FlagsChangeBus();
    const controller = new AbortController();
    controller.abort();
    const stream = flagsChangeStream(bus, controller.signal);
    expect(await stream.next()).toEqual({ done: true, value: undefined });
  });
});
