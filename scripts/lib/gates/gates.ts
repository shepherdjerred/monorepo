/**
 * Judge what is being pushed, and tell this change's failures from main's.
 *
 * The gates were chosen from the Merge Train failures they would have stopped
 * and what each costs: together they take about as long as the slowest one.
 * Tests, `knip` and `script-coverage` are not here.
 */

import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import {
  loadWorkspaces,
  packagesForStagedPaths,
} from "../../checks/staged-package-quality.ts";
import { KNOWN_READS_FILE } from "../../checks/turbo/undeclared-readers.ts";
import { runAllowExit } from "../run.ts";
import { gitText, subjectOf } from "./git.ts";
import { prepareScratch } from "./scratch.ts";
import { install, READER_CHECK, runTasks } from "./turbo.ts";

export const ROOT_GATES: ReadonlyMap<string, string> = new Map([
  [
    "cap-ratchet",
    "bun run cap-ratchet, then shrink or split what grew, or record an improvement with --update",
  ],
  [
    "lint-ratchet",
    "bun run lint-ratchet, then remove the new findings it names",
  ],
  [
    "check-system-budgets",
    "reduce the package, or bun run check-system-budgets -- --write <package> and give the row a reason",
  ],
  ["check-flag-usage", "bun run generate-flag-usage, then commit the result"],
  [
    "check-test-standardization",
    "bun run check-test-standardization, then fix each violation it names",
  ],
  ["ruff", "bun run ruff, then fix the Python findings"],
  ["quality-ratchet", "bun run quality-ratchet"],
  ["jscpd", "bun run jscpd, then share the duplicated code"],
  ["check-suppressions", "bun run check-suppressions"],
  ["check-config-suppressions", "bun run check-config-suppressions"],
  ["check-language-coverage", "bun run check-language-coverage"],
  ["check-single-owners", "bun run check-single-owners"],
  ["check-platform-conventions", "bun run check-platform-conventions"],
]);

/**
 * What a Merge Train also runs before naming a member. `check-large-change`
 * judges one pull request at a time, so before a push it would count a whole
 * stack as one change.
 */
export const TRAIN_GATES: ReadonlyMap<string, string> = new Map([
  ...ROOT_GATES,
  [
    "check-large-change",
    "bun run check-large-change, then split the change or add config/large-changes/<branch-name>.json",
  ],
]);

/** The command that reproduces and explains one failed gate. */
function fixFor(taskId: string): string {
  if (taskId === READER_CHECK) return "bun run check-undeclared-readers";
  const [workspace = "", task = ""] = taskId.split("#", 2);
  const root = workspace === "//" ? ROOT_GATES.get(task) : undefined;
  return root ?? `bunx turbo run ${task} --filter=${workspace}`;
}

type GatesOptions = {
  readonly root: string;
  readonly cacheRoot: string;
  /** The commit being pushed. */
  readonly head: string;
  readonly main: string;
  readonly install: (tree: string) => Promise<void>;
  /** Returns the task ids that failed. */
  readonly runTasks: (
    tree: string,
    base: string,
    tasks: readonly string[],
  ) => Promise<string[]>;
  readonly log: (line: string) => void;
};

async function changedTasks(tree: string, base: string): Promise<string[]> {
  const changed = await gitText(tree, [
    "diff",
    "--name-only",
    "--no-renames",
    base,
    "HEAD",
  ]);
  const workspaces = await loadWorkspaces(tree);
  const files = changed.split("\n").filter((file) => file !== "");
  const tasks = packagesForStagedPaths(
    files,
    workspaces.filter((workspace) => workspace.scripts.has("lint")),
  ).map((name) => `${name}#lint`);
  const roots = new Set([".", ...workspaces.map(({ directory }) => directory)]);
  if (
    files.some(
      (file) =>
        file === "scripts/ci/undeclared-readers.ts" ||
        file === KNOWN_READS_FILE ||
        (/^turbo\.jsonc?$/u.test(path.posix.basename(file)) &&
          roots.has(path.posix.dirname(file))),
    )
  ) {
    tasks.push(READER_CHECK);
  }
  return tasks;
}

/**
 * The failed tasks main also fails. They do not block a push: a red main, or a
 * gate this machine cannot run, must not stop every branch.
 */
