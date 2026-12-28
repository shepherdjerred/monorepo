/**
 * Cargo path-dependency analysis.
 *
 * A crate that depends on another by `path` compiles that crate's sources, so a
 * task that compiles it must hash them, or a cached pass hides a break. Turbo
 * does not read `Cargo.toml`: when the other crate is outside the package's own
 * directory, only the task's declared `inputs` (or a task it depends on) can
 * bring those files into its hash.
 *
 * This module finds every such dependency, follows the path dependencies of the
 * crate it reaches, and reports each task that leaves one of them out.
 */

import path from "node:path";
import { z } from "zod";

import {
  stepRunsInTier,
  type WorkspaceTests,
} from "../../ci/test-manifest-schema.ts";
import { ownerOf, ROOT_PACKAGE, type Workspace } from "./workspaces.ts";

const Table = z
  .record(
    z.string(),
    z.union([
      z.string(),
      z.looseObject({
        package: z.string().optional(),
        optional: z.boolean().optional(),
        features: z.array(z.string()).optional(),
        path: z.string().optional(),
        workspace: z.boolean().optional(),
      }),
    ]),
  )
  .optional();
const TABLES = [
  "dependencies",
  "build-dependencies",
  "dev-dependencies",
] as const;
const Tables = {
  dependencies: Table,
  "build-dependencies": Table,
  "dev-dependencies": Table,
};
const Manifest = z.looseObject({
  ...Tables,
  features: z.record(z.string(), z.array(z.string())).optional(),
  target: z.record(z.string(), z.looseObject(Tables)).optional(),
  workspace: z
    .looseObject({
      dependencies: Table,
      members: z.array(z.string()).optional(),
      exclude: z.array(z.string()).optional(),
      package: z.looseObject({ version: z.string().optional() }).optional(),
    })
    .optional(),
  patch: z.record(z.string(), Table).optional(),
  package: z
    .looseObject({
      name: z.string().optional(),
      version: z
        .union([z.string(), z.object({ workspace: z.literal(true) })])
        .optional(),
      workspace: z.string().optional(),
    })
    .optional(),
});
export type Manifest = z.infer<typeof Manifest>;

/** Manifests by repository-relative path. */
export type Manifests = ReadonlyMap<string, Manifest>;

export function parseManifest(file: string, text: string): Manifest {
  const parsed = Manifest.safeParse(Bun.TOML.parse(text));
  if (!parsed.success) throw new Error(`${file}: ${parsed.error.message}`);
  return parsed.data;
}

type PathDependency = {
  /** The Cargo.toml that names the dependency. */
  readonly manifest: string;
  /** The table that names it, such as `target.'cfg(unix)'.dependencies`. */
  readonly table: string;
  readonly name: string;
  /** The Cargo.toml of the crate it resolves to. */
  readonly target: string;
  /**
   * Whether Cargo also compiles it for a crate that depends on this one. It
   * ignores a dependency's own dev-dependencies, `[patch]` and
   * `[workspace.dependencies]` (an inheriting table is its own entry).
   */
  readonly transitive: boolean;
};

const inDirectoryOf = (manifest: string, relative: string) =>
  path.posix.normalize(
    path.posix.join(path.posix.dirname(manifest), relative, "Cargo.toml"),
  );

/** The manifest whose `[workspace]` this crate is a member of, if any. */
export function workspaceRoot(
  manifests: Manifests,
  manifest: string,
): string | undefined {
  const named = manifests.get(manifest)?.package?.workspace;
  if (named !== undefined) return inDirectoryOf(manifest, named);
  for (let directory = path.posix.dirname(manifest); ;) {
    const candidate = path.posix.join(directory, "Cargo.toml");
    if (manifests.get(candidate)?.workspace !== undefined) return candidate;
    if (directory === ".") return undefined;
    directory = path.posix.dirname(directory);
  }
}

