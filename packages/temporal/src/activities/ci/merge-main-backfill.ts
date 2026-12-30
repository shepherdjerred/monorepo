import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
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

/** Lazily authenticated GitHub Compare ancestor checker (`contents: "read"`). */
export function createGitHubAncestorChecker(
  env: MergeWorkerCredentials,
  deps: Pick<BackfillDeps, "request" | "mint">,
): AncestorChecker {
  const request = deps.request ?? fetch;
  const mint = deps.mint ?? createGitHubAppInstallationToken;
  const cache = new Map<string, boolean>();
  let tokenPromise: Promise<{ token: string }> | undefined;
  async function readToken(signal: AbortSignal): Promise<string> {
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
  }
  return async (ancestorSha, descendantSha, signal) => {
    if (ancestorSha === descendantSha) return true;
    const key = `${ancestorSha}:${descendantSha}`;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    const response = await request(
      `https://api.github.com/repos/${REPOSITORY}/compare/${ancestorSha}...${descendantSha}`,
      {
        method: "GET",
        redirect: "error",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${await readToken(signal)}`,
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

type FailedMergedRow = {
  readonly id: string;
  readonly state: string;
  readonly needsAction: boolean;
  readonly mainPipeline?:
    | {
        readonly status: string;
        readonly id?: number | undefined;
      }
    | undefined;
};

function collectStaleCandidates<T extends FailedMergedRow>(
  rows: readonly T[],
  tipOf: (row: T) => string | undefined,
): StaleCandidate[] {
  const candidates: StaleCandidate[] = [];
  for (const row of rows) {
    if (
      row.state !== "merged" ||
      !row.needsAction ||
      row.mainPipeline?.status !== "failed"
    ) {
      continue;
    }
    const tip = tipOf(row);
    if (tip !== undefined) {
      candidates.push({
        id: row.id,
        tip,
        failedPipelineId: row.mainPipeline.id,
      });
    }
  }
  return candidates;
}

async function backfillCandidates(
  candidates: readonly StaleCandidate[],
  target: {
    path:
      | "/api/merge/internal/v1/covered-main"
      | "/api/merge/internal/v1/train/covered-main";
    label: string;
  },
  env: MergeWorkerCredentials,
  deps: BackfillDeps,
): Promise<string[]> {
  const bounded = candidates.slice(0, MAX_STALE_MAIN_BACKFILL_PER_TICK);
  if (bounded.length === 0) return [];
  const signal = AbortSignal.any([deps.signal, AbortSignal.timeout(25_000)]);
  const req = deps.request === undefined ? {} : { request: deps.request };
  const latestGreen = await findLatestGreenMainPush({
    token: env.MERGE_WOODPECKER_TOKEN,
    signal,
    ...req,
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
    if (
      !(await isAncestor(item.tip, latestGreen.commit, signal).catch(
        () => false,
      ))
    ) {
      continue;
    }
    await postMergeHub({
      env: deps.env,
      signal,
      ...req,
      path: target.path,
      label: target.label,
      body: {
        requestId: crypto.randomUUID(),
        id: item.id,
        coveredBy: latestGreen,
      },
      token: env.MERGE_WORKER_TOKEN,
      allowNotFoundWork: true,
    });
    cleared.push(item.id);
  }
  return cleared;
}

export function backfillCoveredMainProofs(
  batches: readonly MergeStatus[],
  env: MergeWorkerCredentials,
  deps: BackfillDeps,
): Promise<string[]> {
  return backfillCandidates(
    collectStaleCandidates(batches, (batch) => batch.commits.at(-1)),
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
    collectStaleCandidates(trains, (train) =>
      train.members
        .filter((member) => member.status === "landed")
        .flatMap((member) => member.landedCommits)
        .at(-1),
    ),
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

function missingLanding(work: MergeTrainWork): MergeTrainOutcome {
  // Settles a train an older Hub left waiting for a main proof that cannot exist.
  return {
    kind: "landed",
    reason: "No batch from this train landed on main.",
    memberResults: work.members.map((member) => ({
      batchId: member.batchId,
      status:
        member.status === "landed" || member.status === "needs_action"
          ? member.status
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
