/**
 * Loads what `cargo-path-inputs.ts` analyses: the repository's Cargo manifests,
 * and the cached tasks that compile Rust with the files each one hashes.
 */

import path from "node:path";
import { z } from "zod";

import { readWorkspaceTests } from "../../ci/test-manifest-schema.ts";
import {
  type CargoTask,
  compilesRust,
  type Manifests,
  parseManifest,
} from "./cargo-path-inputs.ts";
import {
  dryRun,
  fromDirectory,
  globalInputs,
  output,
  packageTasks,
  REPOSITORY,
  TURBO,
} from "./turbo-cli.ts";
import { dependencyClosure } from "./unhashed-reads.ts";

/** Every Cargo.toml outside `sandbox/`, whose projects no task builds. */
export async function readCargoManifests(
  files: readonly string[],
): Promise<Manifests> {
  const manifests = files.filter(
    (file) =>
      path.posix.basename(file) === "Cargo.toml" &&
      !file.startsWith("sandbox/"),
  );
  return new Map(
    await Promise.all(
      manifests.map(
        async (file) =>
          [
            file,
            parseManifest(
              file,
              await Bun.file(path.join(REPOSITORY, file)).text(),
            ),
          ] as const,
      ),
    ),
  );
}

const Catalogue = z.object({
  data: z.object({
    packages: z.object({
      items: z.array(
        z.object({
          name: z.string(),
          path: z.string(),
          tasks: z.object({
            items: z.array(
              z.object({
                name: z.string(),
                script: z.string().nullable(),
                // Null for a task Turbo does not cache, and for a script that
                // is not a Turbo task: neither can replay a stale pass.
                logFile: z.string().nullable(),
              }),
            ),
          }),
        }),
      ),
    }),
  }),
});

/** The cached tasks of these packages that compile Rust. */
export async function loadCargoTasks(
  packages: readonly string[],
): Promise<CargoTask[]> {
  const wanted = new Set(packages);
  const { items } = Catalogue.parse(
    JSON.parse(
      output([
        TURBO,
        "query",
        "query { packages { items { name path tasks { items { name script logFile } } } } }",
      ]),
    ),
  ).data.packages;
  const selected: { package: string; task: string }[] = [];
  for (const { name, path: directory, tasks } of items) {
    if (!wanted.has(name)) continue;
    const tests = await readWorkspaceTests(REPOSITORY, directory);
    const scripts = new Map(
      tasks.items.flatMap((task) =>
        task.script === null ? [] : [[task.name, task.script] as const],
      ),
    );
    for (const task of tasks.items)
      if (
        task.logFile !== null &&
        task.script !== null &&
        compilesRust(task.script, scripts, tests)
      )
        selected.push({ package: name, task: task.name });
  }
  if (selected.length === 0) return [];

  const run = dryRun(
    [...new Set(selected.map((entry) => `--filter=${entry.package}`))],
    [...new Set(selected.map((entry) => entry.task))],
  );
  const isGlobal = globalInputs(run);
  const byId = new Map(
    packageTasks(run).map((task) => [
      task.taskId,
      {
        dependencies: task.dependencies,
        inputs: new Set(
          Object.keys(task.inputs).map((file) =>
            fromDirectory(task.directory, file),
          ),
        ),
      },
    ]),
  );
  return selected.map(({ package: owner, task }) => {
    const taskId = `${owner}#${task}`;
    if (!byId.has(taskId))
      throw new Error(`Turbo's dry run does not list ${taskId}`);
    const closure = [...dependencyClosure(byId, taskId)];
    return {
      taskId,
      package: owner,
      hashes: (file) =>
        isGlobal(file) ||
        closure.some((id) => byId.get(id)?.inputs.has(file) === true),
    };
  });
}
