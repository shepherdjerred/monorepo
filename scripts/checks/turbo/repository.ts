/**
 * Loads the repository for `check-unhashed-reads`: its files, workspaces and
 * source text (cheap), and separately the Turbo task inventory, which takes a
 * nested `turbo run --dry=json` and so runs only when the check executes.
 */

import path from "node:path";
import { z } from "zod";

import { VERIFY_TASKS } from "../../verify-tasks.ts";
import { openScanCache } from "./scan-cache.ts";
import {
  BARE_SPECIFIER,
  CONFIGURATION,
  ownerOf,
  type RepositoryModel,
  scanKind,
  scanSource,
  type SourceScan,
  type TaskSummary,
  type Workspace,
} from "./source-graph.ts";

/** The tasks `bun run verify` runs, their codegen, and local `test`. */
const CHECKED_TASKS = [...VERIFY_TASKS, "generate", "test"] as const;

const REPOSITORY = path.resolve(import.meta.dir, "../../..");
const TURBO = path.join(REPOSITORY, "node_modules/.bin/turbo");
/** Files the analysis reads: source it scans and configuration it parses. */
const SOURCE =
  /\.(?:[cm]?[jt]sx?|astro|vue|svelte|mdx|py|sh|bash|go|rs|java|kts?|swift|cs|rb|php)$/u;

/**
 * Root checks (`//#…`) are never checked and no package task depends on
 * them, but they carry most of a run's hashed files, so only package tasks
 * are validated and kept.
 */
const DryRun = z.object({
  globalCacheInputs: z.object({ files: z.record(z.string(), z.string()) }),
  tasks: z.array(
    z.looseObject({
      taskId: z.string(),
      package: z.string(),
      dependencies: z.array(z.string()),
    }),
  ),
});
const PackageTask = z.object({
  taskId: z.string(),
  task: z.string(),
  package: z.string(),
  directory: z.string(),
  command: z.string(),
  dependencies: z.array(z.string()),
  inputs: z.record(z.string(), z.string()),
  resolvedTaskDefinition: z.object({ cache: z.boolean() }),
});
const Workspaces = z.object({
  packages: z.object({
    items: z.array(z.object({ name: z.string(), path: z.string() })),
  }),
});
const Manifest = z.object({
  scripts: z.record(z.string(), z.string()).optional(),
});

function output(command: readonly string[]): string {
  const result = Bun.spawnSync([...command], {
    cwd: REPOSITORY,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...Bun.env, TURBO_TELEMETRY_DISABLED: "1" },
    windowsHide: true,
  });
  if (result.exitCode !== 0)
    throw new Error(
      `${command.join(" ")} exited ${String(result.exitCode)}: ${result.stderr.toString()}`,
    );
  return result.stdout.toString();
}

async function readTexts(
  files: readonly string[],
): Promise<Map<string, string>> {
  const texts = new Map<string, string>();
  const wanted = files.filter(
    (file) => SOURCE.test(file) || CONFIGURATION.test(file),
  );
  for (let start = 0; start < wanted.length; start += 512)
    await Promise.all(
      wanted.slice(start, start + 512).map(async (file) => {
        const handle = Bun.file(path.join(REPOSITORY, file));
        // A tracked symlink to a directory, or a deleted file, has no text.
        if (await handle.exists()) texts.set(file, await handle.text());
      }),
    );
  return texts;
}

/** Bun's resolution of a specifier from a directory: none or one file. */
function resolutionFrom(specifier: string, from: string): string[] {
  try {
    return [Bun.resolveSync(specifier, from)];
  } catch {
    return [];
  }
}

/**
 * A workspace or `#` specifier, resolved by Bun (which returns real paths).
 * An import of a workspace the importer does not declare still names that
 * workspace's file, so it is retried from the workspace itself.
 */
