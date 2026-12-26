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
import {
  fetchMissing,
  forkPoint,
  git,
  rebuildTrain,
  tryGit,
} from "../../lib/merge-train/rebuild.ts";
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
function isTrainBranch(branch: string): boolean {
  if (!branch.startsWith(MERGE_TRAIN_BRANCH_PREFIX)) return false;
  const id = branch.slice(MERGE_TRAIN_BRANCH_PREFIX.length).split("-a")[0];
  return MergeTrainIdSchema.safeParse(id).success;
}

/** Each member's merge onto main and the members before it. */
async function trainChanges(repoRoot: string): Promise<Change[]> {
  const { stages } = await rebuildTrain(repoRoot);
  return stages.map(({ member, fork, base, commit }) => ({
    label: `PR #${member.pr}`,
    base,
    head: commit,
    own: { base: fork, head: member.head },
  }));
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
