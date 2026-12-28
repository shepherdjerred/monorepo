import { describe, expect, test } from "vitest";
import path from "node:path";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { z } from "zod";
import { rootCheckEnvironment } from "./root-check-inputs.ts";
import {
  matchShard,
  parseShardName,
  SHARD_NAMES,
  shardPathspecs,
  shardTurboInputs,
  type ShardName,
} from "./repo-shards.ts";

function trackedFiles(pathspecs: readonly string[] = []): string[] {
  // Anchor at the repo root: this suite runs with cwd=scripts/, and the
  // pathspecs (".", "packages", …) are meaningless from there.
  const lsFiles = Bun.spawnSync(
    [
      "git",
      "ls-files",
      "-z",
      ...(pathspecs.length > 0 ? ["--", ...pathspecs] : []),
    ],
    { cwd: path.join(import.meta.dir, "..", ".."), windowsHide: true },
  );
  expect(lsFiles.exitCode).toBe(0);
  return lsFiles.stdout
    .toString()
    .split("\0")
    .filter((file) => file !== "");
}

describe("shard partition", () => {
  // The pathspec encoding is what the ls-files-based checks actually run, so
  // git itself is the oracle here: the four pathspec selections must
  // partition the tracked tree exactly, and matchShard must agree with git
  // on every file. A new top-level directory that fell out of every shard
  // (or into two) fails this test.
  test("pathspecs partition the tracked tree and agree with matchShard", () => {
    const all = trackedFiles();
    const seen = new Map<string, ShardName>();
    for (const shard of SHARD_NAMES) {
      for (const file of trackedFiles(shardPathspecs(shard))) {
        expect(seen.has(file)).toBe(false);
        seen.set(file, shard);
        expect(matchShard(file)).toBe(shard);
      }
    }
    expect(seen.size).toBe(all.length);
  });
});

const ShardTaskSchema = z.object({
  inputs: z.array(z.string()),
  env: z.array(z.string()).optional(),
});
const TurboConfigSchema = z
  .object({ tasks: z.record(z.string(), z.unknown()) })
  .loose();
const SHARDED_CHECKS = ["line-endings", "large-files"] as const;
const ROOT_CHECK_TASKS = SHARDED_CHECKS.map((check) => `${check}-root`);

async function turboTasks(): Promise<Record<string, unknown>> {
  const config = TurboConfigSchema.parse(
    Bun.JSONC.parse(
      await Bun.file(
        path.join(import.meta.dir, "..", "..", "turbo.json"),
      ).text(),
    ),
  );
  return config.tasks;
}

function matchesGlob(pattern: Bun.Glob, target: string): boolean {
  return pattern.match(target);
}

// Each test spawns real `turbo` runs, which outlast the default 5s on a busy CI host.
describe("turbo.json mirror", { timeout: 60_000 }, () => {
  test("every check has one root task per shard whose inputs embed the shard globs", async () => {
    const tasks = await turboTasks();
    for (const check of SHARDED_CHECKS) {
      for (const shard of SHARD_NAMES) {
        const key = `//#${check}-${shard}`;
        const task = tasks[key];
        expect(task).toBeDefined();
        const { inputs } = ShardTaskSchema.parse(task);
        for (const glob of shardTurboInputs(shard)) {
          expect(inputs).toContain(glob);
        }
        // The scripts that decide shard membership must invalidate the task.
        expect(inputs).toContain("scripts/ci/repo-shards.ts");
        expect(inputs).toContain("scripts/ci/run-shard-check.ts");
      }
      // The unsharded task name must be gone, not merely joined by shards —
      // otherwise verify.ts could silently run the stale whole-tree check.
      expect(tasks[`//#${check}`]).toBeUndefined();
    }
  });

  test("turbo shard globs agree with matchShard on every tracked file", () => {
    // The turbo inputs are the third encoding of the partition (they drive
    // cache invalidation). Evaluate them as include-then-exclude globs the
    // way turbo does and require exact agreement with matchShard, so a task
    // cannot re-run for another shard's files or miss its own.
    const globs = new Map(
      SHARD_NAMES.map((shard) => [
        shard,
        shardTurboInputs(shard).map((pattern) =>
          pattern.startsWith("!")
            ? { exclude: true, glob: new Bun.Glob(pattern.slice(1)) }
            : { exclude: false, glob: new Bun.Glob(pattern) },
        ),
      ]),
    );
    for (const file of trackedFiles()) {
      for (const [shard, patterns] of globs) {
        let included = false;
        for (const { exclude, glob } of patterns) {
          if (matchesGlob(glob, file)) included = !exclude;
        }
        expect(
          included,
          `${file} vs ${shard} (matchShard says ${matchShard(file)})`,
        ).toBe(matchShard(file) === shard);
      }
    }
  });
});

