import path from "node:path";
import { assertArchitectureFixtures } from "@shepherdjerred/architecture";
import { sourceLayerNames } from "@shepherdjerred/architecture/testing";
import { describe, expect, it, test } from "vitest";
import architecture from "#architecture";
import { layers } from "#architecture/layers.ts";

const packageRoot = path.resolve(import.meta.dir, "..");

describe("browser architecture boundaries", () => {
  it("rejects a committed negative fixture for every declared boundary", async () => {
    await assertArchitectureFixtures({
      packageRoot,
      definition: architecture,
    });
  });
});

test("declares exactly the source layers on disk", async () => {
  const onDisk = await sourceLayerNames(packageRoot, { includeModules: true });

  expect(layers.toSorted()).toEqual(onDisk);
});
