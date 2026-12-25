import { assertArchitectureFixtures } from "@shepherdjerred/architecture";
import { sourceLayerNames } from "@shepherdjerred/architecture/testing";
import { expect, test } from "vitest";
import architecture from "#architecture";
import { layers } from "#architecture/layers.ts";

const packageRoot = import.meta.dir.replace(/\/src$/u, "");

test("architecture fixtures prove every TaskNotes Server boundary", async () => {
  await assertArchitectureFixtures({
    packageRoot,
    definition: architecture,
  });
});

test("declares exactly the source layers on disk", async () => {
  const onDisk = await sourceLayerNames(packageRoot, { includeModules: true });

  expect(layers.toSorted()).toEqual(onDisk);
});
