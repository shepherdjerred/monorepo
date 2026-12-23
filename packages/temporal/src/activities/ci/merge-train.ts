import { ApplicationFailure } from "@temporalio/common";
import {
  MergeTrainClaimResponseSchema,
  MergeTrainOutcomeSchema,
  MergeTrainResultSchema,
  MergeTrainStatusSchema,
  type MergeTrainOutcome,
  type MergeTrainResult,
  type MergeTrainWork,
} from "@shepherdjerred/ops-model/merge-train.ts";
import {
  MERGE_RELEASE,
  type MergeRelease,
} from "@shepherdjerred/ops-model/merge-release.ts";
import {
  createGitHubAppInstallationToken,
  resolveGitHubAppSlug,
} from "#lib/github-app-token.ts";
import { z } from "zod";
import { observeMergeMain } from "./merge-main.ts";
import { maybeAutoRebaseEvictedTrainMembers } from "./merge-bot-rebase.ts";
import {
  MergeWorkerCredentialsSchema,
  postMergeHub,
  spawnToolkitMerge,
  type ActiveMergeRelease,
  type MergeWorkerCredentials,
} from "./merge-shared.ts";
import { verifyMergePolicy } from "./merge-policy.ts";

export type TrainAdapter = (
  work: MergeTrainWork,
  env: {
    MERGE_GH_TOKEN: string;
    MERGE_WOODPECKER_TOKEN?: string;
  },
  signal: AbortSignal,
) => Promise<MergeTrainOutcome>;

