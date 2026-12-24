import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import type { RankedRenovateUpdate } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { submitProducerBatch } from "@shepherdjerred/root-scripts/lib/merge-producer.ts";
import type {
  BundlePullRequest,
  RenovateGitHub,
} from "#activities/renovate/publication.ts";
import type {
  DispatchRecord,
  Publication,
} from "#activities/renovate/store.ts";
import { createStructuredLogger } from "#observability/logging.ts";

const log = createStructuredLogger("renovate.landing");
const AUTO_MERGE_EFFORT = new Set<RankedRenovateUpdate["effort"]>([
  "xs",
  "s",
  "m",
]);

/** Submitting the same PR head again returns its current merge batch. */
export async function submitRenovateBundle(
  pr: BundlePullRequest,
  githubToken: string,
): Promise<MergeStatus | undefined> {
  return await submitProducerBatch({
    producer: "renovate",
    pr: String(pr.number),
    githubToken,
    headSha: pr.headSha,
  });
}

/** `conflict` closes the PR and prepares its updates again. */
export type Landing = {
  status: "published" | "blocked" | "conflict";
  reason: string;
};

function batchLanding(
  publication: Publication,
  pr: BundlePullRequest,
  batch: MergeStatus,
): Landing {
  const rejection = `${batch.id}: ${batch.reason ?? "no reason given"}`;
  if (batch.state === "cancelled") {
    publication.failed = true;
    return {
      status: "blocked",
      reason: `Cancelled in the merge queue. ${rejection}`,
    };
  }
  if (batch.state !== "needs-action" || batch.botRebasePending !== undefined) {
    publication.failed = false;
    return {
      status: "published",
      reason: `In the merge queue as ${batch.id}.`,
    };
  }
  // Neither answer below clears an earlier failure of the same batch.
  if (pr.mergeable === null)
    return {
      status: "published",
      reason: `${batch.id} left the merge queue. GitHub is still checking the PR for conflicts.`,
    };
  if (!pr.mergeable)
    return { status: "conflict", reason: "The PR conflicts with main." };
  publication.failed = true;
  return {
    status: "blocked",
    reason: `The merge queue rejected the PR. A person must fix or close it. ${rejection}`,
  };
}

async function advance(
  publication: Publication,
  pr: BundlePullRequest,
  github: RenovateGitHub,
  submit: typeof submitRenovateBundle,
): Promise<Landing> {
  if (
    !publication.candidates.every(({ effort }) => AUTO_MERGE_EFFORT.has(effort))
  )
    return {
      status: "published",
      reason: "An update is larger than M. A person must merge this PR.",
    };
  if (
    pr.headSha !== publication.headSha &&
    !(await github.isMergeQueueUpdate(publication.headSha, pr.headSha))
  ) {
    publication.failed = false;
    return {
      status: "blocked",
      reason:
        "The PR has commits that were not verified with the bundle. A person must merge it.",
    };
  }
  if (!publication.woodpeckerSeen && publication.mergeBatch === undefined)
    return {
      status: "published",
      reason: "Waiting for Woodpecker before entering the merge queue.",
    };
  const batch = await submit(pr, github.token);
  if (batch === undefined)
    return { status: "published", reason: "The merge queue is not active." };
  publication.mergeBatch = { id: batch.id, state: batch.state };
  return batchLanding(publication, pr, batch);
}

/**
 * Move an open bundle PR towards main. A failure affects only this PR: the
 * next run reads the same batch again.
 */
export async function landPublication(
  publication: Publication,
  pr: BundlePullRequest,
  github: RenovateGitHub,
  submit: typeof submitRenovateBundle,
): Promise<Landing> {
  try {
    return await advance(publication, pr, github, submit);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    log("warning", "Renovate bundle did not reach the merge queue", {
      pr: pr.number,
      error: message,
    });
    return {
      status: "published",
      reason: `Could not reach the merge queue. The next run retries: ${message.slice(0, 300)}`,
    };
  }
}

/** False leaves the PR open. The next run decides again. */
export async function closeConflicted(
  pr: BundlePullRequest,
  github: RenovateGitHub,
): Promise<boolean> {
  try {
    return await github.closeConflictedPullRequest(pr.number, pr.headSha);
  } catch (error: unknown) {
    log("warning", "Conflicted Renovate bundle was not closed", {
      pr: pr.number,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

/** A failed PR waits for a person, so its files must not hold other updates. */
export function failedPullRequests(record: DispatchRecord): Set<number> {
  return new Set(
    Object.values(record.value.publications).flatMap(
      ({ failed, prNumber, state }) =>
        failed === true && state === "open" && prNumber !== undefined
          ? [prNumber]
          : [],
    ),
  );
}
