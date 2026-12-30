import { mergeMainCoverage } from "@shepherdjerred/ops-clients/merge/main-coverage.ts";
import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import {
  mergeMainProof,
  type AncestorChecker,
  type StaleMainCandidate,
} from "@shepherdjerred/ops-model/merge/main-proof.ts";
import type {
  MergeTrainOutcome,
  MergeTrainStatus,
  MergeTrainWork,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { createGitHubAppInstallationToken } from "#lib/github-app-token.ts";
import { observeMergeMainWithEvidence } from "./merge-main.ts";
import {
  mergeAppTokenRequest,
  postMergeHub,
  type MergeWorkerCredentials,
} from "./merge-shared.ts";

const REPOSITORY = "shepherdjerred/monorepo";
export const MAX_STALE_MAIN_BACKFILL_PER_TICK = 5;
export const MERGE_STALE_MAIN_CAPABILITY_HEADER = {
  "X-Merge-Capabilities": "stale-main-proofs",
} as const;

export type BackfillDeps = {
  env: Readonly<Record<string, string | undefined>>;
  signal: AbortSignal;
  request?: (url: string, init: RequestInit) => Promise<Response>;
  mint?: typeof createGitHubAppInstallationToken;
  isAncestor?: AncestorChecker;
};

/** Lazily authenticated GitHub Compare ancestor checker (`contents: "read"`). */
export function createGitHubAncestorChecker(
  env: MergeWorkerCredentials,
  deps: Pick<BackfillDeps, "request" | "mint">,
): AncestorChecker {
  const request = deps.request ?? fetch;
  const mint = deps.mint ?? createGitHubAppInstallationToken;
  let tokenPromise: Promise<{ token: string }> | undefined;
  return mergeMainCoverage.createGitHubCompareAncestorChecker({
    repository: REPOSITORY,
    ...(deps.request === undefined ? {} : { request: deps.request }),
    readToken: async (signal) => {
      tokenPromise ??= mint({
        ...mergeAppTokenRequest(env, request, signal),
        permissions: { contents: "read" },
      });
      try {
        const minted = await tokenPromise;
        return minted.token;
      } catch (error) {
        tokenPromise = undefined;
        throw error;
      }
    },
  });
}

function backfillCandidates(
  candidates: readonly StaleMainCandidate[],
  target: {
    path:
      | "/api/merge/internal/v1/covered-main"
      | "/api/merge/internal/v1/train/covered-main";
    label: string;
  },
  env: MergeWorkerCredentials,
  deps: BackfillDeps,
): Promise<string[]> {
  return mergeMainCoverage.backfillStaleMainProofs({
    candidates,
    maxPerTick: MAX_STALE_MAIN_BACKFILL_PER_TICK,
    woodpeckerToken: env.MERGE_WOODPECKER_TOKEN,
    isAncestor: deps.isAncestor ?? createGitHubAncestorChecker(env, deps),
    signal: deps.signal,
    ...(deps.request === undefined ? {} : { request: deps.request }),
    onCovered: async (id, coveredBy, signal) => {
      await postMergeHub({
        env: deps.env,
        signal,
        ...(deps.request === undefined ? {} : { request: deps.request }),
        path: target.path,
        label: target.label,
        body: { requestId: crypto.randomUUID(), id, coveredBy },
        token: env.MERGE_WORKER_TOKEN,
        allowNotFoundWork: true,
      });
    },
  });
}

export function backfillCoveredMainProofs(
  batches: readonly MergeStatus[],
  env: MergeWorkerCredentials,
  deps: BackfillDeps,
): Promise<string[]> {
  return backfillCandidates(
    mergeMainProof.collectStaleBatchCandidates(batches),
    {
      path: "/api/merge/internal/v1/covered-main",
      label: "Merge covered-main",
    },
    env,
    deps,
  );
}

export function backfillCoveredTrainMainProofs(
  trains: readonly MergeTrainStatus[],
  env: MergeWorkerCredentials,
  deps: BackfillDeps,
): Promise<string[]> {
  return backfillCandidates(
    mergeMainProof.collectStaleTrainCandidates(trains),
    {
      path: "/api/merge/internal/v1/train/covered-main",
      label: "Merge train covered-main",
    },
    env,
    deps,
  );
}

export async function runBestEffortClaimSideEffect<T>(
  items: readonly T[] | undefined,
  run: (items: readonly T[]) => Promise<unknown>,
  signal: AbortSignal,
): Promise<void> {
  if (items === undefined || items.length === 0) return;
  try {
    await run(items);
  } catch {
    signal.throwIfAborted();
  }
}

export async function observeLandedTrain(
  work: MergeTrainWork,
  landedAt: string,
  env: MergeWorkerCredentials,
  deps: BackfillDeps,
): Promise<MergeTrainOutcome> {
  const landedMembers = work.members.filter(
    (member) => member.status === "landed" && member.landedCommits.length > 0,
  );
  const commits = landedMembers.flatMap((member) => member.landedCommits);
  if (commits.length === 0) return mergeMainProof.missingLanding(work);
  const { outcome: proof, mainWorkflows } = await observeMergeMainWithEvidence({
    commits,
    landedAt,
    token: env.MERGE_WOODPECKER_TOKEN,
    signal: deps.signal,
    isAncestor: deps.isAncestor ?? createGitHubAncestorChecker(env, deps),
    ...(deps.request === undefined ? {} : { request: deps.request }),
  });
  return mergeMainProof.buildLandedTrainOutcome(
    landedMembers,
    proof,
    mainWorkflows,
    work.evidenceEnabled,
  );
}
