import { describe, expect, test } from "vitest";

import { bunInstalledVersionResolver } from "./ranking-versions.ts";
import { parseRenovateLookupInventory } from "./ranking-report.ts";

const resolveInstalled = bunInstalledVersionResolver(`{
  "lockfileVersion": 2,
  "workspaces": {
    "": { "name": "repo", "dependencies": { "@example/sdk": "^1.0.0" } },
    "packages/app": {
      "name": "@example/app",
      "dependencies": { "@example/sdk": "^1.0.0", "renamed": "npm:@example/sdk@^1.0.0" },
      "devDependencies": { "catalog-lib": "catalog:testing" }
    },
  },
  "catalogs": { "testing": { "catalog-lib": "^3.0.0" } },
  "packages": {
    "@example/sdk": ["@example/sdk@1.4.2", "", {}],
    "@example/app/@example/sdk": ["@example/sdk@1.5.3", "", {}],
    "renamed": ["@example/sdk@1.6.0", "", {}],
    "catalog-lib": ["catalog-lib@3.2.0", "", {}],
  },
}`);

const occurrence = {
  filePath: "packages/app/package.json",
  packageName: "@example/sdk",
  lookupName: "@example/sdk",
  depType: "dependencies",
  currentValue: "^1.0.0",
};

describe("Bun installed-version evidence", () => {
  test("reads v3 workspace resolutions with a version-qualified override", () => {
    const resolve = bunInstalledVersionResolver(
      JSON.stringify({
        lockfileVersion: 3,
        overrides: { "markdown-it@15.0.3": { ".": "15.3.0" } },
        workspaces: {
          "packages/app": {
            name: "@example/app",
            dependencies: { "@example/sdk": "^1.0.0" },
          },
        },
        packages: { "@example/sdk": ["@example/sdk@1.4.2", "", {}] },
      }),
    );
    expect(resolve(occurrence)).toBe("1.4.2");
  });

  test("uses the matching lock occurrence and resolves explicit aliases", () => {
    expect(resolveInstalled(occurrence)).toBe("1.5.3");
    expect(resolveInstalled({ ...occurrence, filePath: "package.json" })).toBe(
      "1.4.2",
    );
    expect(
      resolveInstalled({
        ...occurrence,
        packageName: "renamed",
      }),
    ).toBe("1.6.0");
    expect(
      resolveInstalled({
        ...occurrence,
        packageName: "catalog-lib",
        lookupName: "catalog-lib",
        depType: "devDependencies",
        currentValue: "^3.0.0",
      }),
    ).toBe("3.2.0");
  });

  test.each([
    { currentValue: "^1.1.0" },
    { depType: "optionalDependencies" },
    { lookupName: "@example/other" },
    { filePath: "scripts/standalone/package.json" },
    { filePath: "packages/app/shadow-package.json" },
  ])("leaves mismatched report evidence unassessed (%j)", (mismatch) => {
    expect(resolveInstalled({ ...occurrence, ...mismatch })).toBeNull();
  });

  test("fills the advisory version for root Bun lock targets and preserves report evidence", () => {
    const dependency = {
      depName: occurrence.packageName,
      datasource: "npm",
      depType: occurrence.depType,
      currentValue: occurrence.currentValue,
      currentVersion: "1.0.0",
      updates: [{ newValue: "^2.0.0", newVersion: "2.0.0" }],
    };
    const raw = {
      repositories: {
        local: {
          packageFiles: {
            bun: [
              {
                packageFile: occurrence.filePath,
                lockFiles: ["bun.lock"],
                deps: [dependency, { ...dependency, lockedVersion: "1.5.4" }],
              },
              {
                packageFile: "scripts/standalone/package.json",
                lockFiles: ["scripts/standalone/bun.lock"],
                deps: [dependency],
              },
            ],
          },
        },
      },
    };
    const inventory = parseRenovateLookupInventory(
      raw,
      {},
      new Date("2026-11-29"),
      { resolveInstalledVersion: resolveInstalled },
    );
    expect(
      inventory.targets.map(({ installedVersion, target }) => ({
        currentVersion: target.currentVersion,
        installedVersion,
        recordedInstalledVersion: target.installedVersion,
      })),
    ).toEqual([
      {
        currentVersion: "1.0.0",
        installedVersion: "1.5.3",
        recordedInstalledVersion: "1.5.3",
      },
      {
        currentVersion: "1.0.0",
        installedVersion: "1.5.4",
        recordedInstalledVersion: "1.5.4",
      },
      {
        currentVersion: "1.0.0",
        installedVersion: null,
        recordedInstalledVersion: null,
      },
    ]);
  });
});
