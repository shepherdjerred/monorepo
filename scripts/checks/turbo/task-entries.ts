/**
 * Where a Turbo task starts reading, for `check-unhashed-reads`. `typecheck`
 * and `lint` read every input through imports. Tests and other commands run
 * every input. A `build` or `generate` command is narrowed only when it is a
 * bundler given its entry points, Vite with a plain index.html, or `prisma
 * generate`; anything else that executes repository code may spawn other
 * bundles or open arbitrary files, so it reads every input.
 */

import path from "node:path";

import {
  CODE,
  type ImportGraph,
  type RepositoryModel,
  type TaskSummary,
} from "./source-graph.ts";

/**
 * A bundled file is followed through imports only (a bundler embeds what it
 * imports); an executed file is also followed through the paths it opens.
 */
type Entries = {
  readonly bundled: readonly string[];
  readonly executed: readonly string[];
};

const HARMLESS = new Set(["rm", "mkdir", "echo", "true"]);

const fileSets = new WeakMap<RepositoryModel, ReadonlySet<string>>();
/** Whether the repository has the file (a cached scan leaves it unread). */
function exists(model: RepositoryModel, file: string): boolean {
  let files = fileSets.get(model);
  if (files === undefined) {
    files = new Set(model.files);
    fileSets.set(model, files);
  }
  return files.has(file);
}
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const TEST_RUNNER = /\b(?:test|vitest|jest|playwright)\b/u;

function viteEntries(
  model: RepositoryModel,
  directory: string,
): Entries | undefined {
  const html = path.posix.join(directory, "index.html");
  const page = model.read(html);
  const config = ["ts", "mts", "js", "mjs"]
    .map((extension) => path.posix.join(directory, `vite.config.${extension}`))
    .find((file) => model.read(file) !== undefined);
  const configText = config === undefined ? "" : (model.read(config) ?? "");
  // A config that names its own entries, or no index.html, is not narrowed.
  if (
    page === undefined ||
    /rollupOptions|\binput\s*:|\blib\s*:/u.test(configText)
  )
    return undefined;
  const scripts = [...page.matchAll(/<script\s[^>]*src="\/?([^"]+)"/gu)].map(
    (match) => path.posix.join(directory, match[1] ?? ""),
  );
  return {
    bundled: [html, ...scripts],
    executed: config === undefined ? [] : [config],
  };
}

function bunBuildEntries(
  model: RepositoryModel,
  directory: string,
  tokens: readonly string[],
): Entries | undefined {
  const files = tokens
    .map((token) => path.posix.join(directory, token))
    .filter((file) => CODE.test(file) && exists(model, file));
  return files.length === 0 ? undefined : { bundled: files, executed: [] };
}

/** One command of a `&&` chain, as its program and its arguments. */
type Segment = { readonly program: string; readonly args: readonly string[] };

function segmentEntries(
  model: RepositoryModel,
  task: TaskSummary,
  { program, args }: Segment,
  depth: number,
): Entries | undefined {
  const [subcommand] = args;
  if (program === "vite")
    return subcommand === "build" && args.length === 1
      ? viteEntries(model, task.directory)
      : undefined;
  if (program === "prisma" && subcommand === "generate") {
    // `prisma generate` reads the schema and runs prisma.config.ts.
    const config = path.posix.join(task.directory, "prisma.config.ts");
    return {
      bundled: [],
      executed: exists(model, config) ? [config] : [],
    };
  }
  if (program !== "bun") return undefined;
  if (subcommand === "build")
    return bunBuildEntries(model, task.directory, args.slice(1));
  const script = model.packageScripts(task.package)[args[1] ?? ""];
  return script !== undefined &&
    subcommand === "run" &&
    depth < 4 &&
    args.length === 2
    ? commandEntries(model, task, script, depth + 1)
    : undefined;
}

function commandEntries(
  model: RepositoryModel,
  task: TaskSummary,
  command: string,
  depth = 0,
): Entries | undefined {
  const bundled: string[] = [];
  const executed: string[] = [];
  for (const segment of command.split(/&&|\|\||;/u)) {
    const [program, ...rest] = segment
      .trim()
      .split(/\s+/u)
      .filter((token) => token !== "" && !/^[A-Z_][A-Z0-9_]*=/u.test(token));
    if (program === undefined || HARMLESS.has(program)) continue;
    const entries = segmentEntries(
      model,
      task,
      { program, args: rest.filter((token) => token !== "--no-install") },
      depth,
    );
    if (entries === undefined) return undefined;
    bundled.push(...entries.bundled);
    executed.push(...entries.executed);
  }
  return { bundled, executed };
}

export function taskEntries(
  model: RepositoryModel,
  task: TaskSummary,
): Entries {
  if (/^(?:typecheck|lint)(?::|$)/u.test(task.task))
    return { bundled: task.inputs, executed: [] };
  if (task.task !== "build" && task.task !== "generate")
    return { bundled: [], executed: task.inputs };
  return (
    commandEntries(model, task, task.command) ?? {
      bundled: [],
      // A build that runs no test runner does not execute test files.
      executed: TEST_RUNNER.test(task.command)
        ? task.inputs
        : task.inputs.filter((file) => !TEST_FILE.test(file)),
    }
  );
}

/** Every file reachable from the entries, mapped to the file that reached it. */
function follow(
  edges: ReadonlyMap<string, readonly string[]>,
  file: string,
  parent: Map<string, string | undefined>,
  stack: string[],
): void {
  for (const target of edges.get(file) ?? [])
    if (!parent.has(target)) {
      parent.set(target, file);
      stack.push(target);
    }
}

const reached = new WeakMap<
  ImportGraph,
  Map<string, ReadonlyMap<string, string | undefined>>
>();

/**
 * Every file reachable from the entries, mapped to the file that reached it.
 * Tasks of one package usually share their entries (typecheck and lint,
 * test and test:ci), so the walk is memoized per graph and entry set.
 */
export function reachable(
  graph: ImportGraph,
  entries: Entries,
): ReadonlyMap<string, string | undefined> {
  const key = `${entries.executed.join("\0")}\0\0${entries.bundled.join("\0")}`;
  let memo = reached.get(graph);
  if (memo === undefined) {
    memo = new Map();
    reached.set(graph, memo);
  }
  const known = memo.get(key);
  if (known !== undefined) return known;
  const parent = new Map<string, string | undefined>();
  for (const [starts, runtime] of [
    [entries.executed, true],
    [entries.bundled, false],
  ] as const) {
    const stack = starts.filter((file) => !parent.has(file));
    for (const file of stack) parent.set(file, undefined);
    for (let file = stack.pop(); file !== undefined; file = stack.pop()) {
      follow(graph.imports, file, parent, stack);
      if (runtime) follow(graph.mentions, file, parent, stack);
    }
  }
  memo.set(key, parent);
  return parent;
}
