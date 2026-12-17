#!/usr/bin/env bun

import { tmpdir } from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { asRecord } from "../../../scripts/lib/json.ts";
import {
  allPlaywrightTargets,
  PLAYWRIGHT_TARGETS,
  additionalPlaywrightInstallFilters,
  playwrightReportFilename,
  playwrightTasks,
  selectPlaywrightTargets,
  type PlaywrightSelection,
  type PlaywrightTask,
} from "./playwright-targets.ts";
import { ensureAncestor } from "../selectors/ensure-ancestor.ts";
import {
  parsePlaywrightPartition,
  partitionPlaywrightSelection,
  type PlaywrightPartition,
} from "./playwright-partition.ts";

const REPORT_PATH = "playwright-selection-report.json";

type TaskCache = Record<string, string>;

async function run(
  command: readonly string[],
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): Promise<number> {
  const child = Bun.spawn([...command], {
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    env,
  });
  return child.exited;
}

export type BunInstallMode = "local" | "shared";

export function resolveBunInstallMode(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
): BunInstallMode {
  const mode = env["BUN_INSTALL_LOCK_MODE"]?.trim();
  if (mode === "shared") {
    if (platform === "win32") {
      throw new Error(
        "BUN_INSTALL_LOCK_MODE=shared requires Linux flock and is not supported on win32",
      );
    }
    return "shared";
  }
  if (
    mode === "local" ||
    (platform === "win32" && (mode === undefined || mode === ""))
  ) {
    return "local";
  }
  throw new Error(
    `BUN_INSTALL_LOCK_MODE must be shared or local, got ${mode ?? "(unset)"}`,
  );
}

export function bunInstallBackendArgs(
  env: Readonly<Record<string, string | undefined>>,
): string[] {
  const backend = env["CI_BUN_INSTALL_BACKEND"]?.trim();
  if (backend === undefined || backend === "") return [];
  if (backend === "copyfile") return ["--backend=copyfile"];
  throw new Error(`Unsupported CI Bun install backend: ${backend}`);
}

export function buildLocalInstallEnv(
  env: Readonly<Record<string, string | undefined>>,
  ephemeralXdgCacheHome: string,
): Record<string, string | undefined> {
  const priorXdgCacheHome = env["XDG_CACHE_HOME"]?.trim();
  const bunInstallCacheDir = env["BUN_INSTALL_CACHE_DIR"]?.trim();
  const bunInstall = env["BUN_INSTALL"]?.trim();
  const hasBunInstallCacheDir =
    bunInstallCacheDir !== undefined && bunInstallCacheDir !== "";
  const hasBunInstall = bunInstall !== undefined && bunInstall !== "";
  const hasPriorXdg =
    priorXdgCacheHome !== undefined && priorXdgCacheHome !== "";
  const nextEnv: Record<string, string | undefined> = {
    ...env,
    XDG_CACHE_HOME: ephemeralXdgCacheHome,
  };
  if (!hasBunInstallCacheDir && !hasBunInstall && hasPriorXdg) {
    nextEnv["BUN_INSTALL_CACHE_DIR"] = path.join(
      priorXdgCacheHome,
      ".bun",
      "install",
      "cache",
    );
  }
  return nextEnv;
}

export type RunPlaywrightInstallDeps = {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly tmpRoot?: string;
  readonly mkdtempFn?: (prefix: string) => Promise<string>;
  readonly rmFn?: (dir: string) => Promise<void>;
  readonly spawnFn?: (
    command: readonly string[],
    env: Readonly<Record<string, string | undefined>>,
  ) => Promise<number>;
  readonly logFn?: (line: string) => void;
  readonly nowFn?: () => number;
};