async function runFixtureTasks(
  fixture: string,
  args: string[],
  fingerprinted = true,
) {
  const environment = {
    ...Bun.env,
    CI_CHANGED_BASE: "",
    // This temporary repository has no node_modules for a host Turbo shim.
    // Use the installed workspace launcher to resolve its own binary.
    TURBO_BINARY_PATH: undefined,
    TURBO_TELEMETRY_DISABLED: "1",
    CI_ROOT_CHECK_INPUTS_SHA256: undefined,
  };
  return Bun.spawnSync(
    [
      path.join(import.meta.dir, "../../node_modules/.bin/turbo"),
      "run",
      ...ROOT_CHECK_TASKS,
      ...args,
    ],
    {
      cwd: fixture,
      env: fingerprinted
        ? await rootCheckEnvironment(environment, fixture)
        : environment,
      windowsHide: true,
    },
  );
}

const SummarySchema = z.object({
  tasks: z.array(
    z.object({
      task: z.string(),
      hash: z.string(),
      inputs: z.record(z.string(), z.string()),
    }),
  ),
});

type TaskSummaries = z.infer<typeof SummarySchema>["tasks"];

async function fixtureHashes(fixture: string): Promise<TaskSummaries> {
  const result = await runFixtureTasks(fixture, ["--dry=json"]);
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  const { tasks } = SummarySchema.parse(JSON.parse(result.stdout.toString()));
  expect(tasks).toHaveLength(ROOT_CHECK_TASKS.length);
  return tasks;
}

function expectHashesChanged(before: TaskSummaries, after: TaskSummaries) {
  for (const { task, hash } of before) {
    const changed = after.find((entry) => entry.task === task)?.hash;
    expect(changed, task).toBeDefined();
    expect(changed, task).not.toBe(hash);
  }
}

async function withRootCheckFixture(
  body: (fixture: string, git: (...args: string[]) => void) => Promise<void>,
) {
  const fixture = await mkdtemp(path.join(tmpdir(), "root-check-inputs-"));
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", ...args], {
      cwd: fixture,
      windowsHide: true,
    });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
  };
  try {
    const tasks = await turboTasks();
    await mkdir(path.join(fixture, "packages/probe"), { recursive: true });
    await Bun.write(
      path.join(fixture, "packages/probe/package.json"),
      '{"name":"probe","private":true}',
    );
    await Bun.write(
      path.join(fixture, "package.json"),
      JSON.stringify({
        name: "root-check-input-probe",
        private: true,
        packageManager: `bun@${Bun.version}`,
        workspaces: ["packages/*"],
        scripts: Object.fromEntries(
          ROOT_CHECK_TASKS.map((name) => [name, "bun check.ts"]),
        ),
      }),
    );
    await Bun.write(
      path.join(fixture, "turbo.json"),
      JSON.stringify({
        tasks: Object.fromEntries(
          ROOT_CHECK_TASKS.map((name) => [
            `//#${name}`,
            ShardTaskSchema.parse(tasks[`//#${name}`]),
          ]),
        ),
      }),
    );
    await Bun.write(path.join(fixture, ".gitignore"), ".turbo/\n");
    for (const module of ["root-check-inputs.ts", "repo-shards.ts"]) {
      await Bun.write(
        path.join(fixture, "scripts/ci", module),
        Bun.file(path.join(import.meta.dir, module)),
      );
    }
    await Bun.write(
      path.join(fixture, "check.ts"),
      'import { assertRootCheckInputs } from "./scripts/ci/root-check-inputs.ts"; await assertRootCheckInputs(); console.log("checked");\n',
    );
    await Bun.write(
      path.join(fixture, "source.ts"),
      "export const value = 1;\n",
    );
    git("init", "--quiet");
    git("add", ".");
    await body(fixture, git);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
}

