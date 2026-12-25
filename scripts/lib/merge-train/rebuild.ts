/**
 * A Merge Train's members, merged again one by one.
 *
 * A train is one commit that combines several pull requests, and its message
 * names each member's head commit. The members are fetched and merged in the
 * order Hub staged them, so each can be judged by what its own merge added.
 */

import { run, runAllowExit } from "../run.ts";

/** Commits fetched per head, then how far a shallow checkout is deepened. */
const FETCH_DEPTH = 100;
const DEEPEN_STEPS = [400, 1600, 6400];

const quiet = (cwd: string) => ({
  cwd,
  capture: true,
  echoCapturedStdout: false,
});

export async function git(
  repoRoot: string,
  ...args: string[]
): Promise<string> {
  const { stdout } = await run(["git", ...args], quiet(repoRoot));
  return stdout.trim();
}

export async function tryGit(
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

export async function fetchMissing(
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
export async function forkPoint(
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
      `merge train: no common ancestor of ${head} and ${parents.join(", ")}`,
    );
  return found;
}

export type TrainMember = { readonly pr: string; readonly head: string };

/** The pull requests a train commit combines, in the order it staged them. */
export function trainMembers(message: string): TrainMember[] {
  return [
    ...message.matchAll(/^Member-PR: #(?<pr>\d+)@(?<head>[a-f0-9]{40})$/gmu),
  ].map(({ groups }) => ({
    pr: groups?.["pr"] ?? "",
    head: groups?.["head"] ?? "",
  }));
}

/** A commit nothing refers to: `tree` on `parents`. */
export async function commitTree(
  repoRoot: string,
  commit: {
    readonly tree: string;
    readonly parents: readonly string[];
    readonly message: string;
  },
): Promise<string> {
  return git(
    repoRoot,
    "-c",
    "user.name=merge-train",
    "-c",
    "user.email=merge-train@localhost",
    "commit-tree",
    "-m",
    commit.message,
    ...commit.parents.flatMap((parent) => ["-p", parent]),
    commit.tree,
  );
}

/**
 * `head` merged onto `staged`, as a commit with both parents, or undefined
 * when they conflict. It takes commits because the Git in the CI image (2.39)
 * cannot merge bare trees.
 */
export async function tryMergeOnto(
  repoRoot: string,
  staged: string,
  { pr, head }: TrainMember,
): Promise<string | undefined> {
  const merge = await runAllowExit(
    ["git", "merge-tree", "--write-tree", staged, head],
    quiet(repoRoot),
  );
  if (merge.exitCode === 1) return undefined;
  if (merge.exitCode !== 0)
    throw new Error(
      `merge train: git merge-tree failed for PR #${pr} (${head}): ${merge.stderr.trim()}`,
    );
  return commitTree(repoRoot, {
    tree: merge.stdout.trim(),
    parents: [staged, head],
    message: "merge-train",
  });
}

export type TrainStage = {
  readonly member: TrainMember;
  /** Where the member's branch left main and the members before it. */
  readonly fork: string;
  /** Main plus the members before this one. */
  readonly base: string;
  /** `base` with this member merged. */
  readonly commit: string;
};

/**
 * Each member's merge onto main and the members before it. Hub does not restack
 * members first, so one whose stack parent has landed still carries the
 * parent's commits; the merge drops what main already has.
 */
export async function rebuildTrain(
  repoRoot: string,
  train = "HEAD",
): Promise<{ readonly main: string; readonly stages: readonly TrainStage[] }> {
  const members = trainMembers(
    await git(repoRoot, "show", "--no-patch", "--format=%B", train),
  );
  if (members.length === 0)
    throw new Error("merge train: the commit names no Member-PR to judge");
  const heads = members.map(({ head }) => head);
  await fetchMissing(repoRoot, heads);
  const main = await git(repoRoot, "rev-parse", `${train}^`);
  const stages: TrainStage[] = [];
  let staged = main;
  for (const [index, member] of members.entries()) {
    const parents = [main, ...heads.slice(0, index)];
    const fork = await forkPoint(repoRoot, member.head, parents);
    const base = staged;
    const merged = await tryMergeOnto(repoRoot, base, member);
    if (merged === undefined)
      throw new Error(
        `merge train: cannot repeat the merge of PR #${member.pr} (${member.head}), so what it added is unknown`,
      );
    staged = merged;
    stages.push({ member, fork, base, commit: staged });
  }
  // A different tree means the merges above are not the ones Hub made.
  const rebuilt = await git(repoRoot, "rev-parse", `${staged}^{tree}`);
  const tested = await git(repoRoot, "rev-parse", `${train}^{tree}`);
  if (rebuilt !== tested)
    throw new Error(
      `merge train: merging the members again gives tree ${rebuilt}, but the train has ${tested}, so what each added is unknown`,
    );
  return { main, stages };
}
