/**
 * Whether a branch's commits carry an extended-tier receipt that covers the
 * extended tasks it affects, judged for the tree at HEAD.
 *
 * A receipt records the tree it tested. It still covers HEAD when the commits
 * after that tree leave its tasks alone: for each receipt the change from the
 * branch commit with the tested tree to HEAD is put through the same task
 * selection as the pull request itself, and a task that change selects is no
 * longer covered by that receipt. That selection includes a task's workspace,
 * its dependencies and Turbo's global inputs, so a later docs-only or
 * unrelated-workspace commit keeps the receipt valid, and any edit that could
 * change the outcome of a covered task voids it for that task. Several
 * receipts may each cover part of the set.
 */

import { parseCommitMessage, type Receipt } from "./receipt.ts";

export type BranchCommit = {
  readonly sha: string;
  readonly tree: string;
  readonly message: string;
};

export type ReceiptFinding = {
  /** The commit whose message carries the receipt. */
  readonly commit: string;
  readonly receipt: Receipt;
  /** The branch commit whose tree the receipt tested, when there is one. */
  readonly testedCommit: string | undefined;
  /** Receipt tasks the later commits changed. */
  readonly invalidated: readonly string[];
  readonly covered: readonly string[];
};

export type Waiver = { readonly commit: string; readonly reason: string };

export type Verdict = {
  readonly required: readonly string[];
  readonly uncovered: readonly string[];
  readonly findings: readonly ReceiptFinding[];
  readonly waivers: readonly Waiver[];
  readonly malformed: readonly { commit: string; line: string }[];
};

export type EvaluateInput = {
  /** Extended tasks the branch affects, from its merge base to HEAD. */
  readonly required: readonly string[];
  /** Commits in `base..HEAD`, newest first. */
  readonly commits: readonly BranchCommit[];
  readonly headTree: string;
  /** Extended tasks the change from `sha` to HEAD selects. */
  readonly selectSince: (sha: string) => Promise<readonly string[]>;
};

function testedCommitFor(
  carrier: BranchCommit,
  tree: string,
  commits: readonly BranchCommit[],
): BranchCommit | undefined {
  return carrier.tree === tree
    ? carrier
    : commits.find((commit) => commit.tree === tree);
}

async function judgeReceipt(
  carrier: BranchCommit,
  receipt: Receipt,
  input: EvaluateInput,
): Promise<ReceiptFinding> {
  const tested = testedCommitFor(carrier, receipt.tree, input.commits);
  if (tested === undefined) {
    return {
      commit: carrier.sha,
      receipt,
      testedCommit: undefined,
      invalidated: [],
      covered: [],
    };
  }
  const later =
    tested.tree === input.headTree
      ? new Set<string>()
      : new Set(await input.selectSince(tested.sha));
  return {
    commit: carrier.sha,
    receipt,
    testedCommit: tested.sha,
    invalidated: receipt.steps.filter((step) => later.has(step)),
    covered: receipt.steps.filter((step) => !later.has(step)),
  };
}

export async function evaluate(input: EvaluateInput): Promise<Verdict> {
  const findings: ReceiptFinding[] = [];
  const waivers: Waiver[] = [];
  const malformed: { commit: string; line: string }[] = [];
  if (input.required.length > 0) {
    for (const commit of input.commits) {
      const parsed = parseCommitMessage(commit.message);
      for (const reason of parsed.waivers) {
        waivers.push({ commit: commit.sha, reason });
      }
      for (const line of parsed.malformed) {
        malformed.push({ commit: commit.sha, line });
      }
      for (const receipt of parsed.receipts) {
        findings.push(await judgeReceipt(commit, receipt, input));
      }
    }
  }
  const covered = new Set(findings.flatMap((finding) => finding.covered));
  return {
    required: input.required,
    uncovered: input.required.filter((task) => !covered.has(task)),
    findings,
    waivers,
    malformed,
  };
}

export type Outcome = "not-affected" | "verified" | "waived" | "missing";

export function outcomeOf(verdict: Verdict): Outcome {
  if (verdict.required.length === 0) return "not-affected";
  if (verdict.uncovered.length === 0) return "verified";
  return verdict.waivers.length > 0 ? "waived" : "missing";
}
