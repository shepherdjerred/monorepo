import path from "node:path";
import { describe, expect, test } from "vitest";
import { allPlaywrightTargets } from "./playwright-targets.ts";
import {
  browserTaskConcurrency,
  parsePlaywrightPartition,
  partitionPlaywrightSelection,
} from "./playwright-partition.ts";
import {
  buildLocalInstallEnv,
  resolveBunInstallMode,
  runPlaywrightInstall,
} from "./playwright-install.ts";
import { resolvePlaywrightBase, selectionForBuild } from "./run-playwright.ts";

const commit = "a".repeat(40);

test("the Apps pair can overlap with or without the console audit", () => {
  const pair = ["@shepherdjerred/tracker", "@shepherdjerred/artifacts"];
  const audit = "@shepherdjerred/console-audit";
  expect(browserTaskConcurrency("apps", pair)).toBe(2);
  expect(browserTaskConcurrency("apps", pair.toReversed())).toBe(2);
  expect(browserTaskConcurrency("apps", [...pair, audit])).toBe(2);
  expect(browserTaskConcurrency("apps", [audit, ...pair])).toBe(2);
  expect(browserTaskConcurrency("apps", [audit])).toBe(1);
  expect(browserTaskConcurrency("apps", [...pair, audit, audit])).toBe(1);
  for (const name of pair) {
    expect(browserTaskConcurrency("apps", [name, audit])).toBe(1);
    expect(browserTaskConcurrency("apps", [...pair, name])).toBe(1);
    expect(browserTaskConcurrency("apps", [name])).toBe(1);
    expect(browserTaskConcurrency("apps", [name, name])).toBe(1);
    expect(browserTaskConcurrency("apps", [name, "unrelated"])).toBe(1);
  }
  expect(browserTaskConcurrency("apps", [])).toBe(1);
  expect(browserTaskConcurrency("apps", [...pair, "unrelated"])).toBe(1);
  for (const partition of ["all", "primary", "media"] as const) {
    expect(browserTaskConcurrency(partition, pair)).toBe(1);
  }
});

test("defaults to the full runner and refuses invalid partition flags", () => {
  expect(parsePlaywrightPartition([])).toBe("all");
  expect(parsePlaywrightPartition(["--partition", "primary"])).toBe("primary");
  expect(parsePlaywrightPartition(["--partition", "apps"])).toBe("apps");
  expect(parsePlaywrightPartition(["--partition", "media"])).toBe("media");
  for (const args of [
    ["--partition"],
    ["--partition", "typo"],
    ["--partition", "primary", "media"],
    ["primary"],
  ]) {
    expect(() => parsePlaywrightPartition(args)).toThrow(
      "Usage: run-playwright.ts [--partition primary|apps|media]",
    );
  }
});

test("partitions the entire fail-open selection once and preserves its rationale", () => {
  const selection = allPlaywrightTargets("changed-file base unavailable");
  const primary = partitionPlaywrightSelection(selection, "primary");
  const apps = partitionPlaywrightSelection(selection, "apps");
  const media = partitionPlaywrightSelection(selection, "media");

  expect(partitionPlaywrightSelection(selection, "all")).toBe(selection);
  expect(apps.targets.map((target) => target.package)).toEqual([
    "@shepherdjerred/tracker",
    "@shepherdjerred/artifacts",
    "@shepherdjerred/console-audit",
  ]);
  expect(media.targets.map((target) => target.package)).toEqual([
    "@shepherdjerred/tasknotes-web",
    "@shepherdjerred/media",
  ]);
  const full = selection.targets.map((target) => target.package).sort();
  const split = [...primary.targets, ...apps.targets, ...media.targets]
    .map((target) => target.package)
    .sort();
  expect(split).toEqual(full);
  for (const lane of [primary, apps, media]) {
    expect(lane.mode).toBe("all");
    expect(lane.globalReason).toBe(selection.globalReason);
    expect(lane.reasons).toEqual(
      Object.fromEntries(
        lane.targets.map((target) => [
          target.package,
          selection.reasons[target.package],
        ]),
      ),
    );
  }
});

