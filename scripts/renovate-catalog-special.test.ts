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
