/**
 * Affected-selection analysis.
 *
 * CI runs the tasks of changed workspaces and of everything that depends on
 * them (`--filter=...[base]`). A task that hashes a file of a workspace it does
 * not depend on, or a file outside every workspace, is therefore not selected
 * when only that file changes: the pull request passes and the failure appears
 * on a later run.
 *
 * This module reports every declared input that has such a file, unless
 * verify's own filters select the reader. Selection works on workspaces, so a
 * read is identified by the reading workspace and the input as its `turbo.json`
 * declares it, not by task or by matched file: `packages/**\/package.json` is
 * one declaration to fix, however many workspaces it matches.
 */

import { z } from "zod";

import { ownerOf, ROOT_PACKAGE, type Workspace } from "./workspaces.ts";

export const KNOWN_READS_FILE =
  "scripts/checks/turbo/known-undeclared-reads.json";

/** The command Turbo reports for a task with no script of its own. */
const TRANSIT_COMMAND = "<NONEXISTENT>";

export type TaskInputs = {
  readonly taskId: string;
  readonly package: string;
  /** Repository-relative package directory. */
  readonly directory: string;
  readonly command: string;
  /** Repository-relative input globs, without `$TURBO_DEFAULT$` and negations. */
  readonly declared: readonly string[];
  /** Repository-relative files those inputs resolve to. */
  readonly files: readonly string[];
};

export type SelectionModel = {
  readonly workspaces: readonly Workspace[];
  readonly tasks: readonly TaskInputs[];
  /** Every workspace each workspace depends on, transitively. */
  readonly dependencies: ReadonlyMap<string, ReadonlySet<string>>;
  /** Files whose change makes Turbo select every workspace. */
  readonly isGlobal: (file: string) => boolean;
  /** Whether verify's own filters select `reader` when only `file` changes. */
  readonly selects: (reader: string, file: string) => boolean;
};

type UndeclaredRead = {
  readonly reader: string;
  /**
   * The declared glob. A nested workspace that the reader's default inputs
   * cover has no glob, so its directory (with a trailing `/`) stands for it.
   */
  readonly input: string;
  readonly tasks: readonly string[];
  readonly owners: readonly string[];
  /** One of the files that select no run of the reader. */
  readonly example: string;
};

const KnownReads = z
  .object({
    reads: z.array(
      z
        .object({
          reader: z.string().min(1),
          inputs: z.array(z.string().min(1)).min(1),
          reason: z.string().trim().min(20),
        })
        .strict(),
    ),
  })
  .strict();

export type KnownRead = { readonly reader: string; readonly input: string };

export function parseKnownReads(text: string): KnownRead[] {
  return KnownReads.parse(JSON.parse(text)).reads.flatMap(
    ({ reader, inputs }) => inputs.map((input) => ({ reader, input })),
  );
}

const keyOf = ({ reader, input }: KnownRead) => `${reader} ${input}`;

/** The files of the task that a change can touch without selecting it. */
function missedFiles(
  model: SelectionModel,
  task: TaskInputs,
): { file: string; owner: string }[] {
  const reaches = model.dependencies.get(task.package);
  if (reaches === undefined)
    throw new Error(`${task.package} is missing from Turbo's package graph`);
  return task.files
    .map((file) => ({ file, owner: ownerOf(model.workspaces, file) }))
    .filter(
      ({ file, owner }) =>
        owner !== task.package &&
        // Turbo lists the root package as a dependency of every workspace, yet
        // a change to a root file selects none of them.
        (owner === ROOT_PACKAGE || !reaches.has(owner)) &&
        !model.isGlobal(file) &&
        !model.selects(task.package, file),
    );
}

/** The inputs of the task that resolve to `file`. */
function inputsMatching(
  task: TaskInputs,
  globs: readonly { readonly input: string; readonly glob: Bun.Glob }[],
  file: string,
  ownerDirectory: string,
): string[] {
  const matching = globs
    .filter(({ glob }) => glob.match(file))
    .map(({ input }) => input);
  if (matching.length > 0) return matching;
  if (file.startsWith(`${task.directory}/`)) return [`${ownerDirectory}/`];
  throw new Error(`${task.taskId} hashes ${file}, which no input of it names`);
}

/** Every declared input whose files can change without selecting the reader. */
export function findUndeclaredReads(model: SelectionModel): UndeclaredRead[] {
  const directories = new Map(
    model.workspaces.map(({ name, directory }) => [name, directory]),
  );
  const reads = new Map<
    string,
    KnownRead & { tasks: Set<string>; owners: Set<string>; example: string }
  >();
  for (const task of model.tasks) {
    // Root tasks run in every affected run (`--filter=//`); a transit task
    // runs nothing.
    if (task.package === ROOT_PACKAGE || task.command === TRANSIT_COMMAND)
      continue;
    const missed = missedFiles(model, task);
    if (missed.length === 0) continue;
    const globs = task.declared.map((input) => ({
      input,
      glob: new Bun.Glob(input),
    }));
    for (const { file, owner } of missed)
      for (const input of inputsMatching(
        task,
        globs,
        file,
        directories.get(owner) ?? owner,
      )) {
        const read = { reader: task.package, input };
        const known = reads.get(keyOf(read)) ?? {
          ...read,
          tasks: new Set<string>(),
          owners: new Set<string>(),
          example: file,
        };
        known.tasks.add(task.taskId.slice(task.package.length + 1));
        known.owners.add(owner);
        reads.set(keyOf(read), known);
      }
  }
  return [...reads.values()]
    .map((read) => ({
      ...read,
      tasks: [...read.tasks].toSorted(),
      owners: [...read.owners].toSorted(),
    }))
    .toSorted((left, right) => keyOf(left).localeCompare(keyOf(right)));
}

function describeRead(read: UndeclaredRead): string {
  const owners = read.owners.filter((owner) => owner !== ROOT_PACKAGE);
  const others = owners.length - 1;
  const owned =
    owners[0] === undefined
      ? "which is outside every workspace"
      : `owned by ${owners[0]}${others > 0 ? ` and ${String(others)} more workspaces` : ""}, which it does not depend on`;
  return `${read.reader} (${read.tasks.join(", ")}) hashes ${read.input}, ${owned}: a change to only ${read.example} does not run it`;
}

/**
 * Errors for reads that are not on the list, and for list entries that no
 * longer apply, repeat, or were not on the change base's copy of the list.
 */
export function undeclaredReadErrors(
  reads: readonly UndeclaredRead[],
  known: readonly KnownRead[],
  knownAtBase: readonly KnownRead[] | undefined,
): string[] {
  const listed = new Set(known.map((entry) => keyOf(entry)));
  const found = new Set(reads.map((read) => keyOf(read)));
  const atBase = new Set((knownAtBase ?? known).map((entry) => keyOf(entry)));
  return [
    ...reads
      .filter((read) => !listed.has(keyOf(read)))
      .map((read) => describeRead(read)),
    ...known.flatMap((entry, index) => {
      const key = keyOf(entry);
      if (known.findIndex((other) => keyOf(other) === key) !== index)
        return [`${key} is listed twice in ${KNOWN_READS_FILE}`];
      if (!found.has(key))
        return [
          `stale: ${key} no longer misses a change; delete it from ${KNOWN_READS_FILE}`,
        ];
      return atBase.has(key)
        ? []
        : [
            `${key} is new in ${KNOWN_READS_FILE} since the change base; the list only shrinks`,
          ];
    }),
  ];
}
