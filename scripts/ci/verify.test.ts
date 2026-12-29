import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  affectedVerifyFilters,
  formatTurboFailureSummary,
  listTurboSummaryFiles,
  readNewTurboSummaries,
  ROOT_SCRIPTS_EXTERNAL_INPUTS,
  unhashedReadsCommand,
} from "../verify.ts";
import {
  loadPackageGraph,
  selects,
  selectsEveryWorkspace,
} from "../checks/turbo/selection.ts";
import { UNDECLARED_READERS } from "./undeclared-readers.ts";
import { verifyContinueFlag } from "../verify-tasks.ts";

const REPO_ROOT = new URL("../../", import.meta.url);

test("--list-tasks prints verify's Turbo task list for toolkit ci analyze", async () => {
  const child = Bun.spawn(
    ["bun", "--no-install", "scripts/verify.ts", "--list-tasks"],
    {
      cwd: REPO_ROOT.pathname,
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    },
  );
  const [output, code] = await Promise.all([
    new Response(child.stdout).text(),
    child.exited,
  ]);
  expect(code).toBe(0);
  expect(JSON.parse(output)).toEqual(
    expect.arrayContaining(["build", "typecheck", "test:ci", "lint"]),
  );
});

describe("root scripts external inputs", () => {
  test.each(ROOT_SCRIPTS_EXTERNAL_INPUTS)("%s exists", async (input) => {
    // stat() also resolves for the directory inputs that end in "/".
    await expect(
      Bun.file(new URL(input, REPO_ROOT)).stat(),
    ).resolves.toBeDefined();
  });
});