export async function runPlaywrightInstall(
  installFilters: ReadonlySet<string>,
  deps: RunPlaywrightInstallDeps = {},
): Promise<number> {
  const env = deps.env ?? Bun.env;
  const platform = deps.platform ?? process.platform;
  const spawnFn = deps.spawnFn ?? run;
  const baseArgs = [
    "--frozen-lockfile",
    ...[...installFilters].flatMap((name) => ["--filter", name]),
  ];

  const mode = resolveBunInstallMode(env, platform);
  if (mode === "shared") {
    return spawnFn(["ci/scripts/bun-install.sh", ...baseArgs], env);
  }

  const cacheLockFile = env["BUN_CACHE_LOCK_FILE"]?.trim();
  if (cacheLockFile !== undefined && cacheLockFile !== "") {
    throw new Error("local Bun installs must not inherit BUN_CACHE_LOCK_FILE");
  }

  const backendArgs = bunInstallBackendArgs(env);
  const mkdtempFn = deps.mkdtempFn ?? ((prefix: string) => mkdtemp(prefix));
  const rmFn =
    deps.rmFn ?? ((dir: string) => rm(dir, { recursive: true, force: true }));
  const logFn = deps.logFn ?? console.log;
  const nowFn = deps.nowFn ?? Date.now;
  const tmpRoot = deps.tmpRoot ?? tmpdir();

  const startedMs = nowFn();
  const ephemeralXdgCacheHome = await mkdtempFn(
    path.join(tmpRoot, "bun-install-xdg-"),
  );
  const installEnv = buildLocalInstallEnv(env, ephemeralXdgCacheHome);
  let exitCode = 1;
  try {
    exitCode = await spawnFn(
      ["bun", "install", ...baseArgs, ...backendArgs],
      installEnv,
    );
    return exitCode;
  } finally {
    await rmFn(ephemeralXdgCacheHome);
    const elapsedSeconds = Math.max(
      0,
      Math.floor((nowFn() - startedMs) / 1000),
    );
    logFn(
      `CI_INSTALL_DIAGNOSTIC ${JSON.stringify({
        schemaVersion: 1,
        elapsedSeconds,
        exitCode,
      })}`,
    );
  }
}

async function executeGit(
  command: readonly string[],
): Promise<{ readonly exitCode: number; readonly stdout: string }> {
  const child = Bun.spawn([...command], {
    stdout: "pipe",
    stderr: "inherit",
    env: Bun.env,
  });
  const stdout = await new Response(child.stdout).text();
  return { exitCode: await child.exited, stdout };
}

