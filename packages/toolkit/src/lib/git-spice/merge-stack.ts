import {
  readMergeStack,
  type MergeStack,
} from "@shepherdjerred/ops-model/merge-stack.ts";
import type { MergeMember } from "@shepherdjerred/ops-model/merge.ts";
import { z } from "zod";
import { REPOSITORY, resolvePrNumber } from "#lib/ci/github.ts";
import { githubToken } from "#lib/ci/process.ts";
import {
  readSpiceBranches,
  readSpiceRepoConfig,
  type SpiceBranchMetadata,
} from "./spice-state.ts";

const revision = z.string().regex(/^[a-f0-9]{40}$/u);
const branch = z.object({
  ref: z.string(),
  sha: revision,
  repo: z.object({ full_name: z.literal(REPOSITORY) }),
});
export const LandingPullSchema = z.object({
  number: z.int().positive(),
  state: z.enum(["open", "closed"]),
  merged: z.boolean(),
  mergeable: z.boolean().nullish(),
  draft: z.boolean().optional(),
  head: branch,
  base: branch,
  merge_commit_sha: revision.nullish(),
  stack: z.object({ number: z.int().positive() }).nullish(),
});
export type LandingPull = z.infer<typeof LandingPullSchema>;
export const pullPath = (pr: number) =>
  `/repos/${REPOSITORY}/pulls/${String(pr)}`;
export type GitHubRead = (path: string) => Promise<unknown>;

/** Match git-spice's downstack exactly. Never widen a submission to include a sibling or upper PR. */
export function validateSpiceStack(
  stack: MergeStack,
  branches: ReadonlyMap<string, SpiceBranchMetadata>,
): void {
  for (const { pr, headRef, baseRef } of stack.members) {
    const local = branches.get(headRef);
    if (local?.baseName !== baseRef || local.prNumber !== pr) {
      throw new Error(
        `Git-spice stack differs from GitHub at PR #${String(pr)}. Sync the stack before submitting.`,
      );
    }
  }
}

export async function resolveMembers(
  pr: number,
  stack: boolean,
  read: GitHubRead,
  local?: (native: MergeStack) => Promise<void>,
): Promise<MergeMember[]> {
  if (!stack) {
    const pull = LandingPullSchema.parse(await read(pullPath(pr)));
    if (
      pull.number !== pr ||
      pull.merged ||
      pull.state !== "open" ||
      pull.base.ref !== "main" ||
      pull.stack != null
    ) {
      throw new Error(
        "Submit a single open PR against main or use --stack --atomic at the registered top",
      );
    }
    return [{ pr, headSha: pull.head.sha }];
  }
  const native = await readMergeStack(pr, read);
  if (
    native?.trunk !== "main" ||
    native.members.at(-1)?.pr !== pr ||
    native.members.length < 2 ||
    native.members.length > 15
  ) {
    throw new Error(
      "Expected the top of a registered stack of 2–15 open PRs targeting main",
    );
  }
  await local?.(native);
  return native.members.map(({ pr: number, headSha }) => ({
    pr: number,
    headSha,
  }));
}

export async function membershipReader(
  signal: AbortSignal,
): Promise<GitHubRead> {
  const token = await githubToken();
  return async (path) => {
    const response = await fetch(`https://api.github.com${path}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2026-03-10",
      },
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    });
    if (!response.ok)
      throw new Error(
        `GitHub membership lookup failed (${String(response.status)})`,
      );
    return response.json();
  };
}

export async function submitMembers(
  target: string | undefined,
  stack: boolean,
  signal: AbortSignal,
  retry = false,
): Promise<MergeMember[]> {
  const pr = await resolvePrNumber(target);
  return resolveMembers(
    pr,
    stack,
    await membershipReader(signal),
    retry
      ? undefined
      : async (native) => {
          const cwd = process.cwd();
          const config = await readSpiceRepoConfig(cwd);
          if (config?.trunk !== "main")
            throw new Error("Expected a git-spice worktree tracking main");
          validateSpiceStack(native, await readSpiceBranches(cwd));
        },
  );
}
