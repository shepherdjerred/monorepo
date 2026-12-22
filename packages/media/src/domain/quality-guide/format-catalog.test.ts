import { describe, expect, it } from "vitest";
import { GUIDE_PRESETS } from "./contract.ts";
import { qualityGuideFormatCatalog } from "./format-catalog.ts";

describe("qualityGuideFormatCatalog", () => {
  it("exposes human-readable names, categories, and scores for every selected movie and series format", () => {
    const catalog = qualityGuideFormatCatalog();
    expect(catalog.movie).toHaveLength(GUIDE_PRESETS.movie.formats.length);
    expect(catalog.series).toHaveLength(GUIDE_PRESETS.series.formats.length);

    for (const entry of [...catalog.movie, ...catalog.series]) {
      expect(entry.trashId).toMatch(/^[a-f0-9]{32}$/u);
      expect(entry.name).not.toMatch(/^[a-f0-9]{8,}$/u);
      expect(entry.category.length).toBeGreaterThan(0);
    }

    expect(catalog.movie.some((entry) => entry.name === "HDR")).toBe(true);
    expect(catalog.movie.some((entry) => entry.name === "DD+ ATMOS")).toBe(
      true,
    );
    expect(
      catalog.series.some((entry) => entry.name.toLowerCase().includes("lq")),
    ).toBe(true);
  });
});
