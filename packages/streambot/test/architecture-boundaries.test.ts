import { readdir } from "node:fs/promises";
import {
  assertArchitectureFixtures,
  expectedFixtureRuleNames,
} from "@shepherdjerred/architecture";
import { resolveArchitecture } from "@shepherdjerred/architecture/definition";
import { sourceLayerNames } from "@shepherdjerred/architecture/testing";
import { describe, expect, test } from "vitest";
import architecture, { ruleGroups } from "#architecture";
import { commandsExceptErrors, layers } from "#architecture/layers.ts";

const packageRoot = import.meta.dir.replace(/\/test$/u, "");
const groups = Object.entries(ruleGroups);

describe("Streambot architecture", () => {
  test("names every source directory as a layer", async () => {
    // `web/public` holds static files, not modules.
    const onDisk = await sourceLayerNames(packageRoot, {
      expand: ["web"],
      ignore: ["web/public"],
    });
    expect([...layers].sort()).toEqual(onDisk);
  });

  test("names every command module except the shared errors", async () => {
    const files = await readdir(`${packageRoot}/src/commands`);
    const modules = files.map(
      (file) => `commands/${file.replace(/\.ts$/u, "")}`,
    );
    expect(
      [...commandsExceptErrors, "commands/playback-command-errors"].sort(),
    ).toEqual(modules.sort());
  });

  test("puts every rule in a group", () => {
    const grouped = groups.flatMap(([, group]) =>
      expectedFixtureRuleNames(resolveArchitecture(group)),
    );
    expect(grouped.sort()).toEqual(
      expectedFixtureRuleNames(resolveArchitecture(architecture)),
    );
  });

  test.each(groups)(
    "has a fixture that breaks every rule in %s",
    async (name, group) => {
      await assertArchitectureFixtures({
        packageRoot,
        definition: group,
        fixtureRoot: `architecture-fixtures/${name}`,
      });
    },
  );
});
