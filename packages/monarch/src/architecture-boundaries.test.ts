import { assertArchitectureFixtures } from "@shepherdjerred/architecture";
import { sourceLayerNames } from "@shepherdjerred/architecture/testing";
import { expect, test } from "vitest";
import architecture from "#architecture";
import { layers } from "#architecture/layers.ts";

const packageRoot = import.meta.dir.replace(/\/src$/u, "");

// One directory of fixtures per kind of rule. Each call gets one part of the
// architecture and refuses a rule without a fixture, or a fixture without a rule.
const { boundaries, isolatedGroups, owners, ...rest } = architecture;
const parts = {
  vendors: { ...rest, isolatedGroups },
  boundaries: { ...rest, boundaries },
  owners: { ...rest, owners },
};

test.each(Object.entries(parts))(
  "architecture fixtures prove every rule in %s",
  async (directory, definition) => {
    await assertArchitectureFixtures({
      packageRoot,
      definition,
      fixtureRoot: `architecture-fixtures/${directory}`,
    });
  },
);

test("declares exactly the source layers on disk", async () => {
  const names = await sourceLayerNames(packageRoot, {
    sourceRoot: "src/lib",
    includeModules: true,
  });
  // `enrichment.ts` and `enrichment/` are one layer.
  const onDisk = new Set(["index", ...names.map((name) => `lib/${name}`)]);

  expect(layers.toSorted()).toEqual([...onDisk].sort());
});
