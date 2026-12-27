import { describe, expect, test } from "vitest";
import {
  compareVersions,
  findFlywayViolations,
  parseMigrationPath,
} from "./check-flyway-migrations.ts";

const TOWNS =
  "packages/the-storm/plugin/modules/towns/src/main/resources/db/migration/towns";
const RWF =
  "packages/the-storm/plugin/modules/snd/src/main/resources/db/migration/rwf";

describe("parseMigrationPath", () => {
  test("parses integer and multi-segment Flyway versions and normalizes trailing zeros", () => {
    expect(parseMigrationPath(`${TOWNS}/V14__locks.sql`)?.version).toEqual([
      14,
    ]);
    expect(
      parseMigrationPath(`${RWF}/V2_1__legacy_crystal_earnings.sql`)?.version,
    ).toEqual([2, 1]);
    expect(parseMigrationPath(`${RWF}/V2_0__dup.sql`)?.version).toEqual([2]);
    expect(parseMigrationPath("packages/other/V1__ignored.sql")).toBeNull();
  });
});

describe("compareVersions", () => {
  test("compares Flyway numeric segments in order", () => {
    expect(compareVersions([2], [10])).toBeLessThan(0);
    expect(compareVersions([2, 1], [2])).toBeGreaterThan(0);
    expect(compareVersions([2, 1], [3])).toBeLessThan(0);
    expect(compareVersions([14], [14])).toBe(0);
  });
});

describe("findFlywayViolations", () => {
  test("allows pre-existing gaps and strictly newer migrations", () => {
    const base = [`${TOWNS}/V11__old.sql`, `${TOWNS}/V14__newer.sql`];
    const current = [...base, `${TOWNS}/V15__added.sql`];
    expect(
      findFlywayViolations({
        currentPaths: current,
        basePaths: base,
        mergeBasePaths: base,
      }),
    ).toEqual([]);
  });

  test("rejects out-of-order migration added below base max even before rebase", () => {
    const mergeBase = [`${TOWNS}/V11__old.sql`];
    const base = [`${TOWNS}/V11__old.sql`, `${TOWNS}/V14__merged_first.sql`];
    const current = [`${TOWNS}/V11__old.sql`, `${TOWNS}/V12__stale_pr.sql`];
    const violations = findFlywayViolations({
      currentPaths: current,
      basePaths: base,
      mergeBasePaths: mergeBase,
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("Out-of-order Flyway migration");
    expect(violations[0]).toContain("V12");
    expect(violations[0]).toContain("V14");
  });

  test("rejects duplicate versions in the same module group", () => {
    const current = [
      `${TOWNS}/V22__first.sql`,
      `${TOWNS}/V22_0__duplicate.sql`,
    ];
    const violations = findFlywayViolations({
      currentPaths: current,
      basePaths: [],
      mergeBasePaths: [],
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("Duplicate Flyway version");
  });

  test("allows a brand new migration group starting at V1", () => {
    const current = [`${RWF}/V1__init.sql`];
    expect(
      findFlywayViolations({
        currentPaths: current,
        basePaths: [`${TOWNS}/V14__locks.sql`],
        mergeBasePaths: [`${TOWNS}/V14__locks.sql`],
      }),
    ).toEqual([]);
  });
});
