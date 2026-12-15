import { expect, test } from "vitest";
import { root } from "./checks/deps/renovate-config.ts";

test("tracks the macOS plugin-git version without treating its asset checksum as a Git digest", async () => {
  const config = await Bun.file(`${root}/renovate.json`).json();
  const manager = config.customManagers.find(
    (entry: { depNameTemplate?: string }) =>
      entry.depNameTemplate === "woodpecker-ci/plugin-git",
  );
  const catalog = await Bun.file(
    `${root}/packages/version-catalog/src/catalog.json`,
  ).text();
  const match = new RegExp(manager.matchStrings[0], "u").exec(catalog);
  expect(match?.groups?.["currentValue"]).toMatch(/^\d+\.\d+\.\d+$/u);
  expect(match?.groups?.["currentDigest"]).toBeUndefined();
  expect(manager.datasourceTemplate).toBe("github-releases");
});

test("tracks archive renderers from their upstream release feeds", async () => {
  const catalog = await Bun.file(
    `${root}/packages/version-catalog/src/catalog.json`,
  ).json();
  const config = await Bun.file(`${root}/renovate.json`).json();
  const bluemap = catalog.entries.find(
    (entry: { name: string }) => entry.name === "bluemap/archive-cli",
  );
  const unmined = catalog.entries.find(
    (entry: { name: string }) => entry.name === "unmined/unmined-cli",
  );
  expect(bluemap.management).toMatchObject({
    managed: true,
    packageName: "BlueMap-Minecraft/BlueMap",
    versioning: "semver-coerced",
  });
  expect(unmined.management).toMatchObject({
    managed: true,
    datasource: "custom.unmined",
  });
  expect(config.customDatasources.unmined.defaultRegistryUrlTemplate).toBe(
    "https://unmined.net/category/releases/releases-dev/feed/",
  );
  const rule = config.packageRules.find(
    (entry: { matchPackageNames?: string[] }) =>
      entry.matchPackageNames?.includes("unmined/unmined-cli"),
  );
  expect(rule?.minimumReleaseAge).toBeUndefined();
  expect(rule?.prBodyNotes).toContainEqual(
    expect.stringContaining("macOS ARM64 CLI"),
  );
});
