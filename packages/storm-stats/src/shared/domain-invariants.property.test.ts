import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { competitionRanks } from "./leaderboard.ts";
import {
  displayPlayerName,
  hasPlayerName,
  knownPlayerName,
  UNKNOWN_PLAYER_NAME,
} from "./player-name.ts";
import { isValidSpaRoute, matchSpaPath } from "./routes.ts";

const SEED = 20_270_103;
const NUM_RUNS = 150;

type ScoreRow = {
  readonly id: number;
  readonly group: string;
  readonly score: number | null;
};

describe("competitionRanks properties", () => {
  const rowArb = fc.record({
    id: fc.integer({ min: 0, max: 10_000 }),
    group: fc.constantFrom("alpha", "beta", "gamma"),
    score: fc.option(fc.integer({ min: -50, max: 50 }), { nil: null }),
  });

  test("satisfies standard competition ranking (1 + strictly-greater count in group) and excludes nulls", () => {
    fc.assert(
      fc.property(
        fc.array(rowArb, { minLength: 0, maxLength: 40 }),
        (rows: ScoreRow[]) => {
          const ranks = competitionRanks(
            rows,
            (row) => row.score,
            (row) => row.group,
          );

          for (const row of rows) {
            const rowScore = row.score;
            if (rowScore === null) {
              expect(ranks.has(row)).toBe(false);
              continue;
            }
            const expectedRank =
              1 +
              rows.filter(
                (other) =>
                  other.group === row.group &&
                  other.score !== null &&
                  other.score > rowScore,
              ).length;
            expect(ranks.get(row)).toBe(expectedRank);
          }

          // Count of ranked entries equals count of non-null rows.
          const nonNullCount = rows.filter((row) => row.score !== null).length;
          expect(ranks.size).toBe(nonNullCount);
        },
      ),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  test("is permutation-invariant across input row orderings", () => {
    fc.assert(
      fc.property(
        fc.array(rowArb, { minLength: 0, maxLength: 30 }),
        (rows: ScoreRow[]) => {
          const forward = competitionRanks(
            rows,
            (row) => row.score,
            (row) => row.group,
          );
          const reversed = competitionRanks(
            rows.toReversed(),
            (row) => row.score,
            (row) => row.group,
          );

          for (const row of rows) {
            expect(reversed.get(row)).toBe(forward.get(row));
          }
        },
      ),
      { seed: SEED + 1, numRuns: NUM_RUNS },
    );
  });
});

describe("player-name normalization properties", () => {
  const hexChar = fc.constantFrom(
    "0",
    "1",
    "2",
    "3",
    "4",
    "5",
    "6",
    "7",
    "8",
    "9",
    "a",
    "b",
    "c",
    "d",
    "e",
    "f",
    "A",
    "B",
    "C",
    "D",
    "E",
    "F",
  );
  const hexString = (len: number) =>
    fc
      .array(hexChar, { minLength: len, maxLength: len })
      .map((c) => c.join(""));

  const uuidArb = fc
    .tuple(
      hexString(8),
      hexString(4),
      hexString(4),
      hexString(4),
      hexString(12),
      fc.boolean(),
    )
    .map(([a, b, c, d, e, dashed]) =>
      dashed ? `${a}-${b}-${c}-${d}-${e}` : `${a}${b}${c}${d}${e}`,
    );

  test("never leaks raw UUIDs or synthetic Player-<hex8> stand-ins", () => {
    fc.assert(
      fc.property(uuidArb, hexString(8), (uuid, prefixHex) => {
        expect(knownPlayerName(uuid)).toBeNull();
        expect(hasPlayerName(uuid)).toBe(false);
        expect(displayPlayerName(uuid)).toBe(UNKNOWN_PLAYER_NAME);

        const synthetic = `Player-${prefixHex}`;
        expect(knownPlayerName(synthetic)).toBeNull();
        expect(hasPlayerName(synthetic)).toBe(false);
        expect(displayPlayerName(synthetic)).toBe(UNKNOWN_PLAYER_NAME);
      }),
      { seed: SEED + 2, numRuns: NUM_RUNS },
    );
  });

  test("knownPlayerName is idempotent and consistent with displayPlayerName and hasPlayerName", () => {
    fc.assert(
      fc.property(fc.string(), (raw) => {
        const known = knownPlayerName(raw);
        expect(hasPlayerName(raw)).toBe(known !== null);
        expect(displayPlayerName(raw)).toBe(known ?? UNKNOWN_PLAYER_NAME);
        if (known !== null) {
          expect(known).toBe(known.trim());
          expect(known.length).toBeGreaterThan(0);
          expect(knownPlayerName(known)).toBe(known);
        }
      }),
      { seed: SEED + 3, numRuns: NUM_RUNS },
    );
  });
});

describe("SPA route matching and access-boundary properties", () => {
  test("matchSpaPath never throws on arbitrary pathnames and enforces public vs staff boundaries", () => {
    fc.assert(
      fc.property(fc.string(), (pathname) => {
        const matched = matchSpaPath(pathname);
        const publicAllowed = isValidSpaRoute(pathname, "public");
        const staffAllowed = isValidSpaRoute(pathname, "staff");

        if (matched.kind === "not-found") {
          expect(publicAllowed).toBe(false);
          expect(staffAllowed).toBe(false);
        } else if (matched.kind.startsWith("staff-")) {
          expect(publicAllowed).toBe(false);
          expect(staffAllowed).toBe(true);
        } else {
          expect(publicAllowed).toBe(true);
          expect(staffAllowed).toBe(true);
        }
      }),
      { seed: SEED + 4, numRuns: NUM_RUNS },
    );
  });
});
