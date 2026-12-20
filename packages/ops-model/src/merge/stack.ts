import { createHash } from "node:crypto";
import { z } from "zod";

const positive = z.number().int().positive();
const branch = z.object({
  ref: z.string().min(1),
  sha: z.string().regex(/^[0-9a-f]{40}$/u),
});
const membership = z.object({
  number: positive,
  head: branch,
  base: branch,
  stack: z
    .object({
      number: positive,
      position: positive,
      size: positive,
      base: branch,
    })
    .nullish(),
});
const entry = branch.extend({ repo: z.object({ id: positive }) });
const stackResponse = z.object({
  number: positive,
  open: z.literal(true),
  base: z.object({ ref: z.string().min(1) }),
  pull_requests: z
    .array(
      z.object({
        number: positive,
        user: z.object({ login: z.string().min(1) }),
        head: entry,
        base: entry,
        state: z.enum(["open", "closed"]),
        merged_at: z.string().nullable(),
      }),
    )
    .min(1),
});

export type MergeStackMember = {
  pr: number;
  author: string;
  headRef: string;
  headSha: string;
  baseRef: string;
  baseSha: string;
};
export type MergeStack = {
  number: number;
  trunk: string;
  members: MergeStackMember[];
};

/** A successful top pipeline attests to this precise base and ordered live chain. */
export function stackReceiptName(
  base: string,
  members: readonly { pr: number; headSha: string }[],
): string {
  const payload = JSON.stringify([
    base,
    members.map((member) => [member.pr, member.headSha]),
  ]);
  return `stack-main-${createHash("sha256").update(payload).digest("hex").slice(0, 40)}`;
}

export class MergeStackChangedError extends Error {}

/** Only a GitHub-registered stack can override the branch used for protection.
 * Cross-check the requested PR and ordered live chain. Never infer from branch names. */
export async function readMergeStack(
  pr: number,
  read: (path: string) => Promise<unknown>,
): Promise<MergeStack | null> {
  const root = "/repos/shepherdjerred/monorepo";
  const pull = membership.parse(
    await read(`${root}/pulls/${String(positive.parse(pr))}`),
  );
  if (pull.number !== pr)
    throw new MergeStackChangedError("Unexpected pull request identity");
  const identity = pull.stack;
  if (identity == null) return null;
  const stack = stackResponse.parse(
    await read(`${root}/stacks/${String(identity.number)}`),
  );
  const rows = stack.pull_requests.filter((row) => row.state === "open");
  // Position and size include historical (already merged) lower members.
  const selected = stack.pull_requests[identity.position - 1];
  if (
    identity.number !== stack.number ||
    identity.base.ref !== stack.base.ref ||
    identity.size !== stack.pull_requests.length ||
    selected?.number !== pr ||
    selected.state !== "open" ||
    selected.head.sha !== pull.head.sha ||
    selected.head.ref !== pull.head.ref ||
    selected.base.sha !== pull.base.sha ||
    selected.base.ref !== pull.base.ref
  ) {
    throw new MergeStackChangedError(
      "GitHub stack changed during membership lookup",
    );
  }
  return {
    number: stack.number,
    trunk: stack.base.ref,
    members: liveChain(rows, selected.base.repo.id, identity.base.ref),
  };
}

function liveChain(
  rows: z.infer<typeof stackResponse>["pull_requests"],
  repoId: number,
  trunk: string,
) {
  const members: MergeStackMember[] = [];
  const prs = new Set<number>();
  const refs = new Set([trunk]);
  const heads = new Set<string>();
  for (const row of rows) {
    const before = members.at(-1);
    if (
      row.merged_at !== null ||
      row.head.repo.id !== repoId ||
      row.base.repo.id !== repoId ||
      row.base.ref !== (before?.headRef ?? trunk) ||
      (before !== undefined && row.base.sha !== before.headSha) ||
      prs.has(row.number) ||
      refs.has(row.head.ref) ||
      heads.has(row.head.sha)
    ) {
      throw new MergeStackChangedError("Invalid or changed GitHub stack chain");
    }
    prs.add(row.number);
    refs.add(row.head.ref);
    heads.add(row.head.sha);
    members.push({
      pr: row.number,
      author: row.user.login,
      headRef: row.head.ref,
      headSha: row.head.sha,
      baseRef: row.base.ref,
      baseSha: row.base.sha,
    });
  }
  return members;
}
