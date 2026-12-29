/**
 * Unhashed-read analysis.
 *
 * A Turbo task's hash covers its own `inputs` and, through `dependsOn`, the
 * hashes of every task it depends on. Packages narrow their build and
 * `generate` inputs so an edit to tests, docs, CI manifests or data such as
 * the version catalog does not re-run every dependent. That narrowing is sound
 * only while every task that reads a left-out file hashes it itself; otherwise
 * the task reuses a cached result after the file changed.
 *
 * This module follows the source graph from each task's entry points and
 * reports a reachable file outside the task's hash closure when the narrowing
 * is what hides it:
 *
 * - the file belongs to a package whose build, library or generator hash
 *   the task depends on, and that hash leaves the file out;
 * - the task is that package's own build, library or generator; or
 * - the file is one of `MENTIONED_FILES`, which tasks read by path, so any
 *   task that reaches it must hash it whatever it depends on.
 */

import {
  buildImportGraph,
  CATALOG,
  FLAG_USAGE,
  type ImportGraph,
  type RepositoryModel,
  type TaskSummary,
} from "./source-graph.ts";
import { reachable, taskEntries } from "./task-entries.ts";
import { ownerOf } from "./workspaces.ts";

/** The command Turbo reports for a task with no script of its own. */
const TRANSIT_COMMAND = "<NONEXISTENT>";

const DEPENDENCY_TASKS = ["build", "build:library", "generate"];

/**
 * Reviewed exceptions. Each must still apply: an entry whose source no longer
 * names the file, or whose task no longer reaches it, fails the check.
 */
export type Exemptions = {
  /** Source that names a mentioned file without opening it. */
  readonly namesWithoutReading: readonly {
    readonly source: string;
    readonly file: string;
    readonly reason: string;
  }[];
  /** A task whose command never runs the code that reaches the file. */
  readonly unreachedByCommand: readonly {
    readonly taskId: string;
    readonly file: string;
    readonly reason: string;
  }[];
};

const EXEMPTIONS: Exemptions = {
  namesWithoutReading: [
    {
      source: "packages/ops-clients/src/github.test.ts",
      file: CATALOG,
      reason: "the path is a mocked GitHub contents-API request",
    },
    ...[CATALOG, FLAG_USAGE].map((file) => ({
      source: "scripts/checks/turbo/source-graph.ts",
      file,
      reason: "this check names the files it guards",
    })),
    {
      source: "scripts/generate/flag-usage.ts",
      file: FLAG_USAGE,
      reason:
        "only its CLI entry point and check-flag-usage open the index, and only the root //#check-flag-usage task (which hashes it) runs them; tests call the pure builders",
    },
  ],
  unreachedByCommand: [
    {
      taskId: "@shepherdjerred/media#generate",
      file: CATALOG,
      reason: "scripts/generate.ts runs prisma generate and never loads e2e/",
    },
    {
      taskId: "homelab#check:talos",
      file: CATALOG,
      reason:
        "src/talos/update-image-id.ts imports only path and url; it never loads machine-config.ts",
    },
    {
      taskId: "@shepherdjerred/flags#build",
      file: FLAG_USAGE,
      reason:
        "src/client/trpc.ts reaches the server router only through `import type` from trpc-contract.ts, which vite build erases, so usage.ts never enters the bundle",
    },
    {
      taskId: "@shepherdjerred/toolkit#build",
      file: FLAG_USAGE,
      reason:
        "src/lib/flags/client.ts reaches the Flags router only through `import type` from trpc-contract.ts, which bun build erases; typecheck, lint and tests hash the index",
    },
    {
      taskId: "@shepherdjerred/delivery#build",
      file: CATALOG,
      reason:
        "src/client/trpc.ts reaches the server router only through `import type` from trpc-contract.ts, which vite build erases, so upstream-artifact.ts and catalog.json never enter the bundle; typecheck, lint and tests hash the catalog",
    },
  ],
};

type UnhashedRead = {
  readonly taskId: string;
  readonly file: string;
  /** From the task's own file that starts the chain to the unhashed file. */
  readonly chain: readonly string[];
};