export type MergeTrainDeps = {
  env: Readonly<Record<string, string | undefined>>;
  signal: AbortSignal;
  request?: (url: string, init: RequestInit) => Promise<Response>;
  mint?: typeof createGitHubAppInstallationToken;
  resolveSlug?: typeof resolveGitHubAppSlug;
  release?: MergeRelease;
  execute?: TrainAdapter;
  verifyPolicy?: typeof verifyMergePolicy;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

const executeTrain: TrainAdapter = async (work, env, signal) =>
  MergeTrainOutcomeSchema.parse(
    await spawnToolkitMerge("execute-train", work, env, signal),
  );

function postHubTrain(
  action: "claim" | "result",
  body: { requestId: string } | MergeTrainResult,
  token: string,
  deps: MergeTrainDeps,
): Promise<unknown> {
  return postMergeHub({
    env: deps.env,
    signal: deps.signal,
    ...(deps.request === undefined ? {} : { request: deps.request }),
    path: "/api/merge/internal/v1/train/" + action,
    label: "Merge train " + action,
    body,
    token,
    allowNotFoundWork: action === "claim",
  });
}

function trainInstallationScope(work: MergeTrainWork) {
  if (work.kind === "assemble" || work.kind === "cleanup") {
    return {
      permissions: { contents: "write", pull_requests: "read" } as const,
    };
  }
  if (work.kind === "land") return {};
  if (work.kind === "verify") {
    return {
      permissions: {
        // verify only issues DELETE on merge-train/* refs when cleaning up
        // stale or failed train branches (enforced in train-worker.ts).
        contents: "write",
        pull_requests: "read",
        checks: "read",
        statuses: "read",
      } as const,
    };
  }
  const hasReceipt = work.members.some(
    (member) => z.uuid().safeParse(member.githubRequestId).success,
  );
  return {
    permissions: hasReceipt
      ? ({ contents: "write", pull_requests: "read" } as const)
      : ({ contents: "read", pull_requests: "read" } as const),
  };
}

async function runTrainAdapter(
  work: MergeTrainWork,
  env: MergeWorkerCredentials,
  deps: MergeTrainDeps,
  release: ActiveMergeRelease,
): Promise<MergeTrainOutcome> {
  const signal = AbortSignal.any([deps.signal, AbortSignal.timeout(180_000)]);
  const app = {
    env: {
      GITHUB_APP_ID: env.MERGE_GITHUB_APP_ID,
      GITHUB_APP_INSTALLATION_ID: env.MERGE_GITHUB_APP_INSTALLATION_ID,
      GITHUB_APP_PRIVATE_KEY: env.MERGE_GITHUB_APP_PRIVATE_KEY,
    },
    fetch: (url: string, init: RequestInit) => fetch(url, { ...init, signal }),
  };
  if (work.kind === "land") {
    const slug = await (deps.resolveSlug ?? resolveGitHubAppSlug)(app);
    if (
      slug + "[bot]" !== release.appLogin ||
      String(release.appId) !== env.MERGE_GITHUB_APP_ID
    ) {
      return {
        kind: "pending",
        reason:
          "Merge App identity differs from the configured main push actor",
      };
    }
  }
  const { token } = await (deps.mint ?? createGitHubAppInstallationToken)({
    ...app,
    repositories: ["monorepo"],
    ...trainInstallationScope(work),
  });
  if (
    work.kind === "land" &&
    !(await (deps.verifyPolicy ?? verifyMergePolicy)(token, signal))
  ) {
    return {
      kind: "pending",
      reason:
        "Cannot confirm exclusive writer, required PR checks and disabled auto-merge on main",
    };
  }
  signal.throwIfAborted();
  try {
    return await (deps.execute ?? executeTrain)(
      work,
      {
        MERGE_GH_TOKEN: token,
        ...(work.kind === "verify" || work.kind === "land"
          ? { MERGE_WOODPECKER_TOKEN: env.MERGE_WOODPECKER_TOKEN }
          : {}),
      },
      signal,
    );
  } catch (error) {
    if (work.kind !== "land") throw error;
    deps.signal.throwIfAborted();
    return {
      kind: "unknown",
      reason: "Merge train adapter ended without a landing receipt",
    };
  }
}

async function consumeTrainLease(
  work: MergeTrainWork,
  env: MergeWorkerCredentials,
  deps: MergeTrainDeps,
  release: ActiveMergeRelease,
): Promise<MergeTrainOutcome> {
  if (work.kind === "reconcile" && work.landedAt !== undefined) {
    const landedMembers = work.members.filter(
      (member) => member.status === "landed" && member.landedCommits.length > 0,
    );
    const commits = landedMembers.flatMap((member) => member.landedCommits);
    if (commits.length === 0) {
      return {
        kind: "merged",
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
        mainPipeline: {
          status: "success",
          urls: [],
          reason: "No commits landed on main for this train.",
          duplicateCount: 0,
        },
      };
    }
    const proof = await observeMergeMain({
      commits,
      landedAt: work.landedAt,
      token: env.MERGE_WOODPECKER_TOKEN,
      signal: deps.signal,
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
  try {
    return await runTrainAdapter(work, env, deps, release);
  } catch {
    deps.signal.throwIfAborted();
    return {
      kind: "pending",
      reason: "Merge train adapter could not complete the provider read",
    };
  }
}

export async function claimAndRunMergeTrainImpl(
  requestId: string,
  resultId: string,
  deps: MergeTrainDeps,
): Promise<MergeTrainResult | null> {
  const release = deps.release ?? MERGE_RELEASE;
  if (release.stage !== "active") return null;
  const configured = MergeWorkerCredentialsSchema.safeParse(deps.env);
  if (!configured.success) {
    throw ApplicationFailure.nonRetryable(
      "Incomplete Merge worker credentials",
      "MergeConfigurationError",
    );
  }
  const env = configured.data;
  const { work } = MergeTrainClaimResponseSchema.parse(
    await postHubTrain("claim", { requestId }, env.MERGE_WORKER_TOKEN, deps),
  );
  if (work === null) return null;
  const outcome = await consumeTrainLease(work, env, deps, release);
  return MergeTrainResultSchema.parse({
    requestId: resultId,
    id: work.id,
    attempt: work.attempt,
    revision: work.revision,
    outcome,
  });
}

export async function recordMergeTrainResultImpl(
  result: MergeTrainResult,
  deps: MergeTrainDeps,
) {
  const token = deps.env["MERGE_WORKER_TOKEN"]?.trim();
  if (token === undefined || token === "") {
    throw ApplicationFailure.nonRetryable(
      "Missing Merge worker credential",
      "MergeConfigurationError",
    );
  }
  const status = MergeTrainStatusSchema.parse(
    await postHubTrain("result", result, token, deps),
  );
  if (status.id !== result.id) {
    throw ApplicationFailure.nonRetryable(
      "Unexpected Merge train identity",
      "MergeResultMismatch",
    );
  }
  try {
    await maybeAutoRebaseEvictedTrainMembers(status, result.outcome, deps);
  } catch {
    deps.signal.throwIfAborted();
  }
  return { id: status.id, state: status.state };
}
