import { readdir } from "node:fs/promises";
import { assertArchitectureFixtures } from "@shepherdjerred/architecture";
import { sourceLayerNames } from "@shepherdjerred/architecture/testing";
import { describe, expect, it } from "vitest";
import { ruleGroups } from "#architecture";
import { htmlModules, layers } from "#architecture/layers.ts";

const packageRoot = import.meta.dir.replace(/\/src$/u, "");

describe("report architecture", () => {
  it("names every source directory", async () => {
    const onDisk = await sourceLayerNames(packageRoot, {
      includeModules: true,
      expand: ["html"],
      // Only snapshot tests, at a path the weekly Data Dragon job names.
      ignore: ["dataDragon"],
    });
    expect([...layers].sort()).toEqual(onDisk);
  });

  it("names every module directly in html/", async () => {
    const files = await readdir(`${packageRoot}/src/html`);
    const modules = files.filter(
      (file) => /\.tsx?$/u.test(file) && !/\.test\.tsx?$/u.test(file),
    );
    expect([...htmlModules].sort()).toEqual(
      modules.map((file) => `html/${file.replace(/\.tsx?$/u, "")}`).sort(),
    );
  });

  for (const [name, group] of Object.entries(ruleGroups)) {
    it(`refuses a fixture for every rule in ${name}`, () =>
      assertArchitectureFixtures({
        packageRoot,
        definition: group,
        fixtureRoot: `architecture-fixtures/${name}`,
      }));
  }
});
