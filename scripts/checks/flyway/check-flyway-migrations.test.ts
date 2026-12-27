import { describe, expect, test } from "vitest";
import { findFlywayViolations } from "./check-flyway-migrations.ts";

const TOWNS =
  "packages/the-storm/plugin/modules/towns/src/main/resources/db/migration/towns";
const RWF =
  "packages/the-storm/plugin/modules/snd/src/main/resources/db/migration/rwf";

describe("findFlywayViolations", () => {
  test("allows pre-existing gaps, multi-segment versions, and strictly newer migrations", () => {
    const base = [
      `${TOWNS}/V2__old.sql`,
      `${TOWNS}/V11__old.sql`,
      `${TOWNS}/V14__newer.sql`,
      `${RWF}/V2__base.sql`,
    ];
    const current = [
      ...base,
      `${TOWNS}/V15__added.sql`,
      `${RWF}/V2_1__legacy_crystal_earnings.sql`,
      "packages/other/V1__ignored.sql",
    ];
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

  test("rejects multi-segment version sorting before integer base max", () => {
    const base = [`${RWF}/V3__newer.sql`];
    const current = [`${RWF}/V2_1__older.sql`, `${RWF}/V3__newer.sql`];
    const violations = findFlywayViolations({
      currentPaths: current,
      basePaths: base,
      mergeBasePaths: base,
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("V2_1");
  });

  test("rejects duplicate versions including trailing-zero equivalents", () => {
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