/** Every dependency table of a manifest, and whether dependents compile it. */
function tablesOf(
  manifest: Manifest,
): { table: string; entries: z.infer<typeof Table>; transitive: boolean }[] {
  const scopes = [
    { prefix: "", tables: manifest },
    ...Object.entries(manifest.target ?? {}).map(([target, tables]) => ({
      prefix: `target.'${target}'.`,
      tables,
    })),
  ];
  return [
    ...scopes.flatMap(({ prefix, tables }) =>
      TABLES.map((name) => ({
        table: `${prefix}${name}`,
        entries: tables[name],
        transitive: name !== "dev-dependencies",
      })),
    ),
    {
      table: "workspace.dependencies",
      entries: manifest.workspace?.dependencies,
      transitive: false,
    },
    ...Object.entries(manifest.patch ?? {}).map(([source, entries]) => ({
      table: `patch.${source}`,
      entries,
      transitive: false,
    })),
  ];
}

/** The Cargo.toml an entry's `path` names, its workspace's one included. */
function targetOf(
  manifests: Manifests,
  manifest: string,
  name: string,
  entry: NonNullable<z.infer<typeof Table>>[string],
): string | undefined {
  if (typeof entry === "string") return undefined;
  if (entry.path !== undefined) return inDirectoryOf(manifest, entry.path);
  if (entry.workspace !== true) return undefined;
  const root = workspaceRoot(manifests, manifest);
  const inherited =
    root === undefined
      ? undefined
      : manifests.get(root)?.workspace?.dependencies?.[name];
  if (root === undefined || inherited === undefined)
    throw new Error(
      `${manifest} inherits ${name}, which no [workspace.dependencies] above it declares`,
    );
  return typeof inherited === "string" || inherited.path === undefined
    ? undefined
    : inDirectoryOf(root, inherited.path);
}

/** The `path` dependencies of one manifest; throws for a path without a crate. */
function pathDependenciesOf(
  manifests: Manifests,
  manifest: string,
  parsed: Manifest,
): PathDependency[] {
  const named = tablesOf(parsed).flatMap(({ table, entries, transitive }) =>
    Object.entries(entries ?? {}).map(([name, entry]) => ({
      table,
      transitive,
      name,
      target: targetOf(manifests, manifest, name, entry),
    })),
  );
  return named.flatMap(({ target, ...entry }) => {
    if (target === undefined) return [];
    if (!manifests.has(target))
      throw new Error(
        `${manifest} [${entry.table}] ${entry.name}: its path resolves to ${target}, which is not a Cargo.toml of this repository outside sandbox/`,
      );
    return [{ manifest, target, ...entry }];
  });
}

export function cargoPathDependencies(manifests: Manifests): PathDependency[] {
  return [...manifests].flatMap(([manifest, parsed]) =>
    pathDependenciesOf(manifests, manifest, parsed),
  );
}

/** Part of what a dependency brings in, with the crate names that lead there. */
type Reached = { readonly chain: string; readonly files: readonly string[] };

type Crossing = {
  readonly dependency: PathDependency;
  /** The Turbo workspace whose crate declares the dependency. */
  readonly owner: string;
  /** What Cargo compiles for it outside that workspace. */
  readonly reached: readonly Reached[];
};

/** The crates a dependency brings in, not following the owner's own crates. */
function reachedFrom(
  start: PathDependency,
  byManifest: ReadonlyMap<string, readonly PathDependency[]>,
  isOutside: (manifest: string) => boolean,
): Map<string, string> {
  const chains = new Map([[start.target, start.name]]);
  // A Map iterates over the entries added while it is being iterated.
  for (const [manifest, chain] of chains) {
    const next = (byManifest.get(manifest) ?? []).filter(
      ({ transitive, target }) =>
        transitive && isOutside(target) && !chains.has(target),
    );
    for (const { target, name } of next)
      chains.set(target, `${chain} -> ${name}`);
  }
  return chains;
}

/**
 * Files of a crate that a crate depending on it never compiles. Its own
 * lockfile is one: Cargo uses only the lockfile of the workspace it runs in.
 * Any other file counts, so a new `build.rs` or asset must be hashed too.
 */
const NOT_COMPILED =
  /^(?:(?:tests|benches|examples)\/|(?:Cargo\.lock|package\.json|turbo\.jsonc?|ci-tests\.json|(?:README|AGENTS|CLAUDE)\.md)$)/u;

