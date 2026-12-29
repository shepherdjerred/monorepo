/** Installs and runs Turbo tasks in the scratch checkout. */

import { lstat, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  findPrismaSchemaFailures,
  selectSchemas,
  trackedPrismaSchemas,
} from "../../checks/prisma/check-prisma-schemas.ts";
import { newTestReads } from "../../checks/turbo/direct-test-reads.ts";
import { KNOWN_READS_FILE } from "../../checks/turbo/undeclared-readers.ts";
import { rootCheckEnvironment } from "../../ci/root-check-inputs.ts";
import { run, runAllowExit } from "../run.ts";
import {
  CONTRACT_TESTS,
  contractFailures,
  contractRuns,
} from "./contract-tests.ts";
import { fileLinter, fileLintFailures } from "./file-lint.ts";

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

/** This check gets its own Turbo inventory outside the task graph. */
export const READER_CHECK = "scripts/checks/turbo/check-undeclared-readers.ts";

/** Only registered workspaces affect the graph. Nested fixtures do not. */
export async function needsReaderCheck(
  files: readonly string[],
  directories: () => readonly string[] | Promise<readonly string[]>,
  checkout: { tree: string; base: string; head: string },
): Promise<boolean> {
  const changed = new Set<string>();
  for (const file of files) {
    if (
      file === "scripts/ci/undeclared-readers.ts" ||
      file === KNOWN_READS_FILE
    )
      return true;
    if (/^(?:turbo\.jsonc?|package\.json)$/u.test(path.posix.basename(file)))
      changed.add(path.posix.dirname(file));
  }
  if (changed.has(".")) return true;
  if (changed.size > 0) {
    const roots = await directories();
    if (roots.some((directory) => changed.has(directory))) return true;
  }
  const tests = await newTestReads(files, directories, checkout);
  return tests.size > 0;
}

export async function readerCheckFailed(
  tree: string,
  base: string,
): Promise<boolean> {
  const script = await lstat(path.join(tree, READER_CHECK));
  if (!script.isFile())
    throw new Error(`Expected a regular file for ${READER_CHECK}`);
  const { exitCode, stderr } = await runAllowExit(
    [process.execPath, "--no-install", READER_CHECK, "--check-test-inputs"],
    {
      cwd: tree,
      env: { CI_CHANGED_BASE: base },
    },
  );
  if (exitCode === 0) return false;
  // A broken inventory or checkout is not evidence against a PR. Only the
  // audit's final, positive error count can trigger a comparison with main.
  if (
    exitCode === 1 &&
    /(?:^|\n)check-undeclared-readers: FAIL \([1-9]\d*\)\.[^\r\n]*$/u.test(
      Bun.stripANSI(stderr).trimEnd(),
    )
  )
    return true;
  throw new Error(
    `Reader check exited ${String(exitCode)} without a confirmed reader failure`,
  );
}

export function isKnipTask(task: string): boolean {
  return task.startsWith("knip:");
}

function workspaceArgs(directories: string[]): string[] {
  return directories.flatMap((directory) => {
    // Knip interprets workspace selectors as globs. Only pass literal paths.
    if (
      !/^[\w.-]+(?:\/[\w.-]+)*$/u.test(directory) ||
      directory.split("/").some((part) => part === ".." || part === ".")
    ) {
      throw new Error(
        `Expected a literal workspace directory for ${directory}`,
      );
    }
    return ["--workspace", `./${directory}`];
  });
}

export function knipArgs(task: string): string[] {
  const directories = z
    .array(z.string())
    .min(1)
    .parse(JSON.parse(task.slice("knip:".length)));
  return [
    ...workspaceArgs(directories),
    "--include",
    "files,dependencies,devDependencies,subpaths",
    "--no-config-hints",
  ];
}

const KNIP_FILE = "knip-file:";
const Target = z.object({ directory: z.string(), file: z.string() });
type Target = z.infer<typeof Target>;

export function fileTask(target: Target): string {
  return KNIP_FILE + JSON.stringify(target);
}

