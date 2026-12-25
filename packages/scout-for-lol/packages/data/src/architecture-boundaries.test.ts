import { assertArchitectureFixtures } from "@shepherdjerred/architecture";
import { sourceLayerNames } from "@shepherdjerred/architecture/testing";
import { expect, test } from "vitest";
import { ruleGroups } from "#architecture";
import { layers } from "#architecture/layers.ts";

const packageRoot = import.meta.dir.replace(/\/src$/u, "");

test("every source directory and top-level module is a layer", async () => {
  expect([...layers].sort()).toEqual(
    await sourceLayerNames(packageRoot, {
      includeModules: true,
      expand: ["model"],
    }),
  );
});

test.each(Object.entries(ruleGroups))(
  "every rule in %s refuses its fixture",
  async (group, definition) => {
    const fixtureRoot = `architecture-fixtures/${group}`;
    await assertArchitectureFixtures({ packageRoot, definition, fixtureRoot });
  },
);
