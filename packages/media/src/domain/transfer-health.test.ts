import { expect, test } from "vitest";
import fc from "fast-check";
import {
  observeTransfer,
  TransferHealthSchema,
  type TransferHealth,
} from "./transfer-health.ts";

function observe(
  health: TransferHealth | null,
  progress: number,
  state = "stalledDL",
  jump = 1,
) {
  return observeTransfer(health, {
    at: (health?.at ?? 0) + jump * 60_000,
    state,
    progress,
    size: 1_000_000,
  });
}

test.each([
  [0, 10],
  [0.74856, 30],
])(
  "switch at exactly the active deadline for progress %s",
  (progress, deadline) => {
    let health = observe(null, progress);
    for (let minute = 1; minute < deadline; minute++) {
      health = observe(health, progress);
      expect(health.replace).toBe(false);
    }
    health = observe(health, progress);
    expect(health).toMatchObject({ phase: "stalled", replace: true });
    expect(observe(health, progress + 0.01)).toMatchObject({
      phase: "progressing",
      replace: false,
      idleMs: 0,
    });
  },
);

test("a resume, a restart gap, a recheck or a duplicate cannot age a source", () => {
  let health = observe(observe(null, 0.4), 0.4);
  for (const state of [
    "queuedDL",
    "checkingDL",
    "stoppedDL",
    "pausedDL",
    "moving",
    "unavailable",
    "unknown",
    "error",
    "missingFiles",
  ]) {
    const encoded = JSON.stringify(health);
    health = observe(
      TransferHealthSchema.parse(JSON.parse(encoded)),
      0.1,
      state,
    );
    expect(health).toMatchObject({ idleMs: 60_000, replace: false });
    health = observe(health, 0.4);
  }
  expect(observe(health, 0.4, "downloading", 90).idleMs).toBe(60_000);
  expect(observe(health, 0.8, "downloading", 0)).toEqual(health);
  expect(observe(health, 1, "checkingDL").phase).toBe("checking");
});

test.each(["missingFiles", "error"])(
  "confirm isolated %s across short sweeps and reset on lost evidence",
  (state) => {
    let health: TransferHealth | null = null;
    function sample(at: number, isolatedFailure = true) {
      health = observeTransfer(health, {
        at,
        state,
        progress: 0,
        size: 1_000_000,
        isolatedFailure,
      });
      return health.replace;
    }
    expect(sample(0)).toBe(false);
    expect(sample(45_000)).toBe(false);
    expect(sample(90_000)).toBe(true);
    expect(sample(91_000)).toBe(true);
    expect(sample(92_000, false)).toBe(false);
    expect(sample(150_000)).toBe(false);
    expect(sample(271_000)).toBe(false);
    expect(sample(331_000)).toBe(true);
  },
);

test("a slow measured window is distinguishable from a stall", () => {
  let health = observe(null, 0.1);
  for (let minute = 1; minute <= 30; minute++)
    health = observe(health, 0.1 + minute / 100_000, "downloading");
  expect(health).toMatchObject({ phase: "slow", replace: false });
});

test("arbitrary observation sequences preserve the high-water mark and completion", () => {
  fc.assert(
    fc.property(
      fc.array(
        fc.record({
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
        }),
      ),
      (samples) => {
        let health: TransferHealth | null = null;
        for (const event of samples) {
          const next = observe(
            health,
            event.progress / 100,
            event.state,
            event.minutes,
          );
          expect(next.highWater).toBeGreaterThanOrEqual(health?.highWater ?? 0);
          if (health?.phase === "completed") expect(next).toEqual(health);
          if (next.replace)
            expect(next.idleMs).toBeGreaterThanOrEqual(
              (next.highWater === 0 ? 10 : 30) * 60_000,
            );
          health = next;
        }
      },
    ),
  );
});
