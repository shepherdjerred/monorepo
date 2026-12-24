/**
 * The content an extended-tier task depends on, reduced to one hash per task.
 *
 * `verify:extended` records the fingerprint of each task it passed, computed
 * from the tree it tested; `check-extended-verification` computes the same
 * fingerprint at HEAD. Equal means nothing the task depends on differs, however
 * many times the branch was rebased in between.
 *
 * File content comes only from git objects in the given tree. Turbo's dry run
 * supplies what git cannot: the task graph, the files its globs resolve to and
 * each workspace's resolved external packages. Turbo's own task hashes are not
 * used because they include environment-variable values (NODE_ENV). A
 * fingerprint covers:
 *
 * - every file of the task's workspace, of the workspaces it depends on
 *   (transitively, through package.json or the Turbo task graph), and their
 *   resolved lockfile packages;
 * - the command and definition of every Turbo task it depends on, and the
 *   files outside those workspaces that the tasks declare as inputs;
 * - Turbo's global files, the root's resolved lockfile packages, and the root
 *   package.json and turbo.json less the parts attributed above;
 * - the shared test runner the extended steps start.
 *
 * Turbo reads the working tree, so a fingerprint is exact when the working tree
 * matches `tree`: always so for a CI checkout, and by construction in
 * `verify:extended`, which passes the working tree's own hash.
 */

import path from "node:path";
import { z } from "zod";
import {
  dryRunExtended,
  extendedTasks,
  type DryRun,
  type DryRunTask,
} from "./selection.ts";
import { readBlobs, readTree, type TreeEntries } from "./tree.ts";

const ROOT_PACKAGE = "//";
const ROOT_MANIFEST = "package.json";
const TURBO_CONFIG = "turbo.json";
const LOCKFILE = "bun.lock";
const TURBO_ROOT_PREFIX = "$TURBO_ROOT$/";

/**
 * 80 bits: a receipt guards against omission, not forgery, and a commit line
 * lists one of these per task.
 */
const FINGERPRINT_LENGTH = 20;

/**
 * Root package.json fields that reach a task another way, so an edit for an
 * unrelated workspace does not void every receipt: versions through each
 * workspace's resolved lockfile packages, `workspaces` through the dependency
 * closure, `scripts` through the command of a root task in the graph. Any other
 * field, new ones included, counts for every task.
 */
const ATTRIBUTED_MANIFEST_FIELDS: ReadonlySet<string> = new Set([
  "catalog",
  "catalogs",
  "dependencies",
  "devDependencies",
  "overrides",
  "scripts",
  "workspaces",
]);

/**
 * Dependency tasks that declare the whole lockfile but use only packages the
 * dependent workspaces resolve themselves. The Prisma engine version is in the
 * resolved packages of each workspace that generates a client, so an unrelated
 * lockfile edit cannot change what this task gives them.
 */
const LOCKFILE_ATTRIBUTED_TASKS: ReadonlySet<string> = new Set([
  "//#ensure-prisma-engines",
]);

const JsonObjectSchema = z.record(z.string(), z.unknown());
const DependenciesSchema = z.record(z.string(), z.string()).optional();
const ManifestSchema = z.object({
  dependencies: DependenciesSchema,
  devDependencies: DependenciesSchema,
  optionalDependencies: DependenciesSchema,
  peerDependencies: DependenciesSchema,
});
/** `test:ci` declares the shared runner, which `test:extended` also starts. */
const TurboConfigSchema = z.object({
  tasks: z.object({ "test:ci": z.object({ inputs: z.array(z.string()) }) }),
});

type Workspace = {
  readonly directory: string;
  readonly external: string;
  readonly dependencies: readonly string[];
};

/** Everything the fingerprints of one tree are computed from. */
type Snapshot = {
  readonly tasks: ReadonlyMap<string, DryRunTask>;
  readonly workspaces: ReadonlyMap<string, Workspace>;
  readonly rootDependencies: readonly string[];
  readonly tree: TreeEntries;
  /** Lines every task's fingerprint starts with. */
  readonly shared: readonly string[];
};

