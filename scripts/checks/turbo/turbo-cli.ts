/** Runs Turbo for the checks in this directory and parses what it prints. */

import path from "node:path";
import { z } from "zod";

import { VERIFY_TASKS } from "../../verify-tasks.ts";

/** The tasks `bun run verify` runs, their codegen, and local `test`. */
export const CHECKED_TASKS = [...VERIFY_TASKS, "generate", "test"] as const;

export const REPOSITORY = path.resolve(import.meta.dir, "../../..");
export const TURBO = path.join(REPOSITORY, "node_modules/.bin/turbo");

/**
 * Root checks (`//#…`) are never checked and no package task depends on
 * them, but they carry most of a run's hashed files, so only package tasks
 * are validated and kept.
 */
const DryRun = z.object({
  globalCacheInputs: z.object({ files: z.record(z.string(), z.string()) }),
  tasks: z.array(
    z.looseObject({
      taskId: z.string(),
      package: z.string(),
      dependencies: z.array(z.string()),
    }),
  ),
});

const PackageTask = z.object({
  taskId: z.string(),
  task: z.string(),
  package: z.string(),
  directory: z.string(),
  command: z.string(),
  dependencies: z.array(z.string()),
  inputs: z.record(z.string(), z.string()),
  resolvedTaskDefinition: z.object({
    cache: z.boolean(),
    inputs: z.array(z.string()),
  }),
});

export type TurboRun = z.infer<typeof DryRun>;

/** A run's task inventory, from a dry run or a run summary. */
export function parseRun(value: unknown): TurboRun {
  return DryRun.parse(value);
}

/** The run's tasks, without root checks. */
export function packageTasks(run: TurboRun): z.infer<typeof PackageTask>[] {
  return run.tasks
    .filter((task) => task.package !== "//")
    .map((task) => PackageTask.parse(task));
}

/** `file`, given relative to a package directory, relative to the repository. */
export function fromDirectory(directory: string, file: string): string {
  return path.posix.join(
    directory.replaceAll("\\", "/"),
    file.replaceAll("\\", "/"),
  );
}

export function output(command: readonly string[]): string {
  const result = Bun.spawnSync([...command], {
    cwd: REPOSITORY,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...Bun.env, TURBO_TELEMETRY_DISABLED: "1" },
    windowsHide: true,
  });
  if (result.exitCode !== 0)
    throw new Error(
      `${command.join(" ")} exited ${String(result.exitCode)}: ${result.stderr.toString()}`,
    );
  return result.stdout.toString();
}

/**
 * A nested dry run of `tasks` (by default every checked task) in the selected
 * packages, with every task they depend on.
 */
export function dryRun(
  filters: readonly string[],
  tasks: readonly string[] = CHECKED_TASKS,
): TurboRun {
  // `--cache=local:` turns off both caches: the inventory needs no lookups.
  return parseRun(
    JSON.parse(
      output([
        TURBO,
        "run",
        ...tasks,
        ...filters,
        "--dry=json",
        "--cache=local:",
      ]),
    ),
  );
}

/** Whether a file is an input of every task. */
export function globalInputs(run: TurboRun): (file: string) => boolean {
  const global = new Set([
    "package.json",
    "turbo.json",
    "bun.lock",
    ...Object.keys(run.globalCacheInputs.files),
  ]);
  return (file) => global.has(file);
}
