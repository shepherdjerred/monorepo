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

/** Lowest PR first, including those already merged. */
const nativeStack = z.object({
  number: z.int().positive(),
  pull_requests: z.array(
    z.object({
      number: z.int().positive(),
      state: z.enum(["open", "closed"]),
      head: z.object({ sha: z.string() }),
      base: z.object({ ref: z.string() }),
    }),
  ),
});
type StackRow = z.infer<typeof nativeStack>["pull_requests"][number];

type StackCheck =
  | { kind: "ok"; stack: number | null }
  | { kind: "changed"; reason: string }
  | { kind: "unreadable" };

function difference(
  batch: readonly MergeMember[],
  open: readonly StackRow[],
): string | null {
  const top = `#${String(batch.at(-1)?.pr)}`;
  const unexpected = open.find(
    (row) => !batch.some(({ pr }) => pr === row.number),
  );
  if (unexpected !== undefined) {
    return `PR #${String(unexpected.number)} is now below ${top} in its GitHub stack, but this train never verified it`;
  }
  for (const [index, { pr, headSha }] of batch.entries()) {
    const row = open[index];
    if (row?.number !== pr) {
      return `PR #${String(pr)} is no longer in its place below ${top} in the GitHub stack`;
    }
    if (row.head.sha !== headSha) {
      return `PR #${String(pr)} has a new head since this train verified it`;
    }
  }
  return null;
}

/** Merging a natively stacked PR also merges every open PR below it. Those must
 * be exactly this batch, or GitHub would land PRs the train never verified. PRs
 * above it stay open, so they may have joined and need not be in order.
 *
 * `landed` holds the PRs this train already merged: GitHub may still list them
 * as open. Reads GitHub once, or twice for a stacked PR. */
export async function checkNativeStack(
  batch: readonly MergeMember[],
  landed: readonly number[],
  read: GitHubRead,
): Promise<StackCheck> {
  const top = batch.at(-1);
  if (top === undefined) return { kind: "unreadable" };
  try {
    const pull = LandingPullSchema.parse(await read(pullPath(top.pr)));
    if (pull.number !== top.pr) return { kind: "unreadable" };
    if (pull.stack == null) {
      // Hub only prepares several PRs together when they are a native stack.
      return batch.length === 1
        ? { kind: "ok", stack: null }
        : {
            kind: "changed",
            reason: `the batch ending at PR #${String(top.pr)} is no longer a GitHub stack`,
          };
    }
    const { number } = pull.stack;
    const stack = nativeStack.parse(
      await read(`/repos/${REPOSITORY}/stacks/${String(number)}`),
    );
    const index = stack.pull_requests.findIndex((row) => row.number === top.pr);
    if (index === -1 || stack.number !== number) return { kind: "unreadable" };
    const upToTop = stack.pull_requests.slice(0, index + 1);
    const open = upToTop.filter(
      (row) => row.state === "open" && !landed.includes(row.number),
    );
    const changed = difference(batch, open);
    if (changed !== null) return { kind: "changed", reason: changed };
    const lowest = open[0];
    if (lowest !== undefined && lowest.base.ref !== "main") {
      // GitHub retargets the next PR once the one below it has merged.
      if (upToTop.some((row) => landed.includes(row.number))) {
        return { kind: "unreadable" };
      }
      return {
        kind: "changed",
        reason: `PR #${String(lowest.number)} targets ${lowest.base.ref} instead of main`,
      };
    }
    return { kind: "ok", stack: number };
  } catch {
    return { kind: "unreadable" };
  }
}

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

type LocalChecks = {
  stack?: (native: MergeStack) => Promise<void>;
  single?: ((pull: LandingPull) => Promise<void>) | undefined;
};

function singleOnMain(pull: LandingPull, pr: number): boolean {
  return (
    pull.number === pr &&
    !pull.merged &&
    pull.state === "open" &&
    pull.base.ref === "main" &&
    pull.stack == null
  );
}

export async function resolveMembers(
  pr: number,
  stack: boolean,
  read: GitHubRead,
  checks: LocalChecks = {},
): Promise<MergeMember[]> {
  if (!stack) {
    const pull = LandingPullSchema.parse(await read(pullPath(pr)));
    if (!singleOnMain(pull, pr)) {
      throw new Error(
        "Submit a single open PR against main or use --stack --atomic at the registered top",
      );
    }
    await checks.single?.(pull);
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
  await checks.stack?.(native);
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

export type SubmitMembers = (
  target: string | undefined,
  stack: boolean,
  signal: AbortSignal,
  retry?: boolean,
) => Promise<MergeMember[]>;

async function inspectStack(native: MergeStack) {
  const cwd = process.cwd();
  const config = await readSpiceRepoConfig(cwd);
  if (config?.trunk !== "main")
    throw new Error("Expected a git-spice worktree tracking main");
  validateSpiceStack(native, await readSpiceBranches(cwd));
}

export function submissionReader(single: LocalChecks["single"]): SubmitMembers {
  return async (target, stack, signal, retry = false) => {
    const pr = await resolvePrNumber(target);
    return resolveMembers(
      pr,
      stack,
      await membershipReader(signal),
      retry ? {} : { stack: inspectStack, single },
    );
  };
}
