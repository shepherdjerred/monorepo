import path from "node:path";
import { describe, expect, test } from "vitest";
import { allPlaywrightTargets, playwrightTasks } from "./playwright-targets.ts";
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
import { verifyToolchain } from "../../../scripts/ci/verify/toolchain.ts";
import {
  resolvePlaywrightBase,
  runBrowserTurbo,
  selectionForBuild,
} from "./run-playwright.ts";

const commit = "a".repeat(40);
const configPath = (arg: string) => arg.slice("--root-turbo-json=".length);

test("browser Turbo uses verify inputs through child exit and preserves the task arguments", async () => {
  await using reference = await verifyToolchain(
    path.resolve(import.meta.dir, "../../.."),
  );
  const args = ["test:e2e", "test:browser", "--filter=sjer.red", "--summarize"];
  let file = "";
  const result = await runBrowserTurbo(args, async (command, env) => {
    const config = command.at(-1);
    if (config === undefined) throw new Error("Missing browser config");
    expect(command.slice(0, -1)).toEqual([
      "bun",
      "x",
      "--no-install",
      "turbo",
      "run",
      ...args,
    ]);
    expect(config).toMatch(/^--root-turbo-json=/u);
    expect(config).not.toBe(reference.configArgument);
    file = configPath(config);
    for (const [key, hash] of Object.entries(reference.environment)) {
      expect(env?.[key]).toBe(hash);
    }
    expect(env?.["CI_BROWSER_TEST_JUNIT_DIR"]).toBe(
      Bun.env["CI_BROWSER_TEST_JUNIT_DIR"],
    );
    expect(env?.["CI_PLAYWRIGHT_IMAGE"]).toBe(Bun.env["CI_PLAYWRIGHT_IMAGE"]);
    const expected = await Bun.file(
      configPath(reference.configArgument),
    ).text();
    expect(await Bun.file(file).text()).toBe(expected);
    return 17;
  });
  expect(result).toBe(17);
  expect(await Bun.file(file).exists()).toBe(false);
});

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

