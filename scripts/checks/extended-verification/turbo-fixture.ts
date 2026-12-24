/**
 * A throwaway monorepo for the extended-verification tests, with a stand-in for
 * Turbo's dry run. `alpha` (extended) depends on `lib`; `beta` (extended) and
 * `docs` (no extended task) stand alone. The stand-in describes the fixture the
 * way Turbo describes this repository; fingerprints then come from the real
 * code over the fixture's git objects.
 */

import { z } from "zod";
import { fingerprintTasks } from "./fingerprint.ts";
import { createGitFixture, type GitFixture } from "./git-fixture.ts";
import type { DryRun, DryRunTask } from "./selection.ts";

const WORKSPACES = ["alpha", "beta", "docs", "lib"] as const;
const DEPENDENCIES: Readonly<Record<string, readonly string[]>> = {
  alpha: ["lib"],
};
const EXTENDED = new Set(["alpha", "beta"]);

const LockSchema = z.record(z.string(), z.string());

/** The fixture's `bun.lock`: resolved packages by workspace, `//` for the root. */
export function lockfile(
  resolved: Readonly<Record<string, string>> = {},
): string {
  return JSON.stringify(resolved);
}

export function turboConfig(
  options: { comment?: string; extra?: Record<string, unknown> } = {},
): string {
  return `// ${options.comment ?? "tasks"}\n${JSON.stringify({
    globalDependencies: ["tsconfig.base.json"],
    ...options.extra,
    tasks: {
      "test:ci": { inputs: ["$TURBO_DEFAULT$", "$TURBO_ROOT$/runner/run.ts"] },
    },
  })}`;
}

export function rootManifest(extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ name: "root", workspaces: ["pkgs/*"], ...extra });
}

export function createMonorepoFixture(): Promise<GitFixture> {
  return createGitFixture({
    "package.json": rootManifest(),
    "turbo.json": turboConfig(),
    "bun.lock": lockfile(),
    "tsconfig.base.json": "{}\n",
    "runner/run.ts": "export {};\n",
    "engines.ts": "export {};\n",
    "shared/contract.json": "{}\n",
    "README.md": "# Root\n",
    ...Object.fromEntries(
      WORKSPACES.flatMap((name) => [
        [
          `pkgs/${name}/package.json`,
          JSON.stringify({
            name,
            devDependencies: Object.fromEntries(
              (DEPENDENCIES[name] ?? []).map((dep) => [dep, "workspace:*"]),
            ),
          }),
        ],
        [`pkgs/${name}/index.ts`, `export const name = "${name}";\n`],
      ]),
    ),
  });
}

function task(taskId: string, overrides: Partial<DryRunTask>): DryRunTask {
  const [workspace = "", name = ""] = taskId.split("#");
  return {
    taskId,
    task: name,
    package: workspace,
    command: "run",
    directory: workspace === "//" ? "" : `pkgs/${workspace}`,
    inputs: {},
    hashOfExternalDependencies: "",
    dependencies: [],
    resolvedTaskDefinition: { dependsOn: [], inputs: [] },
    ...overrides,
  };
}

/** What Turbo's unfiltered dry run says about the fixture's checkout. */
export async function describeFixture(root: string): Promise<DryRun> {
  const resolved = LockSchema.parse(await Bun.file(`${root}/bun.lock`).json());
  return {
    globalCacheInputs: {
      files: { "tsconfig.base.json": "-" },
      hashOfExternalDependencies: resolved["//"] ?? "",
    },
    tasks: [
      task("//#ensure-prisma-engines", {
        inputs: { "bun.lock": "-", "engines.ts": "-" },
      }),
      ...WORKSPACES.flatMap((name) => {
        const shared = {
          hashOfExternalDependencies: resolved[name] ?? "",
          inputs: { "index.ts": "-" },
        };
        return [
          task(`${name}#build`, {
            ...shared,
            dependencies: ["//#ensure-prisma-engines"],
          }),
          task(`${name}#test:extended`, {
            ...shared,
            ...(EXTENDED.has(name) ? {} : { command: "<NONEXISTENT>" }),
            ...(name === "beta"
              ? { inputs: { "../../shared/contract.json": "-" } }
              : {}),
            dependencies: (DEPENDENCIES[name] ?? []).map(
              (dependency) => `${dependency}#build`,
            ),
          }),
        ];
      }),
    ],
  };
}

export async function fixtureFingerprints(
  fixture: GitFixture,
): Promise<Map<string, string>> {
  return fingerprintTasks(
    fixture.root,
    "HEAD",
    await describeFixture(fixture.root),
  );
}