function resolver(
  workspaces: readonly Workspace[],
): (specifier: string, fromFile: string) => string | undefined {
  const directories = new Map(
    workspaces.map((workspace) => [workspace.name, workspace.directory]),
  );
  const resolveFrom = (specifier: string, fromFile: string) => {
    const self = directories.get(BARE_SPECIFIER.exec(specifier)?.[0] ?? "");
    const [resolved] = [
      path.dirname(path.join(REPOSITORY, fromFile)),
      ...(self === undefined ? [] : [path.join(REPOSITORY, self)]),
    ].flatMap((from) => resolutionFrom(specifier, from));
    const relative =
      resolved === undefined ? ".." : path.relative(REPOSITORY, resolved);
    return relative.startsWith("..") ||
      relative.split(path.sep).includes("node_modules")
      ? undefined
      : relative.split(path.sep).join("/");
  };
  // A workspace specifier resolves to the same file from any importer; a `#`
  // import depends on the importing workspace's package.json.
  const resolutions = new Map<string, string | undefined>();
  return (specifier, fromFile) => {
    const key = specifier.startsWith("#")
      ? `${ownerOf(workspaces, fromFile)}\0${specifier}`
      : specifier;
    if (!resolutions.has(key))
      resolutions.set(key, resolveFrom(specifier, fromFile));
    return resolutions.get(key);
  };
}

function listed(args: readonly string[]): string[] {
  // The fsmonitor daemon adds a round trip per call and answers nothing a
  // full index scan of this size does not (FM-467).
  return output([
    "git",
    "-c",
    "core.fsmonitor=false",
    "ls-files",
    "-z",
    ...args,
  ])
    .split("\0")
    .filter((entry) => entry !== "");
}

/**
 * The files Turbo can hash (tracked and present, or untracked and not
 * ignored), with the index blob of each tracked file whose working copy
 * matches it.
 */
function repositoryFiles(): { files: string[]; blobs: Map<string, string> } {
  // `-t` tags a deleted file "R" and a modified one "C".
  const changed = listed(["-t", "--deleted", "--modified"]);
  const deleted = new Set(
    changed
      .filter((entry) => entry.startsWith("R "))
      .map((entry) => entry.slice(2)),
  );
  const dirty = new Set(changed.map((entry) => entry.slice(2)));
  const tracked: string[] = [];
  const blobs = new Map<string, string>();
  for (const entry of listed(["--stage"])) {
    const [metadata = "", file = ""] = entry.split("\t");
    const blob = metadata.split(" ")[1];
    if (deleted.has(file)) continue;
    tracked.push(file);
    if (blob !== undefined && !dirty.has(file)) blobs.set(file, blob);
  }
  const files = [
    ...new Set([...tracked, ...listed(["--others", "--exclude-standard"])]),
  ];
  return { files, blobs };
}

/** Scans of every source file, from the cache where its blob is known. */
async function scanFiles(
  files: readonly string[],
  blobs: ReadonlyMap<string, string>,
  environment: Readonly<Record<string, string | undefined>>,
): Promise<{ scans: Map<string, SourceScan>; texts: Map<string, string> }> {
  const cache = await openScanCache(REPOSITORY, environment);
  const keys = new Map<string, string>();
  const scans = new Map<string, SourceScan>();
  const unread: string[] = [];
  for (const file of files) {
    const kind = scanKind(file);
    const blob = blobs.get(file);
    if (kind !== undefined && blob !== undefined)
      keys.set(file, `${kind}:${blob}`);
    const cached = cache.get(keys.get(file) ?? "");
    if (cached !== undefined) scans.set(file, cached);
    else if (kind !== undefined || CONFIGURATION.test(file)) unread.push(file);
  }
  const texts = await readTexts([
    ...unread,
    ...files.filter((file) => CONFIGURATION.test(file) && scans.has(file)),
  ]);
  for (const file of unread) {
    const text = texts.get(file);
    if (text === undefined || scanKind(file) === undefined) continue;
    const scan = scanSource(file, text);
    scans.set(file, scan);
    const key = keys.get(file);
    if (key !== undefined) cache.set(key, scan);
  }
  await cache.publish(new Set(keys.values()));
  return { scans, texts };
}

