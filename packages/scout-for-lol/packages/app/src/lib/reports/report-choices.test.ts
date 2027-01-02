import { describe, expect, test } from "vitest";
import { compileScoutQl } from "@scout-for-lol/data/model/scoutql/parse/compile.ts";
import {
  DEFAULT_WHEN,
  readerRiotId,
  reportChoices,
  whenOptions,
} from "#src/lib/reports/report-choices.ts";

const account = (riotGameName: string | null) => ({
  riotGameName,
  riotTagLine: riotGameName === null ? null : "NA1",
});

describe("report choices", () => {
  test("offers My week only to a reader with a Riot ID", () => {
    expect(reportChoices(null).map((preset) => preset.id)).toEqual([
      "who-climbed",
      "best-duos",
      "highlights",
    ]);
    expect(reportChoices("RiverQuartz#NA1").map((preset) => preset.id)).toEqual(
      ["my-week", "who-climbed", "best-duos", "highlights"],
    );
  });

  test("every offered query compiles", () => {
    for (const preset of reportChoices("RiverQuartz#NA1")) {
      expect(() => compileScoutQl(preset.query)).not.toThrow();
    }
  });

  test("takes the first account that has a Riot ID", () => {
    expect(
      readerRiotId({ accounts: [account(null), account("TidalWren")] }),
    ).toBe("TidalWren#NA1");
    expect(readerRiotId({ accounts: [account(null)] })).toBeNull();
    expect(readerRiotId(null)).toBeNull();
  });

  test("keeps a saved schedule that is not one of the offered times", () => {
    expect(whenOptions().map((option) => option.value)).toContain(DEFAULT_WHEN);
    expect(whenOptions(DEFAULT_WHEN)).toHaveLength(4);
    expect(whenOptions("0 */6 * * *")[0]).toEqual({
      value: "0 */6 * * *",
      label: "Custom (0 */6 * * *)",
    });
    expect(whenOptions("0 0 * * 0")[0]?.label).toBe("Sundays at midnight");
  });
});
