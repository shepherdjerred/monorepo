import { z } from "zod";
import type { MergeMember } from "@shepherdjerred/ops-model/merge.ts";
import { REPOSITORY } from "#lib/ci/github.ts";
import {
  LandingPullSchema,
  pullPath,
  resolveMembers,
  type GitHubRead,
} from "./merge-stack.ts";

const Pull = LandingPullSchema.extend({
  state: z.literal("open"),
  merged: z.literal(false),
  draft: z.literal(false),
  auto_merge: z.null(),
  node_id: z.string().min(1),
});
export type RefreshPull = z.infer<typeof Pull>;
const sha = z.string().regex(/^[a-f0-9]{40}$/u);
const children = z.array(z.object({ number: z.int().positive() }));

async function verifyChildren(pulls: RefreshPull[], read: GitHubRead) {
  for (const [index, pull] of pulls.entries()) {
    const next = pulls[index + 1];
    const url = `/repos/${REPOSITORY}/pulls?state=open&base=${encodeURIComponent(pull.head.ref)}&per_page=2`;
    const active = children.parse(await read(url));
    if (
      active.length !== (next === undefined ? 0 : 1) ||
      active[0]?.number !== next?.number
    )
      throw new Error(
        "Additional or changed GitHub dependents. Review them manually.",
      );
  }
}

export function sameBranches(original: RefreshPull[], current: RefreshPull[]) {
  if (
    current.some(
      (pull, i) =>
        pull.head.ref !== original[i]?.head.ref ||
        pull.node_id !== original[i].node_id ||
        pull.stack?.number !== original[i].stack?.number ||
        pull.base.ref !== original[i].base.ref,
    )
  )
    throw new Error(
      "Main or pull request branches changed during refresh. Inspect the stack.",
    );
}

function verifyPublishedMembers(pulls: RefreshPull[], members: MergeMember[]) {
  for (const [index, pull] of pulls.entries()) {
    const prior = pulls[index - 1];
    const expected = members[index];
    if (
      pull.number !== expected?.pr ||
      pull.head.sha !== expected.headSha ||
      pull.base.ref !== (prior?.head.ref ?? "main") ||
      (prior !== undefined && pull.base.sha !== prior.head.sha) ||
      !/^\w[\w./-]*$/u.test(pull.head.ref) ||
      pull.head.ref === "main"
    )
      throw new Error(
        "PR identity, branch, parent or head changed. Review the published stack.",
      );
  }
}

export async function observeRefreshPulls(
  members: MergeMember[],
  read: GitHubRead,
): Promise<RefreshPull[]> {
  const top = members.at(-1);
  if (top === undefined) throw new Error("Missing top PR");
  const pulls = await Promise.all(
    members.map(async (m) => Pull.parse(await read(pullPath(m.pr)))),
  );
  verifyPublishedMembers(pulls, members);
  if (members.length > 1) {
    const native = await resolveMembers(top.pr, true, read);
    if (
      native.length !== members.length ||
      native.some(
        (m, i) => m.pr !== members[i]?.pr || m.headSha !== members[i].headSha,
      )
    )
      throw new Error(
        "Registered stack changed. Review the complete stack before retrying.",
      );
  } else if (pulls[0]?.stack != null) {
    throw new Error("A single PR cannot refresh part of a registered stack.");
  }
  await verifyChildren(pulls, read);
  return pulls;
}

export async function remoteMain(
  git: (...args: string[]) => Promise<string>,
): Promise<string> {
  const rows = await git("ls-remote", "--refs", "origin", "refs/heads/main");
  const entry = rows
    .split("\n")
    .find((line) => line.endsWith("\trefs/heads/main"));
  const parsed = sha.safeParse(entry?.split("\t")[0]);
  if (!parsed.success)
    throw new Error("Remote branch moved. Inspect origin before retrying.");
  return parsed.data;
}