/** Scan below an input's fixed directories, not through node_modules above. */
function scanOf(input: string): { root: string; pattern: string } {
  const [fixed = ""] = /^[^*{]*\//u.exec(input) ?? [];
  const pattern = input.slice(fixed.length);
  return {
    root: nodePath.join(REPO_ROOT.pathname, fixed),
    pattern: pattern === "" ? "**" : pattern,
  };
}

describe("undeclared reader inputs", () => {
  test.each(UNDECLARED_READERS.map(({ input }) => input))(
    "%s exists",
    async (input) => {
      const { root, pattern } = scanOf(input);
      const files = new Bun.Glob(pattern).scan({ cwd: root, dot: true });
      const first = await files.next();
      expect(first.done).toBe(false);
    },
  );
});

describe("affected verification filters", () => {
  test("selects the theme consistency tests when only player docs change", async () => {
    expect(
      await affectedVerifyFilters(
        { CI_CHANGED_BASE: "abc123" },
        () => Promise.resolve(0),
        () =>
          Promise.resolve(["packages/ts-mc-docs/src/content/docs/index.md"]),
      ),
    ).toContain("--filter=@shepherdjerred/storm-theme");
  });

  test("selects the services that use the tracing crate when it changes", async () => {
    expect(
      await affectedVerifyFilters(
        { CI_CHANGED_BASE: "abc123" },
        () => Promise.resolve(0),
        () => Promise.resolve(["packages/otel-rust/src/export.rs"]),
      ),
    ).toEqual([
      "--filter=...[abc123]",
      "--filter=//",
      "--filter=@shepherdjerred/charts",
      "--filter=@shepherdjerred/ci-cache",
    ]);
  });

  test("selects homelab's cross-workspace cycle check when only cdk8s changes", async () => {
    expect(
      await affectedVerifyFilters(
        { CI_CHANGED_BASE: "abc123" },
        () => Promise.resolve(0),
        () => Promise.resolve(["packages/homelab/src/cdk8s/src/app.ts"]),
      ),
    ).toContain("--filter=homelab");
  });

  test.each([
    ["scripts/ci/run-ci-test.ts", "*"],
    ["packages/script-kit/src/run-temporal-node.ts", "*"],
    ["packages/hub/packages/web/package.json", "@shepherdjerred/console-ui"],
    [
      "packages/flags/src/client/conformance.test.ts",
      "@shepherdjerred/console-ui",
    ],
    ["packages/scout-for-lol/oxlint.config.ts", "@scout-for-lol/app"],
    ["packages/temporal/src/workflows/ha/climate-apply.ts", "@homelab/cdk8s"],
    ["packages/llm-gateway/src/metrics.rs", "@homelab/cdk8s"],
    ["packages/llm-gateway/src/types/rejection.rs", "@homelab/cdk8s"],
  ])("selects the readers of %s", async (file, reader) => {
    expect(
      await affectedVerifyFilters(
        { CI_CHANGED_BASE: "abc123" },
        () => Promise.resolve(0),
        () => Promise.resolve([file]),
      ),
    ).toContain(`--filter=${reader}`);
  });

  test("unions the affected package graph with root invariants", async () => {
    const commands: string[][] = [];
    const filters = await affectedVerifyFilters(
      { CI_CHANGED_BASE: "abc123" },
      (command) => {
        commands.push([...command]);
        return Promise.resolve(0);
      },
      () => Promise.resolve(["packages/example/src/index.ts"]),
    );

    expect(filters).toEqual(["--filter=...[abc123]", "--filter=//"]);
    expect(commands).toEqual([
      ["git", "cat-file", "-e", "abc123^{commit}"],
      ["git", "merge-base", "--is-ancestor", "abc123", "HEAD"],
    ]);
  });

  test("selects root scripts when CI scripts change", async () => {
    expect(
      await affectedVerifyFilters(
        { CI_CHANGED_BASE: "abc123" },
        () => Promise.resolve(0),
        () => Promise.resolve(["ci/scripts/selectors/ci-changed.ts"]),
      ),
    ).toEqual([
      "--filter=...[abc123]",
      "--filter=//",
      "--filter=@shepherdjerred/root-scripts",
    ]);
  });

  test("selects root scripts when CI shell scripts change", async () => {
    expect(
      await affectedVerifyFilters(
        { CI_CHANGED_BASE: "abc123" },
        () => Promise.resolve(0),
        () => Promise.resolve(["ci/scripts/toolchain.sh"]),
      ),
    ).toContain("--filter=@shepherdjerred/root-scripts");
  });

  test("selects root scripts when Renovate configuration changes", async () => {
    expect(
      await affectedVerifyFilters(
        { CI_CHANGED_BASE: "abc123" },
        () => Promise.resolve(0),
        () => Promise.resolve(["renovate.json"]),
      ),
    ).toContain("--filter=@shepherdjerred/root-scripts");
  });

  test.each(["package.json", "packages/leetcode/package.json"])(
    "selects root scripts for workspace manifest %s",
    async (path) => {
      expect(
        await affectedVerifyFilters(
          { CI_CHANGED_BASE: "abc123" },
          () => Promise.resolve(0),
          () => Promise.resolve([path]),
        ),
      ).toContain("--filter=@shepherdjerred/root-scripts");
    },
  );

  test.each([
    "packages/homelab/src/cdk8s/turbo.json",
    "packages/foo/turbo.json",
    "packages/media/ci-tests.json",
    "packages/scout-for-lol/packages/backend/ci-tests.json",
  ])(
    "selects root scripts for workspace task or test config %s",
    async (path) => {
      expect(
        await affectedVerifyFilters(
          { CI_CHANGED_BASE: "abc123" },
          () => Promise.resolve(0),
          () => Promise.resolve([path]),
        ),
      ).toContain("--filter=@shepherdjerred/root-scripts");
    },
  );

  test.each([
    "packages/discord-plays-pokemon/Dockerfile",
    "packages/streambot/Dockerfile",
    "packages/homelab/images/redlib/Dockerfile",
    "docker-bake.json",
    "ci/application-image-smoke.Dockerfile",
    "packages/scout-for-lol/packages/backend/Dockerfile",
    "packages/homelab/src/cdk8s/src/resources/woodpecker/bun-cache-gc.sh",
    "packages/homelab/mac-ci/bootstrap.sh",
    "packages/homelab/mac-ci/provision-host.sh",
    "packages/feature-flags/src/managed-flag-inventory.ts",
    "packages/feature-flags/src/managed-flag-schema.ts",
    "packages/feature-flags/src/flags-drift.ts",
    "packages/feature-flags/src/flags-reconcile.ts",
    "packages/feature-flags/src/managed-flag-inventory.json",
  ])("selects root scripts for Renovate fixture %s", async (path) => {
    expect(
      await affectedVerifyFilters(
        { CI_CHANGED_BASE: "abc123" },
        () => Promise.resolve(0),
        () => Promise.resolve([path]),
      ),
    ).toContain("--filter=@shepherdjerred/root-scripts");
  });

  test("runs the complete graph when changed files cannot be read", async () => {
    expect(
      await affectedVerifyFilters(
        { CI_CHANGED_BASE: "abc123" },
        () => Promise.resolve(0),
        () => Promise.resolve(undefined),
      ),
    ).toEqual([]);
  });

  test("runs the complete graph without a trustworthy base", async () => {
    expect(await affectedVerifyFilters({})).toEqual([]);
    expect(
      await affectedVerifyFilters({ CI_CHANGED_BASE: "missing" }, () =>
        Promise.resolve(1),
      ),
    ).toEqual([]);
  });

  test("fixed-corpus verification deliberately remains complete", async () => {
    let validated = false;
    expect(
      await affectedVerifyFilters(
        { CI_CHANGED_BASE: "abc123", CI_IO_FIXED_CORPUS: "true" },
        () => {
          validated = true;
          return Promise.resolve(0);
        },
      ),
    ).toEqual([]);
    expect(validated).toBe(false);
  });
});

describe("Turbo SIGTERM and non-zero failure summary diagnostics", () => {
  let directory = "";

  afterEach(async () => {
    if (directory !== "") {
      await rm(directory, { recursive: true, force: true });
      directory = "";
    }
  });

  test("formats in-flight, failed, and unstarted tasks with elapsed seconds", () => {
    const lines = formatTurboFailureSummary(
      [
        {
          tasks: [
            {
              taskId: "@shepherdjerred/ops-model#build",
              execution: { startTime: 100_000, endTime: 101_500, exitCode: 0 },
            },
            {
              taskId: "@shepherdjerred/media#test:ci",
              execution: { startTime: 100_000 },
            },
            {
              taskId: "@shepherdjerred/temporal#test:ci",
              execution: {
                startTime: 120_000,
                endTime: 150_000,
                exitCode: null,
              },
            },
            {
              taskId: "//#jscpd",
              execution: { startTime: 110_000, endTime: 125_000, exitCode: 1 },
            },
            {
              taskId: "@shepherdjerred/delivery#lint",
            },
            {
              taskId: "@shepherdjerred/delivery#test:ci",
            },
          ],
        },
      ],
      165_000,
    );

    expect(lines).toEqual([
      "[verify] Turbo in-flight task(s) (2): @shepherdjerred/media#test:ci (running 65s), @shepherdjerred/temporal#test:ci (running 45s)",
      "[verify] Turbo failed task(s) (1): //#jscpd (exit 1)",
      "[verify] Turbo unstarted task(s): 2",
    ]);
  });

  test("reads only newly written .turbo/runs/*.json summary files", async () => {
    directory = await mkdtemp(nodePath.join(tmpdir(), "verify-turbo-summary-"));
    expect([...(await listTurboSummaryFiles(directory))]).toEqual([]);

    const runsDir = nodePath.join(directory, ".turbo", "runs");
    await mkdir(runsDir, { recursive: true });
    await Bun.write(
      nodePath.join(runsDir, "previous.json"),
      JSON.stringify({
        tasks: [
          {
            taskId: "old#test:ci",
            execution: { startTime: 1000, endTime: 2000, exitCode: 2 },
          },
        ],
      }),
    );

    const before = await listTurboSummaryFiles(directory);
    expect([...before]).toEqual(["previous.json"]);

    await Bun.write(
      nodePath.join(runsDir, "current.json"),
      JSON.stringify({
        tasks: [
          {
            taskId: "@shepherdjerred/scout-for-lol#test:ci",
            execution: { startTime: 10_000 },
          },
        ],
      }),
    );
    await Bun.write(nodePath.join(runsDir, "corrupt.json"), "{not-json");

    const summaries = await readNewTurboSummaries(directory, before);
    expect(formatTurboFailureSummary(summaries, 42_000)).toEqual([
      "[verify] Turbo in-flight task(s) (1): @shepherdjerred/scout-for-lol#test:ci (running 32s)",
    ]);
  });
});

describe("what check-undeclared-readers takes from Turbo and verify", () => {
  test.each([
    ["@shepherdjerred/charts", "packages/otel-rust/src/export.rs", true],
    ["@shepherdjerred/toolkit", "packages/otel-rust/src/export.rs", false],
    ["@shepherdjerred/toolkit", "scripts/ci/run-ci-test.ts", true],
    ["@shepherdjerred/root-scripts", "packages/temporal/Dockerfile", true],
    ["@shepherdjerred/root-scripts", "packages/media/turbo.json", true],
    ["@shepherdjerred/toolkit", "packages/media/turbo.json", false],
    ["@shepherdjerred/root-scripts", "packages/media/ci-tests.json", true],
    ["@shepherdjerred/toolkit", "packages/media/ci-tests.json", false],
    [
      "@shepherdjerred/root-scripts",
      "packages/media/ci-tests.schema.json",
      false,
    ],
    [
      "@shepherdjerred/root-scripts",
      "fixtures/packages/a/ci-tests.json",
      false,
    ],
    ["@shepherdjerred/toolkit", "vitest.config.ts", true],
    ["homelab", ".golangci.yml", true],
    ["@shepherdjerred/toolkit", ".golangci.yml", false],
    ["@shepherdjerred/root-scripts", "packages/errors-rust/src/lib.rs", true],
    ["@scout-for-lol/desktop", "packages/errors-rust/src/lib.rs", true],
    ["@shepherdjerred/charts", "packages/errors-rust/src/lib.rs", true],
    ["@shepherdjerred/ci-cache", "packages/errors-rust/Cargo.toml", true],
    [
      "@shepherdjerred/glitter-boys-launcher",
      "packages/errors-rust/Cargo.toml",
      true,
    ],
    ["@shepherdjerred/charts", "packages/errors-rust/README.md", false],
  ])("selects %s for only %s: %s", (reader, file, expected) => {
    expect(selects(reader, file)).toBe(expected);
  });

  test("a root package.json or lockfile edit does not count as selecting every workspace", () => {
    const isGlobal = selectsEveryWorkspace({
      globalCacheInputs: { files: { "tsconfig.base.json": "hash" } },
    });
    expect(
      [
        "turbo.json",
        "tsconfig.base.json",
        "package.json",
        "bun.lock",
        "vitest.config.ts",
      ].filter((file) => isGlobal(file)),
    ).toEqual(["turbo.json", "tsconfig.base.json"]);
  });

  test("the package graph is the one Turbo's `...` filter follows, devDependencies included", async () => {
    const root = REPO_ROOT.pathname;
    const { workspaces, dependencies } = loadPackageGraph();
    const owner = "@shepherdjerred/console-ui";
    const { stdout } = Bun.spawnSync(
      [
        "node_modules/.bin/turbo",
        "ls",
        `--filter=...${owner}`,
        "--output=json",
      ],
      { cwd: root, windowsHide: true },
    );
    const selected = [...stdout.toString().matchAll(/"name": "([^"]+)"/gu)].map(
      (match) => match[1] ?? "",
    );
    const dependents = workspaces
      .map(({ name }) => name)
      .filter(
        (name) => name === owner || dependencies.get(name)?.has(owner) === true,
      );
    expect(dependents.toSorted()).toEqual(selected.toSorted());

    const lint = "@shepherdjerred/oxlint-config";
    const manifest = await Bun.file(
      `${root}packages/console-ui/package.json`,
    ).json();
    expect(manifest.dependencies).not.toHaveProperty(lint);
    expect(manifest.devDependencies).toHaveProperty(lint);
    expect(dependencies.get(owner)?.has(lint)).toBe(true);
  }, 30_000);
});

