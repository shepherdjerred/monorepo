import {
  assertArchitectureFixtures,
  expectedFixtureRuleNames,
} from "@shepherdjerred/architecture";
import { sourceLayerNames } from "@shepherdjerred/architecture/testing";
import { describe, expect, it } from "vitest";
import architecture, { ruleGroups } from "#architecture";
import { layers } from "#architecture/layers.ts";

const packageRoot = import.meta.dir.replace(/\/src$/u, "");
const groups = Object.entries(ruleGroups);

describe("dependency-cruiser layer boundaries", () => {
  it("declares exactly the source layers on disk", async () => {
    expect([...layers].sort()).toEqual(await sourceLayerNames(packageRoot));
  });

  it("puts every declared rule in a group", () => {
    expect(
      groups.flatMap(([, group]) => expectedFixtureRuleNames(group)).sort(),
    ).toEqual(expectedFixtureRuleNames(architecture));
  });

  it.each(groups)(
    "rejects a committed negative fixture for every rule in %s",
    async (name, group) => {
      await assertArchitectureFixtures({
        packageRoot,
        definition: group,
        fixtureRoot: `architecture-fixtures/${name}`,
      });
    },
  );
});
