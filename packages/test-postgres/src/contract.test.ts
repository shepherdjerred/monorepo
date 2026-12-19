import { describe, expect, it } from "vitest";
import {
  MANUAL_CLOCK_START,
  ManualClock,
  memoryStoreHarness,
} from "./contract.ts";

describe("ManualClock", () => {
  it("starts at a millisecond-precise UTC instant and stays put", () => {
    const clock = new ManualClock();
    expect(clock.iso()).toBe(MANUAL_CLOCK_START);
    expect(clock.nowMs()).toBe(Date.parse(MANUAL_CLOCK_START));
    expect(clock.iso()).toBe(MANUAL_CLOCK_START);
  });

  it("moves only when advanced or set", () => {
    const clock = new ManualClock("2026-01-01T23:59:59.999Z");
    expect(clock.advance(1).toISOString()).toBe("2026-01-02T00:00:00.000Z");
    expect(clock.set(new Date("2025-06-30T12:00:00.000Z")).toISOString()).toBe(
      "2025-06-30T12:00:00.000Z",
    );
    expect(clock.iso()).toBe("2025-06-30T12:00:00.000Z");
  });

  it("returns a copy, so callers cannot move it", () => {
    const clock = new ManualClock();
    clock.now().setUTCFullYear(1999);
    expect(clock.iso()).toBe(MANUAL_CLOCK_START);
  });

  it("rejects invalid instants and backwards or non-finite advances", () => {
    expect(() => new ManualClock("not a date")).toThrow(RangeError);
    const clock = new ManualClock();
    expect(() => clock.advance(-1)).toThrow(RangeError);
    expect(() => clock.advance(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => clock.set(new Date(Number.NaN))).toThrow(RangeError);
    expect(clock.iso()).toBe(MANUAL_CLOCK_START);
  });
});

describe("memoryStoreHarness", () => {
  it("builds a fresh store and clock for every case", async () => {
    const make = memoryStoreHarness((clock) => ({ openedAt: clock.iso() }), {
      start: "2026-03-01T00:00:00.000Z",
    });
    const first = await make();
    const second = await make();
    expect(first.store).toEqual({ openedAt: "2026-03-01T00:00:00.000Z" });
    expect(second.store).not.toBe(first.store);
    first.clock.advance(1000);
    expect(second.clock.iso()).toBe("2026-03-01T00:00:00.000Z");
    await expect(first.close()).resolves.toBeUndefined();
  });
});