test("each distinct Media pair and the full trio share at most two slots", () => {
  const trio = [
    "@shepherdjerred/delivery",
    "@shepherdjerred/media",
    "@shepherdjerred/tasknotes-web",
  ];
  const pairs = trio.map((omit) => trio.filter((name) => name !== omit));
  for (const group of [...pairs, trio]) {
    expect(browserTaskConcurrency("media", group)).toBe(2);
    expect(browserTaskConcurrency("media", group.toReversed())).toBe(2);
    expect(browserTaskConcurrency("media", [...group, "other"])).toBe(1);
    for (const name of group) {
      expect(browserTaskConcurrency("media", [...group, name])).toBe(1);
    }
    for (const partition of ["all", "primary", "apps"] as const) {
      expect(browserTaskConcurrency(partition, group)).toBe(1);
    }
  }
  expect(browserTaskConcurrency("media", [])).toBe(1);
  for (const name of trio) {
    expect(browserTaskConcurrency("media", [name])).toBe(1);
    expect(browserTaskConcurrency("media", [name, name])).toBe(1);
    expect(browserTaskConcurrency("media", [name, "other"])).toBe(1);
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
    "@shepherdjerred/delivery",
    "@shepherdjerred/tasknotes-web",
    "@shepherdjerred/media",
  ]);
  expect(media.targets.map(playwrightTasks)).toEqual([
    ["test:e2e", "test:browser"],
    ["test:e2e"],
    ["test:e2e"],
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

const candidate = "b".repeat(40);
const head = "c".repeat(40);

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

const mail = "packages/mail/package.json";
const lockAndManifest = ["bun.lock", mail].join("\0");
const rootInputs = ["package.json", "turbo.json"].join("\0");

function changedInputs(paths: string, owner = "@shepherdjerred/mail") {
  const git = history(paths);
  return async (argv: readonly string[]) => {
    if (argv[1] !== "show") return git(argv);
    const [ref, filename] = (argv[2] ?? "").split(":");
    const updated = ref === "HEAD";
    const dependency = updated ? "^11.0.0" : "^10.0.0";
    const tool = updated
      ? "scripts/tools/jscpd/index.ts"
      : "scripts/tools/jscpd-check.ts";
    const lock = {
      lockfileVersion: 2,
      configVersion: 1,
      workspaces: {
        "": { name: "root" },
        "packages/mail": {
          name: owner,
          dependencies: { nodemailer: dependency },
        },
      },
      packages: {
        nodemailer: [
          "nodemailer@" + dependency.slice(1),
          "",
          {},
          "sha512-" + "b".repeat(86) + "==",
        ],
      },
    };
    const files = new Map<string, unknown>([
      ["bun.lock", lock],
      ["package.json", { scripts: { jscpd: "bun " + tool } }],
      ["turbo.json", { tasks: { "//#jscpd": { inputs: [tool] } } }],
    ]);
    if (
      !filename ||
      !files.has(filename) ||
      (!updated && ref !== candidate && ref !== commit)
    ) {
      throw new Error("unexpected object");
    }
    return { exitCode: 0, stdout: JSON.stringify(files.get(filename)) };
  };
}

describe("default branch browser proof", () => {
  const env = {
    CI_CHANGED_BASE: commit,
    CI_BROWSER_BASE: candidate,
    CI_PIPELINE_EVENT: "push",
    CI_REPO_DEFAULT_BRANCH: "main",
    CI_COMMIT_BRANCH: "main",
    CI_COMMIT_SHA: head,
  };

  test("a private lock change keeps direct, indirect, synthetic, install and release consumers", async () => {
    const result = await selectionForBuild(env, changedInputs(lockAndManifest));
    const selected = result.selection.targets.map((target) => target.package);
    expect(result.base).toBe(candidate);
    expect(result.changedPaths).toEqual(["bun.lock", mail]);
    expect(result.selection.mode).toBe("selected");
    expect(selected).toEqual(
      expect.arrayContaining([
        "@shepherdjerred/mail",
        "@shepherdjerred/console-audit",
        "@shepherdjerred/media",
        "@shepherdjerred/errors",
        "@scout-for-lol/app",
        "@scout-for-lol/design-system",
        "sjer.red",
        "@shepherdjerred/docs-wiki",
      ]),
    );
    expect(selected).not.toContain("@shepherdjerred/flags");
    expect(result.selection.reasons["@scout-for-lol/app"]).toContain(
      "Scout install dependency: @shepherdjerred/mail",
    );
  });

  test("only scoped pairs can leave the release bundles as the sole targets", async () => {
    const result = await selectionForBuild(env, changedInputs(rootInputs));
    expect(result.selection.targets.map((target) => target.package)).toEqual([
      "sjer.red",
      "@shepherdjerred/docs-wiki",
    ]);
    for (const filename of [
      "package.json",
      "turbo.json",
      "bun.lock",
      rootInputs + "\0patches/other.patch",
    ]) {
      const unpaired = await selectionForBuild(env, changedInputs(filename));
      expect(unpaired.selection.mode).toBe("all");
    }
    const mismatch = await selectionForBuild(
      env,
      changedInputs(lockAndManifest, "wrong"),
    );
    expect(mismatch.selection.mode).toBe("all");
  });

  test("does not narrow a missing object, missing proof, unrecognized CI job or manual run", async () => {
    const inputs = changedInputs(lockAndManifest);
    for (const overrides of [
      { CI_BROWSER_BASE: "" },
      { CI_PIPELINE_EVENT: undefined },
      { CI_PIPELINE_EVENT: "manual", BUN_INSTALL_LOCK_MODE: "local" },
      { CI_IO_FIXED_CORPUS: "true" },
    ]) {
      const unproven = await selectionForBuild(
        { ...env, ...overrides },
        inputs,
      );
      expect(unproven.selection.mode).toBe("all");
    }
    for (const exitCode of [0, 1]) {
      const result = await selectionForBuild(env, async (argv) =>
        argv[1] === "show" ? { exitCode, stdout: "{" } : inputs(argv),
      );
      expect(result.selection.mode).toBe("all");
    }
  });

  test("local affected selection uses the committed diff without adding release bundles", async () => {
    const result = await selectionForBuild(
      { CI_CHANGED_BASE: commit, BUN_INSTALL_LOCK_MODE: "local" },
      changedInputs(lockAndManifest),
    );
    expect(result.selection.mode).toBe("selected");
    expect(result.selection.reasons["@shepherdjerred/mail"]).toBeDefined();
    expect(result.selection.reasons["sjer.red"]).toBeUndefined();
  });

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