async function failingOnMain(
  options: GatesOptions,
  tree: string,
  failed: readonly string[],
): Promise<Set<string>> {
  options.log("gates: checking whether origin/main fails the same way");
  await prepareScratch(options.root, options.cacheRoot, options.main);
  await options.install(tree);
  const workspaces = await loadWorkspaces(tree);
  const onMain = new Set(workspaces.map((workspace) => workspace.name));
  const comparable = failed.filter((task) => {
    if (task === READER_CHECK) return true;
    const [workspace = ""] = task.split("#");
    return workspace === "//" || onMain.has(workspace);
  });
  return new Set(
    comparable.length === 0
      ? []
      : await options.runTasks(tree, options.main, comparable),
  );
}

/** 0 when the change may be pushed, 1 when a gate it broke failed. */
async function judge(options: GatesOptions): Promise<number> {
  const { log } = options;
  const subject = await subjectOf(options.root, options.main, options.head);
  if (!subject.merged) {
    log("gates: conflicts with origin/main; judging the branch without it");
  }
  const tree = await prepareScratch(
    options.root,
    options.cacheRoot,
    subject.commit,
  );
  await options.install(tree);
  const tasks = [
    ...[...ROOT_GATES.keys()].map((task) => `//#${task}`),
    ...(await changedTasks(tree, subject.base)),
  ];
  const failed = await options.runTasks(tree, subject.base, tasks);
  if (failed.length === 0) {
    log(`gates: ${String(tasks.length)} passed`);
    return 0;
  }
  const inherited = subject.merged
    ? await failingOnMain(options, tree, failed)
    : new Set<string>();
  for (const task of failed.filter((name) => inherited.has(name))) {
    log(`gates: ${task} also fails on origin/main here; not blocking`);
  }
  const blocking = failed.filter((task) => !inherited.has(task));
  if (blocking.length === 0) return 0;
  for (const task of blocking) {
    log(`gates: FAILED ${task}\n  fix: ${fixFor(task)}`);
  }
  if (subject.merged) {
    log(
      "gates: these ran on your branch merged with origin/main. If your checkout passes, restack onto main first.",
    );
  }
  return 1;
}

/**
 * HEAD plus every uncommitted and untracked file, as a commit. The real index
 * is left alone.
 */
async function snapshotWorkingTree(root: string): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "gates-index-"));
  try {
    const env = { GIT_INDEX_FILE: path.join(directory, "index") };
    const index = await gitText(root, ["rev-parse", "--git-path", "index"]);
    await copyFile(path.resolve(root, index), env.GIT_INDEX_FILE);
    await gitText(root, ["add", "--all"], env);
    const tree = await gitText(root, ["write-tree"], env);
    if (tree === (await gitText(root, ["rev-parse", "HEAD^{tree}"]))) {
      return await gitText(root, ["rev-parse", "HEAD"]);
    }
    return await gitText(root, [
      "commit-tree",
      tree,
      "-p",
      "HEAD",
      "-m",
      "gates: working tree",
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

type Runners = Pick<GatesOptions, "install" | "runTasks" | "cacheRoot">;

function defaultRunners(): Runners {
  const cache = Bun.env["XDG_CACHE_HOME"] ?? path.join(homedir(), ".cache");
  return {
    install,
    runTasks,
    cacheRoot: path.join(cache, "monorepo-gates"),
  };
}

async function fetchMain(root: string): Promise<string> {
  const fetched = await runAllowExit(
    ["git", "fetch", "--quiet", "--no-tags", "origin", "main"],
    { cwd: root, capture: true, echoCapturedStdout: false },
  );
  if (fetched.exitCode !== 0) {
    console.warn("gates: could not fetch main; using the last fetched one");
  }
  return gitText(root, ["rev-parse", "origin/main"]);
}

export async function main(
  root: string,
  args: readonly string[],
  runners: Runners = defaultRunners(),
): Promise<number> {
  const [flag, ref, ...rest] = args.filter((argument) => argument !== "--");
  if (
    rest.length > 0 ||
    (flag !== undefined && (flag !== "--ref" || ref === undefined))
  ) {
    console.error("usage: bun run gates [-- --ref <ref>]");
    return 2;
  }
  const started = Date.now();
  const head =
    ref === undefined
      ? await snapshotWorkingTree(root)
      : await gitText(root, ["rev-parse", "--verify", `${ref}^{commit}`]);
  const code = await judge({
    ...runners,
    root,
    head,
    main: await fetchMain(root),
    log: (line) => {
      console.log(line);
    },
  });
  console.log(`gates: ${((Date.now() - started) / 1000).toFixed(1)}s`);
  return code;
}