// Each test spawns several real `turbo` runs against a fixture repository.
describe("root check Git input hashes", { timeout: 60_000 }, () => {
  test("ignore checkout metadata, Git objects and private CI caches", async () => {
    await withRootCheckFixture(async (fixture, git) => {
      const original = await fixtureHashes(fixture);
      await Bun.write(
        path.join(fixture, ".git/objects/info/input-probe"),
        "object storage changed\n",
      );
      const objectsChanged = await fixtureHashes(fixture);
      const scratchFiles = [
        ".git/ci-cold-source-cache/probe/objects/pack/probe.pack",
        ".git/ci-gradle-seed/modules-2/probe.jar",
      ];
      for (const file of scratchFiles) {
        await Bun.write(path.join(fixture, file), "private cache changed\n");
      }
      const scratchChanged = await fixtureHashes(fixture);
      await Bun.write(
        path.join(fixture, ".git/FETCH_HEAD"),
        "checkout bookkeeping\n",
      );
      await Bun.write(
        path.join(fixture, ".git/logs/probe"),
        "reflog bookkeeping\n",
      );
      git("update-index", "--refresh");
      const metadataChanged = await fixtureHashes(fixture);
      for (const task of original) {
        const hashFor = (summary: z.infer<typeof SummarySchema>["tasks"]) =>
          summary.find((entry) => entry.task === task.task)?.hash;
        expect(Object.keys(task.inputs)).not.toContain(".git/index");
        expect(hashFor(metadataChanged)).toBe(task.hash);
        expect(
          Object.keys(
            objectsChanged.find((entry) => entry.task === task.task)?.inputs ??
              {},
          ),
        ).not.toContain(".git/objects/info/input-probe");
        expect(hashFor(objectsChanged)).toBe(task.hash);
        const scratchInputs = Object.keys(
          scratchChanged.find((entry) => entry.task === task.task)?.inputs ??
            {},
        );
        for (const file of scratchFiles)
          expect(scratchInputs).not.toContain(file);
        expect(hashFor(scratchChanged)).toBe(task.hash);
      }
    });
  });

  test("include changes to staged paths, tracked bytes and staged blobs", async () => {
    await withRootCheckFixture(async (fixture, git) => {
      await Bun.write(path.join(fixture, "new-source.ts"), "const value=1\n");
      const beforeStaging = await fixtureHashes(fixture);
      git("add", "new-source.ts");
      const afterStaging = await fixtureHashes(fixture);
      expectHashesChanged(beforeStaging, afterStaging);

      const source = path.join(fixture, "source.ts");
      await Bun.write(source, "export const value = 2;\n");
      const sourceChanged = await fixtureHashes(fixture);
      expectHashesChanged(afterStaging, sourceChanged);

      // Change only the staged blob, preserving the working file bytes.
      await Bun.write(source, "export const value = 3;\n");
      git("add", "source.ts");
      await Bun.write(source, "export const value = 2;\n");
      expectHashesChanged(sourceChanged, await fixtureHashes(fixture));
    });
  });

  test("include ignore rules and both versions of force-added ignored files", async () => {
    await withRootCheckFixture(async (fixture, git) => {
      const original = await fixtureHashes(fixture);
      await Bun.write(path.join(fixture, ".gitignore"), ".turbo/\nignored/\n");
      const ignoreRulesChanged = await fixtureHashes(fixture);
      expectHashesChanged(original, ignoreRulesChanged);

      const ignored = path.join(fixture, "ignored/probe.ts");
      await Bun.write(ignored, "export const value = 1;\n");
      git("add", "--force", "ignored/probe.ts");
      const ignoredStaged = await fixtureHashes(fixture);
      expectHashesChanged(ignoreRulesChanged, ignoredStaged);

      await Bun.write(ignored, "export const value = 2;\n");
      expectHashesChanged(ignoredStaged, await fixtureHashes(fixture));
    });
  });

  test("reuse a warm cache after a fetch and refuse runs without an input fingerprint", async () => {
    await withRootCheckFixture(async (fixture) => {
      const firstRun = await runFixtureTasks(fixture, ["--cache=local:rw"]);
      expect(firstRun.exitCode, firstRun.stderr.toString()).toBe(0);
      await Bun.write(
        path.join(fixture, ".git/FETCH_HEAD"),
        "another checkout refresh\n",
      );
      const cached = await runFixtureTasks(fixture, ["--cache=local:rw"]);
      expect(cached.exitCode, cached.stderr.toString()).toBe(0);
      expect(cached.stdout.toString()).toContain("cache hit");
      // The missing-key task has its own hash and must fail on every attempt,
      // even after correctly fingerprinted tasks have populated the cache.
      for (let attempt = 0; attempt < 2; attempt++) {
        const missing = await runFixtureTasks(
          fixture,
          ["--cache=local:rw"],
          false,
        );
        expect(missing.exitCode).not.toBe(0);
        expect(missing.stdout.toString() + missing.stderr.toString()).toContain(
          "freshly fingerprinted",
        );
      }
    });
  });
});

describe("parseShardName", () => {
  test("accepts every declared shard", () => {
    for (const shard of SHARD_NAMES) {
      expect(parseShardName(shard)).toBe(shard);
    }
  });

  test("rejects unknown shards with the valid list", () => {
    expect(() => parseShardName("bogus")).toThrow(/scout, homelab/);
  });
});
