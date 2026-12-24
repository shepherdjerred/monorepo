/**
 * Which changes a run judges, each on its own.
 *
 * A ready pull request gets its full checks only in a Merge Train, whose tree
 * is one commit that combines several pull requests. Its message names each
 * member's head commit, so the members are fetched and merged again one by one,
 * as Hub staged them, and each is judged by what its merge added.
 */

import {
  MERGE_TRAIN_BRANCH_PREFIX,
  MergeTrainIdSchema,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { z } from "zod";
import { run, runAllowExit } from "../../lib/run.ts";
import {
  resolveChangeBase,
  textAt,
  type Environment,
} from "../../tools/change-scope.ts";
import type { ChangeRange } from "./measure.ts";

export const CHECK_NAME = "check-large-change";

export type Change = ChangeRange & { readonly label: string };
export type Selection =
  | { readonly changes: readonly Change[] }
  | { readonly skipped: string };

const GIT_SPICE_DATA = "refs/spice/data";
/** Commits fetched per head, then how far a shallow checkout is deepened. */
const FETCH_DEPTH = 100;
const DEEPEN_STEPS = [400, 1600, 6400];

const quiet = (cwd: string) => ({
  cwd,
  capture: true,
  echoCapturedStdout: false,
});

async function git(repoRoot: string, ...args: string[]): Promise<string> {
  const { stdout } = await run(["git", ...args], quiet(repoRoot));
  return stdout.trim();
}

async function tryGit(
  repoRoot: string,
  ...args: string[]
): Promise<string | undefined> {
  const result = await runAllowExit(["git", ...args], quiet(repoRoot));
  return result.exitCode === 0 ? result.stdout.trim() : undefined;
}

async function fetchCommits(
  repoRoot: string,
  commits: readonly string[],
  depth: string,
): Promise<void> {
  const shallow =
    (await git(repoRoot, "rev-parse", "--is-shallow-repository")) === "true";
  await git(
    repoRoot,
    "fetch",
    "--quiet",
    "--no-tags",
    "--no-write-fetch-head",
    ...(shallow ? [depth] : []),
    "origin",
    ...commits,
  );
}

async function fetchMissing(
  repoRoot: string,
  commits: readonly string[],
): Promise<void> {
  const missing: string[] = [];
  for (const commit of commits) {
    const present = await tryGit(
      repoRoot,
      "rev-parse",
      "--quiet",
      "--verify",
      `${commit}^{commit}`,
    );
    if (present === undefined) missing.push(commit);
  }
  if (missing.length > 0)
    await fetchCommits(repoRoot, missing, `--depth=${String(FETCH_DEPTH)}`);
}

/**
 * Where `head` left `parents`: its best common ancestor with all of them
 * together. A checkout too shallow to hold it is deepened; one that never
 * shows it fails, because a guess would misjudge the change.
 */
async function forkPoint(
  repoRoot: string,
  head: string,
  parents: readonly string[],
): Promise<string> {
  const find = () => tryGit(repoRoot, "merge-base", head, ...parents);
  let found = await find();
  for (const step of DEEPEN_STEPS) {
    if (found !== undefined) break;
    await fetchCommits(
      repoRoot,
      [head, ...parents],
      `--deepen=${String(step)}`,
    );
    found = await find();
  }
  if (found === undefined)
    throw new Error(
      `${CHECK_NAME}: no common ancestor of ${head} and ${parents.join(", ")}`,
    );
  return found;
}

type TrainMember = { readonly pr: string; readonly head: string };

/** The pull requests a train commit combines, in the order it staged them. */
export function trainMembers(message: string): TrainMember[] {
  return [
    ...message.matchAll(/^Member-PR: #(?<pr>\d+)@(?<head>[a-f0-9]{40})$/gmu),
  ].map(({ groups }) => ({
    pr: groups?.["pr"] ?? "",
    head: groups?.["head"] ?? "",
  }));
}

function isTrainBranch(branch: string): boolean {
  if (!branch.startsWith(MERGE_TRAIN_BRANCH_PREFIX)) return false;
  const id = branch.slice(MERGE_TRAIN_BRANCH_PREFIX.length).split("-a")[0];
  return MergeTrainIdSchema.safeParse(id).success;
}

/** Nothing refers to these commits; they only carry a merge's history. */
const MERGE_COMMIT = [
  "-c",
  `user.name=${CHECK_NAME}`,
  "-c",
  `user.email=${CHECK_NAME}@localhost`,
  "commit-tree",
  "-m",
  CHECK_NAME,
];

/**
 * `head` merged onto `staged`, as a commit with both parents. It takes commits
 * because the Git in the CI image (2.39) cannot merge bare trees.
 */
async function mergeOnto(
  repoRoot: string,
  staged: string,
  { pr, head }: TrainMember,
): Promise<string> {
  const merge = await runAllowExit(
    ["git", "merge-tree", "--write-tree", staged, head],
    quiet(repoRoot),
  );
  if (merge.exitCode !== 0)
    throw new Error(
      `${CHECK_NAME}: cannot repeat the merge of PR #${pr} (${head}) into this Merge Train, so its size is unknown:\n${merge.stdout}`,
    );
  const parents = ["-p", staged, "-p", head];
  return git(repoRoot, ...MERGE_COMMIT, ...parents, merge.stdout.trim());
}

/**
 * Each member's merge onto main and the members before it. Hub does not restack
 * members first, so one whose stack parent has landed still carries the
 * parent's commits; the merge drops what main already has.
 */
async function trainChanges(repoRoot: string): Promise<Change[]> {
  const members = trainMembers(
    await git(repoRoot, "show", "--no-patch", "--format=%B", "HEAD"),
  );
  if (members.length === 0)
    throw new Error(
      `${CHECK_NAME}: the Merge Train commit names no Member-PR to judge`,
    );
  const heads = members.map(({ head }) => head);
  await fetchMissing(repoRoot, heads);
  const main = await git(repoRoot, "rev-parse", "HEAD^");
  const changes: Change[] = [];
  let staged = main;
  for (const [index, member] of members.entries()) {
    const { pr, head } = member;
    const parents = [main, ...heads.slice(0, index)];
    const fork = await forkPoint(repoRoot, head, parents);
    const base = staged;
    staged = await mergeOnto(repoRoot, base, member);
    const own = { base: fork, head };
    changes.push({ label: `PR #${pr}`, base, head: staged, own });
  }
  // A different tree means the merges above are not the ones Hub made.
  const rebuilt = await git(repoRoot, "rev-parse", `${staged}^{tree}`);
  const tested = await git(repoRoot, "rev-parse", "HEAD^{tree}");
  if (rebuilt !== tested)
    throw new Error(
      `${CHECK_NAME}: merging the members again gives tree ${rebuilt}, but the Merge Train has ${tested}, so their sizes are unknown`,
    );
  return changes;
}

/**
 * A pull request run on its own. CI_CHANGED_BASE is main for the top of a
 * stack, so a stacked one is compared with the branch it targets instead.
 */
async function pullRequestBase(
  repoRoot: string,
  env: Environment,
): Promise<string> {
  const target = env["CI_COMMIT_TARGET_BRANCH"] ?? "";
  if (target === "" || target === env["CI_REPO_DEFAULT_BRANCH"])
    return resolveChangeBase(CHECK_NAME, repoRoot, env);
  const ref = `refs/heads/${target}`;
  const listed = await git(repoRoot, "ls-remote", "--exit-code", "origin", ref);
  const parent = listed.split("\t")[0] ?? "";
  await fetchMissing(repoRoot, [parent]);
  return forkPoint(repoRoot, "HEAD", [parent]);
}

/** The branch git-spice has the current one stacked on, unless it is main. */
async function stackParent(repoRoot: string): Promise<string | undefined> {
  const branch = await git(repoRoot, "branch", "--show-current");
  const data = await tryGit(
    repoRoot,
    "rev-parse",
    "--quiet",
    "--verify",
    GIT_SPICE_DATA,
  );
  if (branch === "" || data === undefined) return undefined;
  const state = await textAt(repoRoot, data, `branches/${branch}`);
  if (state === undefined) return undefined;
  const { base } = z
    .object({ base: z.object({ name: z.string() }) })
    .parse(JSON.parse(state));
  return base.name === "main" ? undefined : base.name;
}

async function localBase(repoRoot: string, env: Environment): Promise<string> {
  const explicit = env["CI_CHANGED_BASE"]?.trim() ?? "";
  const parent = explicit === "" ? await stackParent(repoRoot) : explicit;
  return resolveChangeBase(
    CHECK_NAME,
    repoRoot,
    parent === undefined ? env : { CI_CHANGED_BASE: parent },
  );
}

function branchChange(label: string, base: string): Change {
  const range = { base, head: "HEAD" };
  return { label, ...range, own: range };
}

export async function selectChanges(
  repoRoot: string,
  env: Environment,
): Promise<Selection> {
  const event = env["CI_PIPELINE_EVENT"]?.trim() ?? "";
  if (event === "") {
    const base = await localBase(repoRoot, env);
    return { changes: [branchChange("This branch", base)] };
  }
  if (event === "pull_request" || event === "pull_request_metadata") {
    const base = await pullRequestBase(repoRoot, env);
    return { changes: [branchChange("This pull request", base)] };
  }
  const branch = env["CI_COMMIT_BRANCH"] ?? "";
  if (event === "push" && isTrainBranch(branch))
    return { changes: await trainChanges(repoRoot) };
  return {
    skipped: `${event} on ${branch}: what is there has landed, and was judged in its Merge Train`,
  };
}
