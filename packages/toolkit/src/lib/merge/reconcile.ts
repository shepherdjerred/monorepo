import type {
  MergeWork,
  MergeOutcome,
  MergeMember,
} from "@shepherdjerred/ops-model/merge.ts";
import { z } from "zod";
import { SourceGitCommitSchema } from "#lib/ci/source-proof.ts";
import { nativeMergeResult } from "#lib/git-spice/merge-async.ts";
import {
  LandingPullSchema,
  pullPath,
  type GitHubRead,
} from "#lib/git-spice/merge-stack.ts";
import { commitPath, linear, type Verification } from "./preflight.ts";

const landedCommit = SourceGitCommitSchema.extend({
  parents: z.array(z.object({ sha: z.string() })).length(1),
});
const unknown: MergeOutcome = {
  kind: "unknown",
  reason:
    "Awaiting proof of the exact merged commits on main. No write will be repeated.",
};

async function proveCommit(
  read: GitHubRead,
  member: MergeMember,
  sha: string,
  parent: string,
) {
  const [actual, expected] = await Promise.all([
    read(commitPath(sha)).then((body) => landedCommit.parse(body)),
    read(commitPath(member.headSha)).then((body) =>
      SourceGitCommitSchema.parse(body),
    ),
  ]);
  if (
    actual.parents[0]?.sha !== parent ||
    actual.sha !== sha ||
    expected.sha !== member.headSha ||
    expected.tree.sha !== actual.tree.sha
  )
    return null;
  return actual;
}

async function providerReceipt(
  top: MergeMember,
  id: string | null,
  read: GitHubRead,
) {
  if (id === null) return null;
  try {
    return await nativeMergeResult(top, id, read);
  } catch {
    return null;
  }
}

async function confirmRejected(
  members: MergeMember[],
  read: GitHubRead,
  detail?: string,
): Promise<MergeOutcome> {
  for (const member of members) {
    const pull = LandingPullSchema.parse(await read(pullPath(member.pr)));
    if (
      pull.number !== member.pr ||
      pull.head.sha !== member.headSha ||
      pull.merged ||
      pull.state !== "open"
    )
      return unknown;
  }
  const suffix = detail === undefined || detail === "" ? "" : ` (${detail})`;
  return {
    kind: "rejected",
    reason: `GitHub rejected this request${suffix} and all submitted PRs remain open.`,
  };
}

async function mergedCommit(
  io: Pick<Verification, "read" | "mergeCommit">,
  member: MergeMember,
  parent: string,
) {
  const pull = LandingPullSchema.parse(await io.read(pullPath(member.pr)));
  if (
    pull.number !== member.pr ||
    pull.head.sha !== member.headSha ||
    !pull.merged ||
    pull.state !== "closed"
  )
    return null;
  const sha =
    pull.merge_commit_sha ?? (await io.mergeCommit?.(member.pr)) ?? null;
  if (sha === null) return null;
  return proveCommit(io.read, member, sha, parent);
}

async function onMain(
  io: Pick<Verification, "main" | "read">,
  parent: string,
  expected: string | undefined,
) {
  if (expected !== undefined && expected !== parent) return false;
  const main = await io.main();
  return parent === main || (await linear(io.read, parent, main));
}

/** No write capability. A successful HTTP result is insufficient evidence of
 * completion. Require every frozen PR and tree, the exact ordered squash chain
 * onto the prepared base, and membership of the resulting tip on main. */
export async function reconcile(
  work: MergeWork,
  io: Pick<Verification, "main" | "read" | "mergeCommit">,
  mergedSha?: string,
): Promise<MergeOutcome> {
  const top = work.members.at(-1);
  if (!top || !work.prepared) return unknown;
  const provider = await providerReceipt(top, work.githubRequestId, io.read);
  if (provider?.status === "pending")
    return {
      kind: "pending",
      reason: "GitHub is processing the accepted merge request.",
    };
  if (provider?.status === "failed")
    return confirmRejected(work.members, io.read, provider.message);
  const expected =
    provider?.status === "merged" ? provider.details.sha : mergedSha;
  let parent = work.prepared.baseSha;
  const commits: string[] = [];
  for (const member of work.members) {
    const commit = await mergedCommit(io, member, parent);
    if (
      !commit ||
      (member.pr === top.pr && commit.tree.sha !== work.prepared.treeSha)
    )
      return unknown;
    parent = commit.sha;
    commits.push(parent);
  }
  return (await onMain(io, parent, expected))
    ? { kind: "merged", commits }
    : unknown;
}
