import path from "node:path";
import { describe, expect, it } from "vitest";
import { FRIENDLY_PINS } from "./friendly-pins.ts";
import {
  FRIENDLY_OUTPUT_DIR,
  renderFriendlySet,
  validateFriendlyCopy,
} from "./render.tsx";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

describe("friendly Pinterest pins", () => {
  it("defines 10 unique sequential pins", () => {
    expect(FRIENDLY_PINS).toHaveLength(10);
    expect(FRIENDLY_PINS.map((pin) => pin.id)).toEqual([
      "01",
      "02",
      "03",
      "04",
      "05",
      "06",
      "07",
      "08",
      "09",
      "10",
    ]);
    expect(new Set(FRIENDLY_PINS.map((pin) => pin.file)).size).toBe(10);
  });

  it("validates copy.md against Pinterest title and description limits", async () => {
    const result = await validateFriendlyCopy();
    expect(result).toEqual({ titleCount: 10, descriptionCount: 10 });
  });

  it("matches every committed friendly PNG and contact sheet", async () => {
    const { files } = await renderFriendlySet();
    expect(files.size).toBe(11);

    for (const [name, expected] of files) {
      expect(Buffer.from(expected.subarray(0, 8))).toEqual(PNG_SIGNATURE);
      const committed = Buffer.from(
        await Bun.file(path.join(FRIENDLY_OUTPUT_DIR, name)).bytes(),
      );
      expect(committed.equals(Buffer.from(expected)), `${name} is stale`).toBe(
        true,
      );
    }
  });
});
