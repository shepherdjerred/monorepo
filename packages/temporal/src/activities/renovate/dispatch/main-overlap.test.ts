import { describe, expect, test, vi } from "vitest";
import type { RankedRenovateUpdate } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { createScratchWorkspace } from "#activities/remediation/codex-pr-remediation-git.ts";
import { runCommand } from "#activities/scout/scout-season-refresh-git.ts";
import type { MainOverlapScope } from "#activities/renovate/store.ts";
import {
  mainOverlapScope,
  overlappingMainPath,
  reverificationReason,
} from "./main-overlap.ts";

const BASE = "a".repeat(40);
const MAIN = "b".repeat(40);
const MANIFEST = "packages/media/package.json";

const scope: MainOverlapScope = {
  files: ["bun.lock", MANIFEST],
  directories: ["packages/media", "packages/scout/packages/app"],
};

describe("main overlap", () => {
  test.each([
    ["a file the bundle changed", MANIFEST],
    ["another lockfile update", "bun.lock"],
    ["source of an affected workspace", "packages/media/src/index.ts"],
    ["source of a dependent", "packages/scout/packages/app/src/index.ts"],
    ["configuration above a dependent", "packages/scout/tsconfig.base.json"],
    ["ranking policy", "renovate.json"],
    ["root task configuration", "turbo.json"],
    ["an unknown root file", "new-tool.config.ts"],
    ["the toolchain", ".mise.toml"],
    ["a dependency patch", "patches/example.patch"],
    ["shared lint rules", "packages/oxlint-config/src/index.ts"],
    ["CI scripts", "scripts/ci/run-ci-test.ts"],
  ])("reverifies after %s", (_label, path) => {
    expect(overlappingMainPath(["packages/other/a.ts", path], scope)).toBe(
      path,
    );
  });

  test("keeps the receipt after unrelated commits and ratchet baselines", () => {
    expect(
      overlappingMainPath(
        [
          "packages/other/src/index.ts",
          "packages/media-tools/src/index.ts",
          "packages/scout/packages/web/src/index.ts",
          ".cap-baseline.json",
          "README.md",
        ],
        scope,
      ),
    ).toBeUndefined();
  });

  test("treats every path as overlapping a repository-wide bundle", () => {
    expect(
      overlappingMainPath(["packages/other/a.ts"], {
        files: [".mise.toml"],
        directories: ["."],
      }),
    ).toBe("packages/other/a.ts");
  });
});

function comparing(paths: string[]) {
  return {
    mainChangesSince: vi.fn(() => Promise.resolve({ paths: new Set(paths) })),
  };
}

describe("reverification", () => {
  const verified = { baseSha: BASE, mainOverlap: scope };
  test("skips the comparison while main is the verified base", async () => {
    const github = comparing([]);
    await expect(
      reverificationReason(github, verified, BASE),
    ).resolves.toBeUndefined();
    expect(github.mainChangesSince).not.toHaveBeenCalled();
  });

  test("compares the exact observed main", async () => {
    const github = comparing(["packages/other/a.ts"]);
    await expect(
      reverificationReason(github, verified, MAIN),
    ).resolves.toBeUndefined();
    expect(github.mainChangesSince).toHaveBeenCalledWith(BASE, MAIN);
    await expect(
      reverificationReason(comparing(["bun.lock"]), verified, MAIN),
    ).resolves.toContain("Main changed bun.lock");
  });

  test("fails closed without a comparison, a main head, or a recorded scope", async () => {
    const github = comparing([]);
    await expect(
      reverificationReason(
        {
          mainChangesSince: () =>
            Promise.resolve({ reason: "The comparison was incomplete." }),
        },
        verified,
        MAIN,
      ),
    ).resolves.toContain("The comparison was incomplete.");
    await expect(
      reverificationReason(github, verified, undefined),
    ).resolves.toContain("could not be read");
    await expect(
      reverificationReason(github, { baseSha: BASE }, MAIN),
    ).resolves.toContain("did not record");
    expect(github.mainChangesSince).not.toHaveBeenCalled();
  });
});

function candidate(manager: string, filePath: string): RankedRenovateUpdate {
  return {
    id: "update",
    name: "update",
    ecosystem: manager,
    urgency: "medium",
    effort: "s",
    needed: true,
    rationale: "Supported.",
    evidenceUrls: [],
    blockers: [],
    bake: { state: "ready", eligibleAt: null, reason: "Aged" },
    targets: [
      {
        manager,
        datasource: manager,
        packageName: "update",
        filePath,
        currentValue: "1.0.0",
        targetValue: "2.0.0",
        currentVersion: "1.0.0",
        targetVersion: "2.0.0",
        currentDigest: null,
        digest: null,
      },
    ],
  };
}