/** The repository without its task inventory: enough for the source graph. */
export async function loadSources(
  environment: Readonly<Record<string, string | undefined>> = Bun.env,
): Promise<RepositoryModel> {
  const { files, blobs } = repositoryFiles();
  const workspaces = Workspaces.parse(
    JSON.parse(output([TURBO, "ls", "--output=json"])),
  ).packages.items.map((item) => ({ name: item.name, directory: item.path }));
  const { scans, texts } = await scanFiles(files, blobs, environment);
  const directories = new Map(
    workspaces.map((workspace) => [workspace.name, workspace.directory]),
  );
  return {
    files,
    workspaces,
    tasks: [],
    isGlobal: () => false,
    read: (file) => texts.get(file),
    scan: (file) => scans.get(file),
    resolve: resolver(workspaces),
    packageScripts: (workspace) => {
      const directory = directories.get(workspace);
      const text =
        directory === undefined
          ? undefined
          : texts.get(path.posix.join(directory, "package.json"));
      return text === undefined
        ? {}
        : (Manifest.parse(JSON.parse(text)).scripts ?? {});
    },
  };
}

/**
 * A Turbo run summary without its root checks' task objects, which hold most
 * of its bytes (each hashes much of the repository) and are never checked.
 * Turbo pretty-prints the summary: each task is a `    {` … `    }` block
 * inside `  "tasks": [` … `  ]`, its taskId first. The bytes are searched
 * without decoding, so a root check's task is never turned into text. Without
 * that layout the whole file is parsed, which yields the same tasks.
 */
async function readRunSummary(file: string): Promise<unknown> {
  const bytes = Buffer.from(await Bun.file(file).arrayBuffer());
  const whole = () => JSON.parse(bytes.toString("utf8")) as unknown;
  const open = bytes.indexOf('\n  "tasks": [\n');
  const close = open === -1 ? -1 : bytes.indexOf("\n  ]", open);
  if (close === -1) return whole();
  const rootTask = Buffer.from('\n    {\n      "taskId": "//#');
  const tasks: unknown[] = [];
  for (
    let start = bytes.indexOf("\n    {\n", open);
    start !== -1 && start < close;
    start = bytes.indexOf("\n    {\n", start + 1)
  ) {
    const end = bytes.indexOf("\n    }", start);
    if (end === -1 || end > close) return whole();
    if (!bytes.subarray(start, start + rootTask.length).equals(rootTask))
      tasks.push(JSON.parse(bytes.toString("utf8", start + 1, end + 6)));
  }
  const header = z
    .looseObject({})
    .parse(
      JSON.parse(
        `${bytes.toString("utf8", 0, open)}\n  "tasks": []${bytes.toString("utf8", close + 4)}`,
      ),
    );
  return { ...header, tasks };
}

/**
 * A nested dry run of `tasks` (by default every checked task) in the selected
 * packages, with every task they depend on.
 */
function dryRun(
  filters: readonly string[],
  tasks: readonly string[] = CHECKED_TASKS,
): z.infer<typeof DryRun> {
  // `--cache=local:` turns off both caches: the inventory needs no lookups.
  return DryRun.parse(
    JSON.parse(
      output([
        TURBO,
        "run",
        ...tasks,
        ...filters,
        "--dry=json",
        "--cache=local:",
      ]),
    ),
  );
}

/** `run` plus the tasks of `extra` it does not already list. */
function merged(
  run: z.infer<typeof DryRun>,
  extra: z.infer<typeof DryRun>,
): z.infer<typeof DryRun> {
  const seen = new Set(run.tasks.map((task) => task.taskId));
  return {
    globalCacheInputs: run.globalCacheInputs,
    tasks: [
      ...run.tasks,
      ...extra.tasks.filter((task) => !seen.has(task.taskId)),
    ],
  };
}

