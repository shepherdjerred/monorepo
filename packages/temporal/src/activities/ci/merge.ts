import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";
import {
  MergeClaimResponseSchema,
  MergeOutcomeSchema,
  MergeResultSchema,
  MergeStatusSchema,
  type MergeWork,
  type MergeOutcome,
  type MergeResult,
} from "@shepherdjerred/ops-model/merge.ts";
import {
  createGitHubAppInstallationToken,
  resolveGitHubAppSlug,
} from "#lib/github-app-token.ts";
import type { MergeRelease } from "@shepherdjerred/ops-model/merge-release.ts";
import type { MergeTrainResult } from "@shepherdjerred/ops-model/merge-train.ts";
import { z } from "zod";
import { observeMergeMain } from "./merge-main.ts";
import type { AncestorChecker } from "@shepherdjerred/ops-model/merge/main-proof.ts";
import {
  backfillCoveredMainProofs,
  createGitHubAncestorChecker,
  MERGE_STALE_MAIN_CAPABILITY_HEADER,
  runBestEffortClaimSideEffect,
} from "./merge-main-backfill.ts";
import {
  reconcilePendingBotRebases,
  tryAutoRebaseEvictedBotBatch,
} from "./merge-bot-rebase.ts";
import {
  claimAndRunMergeTrainImpl,
  recordMergeTrainResultImpl,
} from "./merge-train.ts";
import { reapOrphanMergeTrainRefsImpl } from "./merge-train-ref-reaper.ts";
import {
  postMergeHubFromDeps,
  resolveActiveMergeWorker,
  spawnToolkitMerge,
  type ActiveMergeRelease,
  type MergeWorkerCredentials,
} from "./merge-shared.ts";
import { verifyMergePolicy } from "./merge-policy.ts";

type Adapter = (
  work: MergeWork,
  env: {
    MERGE_GH_TOKEN: string;
    MERGE_WOODPECKER_TOKEN?: string;
  },
  signal: AbortSignal,
) => Promise<MergeOutcome>;

