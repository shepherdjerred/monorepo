import { describe, expect, test } from "vitest";
import { compileScoutQl } from "@scout-for-lol/data/model/scoutql/parse/compile.ts";
import { formatScoutQl } from "@scout-for-lol/data/model/scoutql/editor/format.ts";
import { lintScoutQl } from "@scout-for-lol/data/model/scoutql/editor/lint.ts";
import {
  reportChoices,
  SERVER_PRESETS,
} from "#src/lib/reports/report-choices.ts";

// The report form and setup send a ready-made query the reader never sees, so
// each one they can send is compiled here rather than trusted.

describe("queries the app sends", () => {
  test("offers the server presets", () => {
    expect(SERVER_PRESETS.map((preset) => preset.id)).toEqual([
      "who-climbed",
      "best-duos",
      "highlights",
    ]);
  });

  test("every offered report compiles, lints clean and is canonically formatted", () => {
    for (const preset of reportChoices("RiverQuartz#NA1")) {
      expect(() => compileScoutQl(preset.query)).not.toThrow();
      expect(lintScoutQl(preset.query)).toEqual([]);
      expect(formatScoutQl(preset.query)).toBe(preset.query);
    }
  });
});
