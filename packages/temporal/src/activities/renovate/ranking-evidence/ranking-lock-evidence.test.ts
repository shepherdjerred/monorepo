import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { cloneMonorepoForAutomation } from "#activities/bot-clone.ts";
import {
  readRenovateAdvisories,
  renovateAdvisoryMissingVersions,
} from "#activities/renovate/ranking-advisories.ts";
import { parseRenovateLookupInventory } from "#activities/renovate/ranking-report.ts";
import { runCommand } from "#activities/scout/scout-season-refresh-git.ts";
import {
  installedVersionEvidence,
  readInstalledVersionEvidence,
} from "./ranking-lock-evidence.ts";

const bunDependency = {
  manager: "bun",
  datasource: "npm",
  depType: "dependencies",
  packageName: "hono",
  lookupName: "hono",
  currentValue: "^4.12.18",
};

const nugetDependency = {
  manager: "nuget",
  datasource: "nuget",
  packageName: "Microsoft.Data.Sqlite",
  lookupName: "Microsoft.Data.Sqlite",
  currentValue: "10.0.15",
};

function bunLock(installed: string, divergent?: string): string {
  return JSON.stringify({
    lockfileVersion: 2,
    workspaces: {
      "": { name: "root", dependencies: { hono: "^4.12.18" } },
      "packages/app": { name: "app", dependencies: { hono: "catalog:" } },
      "packages/api": { name: "api", dependencies: { hono: "catalog:" } },
    },
    catalog: { hono: "^4.12.18" },
    packages: {
      hono: [`hono@${installed}`],
      ...(divergent === undefined ? {} : { "api/hono": [`hono@${divergent}`] }),
    },
  });
}

function nugetLock(resolved: string, requested = "[10.0.15, )"): string {
  return JSON.stringify({
    version: 2,
    dependencies: {
      "net10.0-windows": {
        "Microsoft.Data.Sqlite": { type: "Direct", requested, resolved },
      },
    },
  });
}

describe("version evidence at the scanned revision", () => {
  test("uses the nearest Bun lock and refuses to borrow the repository resolution", () => {
    const locks = new Map([
      ["bun.lock", bunLock("4.13.19")],
      ["scripts/local-stack/bun.lock", bunLock("4.13.11")],
    ]);
    const resolve = installedVersionEvidence([...locks.keys()], locks);
    expect(resolve({ ...bunDependency, filePath: "package.json" })).toBe(
      "4.13.19",
    );
    expect(
      resolve({
        ...bunDependency,
        filePath: "scripts/local-stack/package.json",
      }),
    ).toBe("4.13.11");
    expect(
      resolve({
        ...bunDependency,
        filePath: "scripts/local-stack/package.json",
        currentValue: "^4.13.25",
      }),
    ).toBeNull();
  });

  test("requires catalog consumers to agree on an exact version", () => {
    const input = {
      ...bunDependency,
      manager: "custom.jsonata",
      filePath: "package.json",
    };
    const paths = ["bun.lock"];
    expect(
      installedVersionEvidence(
        paths,
        new Map([["bun.lock", bunLock("4.13.19")]]),
      )(input),
    ).toBe("4.13.19");
    expect(
      installedVersionEvidence(
        paths,
        new Map([["bun.lock", bunLock("4.13.19", "4.13.27")]]),
      )(input),
    ).toBeNull();
  });

  test("uses owning NuGet locks and rejects mismatched central resolutions", () => {
    const centralPath = "windows/Directory.Packages.props";
    const project = "windows/app/App.csproj";
    const nestedCentralPath = "windows/sample/Directory.Packages.props";
    const sample = "windows/sample/Example.csproj";
    const locks = new Map([
      ["windows/app/packages.lock.json", nugetLock("10.0.15")],
      ["windows/sample/packages.Example.lock.json", nugetLock("10.0.16")],
    ]);
    const paths = [
      centralPath,
      project,
      nestedCentralPath,
      sample,
      ...locks.keys(),
    ];
    const resolve = installedVersionEvidence(paths, locks);
    expect(resolve({ ...nugetDependency, filePath: centralPath })).toBe(
      "10.0.15",
    );
    expect(resolve({ ...nugetDependency, filePath: project })).toBe("10.0.15");
    expect(resolve({ ...nugetDependency, filePath: sample })).toBe("10.0.16");
    expect(
      resolve({
        ...nugetDependency,
        filePath: sample,
        currentValue: "10.0.17",
      }),
    ).toBeNull();

    const conflicting = installedVersionEvidence(
      paths.filter((file) => file !== nestedCentralPath),
      locks,
    );
    expect(
      conflicting({ ...nugetDependency, filePath: centralPath }),
    ).toBeNull();
  });

  test("MSBuild SDK evidence comes from an exact global.json pin only", () => {
    const resolve = installedVersionEvidence(["global.json"], new Map());
    const pin = {
      ...nugetDependency,
      filePath: "global.json",
      depType: "msbuild-sdk",
      packageName: "MSTest.Sdk",
      lookupName: "MSTest.Sdk",
      currentValue: "4.4.1",
    };
    expect(resolve(pin)).toBe("4.4.1");
    expect(resolve({ ...pin, currentValue: "[4.4.1,)" })).toBeNull();
    expect(resolve({ ...pin, depType: "PackageReference" })).toBeNull();
    expect(resolve({ ...pin, filePath: "test.csproj" })).toBeNull();
  });

  test("named advisory warnings distinguish missing installed and target versions", async () => {
    const filePath = "windows/Directory.Packages.props";
    const { targets } = parseRenovateLookupInventory(
      {
        repositories: {
          local: {
            packageFiles: {
              nuget: [
                {
                  packageFile: filePath,
                  deps: [
                    {
                      depName: nugetDependency.packageName,
                      datasource: nugetDependency.datasource,
                      currentValue: nugetDependency.currentValue,
                      updates: [
                        { newValue: "10.1.0", newVersion: "10.1.0" },
                        { newValue: "10.2.0" },
                      ],
                    },
                  ],
                },
              ],
            },
          },
        },
      },
      {},
      new Date("2026-12-19"),
    );
    expect(
      renovateAdvisoryMissingVersions(await readRenovateAdvisories(targets)),
    ).toEqual([
      `OSV needs the exact installed and target version for ${nugetDependency.packageName} in ${filePath}.`,
      `OSV needs the exact installed version for ${nugetDependency.packageName} in ${filePath}.`,
    ]);
  });
});

test("reads lockfiles from an automation clone, which omits sandbox", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "renovate-lock-evidence-"));
  try {
    const source = path.join(dir, "source");
    for (const file of ["bun.lock", "sandbox/archive/old/bun.lock"])
      await Bun.write(path.join(source, file), bunLock("4.12.18"), {
        createPath: true,
      });
    const git = (...args: string[]) =>
      runCommand(["git", ...args], { cwd: source });
    await git("init", "--initial-branch=main");
    await git("config", "uploadpack.allowFilter", "true");
    await git("add", ".");
    await git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--no-verify",
      "-m",
      "fixture",
    );
    const repoDir = path.join(dir, "repo");
    await cloneMonorepoForAutomation({ repoDir, repoUrl: `file://${source}` });
    expect(
      await Bun.file(
        path.join(repoDir, "sandbox/archive/old/bun.lock"),
      ).exists(),
    ).toBe(false);

    const resolve = await readInstalledVersionEvidence(repoDir, runCommand);
    expect(resolve).toBeTypeOf("function");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