type MergeDeps = {
  env: Readonly<Record<string, string | undefined>>;
  signal: AbortSignal;
  request?: (url: string, init: RequestInit) => Promise<Response>;
  mint?: typeof createGitHubAppInstallationToken;
  resolveSlug?: typeof resolveGitHubAppSlug;
  release?: MergeRelease;
  execute?: Adapter;
  verifyPolicy?: typeof verifyMergePolicy;
  isAncestor?: AncestorChecker;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

const execute: Adapter = async (work, env, signal) =>
  MergeOutcomeSchema.parse(await spawnToolkitMerge(work, env, signal));

function postHub(
  action: "claim" | "result",
  body: { requestId: string } | MergeResult,
  token: string,
  deps: MergeDeps,
): Promise<unknown> {
  return postMergeHubFromDeps(deps, {
    path: "/api/merge/internal/v1/" + action,
    label: "Merge " + action,
    body,
    token,
    ...(action === "claim"
      ? { headers: { ...MERGE_STALE_MAIN_CAPABILITY_HEADER } }
      : {}),
    retryTransient: action === "claim",
  });
}

function installationScope(work: MergeWork) {
  if (work.kind === "dispatch") return {};
  const read = { contents: "read", pull_requests: "read" } as const;
  if (work.kind === "prepare")
    return {
      permissions: {
        ...read,
        checks: "read",
        statuses: "read",
        administration: "read",
      } as const,
    };
  // GitHub requires Contents:write even for GET merge-async/{uuid}. Only
  // a known receipt needs it. Reconciliation has no mutation transport.
  return {
    permissions: z.uuid().safeParse(work.githubRequestId).success
      ? ({ contents: "write", pull_requests: "read" } as const)
      : read,
  };
}

async function runAdapter(
  work: MergeWork,
  env: MergeWorkerCredentials,
  deps: MergeDeps,
  release: ActiveMergeRelease,
): Promise<MergeOutcome> {
  const signal = AbortSignal.any([deps.signal, AbortSignal.timeout(90_000)]);
  const app = {
    env: {
      GITHUB_APP_ID: env.MERGE_GITHUB_APP_ID,
      GITHUB_APP_INSTALLATION_ID: env.MERGE_GITHUB_APP_INSTALLATION_ID,
      GITHUB_APP_PRIVATE_KEY: env.MERGE_GITHUB_APP_PRIVATE_KEY,
    },
    fetch: (url: string, init: RequestInit) => fetch(url, { ...init, signal }),
  };
  if (work.kind === "dispatch") {
    const slug = await (deps.resolveSlug ?? resolveGitHubAppSlug)(app);
    if (
      slug + "[bot]" !== release.appLogin ||
      String(release.appId) !== env.MERGE_GITHUB_APP_ID
    )
      return {
        kind: "needs-action",
        reason:
          "Merge App identity differs from the configured main push actor",
      };
  }
  const { token } = await (deps.mint ?? createGitHubAppInstallationToken)({
    ...app,
    repositories: ["monorepo"],
    ...installationScope(work),
  });
  if (
    work.kind === "dispatch" &&
    !(await (deps.verifyPolicy ?? verifyMergePolicy)(token, signal))
  )
    return {
      kind: "needs-action",
      reason:
        "Cannot confirm exclusive writer, required PR checks and disabled auto-merge on main",
    };
  signal.throwIfAborted();
  try {
    return await (deps.execute ?? execute)(
      work,
      {
        MERGE_GH_TOKEN: token,
        ...(work.kind === "reconcile"
          ? {}
          : { MERGE_WOODPECKER_TOKEN: env.MERGE_WOODPECKER_TOKEN }),
      },
      signal,
    );
  } catch (error) {
    if (work.kind !== "dispatch") throw error;
    deps.signal.throwIfAborted();
    // Once execution starts, failure cannot establish whether GitHub wrote.
    return {
      kind: "unknown",
      reason: "Merge adapter ended without a dispatch receipt",
    };
  }
}

async function consumeLease(
  work: MergeWork,
  env: MergeWorkerCredentials,
  deps: MergeDeps,
  release: ActiveMergeRelease,
): Promise<MergeOutcome> {
  if (work.landedCommits !== undefined || work.landedAt !== undefined) {
    if (
      work.kind !== "reconcile" ||
      work.landedCommits === undefined ||
      work.landedAt === undefined
    )
      throw ApplicationFailure.nonRetryable(
        "Invalid Merge landing proof request",
        "MergeContractError",
      );
    return observeMergeMain({
      commits: work.landedCommits,
      landedAt: work.landedAt,
      token: env.MERGE_WOODPECKER_TOKEN,
      signal: deps.signal,
      isAncestor: deps.isAncestor ?? createGitHubAncestorChecker(env, deps),
      ...(deps.request === undefined ? {} : { request: deps.request }),
    });
  }
  try {
    const receipt = await runAdapter(work, env, deps, release);
    return receipt.kind === "merged"
      ? {
          kind: "landed",
          commits: receipt.commits,
          reason: "GitHub landing verified. Waiting for the exact main push.",
        }
      : receipt;
  } catch {
    deps.signal.throwIfAborted();
    // Authentication and policy reads happen before dispatch. Do not hold
    // a writer reservation for a mutation that was never attempted.
    return {
      kind: "pending",
      reason: "Merge adapter could not complete the provider read",
    };
  }
}

/** Claim and consume the single-use lease together. A lost activity result
 * leaves recovery to Hub's lease expiry and read-only reconciliation. */
export async function claimAndRunMergeImpl(
  requestId: string,
  resultId: string,
  deps: MergeDeps,
): Promise<MergeResult | null> {
  const active = resolveActiveMergeWorker(deps);
  if (active === null) return null;
  const { release, env } = active;
  const { work, pendingBotRebases, staleMainProofs } =
    MergeClaimResponseSchema.parse(
      await postHub("claim", { requestId }, env.MERGE_WORKER_TOKEN, deps),
    );
  await runBestEffortClaimSideEffect(
    pendingBotRebases,
    (items) => reconcilePendingBotRebases([...items], deps),
    deps.signal,
  );
  await runBestEffortClaimSideEffect(
    staleMainProofs,
    (items) => backfillCoveredMainProofs(items, env, deps),
    deps.signal,
  );
  if (work === null) return null;
  const { id, attempt, revision } = work;
  const outcome = await consumeLease(work, env, deps, release);
  return MergeResultSchema.parse({
    requestId: resultId,
    id,
    attempt,
    revision,
    outcome,
  });
}

export async function recordMergeResultImpl(
  result: MergeResult,
  deps: MergeDeps,
) {
  const token = deps.env["MERGE_WORKER_TOKEN"]?.trim();
  if (token === undefined || token === "")
    throw ApplicationFailure.nonRetryable(
      "Missing Merge worker credential",
      "MergeConfigurationError",
    );
  const status = MergeStatusSchema.parse(
    await postHub("result", result, token, deps),
  );
  if (status.id !== result.id)
    throw ApplicationFailure.nonRetryable(
      "Unexpected Merge batch identity",
      "MergeResultMismatch",
    );
  if (status.state === "needs-action") {
    try {
      const rebased = await tryAutoRebaseEvictedBotBatch(status, deps);
      if (rebased.retried) {
        return { id: rebased.status.id, state: rebased.status.state };
      }
    } catch {
      deps.signal.throwIfAborted();
    }
  }
  return { id: status.id, state: status.state };
}

export const mergeActivities = {
  async claimAndRunMerge(requestId: string, resultId: string) {
    const context = Context.current();
    return await withActivityHeartbeat(
      {
        intervalMs: 10_000,
        heartbeat: () => {
          context.heartbeat();
        },
      },
      () =>
        claimAndRunMergeImpl(requestId, resultId, {
          env: Bun.env,
          signal: context.cancellationSignal,
        }),
    );
  },
  async recordMergeResult(result: MergeResult) {
    return recordMergeResultImpl(result, {
      env: Bun.env,
      signal: Context.current().cancellationSignal,
    });
  },
  async claimAndRunMergeTrain(requestId: string, resultId: string) {
    const context = Context.current();
    return await withActivityHeartbeat(
      {
        intervalMs: 10_000,
        heartbeat: () => {
          context.heartbeat();
        },
      },
      () =>
        claimAndRunMergeTrainImpl(requestId, resultId, {
          env: Bun.env,
          signal: context.cancellationSignal,
        }),
    );
  },
  async recordMergeTrainResult(result: MergeTrainResult) {
    return recordMergeTrainResultImpl(result, {
      env: Bun.env,
      signal: Context.current().cancellationSignal,
    });
  },
  async reapOrphanMergeTrainRefs() {
    const context = Context.current();
    return reapOrphanMergeTrainRefsImpl({
      env: Bun.env,
      signal: context.cancellationSignal,
      heartbeat: (progress) => {
        context.heartbeat(progress);
      },
    });
  },
};
export type MergeActivities = typeof mergeActivities;
