/**
 * Judge what is being pushed, and tell this change's failures from main's.
 *
 * The gates were chosen from the Merge Train failures they would have stopped
 * and what each costs: together they take about as long as the slowest one.
 * File-level contract tests run only for changes that select them.
 */

import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import {
  isQualityPath,
  loadWorkspaces,
  ownersForStagedPaths,
} from "../../checks/staged-package-quality.ts";
import { needsShebang } from "../../tools/quality-ratchet-files.ts";
import { isFishIndentTarget, isShfmtTarget } from "../../tools/shell-files.ts";
import { runAllowExit } from "../run.ts";
import { readFirstLine } from "../tracked-files.ts";
import {
  CONTRACT_TESTS,
  contractFix,
  contractTestsFor,
  TOOLCHAIN_TEST,
} from "./contract-tests.ts";
import { scriptCoverageTasks } from "./coverage.ts";
import { ROOT_GATES, TRAIN_GATES } from "./definitions.ts";
import { gitText, subjectOf, removedImportTargets } from "./git.ts";
import { checkMembers } from "./members.ts";
import { prepareScratch } from "./scratch.ts";
import { fileLinter, fileLintFix, fileLintTasks } from "./file-lint.ts";
import {
  fileArgs,
  fileTarget,
  fileTask,
  isKnipTask,
  knipArgs,
  install,
  isPrismaTask,
  needsReaderCheck,
  prismaTasks,
  READER_CHECK,
  runTasks,
} from "./turbo.ts";

/** The command that reproduces and explains one failed gate. */
function fixFor(taskId: string): string {
  const fix = fileLintFix(taskId) ?? contractFix(taskId);
  if (fix !== undefined) return fix;
  if (taskId === READER_CHECK)
    return "bun run check-undeclared-readers --check-test-inputs";
  const target = fileTarget(taskId);
  if (target !== undefined)
    return `bunx --no-install knip ${fileArgs([target.directory]).join(" ")} (check ${target.file})`;
  if (isKnipTask(taskId))
    return `bunx --no-install knip ${knipArgs(taskId).join(" ")}`;
  if (isPrismaTask(taskId))
    return "bun run check-prisma-schemas, then run prisma format in the owning package and fix validation errors";
  const [workspace = "", task = ""] = taskId.split("#", 2);
  const root = workspace === "//" ? TRAIN_GATES.get(task) : undefined;
  return root ?? `bunx turbo run ${task} --filter=${workspace}`;
}

type GatesOptions = {
  readonly root: string;
  readonly cacheRoot: string;
  readonly platform: NodeJS.Platform;
  /** The commit being pushed. */
  readonly head: string;
  readonly main: string;
  readonly ref: string | undefined;
  readonly members: string | undefined;
  readonly install: (tree: string) => Promise<void>;
  /** Returns the task ids that failed. */
  readonly runTasks: (
    tree: string,
    base: string,
    tasks: readonly string[],
  ) => Promise<string[]>;
  readonly log: (line: string) => void;
};

/** Use the formatter's own rules, reading shebangs from the merged checkout. */
async function touchesShellFiles(
  tree: string,
  files: readonly string[],
): Promise<boolean> {
  for (const file of files) {
    const named = isShfmtTarget(file) || isFishIndentTarget(file);
    if (!named && !needsShebang(file)) continue;
    const target = path.join(tree, file);
    if (!(await Bun.file(target).exists())) continue;
    if (named) return true;
    const line = await readFirstLine(target);
    if (isShfmtTarget(file, line) || isFishIndentTarget(file, line))
      return true;
  }
  return false;
}

async function browserNotes(
  tree: string,
  base: string,
  files: string[],
  browserOwners: { directory: string }[],
): Promise<string[]> {
  if (browserOwners.length > 2) return [];
  const notes: string[] = [];
  for (const { directory } of browserOwners) {
    const paths = files.filter(
      (p) =>
        p.startsWith(directory + "/src/") &&
        /^[\w./-]+\.tsx?$/u.test(p) &&
        !/\.(?:spec|test|d)\.tsx?$/u.test(p),
    );
    if (paths.length === 0 || paths.length > 64) continue;
    try {
      const { changedActionTests } = await import("./action-tests.ts");
      const matches = await changedActionTests(tree, {
        base,
        paths,
        directory,
      });
      if (matches.length > 0) {
        notes.push(
          `gates: ${String(matches.length)} Playwright ${matches.length === 1 ? "test uses" : "tests use"} text removed from edited sources. Review these actions before landing (advisory only).\n  ${matches.slice(0, 10).join("\n  ")}`,
        );
      }
    } catch {
      notes.push(
        "gates: could not inspect browser actions. Check affected Playwright tests before landing.",
      );
    }
  }

  return notes;
}