export function fileTarget(task: string): Target | undefined {
  if (!task.startsWith(KNIP_FILE)) return undefined;
  return Target.parse(JSON.parse(task.slice(KNIP_FILE.length)));
}

export function fileArgs(directories: string[]): string[] {
  return [
    ...workspaceArgs(directories),
    "--include",
    "files",
    "--no-config-hints",
  ];
}

const Report = z.object({
  issues: z.array(
    z.object({ file: z.string().min(1), files: z.array(z.object({})).min(1) }),
  ),
});

/** One workspace scan, but compare each newly unused file separately on main. */
async function unusedFileFailures(
  tree: string,
  tasks: readonly string[],
): Promise<string[]> {
  const targets = tasks.flatMap((task) => fileTarget(task) ?? []);
  if (targets.length === 0) return [];
  const directories = [...new Set(targets.map((t) => t.directory))];
  const { exitCode, stdout } = await runAllowExit(
    [
      process.execPath,
      "x",
      "--no-install",
      "knip",
      ...fileArgs(directories),
      "--reporter",
      "json",
    ],
    { cwd: tree, capture: true, echoCapturedStdout: false },
  );
  if (exitCode !== 0 && exitCode !== 1)
    throw new Error(`Knip failed with exit code ${String(exitCode)}`);
  const { issues } = Report.parse(JSON.parse(stdout));
  if (exitCode !== (issues.length === 0 ? 0 : 1))
    throw new Error(
      `Knip exit ${String(exitCode)} does not match its unused file report`,
    );
  const unused = new Set(issues.map((issue) => issue.file));
  return targets
    .filter((target) => unused.has(target.file))
    .map((target) => fileTask(target));
}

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
      task !== READER_CHECK &&
      !isKnipTask(task) &&
      fileTarget(task) === undefined &&
      !isPrismaTask(task) &&
      fileLinter(task) === undefined &&
      !CONTRACT_TESTS.has(task),
  );
  const failed: string[] = [];
  if (turboTasks.length > 0) {
    const result = await runTurbo(tree, { base, tasks: turboTasks });
    failed.push(...result.failed);
  }
  if (tasks.includes(READER_CHECK) && (await readerCheckFailed(tree, base)))
    failed.push(READER_CHECK);
  failed.push(...(await failedPrismaTasks(tree, tasks)));
  const lint = await fileLintFailures(tree, tasks);
  failed.push(...lint.keys());
  for (const task of tasks.filter((candidate) => isKnipTask(candidate))) {
    const result = await runAllowExit(
      [process.execPath, "x", "--no-install", "knip", ...knipArgs(task)],
      { cwd: tree },
    );
    if (result.exitCode !== 0) failed.push(task);
  }
  failed.push(...(await unusedFileFailures(tree, tasks)));
  failed.push(...(await failedContractTests(tree, base, tasks)));
  return failed;
}

/** Only selected suites need the scratch checkout and a Vitest report. */
export async function failedContractTests(
  tree: string,
  base: string,
  tasks: readonly string[],
): Promise<string[]> {
  const failures: string[] = [];
  for (const { cwd, files, args } of contractRuns(tasks)) {
    const root = await realpath(tree);
    for (const file of files) {
      const info = await lstat(path.join(root, file));
      if (!info.isFile())
        throw new Error(`Expected a regular file for ${file}`);
    }
    const directory = await mkdtemp(path.join(tmpdir(), "gates-contracts-"));
    const report = path.join(directory, "results.json");
    try {
      const { exitCode } = await runAllowExit(
        [
          process.execPath,
          ...args,
          "--reporter=default",
          "--reporter=json",
          `--outputFile.json=${report}`,
        ],
        {
          cwd: path.join(root, cwd),
          // In CI mode Vitest fails on a missing snapshot instead of creating it.
          env: { CI: "true", CI_CHANGED_BASE: base },
        },
      );
      failures.push(
        ...contractFailures(
          root,
          files,
          await Bun.file(report).json(),
          exitCode,
        ),
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
  return failures;
}