function sha256(text: string): string {
  return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}

/** JSON with object keys sorted at every level. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const object = JsonObjectSchema.safeParse(value);
  if (!object.success) return JSON.stringify(value);
  return `{${Object.keys(object.data)
    .toSorted()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(object.data[key])}`)
    .join(",")}}`;
}

function manifestPath(directory: string): string {
  return path.posix.join(directory, "package.json");
}

function workspaceDependencies(
  manifestText: string,
  names: ReadonlySet<string>,
): string[] {
  const manifest = ManifestSchema.parse(JSON.parse(manifestText));
  return [
    manifest.dependencies,
    manifest.devDependencies,
    manifest.optionalDependencies,
    manifest.peerDependencies,
  ]
    .flatMap((dependencies) => Object.keys(dependencies ?? {}))
    .filter((name) => names.has(name));
}

function reachable(
  start: readonly string[],
  next: (node: string) => readonly string[],
): string[] {
  const seen = new Set(start);
  for (const node of seen) {
    for (const neighbour of next(node)) seen.add(neighbour);
  }
  return [...seen].toSorted();
}

/**
 * One line per file. A path Turbo resolved that is not in the tree is generated
 * or ignored output of content already covered, so it has no line of its own.
 */
function fileLines(tree: TreeEntries, files: readonly string[]): string[] {
  return files
    .toSorted()
    .flatMap((file) =>
      tree.has(file) ? [`file ${file} ${tree.get(file) ?? ""}`] : [],
    );
}

function runnerFiles(turboConfig: unknown, tree: TreeEntries): string[] {
  const { inputs } = TurboConfigSchema.parse(turboConfig).tasks["test:ci"];
  return inputs
    .filter((input) => input.startsWith(TURBO_ROOT_PREFIX))
    .flatMap((input) => {
      const pattern = input.slice(TURBO_ROOT_PREFIX.length);
      const glob = new Bun.Glob(pattern);
      const files = [...tree.keys()].filter((file) => glob.match(file));
      if (files.length === 0) {
        throw new Error(`turbo.json test:ci input ${input} matches no file`);
      }
      return files;
    });
}

function withoutKeys(text: unknown, keys: ReadonlySet<string>): string {
  return canonicalJson(
    Object.fromEntries(
      Object.entries(JsonObjectSchema.parse(text)).filter(
        ([key]) => !keys.has(key),
      ),
    ),
  );
}

async function takeSnapshot(
  repoRoot: string,
  treeish: string,
  dryRun: DryRun,
): Promise<Snapshot> {
  const tree = await readTree(repoRoot, treeish);
  const byPackage = new Map(
    dryRun.tasks
      .filter((task) => task.package !== ROOT_PACKAGE)
      .map((task) => [task.package, task] as const),
  );
  const names = new Set(byPackage.keys());
  const texts = await readBlobs(repoRoot, treeish, [
    ROOT_MANIFEST,
    TURBO_CONFIG,
    ...[...byPackage.values()].map((task) => manifestPath(task.directory)),
  ]);
  const text = (file: string): string => {
    const found = texts.get(file);
    if (found === undefined) throw new Error(`${file} is not in ${treeish}`);
    return found;
  };
  const turboConfig: unknown = Bun.JSONC.parse(text(TURBO_CONFIG));
  return {
    tasks: new Map(dryRun.tasks.map((task) => [task.taskId, task])),
    workspaces: new Map(
      [...byPackage].map(([name, task]) => [
        name,
        {
          directory: task.directory,
          external: task.hashOfExternalDependencies,
          dependencies: workspaceDependencies(
            text(manifestPath(task.directory)),
            names,
          ),
        },
      ]),
    ),
    rootDependencies: workspaceDependencies(text(ROOT_MANIFEST), names),
    tree,
    shared: [
      `root-manifest ${withoutKeys(JSON.parse(text(ROOT_MANIFEST)), ATTRIBUTED_MANIFEST_FIELDS)}`,
      `turbo-config ${withoutKeys(turboConfig, new Set(["tasks"]))}`,
      `root-external ${dryRun.globalCacheInputs.hashOfExternalDependencies}`,
      ...fileLines(tree, [
        ...Object.keys(dryRun.globalCacheInputs.files),
        ...runnerFiles(turboConfig, tree),
      ]),
    ],
  };
}

