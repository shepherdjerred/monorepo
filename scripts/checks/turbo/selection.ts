/**
 * Loads what `check-undeclared-readers` analyses: Turbo's package graph and
 * task inputs, and verify's own rules for selecting readers.
 */

import { z } from "zod";

import { undeclaredReaderFilters } from "../../ci/undeclared-readers.ts";
import { rootScriptsInputsChanged } from "../../verify.ts";
import {
  dryRun,
  fromDirectory,
  output,
  packageTasks,
  TURBO,
  type TurboRun,
} from "./turbo-cli.ts";
import type { SelectionModel } from "./undeclared-readers.ts";

const PackageGraph = z.object({
  data: z.object({
    packages: z.object({
      items: z.array(
        z.object({
          name: z.string(),
          path: z.string(),
          allDependencies: z.object({
            items: z.array(z.object({ name: z.string() })),
          }),
        }),
      ),
    }),
  }),
});

/** Whether verify's own filters select `reader` when only `file` changes. */
export function selects(reader: string, file: string): boolean {
  const filters = undeclaredReaderFilters([file]);
  return (
    filters.includes("--filter=*") ||
    filters.includes(`--filter=${reader}`) ||
    (reader === "@shepherdjerred/root-scripts" &&
      rootScriptsInputsChanged([file]))
  );
}

/**
 * Files whose change makes Turbo's `...[base]` filter select every workspace:
 * `globalDependencies` and `turbo.json`. The root `package.json` and `bun.lock`
 * are not among them: Turbo selects the workspaces whose resolved dependencies
 * changed, and none for any other edit.
 */
export function selectsEveryWorkspace(
  run: Pick<TurboRun, "globalCacheInputs">,
): (file: string) => boolean {
  const files = new Set([
    "turbo.json",
    ...Object.keys(run.globalCacheInputs.files),
  ]);
  return (file) => files.has(file);
}

/**
 * Turbo's own package graph, which is what `--filter=...[base]` follows
 * (devDependencies included).
 */
export function loadPackageGraph(): Pick<
  SelectionModel,
  "workspaces" | "dependencies"
> {
  const { items } = PackageGraph.parse(
    JSON.parse(
      output([
        TURBO,
        "query",
        "query { packages { items { name path allDependencies { items { name } } } } }",
      ]),
    ),
  ).data.packages;
  return {
    workspaces: items.map(({ name, path: directory }) => ({
      name,
      directory: fromDirectory(directory, ""),
    })),
    dependencies: new Map(
      items.map(({ name, allDependencies }) => [
        name,
        new Set(allDependencies.items.map((dependency) => dependency.name)),
      ]),
    ),
  };
}

/**
 * What `check-undeclared-readers` needs: the package graph, and every task's
 * declared inputs with the files they match.
 */
export function loadSelection(): SelectionModel {
  const dry = dryRun(["--filter=!//"]);
  return {
    ...loadPackageGraph(),
    tasks: packageTasks(dry).map((task) => ({
      taskId: task.taskId,
      package: task.package,
      directory: fromDirectory(task.directory, ""),
      command: task.command,
      declared: task.resolvedTaskDefinition.inputs
        .filter((input) => !input.startsWith("!"))
        .map((input) => fromDirectory(task.directory, input)),
      files: Object.keys(task.inputs).map((file) =>
        fromDirectory(task.directory, file),
      ),
    })),
    isGlobal: selectsEveryWorkspace(dry),
    selects,
  };
}
