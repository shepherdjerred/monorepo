/** Installs and runs Turbo tasks in the scratch checkout. */

import { readdir, rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { rootCheckEnvironment } from "../../ci/root-check-inputs.ts";
import { run, runAllowExit } from "../run.ts";

const SummarySchema = z.object({
  tasks: z.array(
    z.object({
      taskId: z.string(),
      // Turbo writes null for a task that was stopped before it exited.
      execution: z
        .object({ exitCode: z.number().int().nullable().optional() })
        .optional(),
    }),
  ),
});

/** Turbo's default is 10. The author's machine runs other work beside this. */
const CONCURRENCY = 3;

export async function install(tree: string): Promise<void> {
  await run([process.execPath, "install", "--frozen-lockfile"], {
    cwd: tree,
    capture: true,
    echoCapturedStdout: false,
  });
}

/** Requested tasks that did not pass, plus any dependency that failed. */
export function failedTasks(
  requested: readonly string[],
  summary: unknown,
): string[] {
  const codes = new Map(
    SummarySchema.parse(summary).tasks.map((task) => [
      task.taskId,
      task.execution?.exitCode,
    ]),
  );
  const broken = [...codes].filter(
    ([, code]) => typeof code === "number" && code !== 0,
  );
  const unrun = requested.filter((task) => codes.get(task) !== 0);
  return [...new Set([...broken.map(([task]) => task), ...unrun])].toSorted();
}

type TurboRun = {
  readonly base: string;
  readonly tasks: readonly string[];
  /** Pipeline variables on top of the ones every gate gets. */
  readonly env?: Readonly<Record<string, string>>;
  /** Also return what the tasks printed. */
  readonly capture?: boolean;
};

/** Runs Turbo tasks in `tree` and returns the ids of those that failed. */
export async function runTurbo(
  tree: string,
  { base, tasks, env: extra = {}, capture = false }: TurboRun,
): Promise<{ failed: string[]; output: string }> {
  const runs = path.join(tree, ".turbo", "runs");
  await rm(runs, { recursive: true, force: true });
  const env = await rootCheckEnvironment(
    {
      CI_CHANGED_BASE: base,
      // Judged like a Merge Train: a written budget row only has to stay within
      // its headroom once main is merged in.
      CI_PIPELINE_EVENT: "push",
      ...extra,
    },
    tree,
  );
  const { stdout } = await runAllowExit(
    [
      process.execPath,
      "x",
      "--no-install",
      "turbo",
      "run",
      ...tasks,
      "--continue",
      `--concurrency=${String(CONCURRENCY)}`,
      "--output-logs=errors-only",
      "--summarize",
    ],
    {
      cwd: tree,
      env: z.record(z.string(), z.string()).parse(env),
      capture,
    },
  );
  const [summary] = await readdir(runs);
  if (summary === undefined) {
    throw new Error("turbo wrote no run summary; see its output above");
  }
  return {
    failed: failedTasks(tasks, await Bun.file(path.join(runs, summary)).json()),
    output: stdout,
  };
}

/** Submit-only. This check gets its own Turbo inventory outside the task graph. */
export const READER_CHECK = "scripts/checks/turbo/check-undeclared-readers.ts";

export async function runTasks(
  tree: string,
  base: string,
  tasks: readonly string[],
): Promise<string[]> {
  const turboTasks = tasks.filter((task) => task !== READER_CHECK);
  const failed: string[] = [];
  if (turboTasks.length > 0) {
    const result = await runTurbo(tree, { base, tasks: turboTasks });
    failed.push(...result.failed);
  }
  if (tasks.includes(READER_CHECK)) {
    const result = await runAllowExit(
      [process.execPath, "--no-install", READER_CHECK],
      {
        cwd: tree,
        env: { CI_CHANGED_BASE: base },
      },
    );
    if (result.exitCode !== 0) failed.push(READER_CHECK);
  }
  return failed;
}