function taskOf(snapshot: Snapshot, taskId: string): DryRunTask {
  const task = snapshot.tasks.get(taskId);
  if (task === undefined) {
    throw new Error(`Turbo's dry run does not contain ${taskId}`);
  }
  return task;
}

function workspaceOf(snapshot: Snapshot, name: string): Workspace {
  const workspace = snapshot.workspaces.get(name);
  if (workspace === undefined) {
    throw new Error(`Turbo's dry run has no task in workspace ${name}`);
  }
  return workspace;
}

/** Repository paths of a task's inputs, less a lockfile attributed elsewhere. */
function inputFiles(task: DryRunTask, isSubject: boolean): string[] {
  const attributed = !isSubject && LOCKFILE_ATTRIBUTED_TASKS.has(task.taskId);
  return Object.keys(task.inputs)
    .map((input) => path.posix.join(task.directory, input))
    .filter((file) => !(attributed && file === LOCKFILE));
}

/** What a task depends on, one line each, in a stable order. */
function describe(snapshot: Snapshot, taskId: string): string[] {
  const tasks = reachable(
    [taskId],
    (id) => taskOf(snapshot, id).dependencies,
  ).map((id) => taskOf(snapshot, id));
  const workspaces = reachable(
    [
      ...snapshot.rootDependencies,
      ...tasks
        .map((task) => task.package)
        .filter((name) => name !== ROOT_PACKAGE),
    ],
    (name) => workspaceOf(snapshot, name).dependencies,
  );
  const directories = workspaces.map(
    (name) => `${workspaceOf(snapshot, name).directory}/`,
  );
  const outside = tasks
    .flatMap((task) => inputFiles(task, task.taskId === taskId))
    .filter((file) => !directories.some((prefix) => file.startsWith(prefix)));
  return [
    `task ${taskId}`,
    ...snapshot.shared,
    ...tasks.map(
      (task) =>
        `definition ${task.taskId} ${canonicalJson([task.command, task.resolvedTaskDefinition])}`,
    ),
    ...workspaces.map((name) => {
      const { directory, external } = workspaceOf(snapshot, name);
      const entry = snapshot.tree.get(directory);
      if (entry === undefined) {
        throw new Error(`workspace directory ${directory} is not in the tree`);
      }
      return `workspace ${name} ${entry} ${external}`;
    }),
    ...fileLines(snapshot.tree, [...new Set(outside)]),
  ];
}

/** The fingerprint of every extended task in `treeish`, by task id. */
export async function fingerprintTasks(
  repoRoot: string,
  treeish: string,
  dryRun: DryRun,
): Promise<Map<string, string>> {
  const snapshot = await takeSnapshot(repoRoot, treeish, dryRun);
  return new Map(
    extendedTasks(dryRun).map((taskId) => [
      taskId,
      sha256(describe(snapshot, taskId).join("\n")).slice(
        0,
        FINGERPRINT_LENGTH,
      ),
    ]),
  );
}

/** `fingerprintTasks` over Turbo's unfiltered graph of the checkout. */
export async function extendedFingerprints(
  repoRoot: string,
  treeish: string,
): Promise<Map<string, string>> {
  return fingerprintTasks(
    repoRoot,
    treeish,
    await dryRunExtended(repoRoot, []),
  );
}
