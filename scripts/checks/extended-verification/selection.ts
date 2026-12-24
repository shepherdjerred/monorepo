/**
 * Which extended-tier Turbo tasks a set of `turbo run test:extended` arguments
 * selects, read from Turbo's own dry run so the answer is exactly what
 * `bun run verify:extended` would execute with the same arguments.
 *
 * A task counts when its name is `test:extended` or a `test:extended:<group>`
 * script and it has a command: a workspace without extended steps has no
 * `test:extended` script (Turbo reports `<NONEXISTENT>`), and a grouped
 * workspace's bare `test:extended` is a transit task without one.
 */

import { z } from "zod";
import { run } from "../../lib/run.ts";

const NONEXISTENT = "<NONEXISTENT>";
const TURBO_DEFAULT = "$TURBO_DEFAULT$";

const DryRunSchema = z.object({
  tasks: z.array(
    z.object({
      taskId: z.string(),
      task: z.string(),
      package: z.string(),
      command: z.string(),
      directory: z.string(),
      /** Resolved input files, relative to `directory`. */
      inputs: z.record(z.string(), z.string()),
      /** Hash of the workspace's resolved lockfile packages. */
      hashOfExternalDependencies: z.string(),
      dependencies: z.array(z.string()),
      // Loose: a fingerprint covers every field of the definition.
      resolvedTaskDefinition: z.looseObject({
        dependsOn: z.array(z.string()),
        inputs: z.array(z.string()),
      }),
    }),
  ),
  globalCacheInputs: z.object({
    files: z.record(z.string(), z.string()),
    hashOfExternalDependencies: z.string(),
  }),
});

export type DryRun = z.infer<typeof DryRunSchema>;
export type DryRunTask = DryRun["tasks"][number];

export function parseDryRun(text: string): DryRun {
  return DryRunSchema.parse(JSON.parse(text));
}

function isExtendedTask(task: string): boolean {
  return task === "test:extended" || task.startsWith("test:extended:");
}

/**
 * Whether any changed file is an input of a task: one of its declared input
 * globs (negations excluded) or a global Turbo input.
 */
function touchesDeclaredInputs(
  inputs: readonly string[],
  globalFiles: ReadonlySet<string>,
  changedFiles: readonly string[],
): boolean {
  const include = inputs
    .filter((pattern) => !pattern.startsWith("!"))
    .map((pattern) => new Bun.Glob(pattern));
  const exclude = inputs
    .filter((pattern) => pattern.startsWith("!"))
    .map((pattern) => new Bun.Glob(pattern.slice(1)));
  return changedFiles.some(
    (file) =>
      globalFiles.has(file) ||
      (include.some((glob) => glob.match(file)) &&
        !exclude.some((glob) => glob.match(file))),
  );
}

/**
 * A root (`//`) task with explicit inputs and no task dependencies depends on
 * nothing but those files. Turbo's git-range filter selects the root package
 * whenever any file outside a workspace changes (an `AGENTS.md` edit), so
 * such a task is kept only when the change touches one of its inputs.
 */
function rootTaskIsUntouched(
  task: DryRunTask,
  globalFiles: ReadonlySet<string>,
  changedFiles: readonly string[],
): boolean {
  const { dependsOn, inputs } = task.resolvedTaskDefinition;
  return (
    task.package === "//" &&
    dependsOn.length === 0 &&
    inputs.length > 0 &&
    !inputs.includes(TURBO_DEFAULT) &&
    !touchesDeclaredInputs(inputs, globalFiles, changedFiles)
  );
}

/**
 * The extended tasks in a dry run, sorted. With `changedFiles`, a self-contained
 * root task whose inputs the change does not touch is left out.
 */
export function extendedTasks(
  dryRun: DryRun,
  changedFiles?: readonly string[],
): string[] {
  const globalFiles = new Set(Object.keys(dryRun.globalCacheInputs.files));
  return dryRun.tasks
    .filter(
      (task) =>
        isExtendedTask(task.task) &&
        task.command !== NONEXISTENT &&
        (changedFiles === undefined ||
          !rootTaskIsUntouched(task, globalFiles, changedFiles)),
    )
    .map((task) => task.taskId)
    .toSorted();
}

/** Turbo's dry run of `test:extended` with the given arguments. */
export async function dryRunExtended(
  repoRoot: string,
  args: readonly string[],
): Promise<DryRun> {
  const result = await run(
    [
      "bun",
      "x",
      "--no-install",
      "turbo",
      "run",
      "test:extended",
      "--dry=json",
      ...args,
    ],
    { cwd: repoRoot, capture: true, echoCapturedStdout: false },
  );
  return parseDryRun(result.stdout);
}
