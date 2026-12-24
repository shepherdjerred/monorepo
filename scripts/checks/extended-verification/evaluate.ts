/**
 * Whether a branch's commits carry extended-tier receipts that cover the
 * extended tasks it affects, judged for the content at HEAD.
 *
 * A receipt records a fingerprint per task: a hash of everything the task
 * depends on (see fingerprint.ts). It covers a task when that fingerprint
 * equals the task's fingerprint at HEAD, so where in the branch the receipt
 * sits and how often the branch was rebased do not matter, and any edit to the
 * task's inputs voids it for that task only. Several receipts may each cover
 * part of the set.
 */

import { parseCommitMessage, type Receipt } from "./receipt.ts";

export type BranchCommit = {
  readonly sha: string;
  readonly message: string;
};

export type ReceiptFinding = {
  /** The commit whose message carries the receipt. */
  readonly commit: string;
  readonly covered: readonly string[];
  /** Receipt tasks whose inputs at HEAD differ from what was tested. */
  readonly stale: readonly string[];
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
  /** The fingerprint of every extended task at HEAD; read only for a receipt. */
  readonly fingerprintsAtHead: () => Promise<ReadonlyMap<string, string>>;
};

export async function evaluate(input: EvaluateInput): Promise<Verdict> {
  const receipts: { commit: string; receipt: Receipt }[] = [];
  const waivers: Waiver[] = [];
  const malformed: { commit: string; line: string }[] = [];
  if (input.required.length > 0) {
    for (const { sha, message } of input.commits) {
      const parsed = parseCommitMessage(message);
      waivers.push(
        ...parsed.waivers.map((reason) => ({ commit: sha, reason })),
      );
      malformed.push(
        ...parsed.malformed.map((line) => ({ commit: sha, line })),
      );
      receipts.push(
        ...parsed.receipts.map((receipt) => ({ commit: sha, receipt })),
      );
    }
  }
  const atHead =
    receipts.length === 0
      ? new Map<string, string>()
      : await input.fingerprintsAtHead();
  const findings = receipts.map(({ commit, receipt }) => {
    const covered: string[] = [];
    const stale: string[] = [];
    for (const [task, fingerprint] of receipt) {
      (atHead.get(task) === fingerprint ? covered : stale).push(task);
    }
    return { commit, covered, stale };
  });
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