function lockfile(options: { fastCheck?: string; linter?: string } = {}) {
  const version = options.fastCheck ?? "3.0.0";
  const linter = options.linter ?? "1.0.0";
  return JSON.stringify({
    lockfileVersion: 1,
    workspaces: {
      "": { name: "root", devDependencies: { linter: "^1.0.0" } },
      "packages/media": {
        name: "media",
        devDependencies: { "fast-check": version },
      },
      "packages/library": {
        name: "library",
        dependencies: { effect: "1.0.0" },
      },
      "packages/temporal": {
        name: "temporal",
        dependencies: { media: "workspace:*" },
      },
      "packages/hub": {
        name: "hub",
        dependencies: { temporal: "workspace:*" },
      },
      "packages/docs": { name: "docs" },
    },
    packages: {
      linter: [`linter@${linter}`, "", {}, "sha512-a"],
      effect: [
        "effect@1.0.0",
        "",
        { dependencies: { "fast-check": "3.0.0" } },
        "sha512-a",
      ],
      "fast-check": [`fast-check@${version}`, "", {}, "sha512-a"],
      // Bun moves the older copy below its remaining consumer.
      ...(version === "3.0.0"
        ? {}
        : {
            "effect/fast-check": ["fast-check@3.0.0", "", {}, "sha512-a"],
          }),
    },
  });
}

async function scopeFor(
  onTestFinished: (cleanup: () => Promise<void>) => void,
  input: {
    changed: Record<string, string>;
    tracked?: string[];
    update: RankedRenovateUpdate;
  },
) {
  const { cleanup, repoDir } =
    await createScratchWorkspace("main-overlap-test");
  onTestFinished(cleanup);
  const inRepo = { cwd: repoDir };
  for (const file of input.tracked ?? [])
    await Bun.write(`${repoDir}/${file}`, "", { createPath: true });
  await Bun.write(`${repoDir}/bun.lock`, lockfile(), { createPath: true });
  await runCommand(["git", "init", "--initial-branch=main"], inRepo);
  await runCommand(["git", "add", "--", "."], inRepo);
  await runCommand(
    [
      "git",
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "commit",
      "--no-verify",
      "-m",
      "fixture",
    ],
    inRepo,
  );
  for (const [file, content] of Object.entries(input.changed))
    await Bun.write(`${repoDir}/${file}`, content, { createPath: true });
  return await mainOverlapScope({
    repoDir,
    baseSha: await runCommand(["git", "rev-parse", "HEAD"], inRepo),
    changedFiles: Object.keys(input.changed),
    candidates: [input.update],
    git: runCommand,
  });
}

describe("overlap scope", () => {
  test("covers transitive dependents but not a moved lockfile entry", async ({
    onTestFinished,
  }) => {
    await expect(
      scopeFor(onTestFinished, {
        changed: {
          "bun.lock": lockfile({ fastCheck: "4.0.0" }),
          [MANIFEST]: "{}",
        },
        update: candidate("npm", MANIFEST),
      }),
    ).resolves.toEqual({
      files: ["bun.lock", MANIFEST],
      directories: ["packages/hub", "packages/media", "packages/temporal"],
    });
  });

  test("covers the repository when a root tool resolves differently", async ({
    onTestFinished,
  }) => {
    const { directories } = await scopeFor(onTestFinished, {
      changed: { "bun.lock": lockfile({ linter: "1.1.0" }), [MANIFEST]: "{}" },
      update: candidate("npm", MANIFEST),
    });
    expect(directories).toEqual(["."]);
  });

  test("covers a native project and its solution outside any workspace", async ({
    onTestFinished,
  }) => {
    const project = "packages/desktop/src/App/App.csproj";
    const { directories } = await scopeFor(onTestFinished, {
      changed: { [project]: "" },
      tracked: [
        project,
        "packages/desktop/App.slnx",
        "packages/desktop/src/App/packages.lock.json",
      ],
      update: candidate("nuget", project),
    });
    expect(directories).toEqual([
      "packages/desktop",
      "packages/desktop/src/App",
    ]);
  });
});