export async function resolvePlaywrightBase(
  base: string,
  execute = executeGit,
  event = Bun.env["CI_PIPELINE_EVENT"],
): Promise<string | null> {
  const valid = await ensureAncestor(
    base,
    "HEAD",
    execute,
    event === "push" || event === "manual",
  );
  if (!valid) return null;
  const resolved = await execute([
    "git",
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${base}^{commit}`,
  ]);
  const commit = resolved.stdout.trim();
  if (resolved.exitCode !== 0 || !/^[a-f\d]{40}$/u.test(commit)) return null;
  // A movable ref may have changed after the first ancestry check.
  return (await ensureAncestor(commit, "HEAD", execute, false)) ? commit : null;
}

async function changedPaths(base: string): Promise<string[]> {
  const child = Bun.spawn(
    ["git", "diff", "--no-renames", "--name-only", base, "HEAD"],
    { stdout: "pipe", stderr: "inherit", env: Bun.env },
  );
  const output = await new Response(child.stdout).text();
  if ((await child.exited) !== 0) throw new Error("git diff failed");
  return output
    .split("\n")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
}

async function selectionForBuild(): Promise<{
  readonly base: string | null;
  readonly changedPaths: readonly string[];
  readonly selection: PlaywrightSelection;
}> {
  if (Bun.env["CI_IO_FIXED_CORPUS"] === "true") {
    return {
      base: null,
      changedPaths: [],
      selection: allPlaywrightTargets("fixed CI I/O corpus requested"),
    };
  }
  const requestedBase = Bun.env["CI_CHANGED_BASE"]?.trim();
  const base =
    requestedBase === undefined || requestedBase === ""
      ? null
      : await resolvePlaywrightBase(requestedBase);
  if (base === null) {
    return {
      base: null,
      changedPaths: [],
      selection: allPlaywrightTargets(
        "changed-file base unavailable or invalid (fail-open)",
      ),
    };
  }
  const paths = await changedPaths(base);
  try {
    return {
      base,
      changedPaths: paths,
      selection: await selectPlaywrightTargets(paths),
    };
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      base,
      changedPaths: paths,
      selection: allPlaywrightTargets(`browser selector failed: ${reason}`),
    };
  }
}

async function playwrightTurboSummary(): Promise<Record<string, unknown>> {
  const directory = ".turbo/runs";
  const files = [...new Bun.Glob("*.json").scanSync(directory)];
  if (files.length !== 1) {
    throw new Error(
      `expected one Playwright Turbo summary, found ${files.length.toString()}`,
    );
  }
  const summary = files[0];
  if (summary === undefined)
    throw new Error("Playwright Turbo summary is missing");
  const raw: unknown = await Bun.file(path.join(directory, summary)).json();
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new TypeError("Playwright Turbo summary must be an object");
  }
  return Object.fromEntries(Object.entries(raw));
}

function readTaskCacheEntry(
  raw: unknown,
  selectedTasks: ReadonlyMap<string, readonly PlaywrightTask[]>,
): readonly [string, string] | null {
  const task = asRecord(raw);
  if (task === null) return null;
  const packageName = task["package"];
  const taskName = task["task"];
  if (typeof packageName !== "string" || typeof taskName !== "string") {
    return null;
  }
  const allowed = selectedTasks.get(packageName);
  if (
    allowed === undefined ||
    !allowed.some((candidate) => candidate === taskName)
  ) {
    return null;
  }
  const cache = asRecord(task["cache"]);
  const status = cache?.["status"];
  return [
    `${packageName}#${taskName}`,
    typeof status === "string" ? status : "UNKNOWN",
  ];
}

function aggregatePackageCache(
  selectedTasks: ReadonlyMap<string, readonly PlaywrightTask[]>,
  byTaskKey: TaskCache,
): TaskCache {
  const byPackage: TaskCache = {};
  for (const [packageName, taskList] of selectedTasks) {
    const statuses = taskList.map((taskName) => {
      const status = byTaskKey[`${packageName}#${taskName}`];
      if (status === undefined) {
        throw new Error(`Turbo did not report ${packageName}#${taskName}`);
      }
      return status;
    });
    byPackage[packageName] = statuses.every((status) => status === "HIT")
      ? "HIT"
      : (statuses.find((status) => status !== "HIT") ?? "UNKNOWN");
  }
  return byPackage;
}

async function taskCacheStatuses(
  selectedTasks: ReadonlyMap<string, readonly PlaywrightTask[]>,
): Promise<{
  readonly byPackage: TaskCache;
  readonly byTaskKey: TaskCache;
}> {
  const summary = await playwrightTurboSummary();
  const tasks = summary["tasks"];
  if (!Array.isArray(tasks)) {
    throw new TypeError("Playwright Turbo summary tasks must be an array");
  }
  const byTaskKey: TaskCache = {};
  for (const raw of tasks) {
    const entry = readTaskCacheEntry(raw, selectedTasks);
    if (entry !== null) {
      byTaskKey[entry[0]] = entry[1];
    }
  }
  return {
    byPackage: aggregatePackageCache(selectedTasks, byTaskKey),
    byTaskKey,
  };
}

async function installPlaywrightDependencies(
  selectedPackages: readonly string[],
): Promise<number> {
  const installFilters = new Set([
    "@shepherdjerred/monorepo",
    "@shepherdjerred/root-scripts",
    ...selectedPackages,
    ...additionalPlaywrightInstallFilters(selectedPackages),
  ]);
  if (selectedPackages.some((name) => name.startsWith("@scout-for-lol/"))) {
    installFilters.add("scout-for-lol");
  }
  return runPlaywrightInstall(installFilters);
}

async function assertExecutedBrowserReports(
  selectedTasks: ReadonlyMap<string, readonly PlaywrightTask[]>,
  byTaskKey: TaskCache,
): Promise<void> {
  for (const target of PLAYWRIGHT_TARGETS) {
    const tasks = selectedTasks.get(target.package);
    if (tasks === undefined) continue;
    for (const task of tasks) {
      if (byTaskKey[`${target.package}#${task}`] === "HIT") continue;
      const filename = playwrightReportFilename(task);
      const report = `.ci-reports/junit/${target.reportDirectory}/${filename}`;
      if (!(await Bun.file(report).exists()) || Bun.file(report).size === 0) {
        throw new Error(
          `${target.package} (${task}) executed without a non-empty JUnit report (${filename})`,
        );
      }
    }
  }
}

async function writeReport(options: {
  readonly partition: PlaywrightPartition;
  readonly base: string | null;
  readonly changedPaths: readonly string[];
  readonly selection: PlaywrightSelection;
  readonly cache?: TaskCache;
}): Promise<void> {
  await Bun.write(
    REPORT_PATH,
    `${JSON.stringify(
      {
        version: 1,
        partition: options.partition,
        base: options.base,
        changedPaths: options.changedPaths,
        mode: options.selection.mode,
        globalReason: options.selection.globalReason,
        targets: options.selection.targets.map((target) => ({
          package: target.package,
          reasons: options.selection.reasons[target.package] ?? [],
          cache: options.cache?.[target.package] ?? "NOT_RUN",
        })),
      },
      null,
      2,
    )}\n`,
  );
}

async function main(args: readonly string[]): Promise<number> {
  const partition = parsePlaywrightPartition(args);
  const build = await selectionForBuild();
  const context = {
    ...build,
    partition,
    selection: partitionPlaywrightSelection(build.selection, partition),
  };
  await writeReport(context);
  const selectedPackages = context.selection.targets.map(
    (target) => target.package,
  );
  console.log(`Browser E2E targets: ${selectedPackages.join(", ")}`);
  await rm(".ci-reports", { recursive: true, force: true });

  const installStatus = await installPlaywrightDependencies(selectedPackages);
  if (installStatus !== 0) return installStatus;

  // The root scripts also publish the selection/timing record on an empty
  // selection. Install their declared dependencies before that cleanup runs.
  if (selectedPackages.length === 0) {
    console.log("Browser E2E: no affected targets");
    return 0;
  }

  if (selectedPackages.includes("sjer.red")) {
    const sjerStatus = await run([
      "bun",
      "x",
      "--no-install",
      "turbo",
      "run",
      "build",
      "lint",
      "test",
      "--filter=sjer.red",
      "--concurrency=2",
    ]);
    if (sjerStatus !== 0) return sjerStatus;
  }

  await rm(".turbo/runs", { recursive: true, force: true });
  // Vitest browser-mode suites write their JUnit report here themselves.
  Bun.env["CI_BROWSER_TEST_JUNIT_DIR"] = path.resolve(".ci-reports", "junit");
  const selectedTasks = new Map(
    context.selection.targets.map((target) => [
      target.package,
      playwrightTasks(target),
    ]),
  );
  // One Turbo run covers both tasks; packages with both (e.g. alert-dashboard)
  // write separate playwright.xml and vitest-browser.xml reports.
  const e2eStatus = await run([
    "bun",
    "x",
    "--no-install",
    "turbo",
    "run",
    "test:e2e",
    "test:browser",
    ...selectedPackages.map((name) => `--filter=${name}`),
    // Browser suites can each start Chromium workers; avoid cross-package
    // startup contention while preserving each suite's own worker settings.
    "--concurrency=1",
    "--summarize",
  ]);
  if (e2eStatus !== 0) return e2eStatus;

  const { byPackage: cache, byTaskKey } =
    await taskCacheStatuses(selectedTasks);
  await assertExecutedBrowserReports(selectedTasks, byTaskKey);
  await writeReport({ ...context, cache });

  for (const command of [
    ["bun", "--no-install", "scripts/ci/namespace-playwright-reports.ts"],
    ["bun", "--no-install", "scripts/ci/write-ci-report-index.ts"],
  ]) {
    const status = await run(command);
    if (status !== 0) return status;
  }
  return 0;
}

if (import.meta.main) process.exitCode = await main(Bun.argv.slice(2));
