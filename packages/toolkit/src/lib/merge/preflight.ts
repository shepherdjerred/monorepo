import {
  readMergeStack,
  type MergeStackMember,
} from "@shepherdjerred/ops-model/merge-stack.ts";
import type {
  MergeWork,
  MergeOutcome,
  MergePrepared,
} from "@shepherdjerred/ops-model/merge.ts";
import { REPOSITORY } from "#lib/ci/github.ts";
import { z } from "zod";
import { producerMember } from "@shepherdjerred/ops-model/merge-producer.ts";
import type { Snapshot } from "#lib/ci/readiness.ts";
import {
  SourceAncestrySchema,
  SourceGitCommitSchema,
} from "#lib/ci/source-proof.ts";
import {
  LandingPullSchema,
  pullPath,
  type GitHubRead,
} from "#lib/git-spice/merge-stack.ts";
import { verifyStackMembers } from "./preflight-stack.ts";

export type Verification = {
  read: GitHubRead;
  mergeCommit?: (pr: number) => Promise<string | null>;
  producerLogin?: string | undefined;
  main: () => Promise<string>;
  snapshot: (pr: number) => Promise<Snapshot>;
};
const root = `/repos/${REPOSITORY}`;
export const commitPath = (sha: string) => `${root}/git/commits/${sha}`;
export const comparisonPath = (base: string, head: string) =>
  `${root}/compare/${base}...${head}`;

function blocked(reason: string, pr?: number): MergeOutcome {
  return { kind: "needs-action", reason, affectedPr: pr };
}

export type CandidateMember = Omit<MergeStackMember, "author">;

export class ProducerScopeError extends Error {}
const ObservedRepoSchema = z.object({ full_name: z.string() }).nullable();
const ObservedPullSchema = z.object({
  number: z.int().positive(),
  head: z.object({
    sha: z.string().regex(/^[a-f0-9]{40}$/u),
    ref: z.string(),
    repo: ObservedRepoSchema,
  }),
  base: z.object({ ref: z.string(), repo: ObservedRepoSchema }),
  draft: z.boolean(),
  merged: z.boolean(),
  auto_merge: z.object({}).nullable(),
  user: z.object({ login: z.string(), type: z.string() }),
  state: z.enum(["open", "closed"]),
});

function publisherAllowed(
  work: MergeWork,
  raw: unknown,
  login: string | undefined,
) {
  if (work.producer === undefined) return true;
  if (login === undefined || work.recovery !== undefined) return false;
  // Never convert a transport failure or an unreadable response into a
  // cancellation. Only a definitive mismatch releases a producer reservation.
  const observed = ObservedPullSchema.parse(raw);
  const expected = work.members[0];
  if (observed.number !== expected?.pr) return false;
  const member = producerMember(work.producer, login, raw);
  if (member?.headSha !== expected.headSha) throw new ProducerScopeError();
  return true;
}

async function single(
  work: MergeWork,
  top: MergeWork["members"][number],
  io: Verification,
) {
  const raw = await io.read(pullPath(top.pr));
  if (!publisherAllowed(work, raw, io.producerLogin)) return null;
  const pull = LandingPullSchema.parse(raw);
  if (
    pull.state !== "open" ||
    pull.merged ||
    pull.stack != null ||
    pull.base.ref !== "main" ||
    pull.number !== top.pr ||
    pull.head.sha !== top.headSha
  )
    return null;
  return {
    number: null,
    members: [
      {
        ...top,
        baseRef: pull.base.ref,
        baseSha: pull.base.sha,
        headRef: pull.head.ref,
      },
    ],
  };
}

/** Only accept a whole registered stack, never a prefix selected by PR number alone. */
async function membership(work: MergeWork, io: Verification) {
  const top = work.members.at(-1);
  if (!top || (work.mode === "single") !== (work.members.length === 1))
    return null;
  if (work.mode === "single") {
    return single(work, top, io);
  }
  if (work.producer !== undefined) return null;
  const stack = await readMergeStack(top.pr, io.read);
  if (
    stack?.trunk !== "main" ||
    stack.members.length !== work.members.length ||
    stack.members.some(
      (item, i) =>
        item.pr !== work.members[i]?.pr ||
        item.headSha !== work.members[i].headSha,
    )
  )
    return null;
  return stack;
}

export async function linear(read: GitHubRead, base: string, head: string) {
  const pair = SourceAncestrySchema.parse(
    await read(comparisonPath(base, head)),
  );
  return (
    pair.status === "ahead" &&
    pair.base_commit.sha === base &&
    pair.merge_base_commit.sha === base
  );
}

async function revalidate(
  work: MergeWork,
  io: Verification,
  stack: NonNullable<Awaited<ReturnType<typeof membership>>>,
  baseSha: string,
) {
  const now = await membership(work, io);
  if (
    now?.number !== stack.number ||
    !now.members.every(
      (row, i) =>
        row.baseRef === stack.members[i]?.baseRef &&
        row.baseSha === stack.members[i].baseSha &&
        row.headRef === stack.members[i].headRef,
    ) ||
    (await io.main()) !== baseSha
  )
    return blocked("Candidate changed during verification");

  return null;
}

/** Worker has no trusted checkout. Require each revision to already contain its parent.
 * GitHub's stack.base.sha can describe an older revision. Read main separately. */
export async function verifyCandidate(
  work: MergeWork,
  io: Verification,
): Promise<MergeOutcome> {
  const baseSha = await io.main();
  const stack = await membership(work, io);
  const top = stack?.members.at(-1);
  if (!stack || !top)
    return blocked(
      "Expected the submitted open head(s), order and protected trunk",
    );
  const checked = await verifyStackMembers({
    work,
    io,
    stack,
    baseSha,
    isLinear: (base, head) => linear(io.read, base, head),
  });
  if (checked.kind === "stop") return checked.outcome;
  const { needsTrain, pipelineUrl, ci } = checked;
  if (needsTrain) {
    return {
      kind: "needs-train",
      baseSha,
      reason: `Queued for Merge Train assembly onto ${baseSha.slice(0, 10)}`,
      pipelineUrl,
      ci,
    };
  }
  const commit = SourceGitCommitSchema.parse(
    await io.read(commitPath(top.headSha)),
  );
  if (commit.sha !== top.headSha)
    return blocked("Mismatched top commit", top.pr);
  const prepared: MergePrepared = {
    baseSha,
    treeSha: commit.tree.sha,
    stackNumber: stack.number,
  };
  const mismatch = await revalidate(work, io, stack, baseSha);
  if (mismatch !== null) return mismatch;
  return { kind: "ready", prepared, pipelineUrl, ci };
}