async function changedTasks(
  tree: string,
  base: string,
  platform: NodeJS.Platform,
): Promise<{ tasks: string[]; advisories: string[] }> {
  const changed = await gitText(tree, [
    "diff",
    "--name-only",
    "-z",
    "--no-renames",
    base,
    "HEAD",
  ]);
  const workspaces = await loadWorkspaces(tree);
  const files = changed.split("\0").filter((file) => file !== "");
  const browserOwners = ownersForStagedPaths(files, workspaces).filter(
    ({ scripts }) => scripts.has("test:e2e"),
  );
  const advisories = await browserNotes(tree, base, files, browserOwners);
  // Split workspaces have a Turbo-only lint task. Select the TypeScript
  // script directly so a tools change does not launch the JVM build.
  const eligible = workspaces.filter(
    ({ scripts }) => scripts.has("lint") || scripts.has("lint:ts"),
  );
  const tasks = ownersForStagedPaths(files, eligible)
    .map(
      ({ name, scripts }) =>
        `${name}#${scripts.has("lint") ? "lint" : "lint:ts"}`,
    )
    .sort();
  tasks.push(...(await scriptCoverageTasks(tree, base, files, platform)));
  tasks.push(...(await prismaTasks(tree, files)));
  tasks.push(...fileLintTasks(files));
  const roots = new Set([".", ...workspaces.map(({ directory }) => directory)]);
  tasks.push(...contractTestsFor(files, roots));
  // Match the platforms with a pinned fish release in .mise.toml.
  if (
    (platform === "linux" || platform === "darwin") &&
    (await touchesShellFiles(tree, files))
  ) {
    tasks.push("//#shfmt");
  }
  if (
    !tasks.includes(TOOLCHAIN_TEST) &&
    files.some(
      (file) =>
        /^(?:ci-tests|package|turbo)\.json$/u.test(path.posix.basename(file)) &&
        roots.has(path.posix.dirname(file)),
    )
  )
    tasks.push(TOOLCHAIN_TEST);
  const targets = await removedImportTargets(tree, base, files, {
    workspaces,
    include: isQualityPath,
  });
  tasks.push(...targets.map((target) => fileTask(target)));
  // New packages have no baseline. Check their files and manifest entries together.
  if (files.includes("package.json")) {
    const additions = await gitText(tree, [
      "diff",
      "--name-only",
      "-z",
      "--no-renames",
      "--diff-filter=A",
      base,
      "HEAD",
      "--",
    ]);
    const added = new Set(additions.split("\0"));
    const directories = workspaces
      .filter(({ directory }) => added.has(`${directory}/package.json`))
      .map(({ directory }) => directory);
    // Knip reports a single verdict for the selected set. Keep that same
    // scope when printing the command that reproduces a failure.
    if (directories.length > 0)
      tasks.push("knip:" + JSON.stringify(directories));
  }
  if (
    await needsReaderCheck(
      files,
      () => workspaces.map(({ directory }) => directory),
      { tree, base, head: "HEAD" },
    )
  ) {
    tasks.push(READER_CHECK);
  }
  return { tasks, advisories };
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
  if (failed.every((task) => fileLinter(task) !== undefined))
    return new Set(await options.runTasks(tree, options.main, failed));
  await options.install(tree);
  const workspaces = await loadWorkspaces(tree);
  const onMain = new Map(
    workspaces.map((workspace) => [workspace.name, workspace.scripts]),
  );
  // A test introduced on this branch cannot have failed on main.
  const onMainTests = new Set<string>();
  for (const file of CONTRACT_TESTS) {
    if (
      failed.includes(file) &&
      (await Bun.file(path.join(tree, file)).exists())
    )
      onMainTests.add(file);
  }
  const comparable = failed.filter((task) => {
    if (isKnipTask(task)) return false;
    const target = fileTarget(task);
    if (target !== undefined)
      return workspaces.some((w) => w.directory === target.directory);
    if (CONTRACT_TESTS.has(task)) return onMainTests.has(task);
    if (
      task === READER_CHECK ||
      isPrismaTask(task) ||
      fileLinter(task) !== undefined
    )
      return true;
    const [workspace = "", script] = task.split("#");
    if (script === "lint:ts")
      return onMain.get(workspace)?.has(script) === true;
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
  if (options.members !== undefined) {
    const code = await checkMembers(options.members, options, subject);
    if (code !== 0) return code;
  }
  if (!subject.merged) {
    log("gates: conflicts with origin/main; judging the branch without it");
  }
  const tree = await prepareScratch(
    options.root,
    options.cacheRoot,
    subject.commit,
  );
  await options.install(tree);
  const { tasks: changed, advisories } = await changedTasks(
    tree,
    subject.base,
    options.platform,
  );
  const tasks = [
    ...[...ROOT_GATES.keys()].map((task) => `//#${task}`),
    ...changed,
  ];
  const failed = await options.runTasks(tree, subject.base, tasks);
  for (const note of advisories) log(note);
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

type Runners = Pick<
  GatesOptions,
  "install" | "runTasks" | "cacheRoot" | "platform"
>;

function defaultRunners(): Runners {
  const cache = Bun.env["XDG_CACHE_HOME"] ?? path.join(homedir(), ".cache");
  return {
    install,
    runTasks,
    platform: process.platform,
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
  const [flag, ref, memberFlag, members, ...rest] = args.filter(
    (argument) => argument !== "--",
  );
  if (
    rest.length > 0 ||
    (memberFlag !== undefined &&
      (memberFlag !== "--members" || members === undefined)) ||
    (flag !== undefined && (flag !== "--ref" || ref === undefined))
  ) {
    console.error("usage: bun run gates [-- --ref <ref> [--members <json>]]");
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
    ref,
    members,
    main: await fetchMain(root),
    log: (line) => {
      console.log(line);
    },
  });
  console.log(`gates: ${((Date.now() - started) / 1000).toFixed(1)}s`);
  return code;
}
