import { describe, expect, test } from "vitest";
import {
  buildCatalog,
  CATALOG_FILE,
  parseKits,
  parseMap,
} from "./catalog-source.ts";

describe("the game catalog", () => {
  test("keeps each kit's id, name and group", () => {
    expect(
      parseKits(
        "kits:\n  - { id: sample, name: Sample, category: RANGED, price: 1 }\n",
      ),
    ).toEqual([{ id: "sample", name: "Sample", category: "RANGED" }]);
  });

  test("refuses a kit group it doesn't know, and an empty list", () => {
    expect(() =>
      parseKits("kits:\n  - { id: a, name: A, category: MAGIC }\n"),
    ).toThrow();
    expect(() => parseKits("kits: []\n")).toThrow();
  });

  test("refuses a map without a name or in the wrong folder", () => {
    expect(parseMap("sample-map", "{ id: sample-map, name: Sample }")).toEqual({
      id: "sample-map",
      name: "Sample",
    });
    expect(() => parseMap("sample-map", "{ id: sample-map }")).toThrow();
    expect(() => parseMap("other", "{ id: sample-map, name: Sample }")).toThrow(
      'Map "sample-map" is in the folder "other"',
    );
  });

  test("the committed copy matches the server's files", async () => {
    // Out of date? Run `bun src/server/next/games/generate-catalog.ts`.
    await expect(Bun.file(CATALOG_FILE).json()).resolves.toEqual(
      await buildCatalog(),
    );
  });
});
