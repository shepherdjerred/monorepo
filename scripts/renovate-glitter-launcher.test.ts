import { expect, test } from "vitest";
import { root } from "./checks/deps/renovate-config.ts";

test("extracts versioned launcher release URLs as manual updates", async () => {
  const config = await Bun.file(`${root}/renovate.json`).json();
  const manager = config.customManagers.find(
    (entry: { description?: string }) =>
      entry.description?.startsWith("Glitter Boys launcher release reminders"),
  );
  expect(manager).toBeDefined();
  const catalog = await Bun.file(
    `${root}/packages/glitter-boys-launcher/catalog.json`,
  ).text();
  const matches = [
    ...catalog.matchAll(new RegExp(manager.matchStrings[0], "gu")),
  ];
  expect(matches.map((match) => match.groups)).toEqual([
    { depName: "iw4x/launcher", currentValue: "v1.1.8-b.24" },
    { depName: "Ezz-lol/boiii-free", currentValue: "v3.0.0" },
  ]);
});

test("extracts the migration regex oracle's exact runtime for review", async () => {
  const config = await Bun.file(`${root}/renovate.json`).json();
  const manager = config.customManagers.find(
    (entry: { depNameTemplate?: string; managerFilePatterns?: string[] }) =>
      entry.depNameTemplate === "dotnet-runtime" &&
      entry.managerFilePatterns?.includes(
        "packages/media/scripts/regex-oracle/RegexOracle.csproj",
      ),
  );
  expect(manager.datasourceTemplate).toBe("dotnet-version");
  const csproj = await Bun.file(
    `${root}/packages/media/scripts/regex-oracle/RegexOracle.csproj`,
  ).text();
  expect(
    new RegExp(manager.matchStrings[0]).exec(csproj)?.groups?.["currentValue"],
  ).toMatch(/^\d+\.\d+\.\d+$/);
});
