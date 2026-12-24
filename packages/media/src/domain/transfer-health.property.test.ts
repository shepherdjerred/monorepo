import { expect, test } from "vitest";
import * as fc from "fast-check";
import { observeTransfer, type TransferHealth } from "./transfer-health.ts";

const sample = fc.record({
  progress: fc.integer({ min: 0, max: 100 }),
  state: fc.constantFrom(
    "stalledDL",
    "metaDL",
    "downloading",
    "pausedDL",
    "checkingDL",
    "queuedDL",
  ),
  minutes: fc.integer({ min: 0, max: 5 }),
});

test("arbitrary observation sequences preserve the high-water mark and completion", () => {
  fc.assert(
    fc.property(fc.array(sample), (samples) => {
      let health: TransferHealth | null = null;
      for (const event of samples) {
        const next = observeTransfer(health, {
          at: (health?.at ?? 0) + event.minutes * 60_000,
          state: event.state,
          progress: event.progress / 100,
          size: 1_000_000,
        });
        expect(next.highWater).toBeGreaterThanOrEqual(health?.highWater ?? 0);
        if (health?.phase === "completed") expect(next).toEqual(health);
        if (next.replace)
          expect(next.idleMs).toBeGreaterThanOrEqual(
            (next.highWater === 0 ? 10 : 30) * 60_000,
          );
        health = next;
      }
    }),
  );
});