describe("check-unhashed-reads after the Turbo run", () => {
  const check = [
    "bun",
    "--no-install",
    "scripts/checks/turbo/check-unhashed-reads.ts",
  ];
  const summaryFile = "/repo/.turbo/runs/run.json";
  const base = "0123abcd";
  const everyWorkspace = [...check, "--summary", summaryFile];

  test("checks the workspaces an ordinary change affects from the run's inventory", () => {
    expect(
      unhashedReadsCommand({
        summaryFile,
        base,
        changedFiles: ["packages/flags/src/app.ts"],
      }),
    ).toEqual([...everyWorkspace, "--base", base]);
  });

  test("checks every workspace when the change touches the check itself", () => {
    expect(
      unhashedReadsCommand({
        summaryFile,
        base,
        changedFiles: ["scripts/checks/turbo/source-graph.ts"],
      }),
    ).toEqual(everyWorkspace);
  });

  test("checks every workspace when the run was complete or the change is unknown", () => {
    expect(unhashedReadsCommand({ summaryFile })).toEqual(everyWorkspace);
    expect(unhashedReadsCommand({ summaryFile, base })).toEqual(everyWorkspace);
  });

  test("dry-runs every task itself when the run wrote no summary", () => {
    expect(unhashedReadsCommand({ base, changedFiles: [] })).toEqual(check);
  });
});

describe("verifyContinueFlag", () => {
  test("defaults to --continue and switches to --continue=never when CI_VERIFY_FAIL_FAST=1", () => {
    expect(verifyContinueFlag([], {})).toEqual(["--continue"]);
    expect(verifyContinueFlag([], { CI_VERIFY_FAIL_FAST: "1" })).toEqual([
      "--continue=never",
    ]);
    expect(
      verifyContinueFlag(["--continue=always"], { CI_VERIFY_FAIL_FAST: "1" }),
    ).toEqual([]);
  });
});
