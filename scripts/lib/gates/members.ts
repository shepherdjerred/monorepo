/** Measure each submitted branch against its own staged parent, before the
 * tip's single checkout, dependency install and task graph. */
import { z } from "zod";
import { judgeChanges } from "../../checks/large-change/evaluate.ts";
import type { Change } from "../../checks/large-change/measure.ts";
import { gitText, subjectOf } from "./git.ts";

const Members = z
  .array(
    z.object({
      branch: z.string().min(1),
      base: z.string().min(1),
      pr: z.int().positive().optional(),
    }),
  )
  .min(1);

export async function checkMembers(
  input: string,
  {
    root,
    main,
    head,
    ref,
    log,
  }: {
    root: string;
    main: string;
    head: string;
    ref: string | undefined;
    log: (line: string) => void;
  },
  tip: Awaited<ReturnType<typeof subjectOf>>,
): Promise<number> {
  const members = Members.parse(JSON.parse(input));
  const staged = new Map([["main", main]]);
  const changes: Change[] = [];
  const resolve = async (branch: string) => {
    const name = `refs/heads/${branch}`;
    if (name === ref) return head;
    return gitText(root, ["rev-parse", "--verify", `${name}^{commit}`]);
  };
  const stage = async (branch: string, base: string, sha: string) => {
    const subject =
      base === main && sha === head ? tip : await subjectOf(root, base, sha);
    // The merge-conflict check owns conflicts. Like the tip gates, judge
    // the branch's own changes from the fork when it cannot be staged.
    if (!subject.merged)
      log(
        `gates: measuring ${branch} from its fork because the merge conflicts`,
      );
    staged.set(branch, subject.commit);
    return subject;
  };
  // git-spice lists parents first. A branch-only submit still needs the
  // parent's staged tree, but the parent is outside the scope of the check.
  for (const { branch, base: parent, pr } of members) {
    let base = staged.get(parent);
    if (base === undefined) {
      const parentSubject = await stage(parent, main, await resolve(parent));
      base = parentSubject.commit;
    }
    const sha = await resolve(branch);
    const subject = await stage(branch, base, sha);
    const fork = subject.merged
      ? await gitText(root, ["merge-base", sha, base])
      : subject.base;
    const label = pr === undefined ? branch : `PR #${String(pr)} (${branch})`;
    changes.push({
      label,
      base: subject.base,
      head: subject.commit,
      own: { base: fork, head: sha },
    });
  }
  return judgeChanges(root, changes, { json: false, log });
}