/** The files of the manifest's crate that its dependents compile. */
function compiledFiles(
  manifests: Manifests,
  manifest: string,
  files: readonly string[],
): string[] {
  const directory = `${path.posix.dirname(manifest)}/`;
  const nested = [...manifests.keys()]
    .filter((other) => other !== manifest && other.startsWith(directory))
    .map((other) => `${path.posix.dirname(other)}/`);
  return files.filter(
    (file) =>
      file.startsWith(directory) &&
      !NOT_COMPILED.test(file.slice(directory.length)) &&
      !nested.some((inner) => file.startsWith(inner)),
  );
}

/** The path dependencies that leave the Turbo workspace that declares them. */
export function crossings(
  manifests: Manifests,
  dependencies: readonly PathDependency[],
  workspaces: readonly Workspace[],
  files: readonly string[],
): Crossing[] {
  const byManifest = Map.groupBy(dependencies, ({ manifest }) => manifest);
  return dependencies.flatMap((dependency) => {
    const owner = ownerOf(workspaces, dependency.manifest);
    const isOutside = (manifest: string) =>
      ownerOf(workspaces, manifest) !== owner;
    // A crate outside every workspace has no tasks of its own; what it depends
    // on is reached from the workspaces that compile it.
    if (owner === ROOT_PACKAGE || !isOutside(dependency.target)) return [];
    const chains = reachedFrom(dependency, byManifest, isOutside);
    const reached = [...chains].flatMap(([manifest, chain]): Reached[] => {
      // A member inherits versions, lints and features from its root manifest.
      const root = workspaceRoot(manifests, manifest);
      return [
        { chain, files: compiledFiles(manifests, manifest, files) },
        ...(root !== undefined && !chains.has(root) && isOutside(root)
          ? [{ chain: `${chain} -> its Cargo workspace`, files: [root] }]
          : []),
      ];
    });
    return [{ dependency, owner, reached }];
  });
}

/** Any Cargo subcommand but `fmt`, which reads only the crate's own source. */
const COMPILES = /\bcargo\s+(?!fmt\b)/u;
const RUN_SCRIPT = /\bbun\s+(?:--\S+\s+)*run\s+(?:--\S+\s+)*([\w:.-]+)/gu;

/**
 * Whether a script compiles Rust: itself, through another script it runs, or
 * through the steps of the package's `ci-tests.json`.
 */
export function compilesRust(
  script: string,
  scripts: ReadonlyMap<string, string>,
  tests: WorkspaceTests | undefined,
  seen: ReadonlySet<string> = new Set(),
): boolean {
  if (COMPILES.test(script)) return true;
  if (script.includes("scripts/ci/run-ci-test.ts")) {
    const tier = script.includes("--tier extended") ? "extended" : "ci";
    return (tests?.steps ?? []).some(
      (step) =>
        stepRunsInTier(step, tier) &&
        (step.runner === "cargo" ||
          (step.runner === "command" && COMPILES.test(step.command.join(" ")))),
    );
  }
  return [...script.matchAll(RUN_SCRIPT)].some(([, name = ""]) => {
    const next = scripts.get(name);
    return (
      next !== undefined &&
      !seen.has(name) &&
      compilesRust(next, scripts, tests, new Set([...seen, name]))
    );
  });
}

export type CargoTask = {
  readonly taskId: string;
  readonly package: string;
  /** Whether the task's hash covers the file, its dependencies' included. */
  readonly hashes: (file: string) => boolean;
};

/** One message for each task that leaves out part of a crate it compiles. */
export function cargoPathErrors(
  found: readonly Crossing[],
  tasks: readonly CargoTask[],
): string[] {
  return found.flatMap(({ dependency, owner, reached }) => {
    const { manifest, table, name } = dependency;
    const own = tasks.filter((task) => task.package === owner);
    if (own.length === 0)
      return [
        `${manifest} [${table}] ${name}: found no cached task of ${owner} that runs cargo, so nothing shows that ${name} is hashed`,
      ];
    return own.flatMap((task) =>
      reached.flatMap(({ chain, files }) => {
        const missing = files.filter((file) => !task.hashes(file));
        const [first] = missing;
        if (first === undefined) return [];
        const more =
          missing.length === 1
            ? ""
            : ` and ${String(missing.length - 1)} more of its files`;
        const via = chain === name ? "" : ` (through ${chain})`;
        return [
          `${manifest} [${table}] ${name}${via}: ${task.taskId} compiles it without hashing ${first}${more}`,
        ];
      }),
    );
  });
}