type UnhashedReadReport = {
  readonly findings: readonly UnhashedRead[];
  /** Exemptions that no longer apply, as messages. */
  readonly stale: readonly string[];
};

/** Every unhashed read not exempted, in task and file order. */
export function findUnhashedReads(
  model: RepositoryModel,
  graph: ImportGraph,
  exemptions: Exemptions = EXEMPTIONS,
): UnhashedReadReport {
  const stale: string[] = [];
  const mentions = new Map(graph.mentions);
  for (const entry of exemptions.namesWithoutReading) {
    const named = mentions.get(entry.source) ?? [];
    if (named.includes(entry.file))
      mentions.set(
        entry.source,
        named.filter((file) => file !== entry.file),
      );
    else
      stale.push(
        `${entry.source} no longer names ${entry.file}; delete its namesWithoutReading exemption`,
      );
  }
  const raw = rawUnhashedReads(model, { ...graph, mentions });
  const exempted = (finding: UnhashedRead) =>
    exemptions.unreachedByCommand.some(
      (entry) => entry.taskId === finding.taskId && entry.file === finding.file,
    );
  // A run narrowed to affected packages may not include an exempted task;
  // only a task that was checked can show its exemption no longer applies.
  const checked = new Set(model.tasks.map((task) => task.taskId));
  for (const entry of exemptions.unreachedByCommand)
    if (
      checked.has(entry.taskId) &&
      !raw.some(
        (finding) =>
          finding.taskId === entry.taskId && finding.file === entry.file,
      )
    )
      stale.push(
        `${entry.taskId} no longer reaches ${entry.file}; delete its unreachedByCommand exemption`,
      );
  return { findings: raw.filter((finding) => !exempted(finding)), stale };
}

type Index = {
  readonly byId: ReadonlyMap<string, TaskSummary>;
  /** The tasks whose own inputs include each file. */
  readonly hashedBy: ReadonlyMap<string, readonly string[]>;
  readonly owners: ReadonlyMap<string, string>;
  readonly closures: Map<string, ReadonlySet<string>>;
};

function indexOf(model: RepositoryModel): Index {
  const hashedBy = new Map<string, string[]>();
  for (const task of model.tasks)
    for (const file of task.inputs) {
      const tasks = hashedBy.get(file) ?? [];
      tasks.push(task.taskId);
      hashedBy.set(file, tasks);
    }
  return {
    byId: new Map(model.tasks.map((task) => [task.taskId, task])),
    hashedBy,
    owners: new Map(
      model.files.map((file) => [file, ownerOf(model.workspaces, file)]),
    ),
    closures: new Map(),
  };
}

/** The task and every task it depends on, transitively. */
export function dependencyClosure(
  byId: ReadonlyMap<string, Pick<TaskSummary, "dependencies">>,
  taskId: string,
): ReadonlySet<string> {
  const seen = new Set<string>([taskId]);
  const stack = [taskId];
  for (let next = stack.pop(); next !== undefined; next = stack.pop())
    for (const dependency of byId.get(next)?.dependencies ?? [])
      if (!seen.has(dependency)) {
        seen.add(dependency);
        stack.push(dependency);
      }
  return seen;
}

function closureOf(index: Index, taskId: string): ReadonlySet<string> {
  const cached = index.closures.get(taskId);
  if (cached !== undefined) return cached;
  const closure = dependencyClosure(index.byId, taskId);
  index.closures.set(taskId, closure);
  return closure;
}

/** Whether a narrowed hash is what leaves this read out of the task's hash. */
function hiddenByNarrowing(
  index: Index,
  graph: ImportGraph,
  task: TaskSummary,
  file: string,
): boolean {
  const reach = closureOf(index, task.taskId);
  if ((index.hashedBy.get(file) ?? []).some((id) => reach.has(id)))
    return false;
  if (graph.mentioned.has(file)) return true;
  const owner = index.owners.get(file) ?? "//";
  return owner === task.package
    ? DEPENDENCY_TASKS.includes(task.task)
    : DEPENDENCY_TASKS.some((name) => reach.has(`${owner}#${name}`));
}

