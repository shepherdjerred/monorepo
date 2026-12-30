import type {
  MergeMainCoverageTarget,
  MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";
import type {
  MergeTrainOutcome,
  MergeTrainStatus,
  MergeTrainWork,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { createGitHubAppInstallationToken } from "#lib/github-app-token.ts";
import { z } from "zod";
import { observeMergeMainWithEvidence } from "./merge-main.ts";
import {
  findLatestGreenMainPush,
  type AncestorChecker,
} from "./merge-main-coverage.ts";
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

const GitHubCompareSchema = z.object({
  status: z.enum(["ahead", "behind", "identical", "diverged"]),
  behind_by: z.number().int().nonnegative(),
});

export type BackfillDeps = {
  env: Readonly<Record<string, string | undefined>>;
  signal: AbortSignal;
  request?: (url: string, init: RequestInit) => Promise<Response>;
  mint?: typeof createGitHubAppInstallationToken;
  isAncestor?: AncestorChecker;
};

/**
 * Creates a lazily authenticated GitHub Compare ancestor checker. Normal
 * healthy/pending main observations never mint a GitHub token; a read-only
 * `contents: "read"` token is minted only if an exact push actually failed and
 * a later green main push needs ancestry verification.
 */
export function createGitHubAncestorChecker(
  env: MergeWorkerCredentials,
  deps: Pick<BackfillDeps, "request" | "mint">,
): AncestorChecker {
  const request = deps.request ?? fetch;
  const mint = deps.mint ?? createGitHubAppInstallationToken;
  const cache = new Map<string, boolean>();
  let tokenPromise: Promise<string> | undefined;

  async function mintReadToken(signal: AbortSignal): Promise<string> {
    const minted = await mint({
      ...mergeAppTokenRequest(env, request, signal),
      permissions: { contents: "read" },
    });
    return minted.token;
  }

  async function readToken(signal: AbortSignal): Promise<string> {
    tokenPromise ??= mintReadToken(signal);
    try {
      return await tokenPromise;
    } catch (error) {
      tokenPromise = undefined;
      throw error;
    }
  }

  return async (ancestorSha, descendantSha, signal) => {
    if (ancestorSha === descendantSha) return true;
    const key = `${ancestorSha}:${descendantSha}`;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    const token = await readToken(signal);
    const response = await request(
      `https://api.github.com/repos/${REPOSITORY}/compare/${ancestorSha}...${descendantSha}`,
      {
        method: "GET",
        redirect: "error",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2022-11-28",
        },
        signal,
      },
    );
    if (!response.ok) return false;
    const parsed = GitHubCompareSchema.safeParse(
      await response.json().catch(() => null),
    );
    if (!parsed.success) return false;
    const isCovered =
      parsed.data.status === "identical" ||
      (parsed.data.status === "ahead" && parsed.data.behind_by === 0);
    cache.set(key, isCovered);
    return isCovered;
  };
}

type StaleCandidate = {
  readonly id: string;
  readonly tip: string;
  readonly failedPipelineId: number | undefined;
};

async function backfillCandidates(options: {
  candidates: readonly StaleCandidate[];
  path:
    | "/api/merge/internal/v1/covered-main"
    | "/api/merge/internal/v1/train/covered-main";
  label: string;
  env: MergeWorkerCredentials;
  deps: BackfillDeps;
}): Promise<string[]> {
  const { candidates, path, label, env, deps } = options;
  const bounded = candidates.slice(0, MAX_STALE_MAIN_BACKFILL_PER_TICK);
  if (bounded.length === 0) return [];
  const signal = AbortSignal.any([deps.signal, AbortSignal.timeout(25_000)]);
  const latestGreen = await findLatestGreenMainPush({
    token: env.MERGE_WOODPECKER_TOKEN,
    signal,
    ...(deps.request === undefined ? {} : { request: deps.request }),
  });
  if (latestGreen === undefined) return [];
  const isAncestor = deps.isAncestor ?? createGitHubAncestorChecker(env, deps);
  const cleared: string[] = [];
  for (const item of bounded) {
    if (
      item.failedPipelineId !== undefined &&
      latestGreen.id <= item.failedPipelineId
    ) {
      continue;
    }
    const covered = await isAncestor(
      item.tip,
      latestGreen.commit,
      signal,
    ).catch(() => false);
    if (!covered) continue;
    await reportCovered({
      path,
      label,
      id: item.id,
      coveredBy: latestGreen,
      env,
      deps: { ...deps, signal },
    });
    cleared.push(item.id);
  }
  return cleared;
}

async function reportCovered(options: {
  path:
    | "/api/merge/internal/v1/covered-main"
    | "/api/merge/internal/v1/train/covered-main";
  label: string;
  id: string;
  coveredBy: MergeMainCoverageTarget;
  env: MergeWorkerCredentials;
  deps: BackfillDeps;
}): Promise<void> {
  const { path, label, id, coveredBy, env, deps } = options;
  await postMergeHub({
    env: deps.env,
    signal: deps.signal,
    ...(deps.request === undefined ? {} : { request: deps.request }),
    path,
    label,
    body: {
      requestId: crypto.randomUUID(),
      id,
      coveredBy,
    },
    token: env.MERGE_WORKER_TOKEN,
    allowNotFoundWork: true,
  });
}

/**
 * Bounded per-tick backfill that clears historical `merged` batches whose
 * failed exact `main` push is provably covered by a newer green `main` push.
 */
export async function backfillCoveredMainProofs(
  batches: readonly MergeStatus[],
  env: MergeWorkerCredentials,
  deps: BackfillDeps,
): Promise<string[]> {
  const candidates: StaleCandidate[] = [];
  for (const batch of batches) {
    if (
      batch.state !== "merged" ||
      !batch.needsAction ||
      batch.mainPipeline?.status !== "failed"
    ) {
      continue;
    }
    const tip = batch.commits.at(-1);
    if (tip === undefined) continue;
    candidates.push({
      id: batch.id,
      tip,
      failedPipelineId: batch.mainPipeline.id,
    });
  }
  return backfillCandidates({
    candidates,
    path: "/api/merge/internal/v1/covered-main",
    label: "Merge covered-main",
    env,
    deps,
  });
}

/**
 * Bounded per-tick backfill for historical `merged` Merge Trains whose failed
 * exact `main` push is provably covered by a newer green `main` push.
 */
export async function backfillCoveredTrainMainProofs(
  trains: readonly MergeTrainStatus[],
  env: MergeWorkerCredentials,
  deps: BackfillDeps,
): Promise<string[]> {
  const candidates: StaleCandidate[] = [];
  for (const train of trains) {
    if (
      train.state !== "merged" ||
      !train.needsAction ||
      train.mainPipeline?.status !== "failed"
    ) {
      continue;
    }
    const tip = train.members
      .filter((member) => member.status === "landed")
      .flatMap((member) => member.landedCommits)
      .at(-1);
    if (tip === undefined) continue;
    candidates.push({
      id: train.id,
      tip,
      failedPipelineId: train.mainPipeline.id,
    });
  }
  return backfillCandidates({
    candidates,
    path: "/api/merge/internal/v1/train/covered-main",
    label: "Merge train covered-main",
    env,
    deps,
  });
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

function missingLanding(work: MergeTrainWork): MergeTrainOutcome {
  // Hub ends such a train as failed on its own. This settles one that an
  // older Hub left waiting for a main proof that cannot exist.
  return {
    kind: "landed",
    reason: "No batch from this train landed on main.",
    memberResults: work.members.map((member) => ({
      batchId: member.batchId,
      status:
        member.status === "landed"
          ? "landed"
          : member.status === "needs_action"
            ? "needs_action"
            : "aborted",
      commits: member.landedCommits,
      githubRequestId: member.githubRequestId,
      ...(member.reason === undefined ? {} : { reason: member.reason }),
    })),
  };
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
  if (commits.length === 0) return missingLanding(work);
  const { outcome: proof, mainWorkflows } = await observeMergeMainWithEvidence({
    commits,
    landedAt,
    token: env.MERGE_WOODPECKER_TOKEN,
    signal: deps.signal,
    isAncestor: deps.isAncestor ?? createGitHubAncestorChecker(env, deps),
    ...(deps.request === undefined ? {} : { request: deps.request }),
  });
  const memberResults = landedMembers.map((member) => ({
    batchId: member.batchId,
    status: "landed" as const,
    commits: member.landedCommits,
    githubRequestId: member.githubRequestId,
  }));
  if (proof.kind === "merged" && proof.mainPipeline !== undefined) {
    return {
      kind: "merged",
      memberResults,
      mainPipeline: proof.mainPipeline,
      ...(mainWorkflows !== undefined && work.evidenceEnabled === true
        ? { mainWorkflows }
        : {}),
    };
  }
  return {
    kind: "landed",
    reason:
      proof.kind === "landed"
        ? proof.reason
        : "Waiting for main CI proof on landed Merge Train tip.",
    memberResults,
    ...(proof.kind === "landed" && proof.mainPipeline !== undefined
      ? { mainPipeline: proof.mainPipeline }
      : {}),
  };
}