test.each(["origin/main", "aaaaaaa", commit])(
  "records the full commit for base %s",
  async (base) => {
    const observed: string[][] = [];
    const result = await resolvePlaywrightBase(
      base,
      async (command) => {
        observed.push([...command]);
        return {
          exitCode: 0,
          stdout: command[1] === "rev-parse" ? `${commit}\n` : "",
        };
      },
      "pull_request",
    );
    expect(result).toBe(commit);
    expect(observed).toContainEqual([
      "git",
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${base}^{commit}`,
    ]);
    expect(observed).toContainEqual([
      "git",
      "merge-base",
      "--is-ancestor",
      commit,
      "HEAD",
    ]);
  },
);

test("rejects an unavailable base and a ref that moves outside the head ancestry", async () => {
  expect(
    await resolvePlaywrightBase(
      "missing",
      async () => ({ exitCode: 1, stdout: "" }),
      "pull_request",
    ),
  ).toBeNull();
  expect(
    await resolvePlaywrightBase(
      "moving-ref",
      async (command) => ({
        exitCode: command[1] === "merge-base" && command[3] === commit ? 1 : 0,
        stdout: command[1] === "rev-parse" ? commit : "",
      }),
      "pull_request",
    ),
  ).toBeNull();
});

describe("default branch browser proof", () => {
  const candidate = "b".repeat(40);
  const head = "c".repeat(40);
  const env = {
    CI_CHANGED_BASE: commit,
    CI_BROWSER_BASE: candidate,
    CI_PIPELINE_EVENT: "push",
    CI_REPO_DEFAULT_BRANCH: "main",
    CI_COMMIT_BRANCH: "main",
    CI_COMMIT_SHA: head,
  };

  function history(
    browserPath = "packages/media/src/client.ts",
    invalidLink?: string,
  ) {
    return async (command: readonly string[]) => {
      if (command[1] === "rev-parse")
        return { exitCode: 0, stdout: command[2] === "HEAD" ? head : commit };
      if (command[1] === "diff")
        return {
          exitCode: 0,
          stdout: command.includes(candidate)
            ? browserPath
            : "bun.lock\0" + browserPath,
        };
      if (
        command[1] === "merge-base" &&
        command[3] === invalidLink &&
        command.includes(candidate)
      )
        return { exitCode: 1, stdout: "" };
      return { exitCode: 0, stdout: "" };
    };
  }

  test("retains both cumulative release bundles and every newly affected target", async () => {
    const result = await selectionForBuild(env, history());
    expect(result.base).toBe(candidate);
    expect(result.selection.targets.map((target) => target.package)).toEqual([
      "sjer.red",
      "@shepherdjerred/docs-wiki",
      "@shepherdjerred/media",
      "@shepherdjerred/temporal",
    ]);
    expect(result.selection.reasons["sjer.red"]).toEqual([
      "tested site bundle required by the release diff",
    ]);
  });

  test.each([commit, candidate])(
    "requires ancestry on both sides of %s",
    async (invalid) => {
      const result = await selectionForBuild(env, history(undefined, invalid));
      expect(result.base).toBe(commit);
      expect(result.selection.mode).toBe("all");
    },
  );

  test.each([
    { CI_PIPELINE_EVENT: "manual" },
    { CI_COMMIT_BRANCH: "feature" },
    { CI_COMMIT_SHA: candidate },
    { CI_BROWSER_BASE: head },
    { CI_BROWSER_BASE: "" },
  ])(
    "retains the release comparison without a qualifying push %o",
    async (overrides) => {
      const result = await selectionForBuild(
        { ...env, ...overrides },
        history(),
      );
      expect(result.base).toBe(commit);
      expect(result.selection.mode).toBe("all");
    },
  );

  test("a newer browser image invalidates the entire proof", async () => {
    const result = await selectionForBuild(
      env,
      history("ci/ci-playwright/DIGEST"),
    );
    expect(result.selection.mode).toBe("all");
    expect(result.selection.globalReason).toContain("ci/ci-playwright/DIGEST");
  });
});

describe("runPlaywrightInstall", () => {
  test("routes shared mode to ci/scripts/bun-install.sh on POSIX and rejects it on win32", async () => {
    const calls: {
      command: readonly string[];
      env: Record<string, string | undefined>;
    }[] = [];
    const exitCode = await runPlaywrightInstall(new Set(["sjer.red"]), {
      env: {
        BUN_INSTALL_LOCK_MODE: "shared",
        BUN_CACHE_LOCK_FILE: "/var/lock",
      },
      platform: "linux",
      spawnFn: async (command, env) => {
        calls.push({ command, env: { ...env } });
        return 0;
      },
    });
    expect(exitCode).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toEqual([
      "ci/scripts/bun-install.sh",
      "--frozen-lockfile",
      "--filter",
      "sjer.red",
    ]);

    expect(() =>
      resolveBunInstallMode({ BUN_INSTALL_LOCK_MODE: "shared" }, "win32"),
    ).toThrow("not supported on win32");
    expect(() => resolveBunInstallMode({}, "linux")).toThrow(
      "BUN_INSTALL_LOCK_MODE must be shared or local",
    );
  });

  test("rejects BUN_CACHE_LOCK_FILE in local mode and defaults win32 to local mode", async () => {
    expect(resolveBunInstallMode({}, "win32")).toBe("local");
    await expect(
      runPlaywrightInstall(new Set(["sjer.red"]), {
        env: {
          BUN_INSTALL_LOCK_MODE: "local",
          BUN_CACHE_LOCK_FILE: "/tmp/shared.lock",
        },
        platform: "linux",
      }),
    ).rejects.toThrow("BUN_CACHE_LOCK_FILE");
  });

  test("pins BUN_INSTALL_CACHE_DIR from prior XDG_CACHE_HOME only when BUN_INSTALL_CACHE_DIR and BUN_INSTALL are unset", () => {
    const pinned = buildLocalInstallEnv(
      { XDG_CACHE_HOME: "/prior/xdg" },
      "/tmp/ephemeral-xdg",
    );
    expect(pinned["XDG_CACHE_HOME"]).toBe("/tmp/ephemeral-xdg");
    expect(pinned["BUN_INSTALL_CACHE_DIR"]).toBe(
      path.join("/prior/xdg", ".bun", "install", "cache"),
    );

    const preservedCacheDir = buildLocalInstallEnv(
      {
        XDG_CACHE_HOME: "/prior/xdg",
        BUN_INSTALL_CACHE_DIR: "/explicit/cache",
      },
      "/tmp/ephemeral-xdg",
    );
    expect(preservedCacheDir["BUN_INSTALL_CACHE_DIR"]).toBe("/explicit/cache");

    const preservedBunInstall = buildLocalInstallEnv(
      {
        XDG_CACHE_HOME: "/prior/xdg",
        BUN_INSTALL: "/explicit/bun-install",
      },
      "/tmp/ephemeral-xdg",
    );
    expect(preservedBunInstall["BUN_INSTALL_CACHE_DIR"]).toBeUndefined();
  });

  test("maps CI_BUN_INSTALL_BACKEND=copyfile, emits CI_INSTALL_DIAGNOSTIC, and cleans temp dir on failure", async () => {
    const removed: string[] = [];
    const logs: string[] = [];
    const spawned: {
      command: readonly string[];
      env: Record<string, string | undefined>;
    }[] = [];
    let tick = 1000;

    const exitCode = await runPlaywrightInstall(new Set(["sjer.red"]), {
      env: {
        BUN_INSTALL_LOCK_MODE: "local",
        CI_BUN_INSTALL_BACKEND: "copyfile",
        XDG_CACHE_HOME: "/prior/xdg",
      },
      platform: "win32",
      tmpRoot: "/tmp",
      mkdtempFn: async (prefix) => `${prefix}abc`,
      rmFn: async (dir) => {
        removed.push(dir);
      },
      spawnFn: async (command, env) => {
        spawned.push({ command, env: { ...env } });
        tick = 4500;
        return 2;
      },
      logFn: (line) => logs.push(line),
      nowFn: () => tick,
    });

    expect(exitCode).toBe(2);
    expect(spawned[0]?.command).toEqual([
      "bun",
      "install",
      "--frozen-lockfile",
      "--filter",
      "sjer.red",
      "--backend=copyfile",
    ]);
    expect(spawned[0]?.env["XDG_CACHE_HOME"]).toBe(
      path.join("/tmp", "bun-install-xdg-abc"),
    );
    expect(removed).toEqual([path.join("/tmp", "bun-install-xdg-abc")]);
    expect(logs).toEqual([
      'CI_INSTALL_DIAGNOSTIC {"schemaVersion":1,"elapsedSeconds":3,"exitCode":2}',
    ]);

    await expect(
      runPlaywrightInstall(new Set(["sjer.red"]), {
        env: {
          BUN_INSTALL_LOCK_MODE: "local",
          CI_BUN_INSTALL_BACKEND: "hardlink",
        },
        platform: "linux",
      }),
    ).rejects.toThrow("Unsupported CI Bun install backend");
  });
});