function chainTo(
  parent: ReadonlyMap<string, string | undefined>,
  file: string,
): string[] {
  const chain: string[] = [];
  for (let at: string | undefined = file; at !== undefined;) {
    chain.unshift(at);
    at = parent.get(at);
  }
  return chain;
}

/**
 * Files a build, library or generator leaves out of its own package, plus
 * mentioned files. A library that forwards to the full build is already
 * covered by that build's inputs.
 */
function narrowableFiles(
  model: RepositoryModel,
  index: Index,
  graph: ImportGraph,
): Set<string> {
  const byOwner = new Map<string, string[]>();
  for (const [file, owner] of index.owners) {
    const files = byOwner.get(owner) ?? [];
    files.push(file);
    byOwner.set(owner, files);
  }
  const narrowable = new Set(graph.mentioned);
  for (const task of model.tasks)
    if (
      DEPENDENCY_TASKS.includes(task.task) &&
      !(
        task.task === "build:library" &&
        task.dependencies.includes(`${task.package}#build`)
      )
    ) {
      const inputs = new Set(task.inputs);
      for (const file of byOwner.get(task.package) ?? [])
        if (!inputs.has(file)) narrowable.add(file);
    }
  return narrowable;
}

function rawUnhashedReads(
  model: RepositoryModel,
  graph: ImportGraph,
): UnhashedRead[] {
  const index = indexOf(model);
  const findings: UnhashedRead[] = [];
  const checked = model.tasks.filter(
    (task) =>
      task.package !== "//" && task.command !== TRANSIT_COMMAND && task.cache,
  );
  const narrowable = narrowableFiles(model, index, graph);
  const candidates = new WeakMap<
    ReadonlyMap<string, string | undefined>,
    readonly string[]
  >();
  for (const task of checked) {
    const parent = reachable(graph, taskEntries(model, task));
    let reached = candidates.get(parent);
    if (reached === undefined) {
      reached = [...parent.keys()].filter((file) => narrowable.has(file));
      candidates.set(parent, reached);
    }
    for (const file of reached)
      if (!model.isGlobal(file) && hiddenByNarrowing(index, graph, task, file))
        findings.push({
          taskId: task.taskId,
          file,
          chain: chainTo(parent, file),
        });
  }
  return findings.toSorted(
    (left, right) =>
      left.taskId.localeCompare(right.taskId) ||
      left.file.localeCompare(right.file),
  );
}

/** Only use direct runtime edges from edited tests. A cold workspace import
 * can resolve differently once its build has run. Keep the real exemptions,
 * dependency hashes and group membership, excluding local-only test tasks. */
export function directTestErrors(
  model: RepositoryModel,
  added: ReadonlyMap<string, ReadonlySet<string>>,
): string[] {
  const graph = buildImportGraph(model);
  const mentions = new Map<string, string[]>();
  const mentioned = new Set(graph.mentioned);
  const ids = new Set<string>();
  const byId = new Map(model.tasks.map((task) => [task.taskId, task]));
  for (const [source, files] of added) {
    const targets = (graph.mentions.get(source) ?? []).filter((file) =>
      files.has(file),
    );
    if (targets.length === 0) continue;
    mentions.set(source, targets);
    // Path reads need a hash even without an edge to the target's build.
    for (const target of targets) mentioned.add(target);
    const owner = ownerOf(model.workspaces, source);
    for (const id of dependencyClosure(byId, owner + "#test:ci")) {
      if (id === owner + "#test:ci" || id.startsWith(owner + "#test:ci:"))
        ids.add(id);
    }
  }
  const { findings } = findUnhashedReads(model, {
    ...graph,
    imports: new Map(),
    mentions,
    mentioned,
  });
  return findings
    .filter((f) => ids.has(f.taskId) && f.chain.length === 2)
    .map(
      (f) =>
        f.taskId +
        " reads " +
        f.file +
        " without hashing it via " +
        f.chain.join(" -> ") +
        ". Run bun run check-unhashed-reads and add the input to the owning task.",
    );
}