/** Dependencies of the inventory's tasks that it does not list. */
function unlisted(run: z.infer<typeof DryRun>): string[] {
  const seen = new Set(run.tasks.map((task) => task.taskId));
  return [
    ...new Set(
      run.tasks.flatMap((task) =>
        task.dependencies.filter((dependency) => !seen.has(dependency)),
      ),
    ),
  ];
}

/**
 * A finished run's summary leaves out its transit tasks: those with no script,
 * such as a package's `generate` that only orders its dependencies. Turbo
 * still hashes their inputs into every dependent's hash, so a dry run of
 * exactly those tasks (and what they depend on) puts them back, as the nested
 * dry run already lists them.
 */
function withTransitTasks(run: z.infer<typeof DryRun>): z.infer<typeof DryRun> {
  const missing = unlisted(run);
  return missing.length === 0 ? run : merged(run, dryRun([], missing));
}

/** Workspaces a change since `base` can affect, as verify selects them. */
function affectedWorkspaces(
  sources: RepositoryModel,
  base: string | undefined,
): string[] {
  return base === undefined
    ? sources.workspaces.map((workspace) => workspace.name)
    : Workspaces.parse(
        JSON.parse(
          output([TURBO, "ls", `--filter=...[${base}]`, "--output=json"]),
        ),
      ).packages.items.map((item) => item.name);
}

/**
 * The run's inventory with its transit tasks, plus a dry run of any affected
 * workspace with checked scripts that the run left out (CI verify excludes a
 * few site packages that other lanes build), so every task whose verdict can
 * change is checked.
 */
function runInventory(
  sources: RepositoryModel,
  run: z.infer<typeof DryRun>,
  base: string | undefined,
): z.infer<typeof DryRun> {
  const present = new Set(run.tasks.map((task) => task.package));
  const missing = affectedWorkspaces(sources, base).filter(
    (name) =>
      !present.has(name) &&
      Object.keys(sources.packageScripts(name)).some((script) =>
        CHECKED_TASKS.some((task) => task === script),
      ),
  );
  return withTransitTasks(
    missing.length === 0
      ? run
      : merged(run, dryRun(missing.map((name) => `--filter=${name}`))),
  );
}

/**
 * The sources plus every task's hashed files: from the summary of the Turbo
 * run `bun run verify` just finished (with `base`, the change it verified), or
 * from a nested dry run of every checked task.
 */
export async function withTasks(
  sources: RepositoryModel,
  run?: { readonly summaryFile: string; readonly base?: string | undefined },
): Promise<RepositoryModel> {
  const dry =
    run === undefined
      ? // Root checks hash most of the repository and are never checked.
        dryRun(["--filter=!//"])
      : runInventory(
          sources,
          DryRun.parse(await readRunSummary(run.summaryFile)),
          run.base,
        );
  // A dependency the inventory lacks would hide its hashed files.
  const absent = unlisted(dry);
  if (absent.length > 0)
    throw new Error(
      `Turbo's task inventory lacks dependencies it lists: ${absent.join(", ")}`,
    );
  const packageTasks = dry.tasks
    .filter((task) => task.package !== "//")
    .map((task) => PackageTask.parse(task));
  const tasks: TaskSummary[] = packageTasks.map((task) => ({
    taskId: task.taskId,
    package: task.package,
    task: task.task,
    directory: task.directory,
    command: task.command,
    cache: task.resolvedTaskDefinition.cache,
    dependencies: task.dependencies,
    inputs: Object.keys(task.inputs).map((file) =>
      path.posix.normalize(path.posix.join(task.directory, file)),
    ),
  }));
  const global = new Set([
    "package.json",
    "turbo.json",
    "bun.lock",
    ...Object.keys(dry.globalCacheInputs.files),
  ]);
  return { ...sources, tasks, isGlobal: (file) => global.has(file) };
}
