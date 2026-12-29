import path from "node:path";
import { assertArchitectureFixtures } from "@shepherdjerred/architecture";
import { sourceLayerNames } from "@shepherdjerred/architecture/testing";
import { describe, expect, it } from "vitest";
import architecture from "#architecture";
import { layers } from "#architecture/layers.ts";

const packageRoot = path.resolve(import.meta.dir, "..");

describe("media architecture boundaries", () => {
  it("tracks every source directory in architecture/layers.ts", async () => {
    expect(layers.toSorted()).toEqual(
      await sourceLayerNames(packageRoot, { includeModules: true }),
    );
  });

  it("rejects a committed negative fixture for every declared boundary", async () => {
    await assertArchitectureFixtures({
      packageRoot,
      definition: architecture,
    });
  });
});
