import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { calendarDateInTimeZone, DateOnlySchema } from "./calendar-date.ts";
import { editDistance } from "./edit-distance.ts";
import { formatDurationSeconds, formatInteger } from "./number-format.ts";
import {
  classifyGame,
  DOOM_BOTS_QUEUES,
  queueDisplayLabels,
  QueueTypeSchema,
} from "./state.ts";

const SEED = 20_270_104;
const NUM_RUNS = 150;

describe("editDistance metric-space axioms", () => {
  const shortString = fc.string({ minLength: 0, maxLength: 24 });

  test("satisfies non-negativity, identity of indiscernibles, symmetry, bounds, and triangle inequality", () => {
    fc.assert(
      fc.property(shortString, shortString, shortString, (a, b, c) => {
        const dab = editDistance(a, b);
        const dba = editDistance(b, a);
        const dac = editDistance(a, c);
        const dbc = editDistance(b, c);

        // Non-negativity & identity of indiscernibles
        expect(dab).toBeGreaterThanOrEqual(0);
        expect(editDistance(a, a)).toBe(0);
        expect(dab === 0).toBe(a === b);

        // Symmetry
        expect(dab).toBe(dba);

        // Length bounds
        expect(dab).toBeGreaterThanOrEqual(Math.abs(a.length - b.length));
        expect(dab).toBeLessThanOrEqual(Math.max(a.length, b.length));

        // Triangle inequality
        expect(dac).toBeLessThanOrEqual(dab + dbc);
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });
});

describe("calendar-date and number-format properties", () => {
  const timeZoneArb = fc.constantFrom(
    "UTC",
    "America/Los_Angeles",
    "America/New_York",
    "Europe/London",
    "Asia/Tokyo",
  );

  test("calendarDateInTimeZone always produces a DateOnlySchema-valid YYYY-MM-DD date", () => {
    fc.assert(
      fc.property(
        fc.integer({
          min: Date.UTC(1970, 0, 1),
          max: Date.UTC(2100, 11, 31),
        }),
        timeZoneArb,
        (epochMs, timeZone) => {
          const formatted = calendarDateInTimeZone(new Date(epochMs), timeZone);
          expect(DateOnlySchema.safeParse(formatted).success).toBe(true);
        },
      ),
      { seed: SEED + 1, numRuns: NUM_RUNS },
    );
  });

  test("DateOnlySchema rejects impossible month/day calendar dates", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1900, max: 2100 }),
        fc.oneof(
          fc.tuple(fc.constant(2), fc.integer({ min: 30, max: 39 })),
          fc.tuple(fc.constantFrom(4, 6, 9, 11), fc.constant(31)),
          fc.tuple(
            fc.integer({ min: 13, max: 99 }),
            fc.integer({ min: 1, max: 28 }),
          ),
        ),
        (year, [month, day]) => {
          const candidate = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
          expect(DateOnlySchema.safeParse(candidate).success).toBe(false);
        },
      ),
      { seed: SEED + 2, numRuns: NUM_RUNS },
    );
  });

  test("formatInteger round-trips to exact safe integers and formatDurationSeconds preserves total seconds", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -1_000_000_000, max: 1_000_000_000 }),
        (n) => {
          const formatted = formatInteger(n);
          const parsed = Number(formatted.replaceAll(",", ""));
          expect(parsed).toBe(n);
        },
      ),
      { seed: SEED + 3, numRuns: NUM_RUNS },
    );

    fc.assert(
      fc.property(fc.integer({ min: 0, max: 100_000 }), (seconds) => {
        const formatted = formatDurationSeconds(seconds);
        const match = /^(\d{2,}):(\d{2})$/u.exec(formatted);
        expect(match).not.toBeNull();
        const mins = Number(match?.[1]);
        const secs = Number(match?.[2]);
        expect(secs).toBeGreaterThanOrEqual(0);
        expect(secs).toBeLessThan(60);
        expect(mins * 60 + secs).toBe(seconds);
      }),
      { seed: SEED + 4, numRuns: NUM_RUNS },
    );
  });
});

describe("game classification and queueDisplayLabels properties", () => {
  test("classifyGame enforces mode precedence (JADE, CHERRY, PRACTICETOOL) without crashing", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5000 }),
        fc.constantFrom("JADE", "CHERRY", "PRACTICETOOL", "CLASSIC", "ARAM"),
        fc.option(fc.constantFrom("CUSTOM", "CUSTOM_GAME", "MATCHED_GAME"), {
          nil: undefined,
        }),
        fc.option(fc.constantFrom("", "TOURN-123"), { nil: undefined }),
        (queueId, gameMode, gameType, tournamentCode) => {
          const result = classifyGame({
            queueId,
            gameMode,
            gameType,
            tournamentCode,
          });
          if (gameMode === "JADE") {
            expect(result).toEqual({ kind: "queue", queue: "classic" });
          } else if (gameMode === "CHERRY") {
            expect(result).toEqual({ kind: "queue", queue: "arena" });
          } else if (
            gameMode === "PRACTICETOOL" &&
            queueId !== 700 &&
            queueId !== 720 &&
            queueId !== 1700 &&
            queueId !== 1740 &&
            queueId !== 1750
          ) {
            expect(result.kind).toBe("unknown");
          }
        },
      ),
      { seed: SEED + 5, numRuns: NUM_RUNS },
    );
  });

  test("queueDisplayLabels collapses Doom Bots trio iff all 3 difficulties are present", () => {
    const queueArb = fc.constantFrom(...QueueTypeSchema.options);
    fc.assert(
      fc.property(fc.array(queueArb, { minLength: 0, maxLength: 15 }), (qs) => {
        const labels = queueDisplayLabels(qs);
        const hasAllDoomBots = DOOM_BOTS_QUEUES.every((q) => qs.includes(q));
        if (hasAllDoomBots) {
          expect(labels.filter((l) => l === "Doom Bots")).toHaveLength(1);
          expect(labels).not.toContain("Easy Doom Bots");
          expect(labels).not.toContain("Normal Doom Bots");
          expect(labels).not.toContain("Hard Doom Bots");
        } else {
          expect(labels).not.toContain("Doom Bots");
          expect(labels).toHaveLength(qs.length);
        }
      }),
      { seed: SEED + 6, numRuns: NUM_RUNS },
    );
  });
});
