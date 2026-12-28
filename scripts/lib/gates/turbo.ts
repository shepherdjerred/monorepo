/** Installs and runs Turbo tasks in the scratch checkout. */

import { lstat, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  findPrismaSchemaFailures,
  selectSchemas,
  trackedPrismaSchemas,
} from "../../checks/prisma/check-prisma-schemas.ts";
import { rootCheckEnvironment } from "../../ci/root-check-inputs.ts";
import { run, runAllowExit } from "../run.ts";
import { CONTRACT_TESTS, failedContractTests } from "./contract-tests.ts";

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

// One task per schema so a failure on main cannot excuse a different schema.
const PRISMA_PREFIX = "prisma:";

function prismaTask(schema: string): string {
  return PRISMA_PREFIX + JSON.stringify(schema);
}

export function isPrismaTask(task: string): boolean {
  return task.startsWith(PRISMA_PREFIX);
}

export async function prismaTasks(
  tree: string,
  files: readonly string[],
): Promise<string[]> {
  const changed = new Set(selectSchemas(files));
  if (changed.size === 0) return [];
  const tracked = await trackedPrismaSchemas(tree);
  return tracked
    .filter((schema) => changed.has(schema))
    .map((schema) => prismaTask(schema));
}

async function failedPrismaTasks(
  tree: string,
  tasks: readonly string[],
): Promise<string[]> {
  const requested = new Set(tasks.filter((task) => isPrismaTask(task)));
  if (requested.size === 0) return [];
  // On the second pass a newly added schema will not exist on main. Only
  // use paths from this checkout's index, never paths decoded from task ids.
  const tracked = await trackedPrismaSchemas(tree);
  const schemas = tracked.filter((schema) => requested.has(prismaTask(schema)));
  for (const schema of schemas) {
    const info = await lstat(path.join(tree, schema));
    if (!info.isFile()) {
      throw new Error(`Expected a regular file for ${prismaTask(schema)}`);
    }
  }
  const failures = await findPrismaSchemaFailures(tree, schemas);
  const failed = new Set<string>();
  for (const failure of failures) {
    const task = prismaTask(failure.schema);
    console.error(`FAIL ${task}: ${failure.command}\n${failure.output}`);
    failed.add(task);
  }
  return [...failed];
}

export async function runTasks(
  tree: string,
  base: string,
  tasks: readonly string[],
): Promise<string[]> {
  const turboTasks = tasks.filter(
    (task) =>
      task !== READER_CHECK && !isPrismaTask(task) && !CONTRACT_TESTS.has(task),
  );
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
  failed.push(...(await failedPrismaTasks(tree, tasks)));
  failed.push(...(await failedContractTests(tree, base, tasks)));
  return failed;
}
