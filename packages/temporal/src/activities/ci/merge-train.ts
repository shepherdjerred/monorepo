import { ApplicationFailure } from "@temporalio/common";
import {
  MergeTrainClaimResponseSchema,
  MergeTrainProgressReplySchema,
  MergeTrainResultSchema,
  MergeTrainStatusSchema,
  type MergeTrainDispatch,
  type MergeTrainOutcome,
  type MergeTrainProgress,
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
import { log } from "#observability/log.ts";
import { observeMergeMainWithEvidence } from "./merge-main.ts";
import { maybeAutoRebaseEvictedTrainMembers } from "./merge-bot-rebase.ts";
import {
  MergeWorkerCredentialsSchema,
  postMergeHub,
  spawnToolkitTrain,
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
  record: (step: MergeTrainDispatch) => Promise<boolean>,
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

const executeTrain: TrainAdapter = (work, env, signal, record) =>
  spawnToolkitTrain(work, env, signal, { record });

const ADAPTER_BUDGET_MS = 180_000;
const RECORD_TIMEOUT_MS = 5000;
/** A request to GitHub may take 30 seconds. Start none that the budget could
 * cut off: main would then wait for a person. */
const DISPATCH_CUTOFF_MS = 140_000;

function jsonLog(
  level: "info" | "warning" | "error",
  message: string,
  fields: Record<string, unknown> = {},
): void {
  log(level, message, { component: "merge-train", ...fields });
}

const CLAIM_TRAIN = "claim?recordsLanding=1&splitHints=1&refill=1&evidence=1";

function postHubTrain(
  action: typeof CLAIM_TRAIN | "result" | "progress",
  body: { requestId: string } | MergeTrainResult | MergeTrainProgress,
  token: string,
  deps: MergeTrainDeps,
): Promise<unknown> {
  return postMergeHub({
    env: deps.env,
    signal: deps.signal,
    ...(deps.request === undefined ? {} : { request: deps.request }),
    path: "/api/merge/internal/v1/train/" + action,
    label: "Merge train " + action.replace(/\?.*/u, ""),
    body,
    token,
    allowNotFoundWork: action.startsWith("claim"),
  });
}

function landingRecorder(
  work: MergeTrainWork,
  token: string,
  deps: MergeTrainDeps,
) {
  const now = deps.now ?? Date.now;
  const startedAt = now();
  return async (dispatch: MergeTrainDispatch): Promise<boolean> => {
    const context = { train: work.id, revision: work.revision, ...dispatch };
    if (
      dispatch.githubRequestId === null &&
      now() - startedAt > DISPATCH_CUTOFF_MS
    ) {
      jsonLog("warning", "merge_train_dispatch_out_of_time", context);
      return false;
    }
    try {
      const reply = await postHubTrain(
        "progress",
        {
          id: work.id,
          attempt: work.attempt,
          revision: work.revision,
          dispatch,
        },
        token,
        {
          ...deps,
          signal: AbortSignal.any([
            deps.signal,
            AbortSignal.timeout(RECORD_TIMEOUT_MS),
          ]),
        },
      );
      return MergeTrainProgressReplySchema.parse(reply).recorded;
    } catch (error) {
      jsonLog("error", "merge_train_dispatch_not_recorded", {
        ...context,
        error: error instanceof Error ? error.message : "unknown",
      });
      return false;
    }
  };
}

function logLandingReasons(work: MergeTrainWork, outcome: MergeTrainOutcome) {
  if (!("memberResults" in outcome)) return;
  for (const member of outcome.memberResults ?? []) {
    if (member.reason === undefined) continue;
    jsonLog("info", "merge_train_landing_member", {
      train: work.id,
      batch: member.batchId,
      status: member.status,
      githubRequestId: member.githubRequestId,
      reason: member.reason,
    });
  }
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
  const record = landingRecorder(work, env.MERGE_WORKER_TOKEN, deps);
  const signal = AbortSignal.any([
    deps.signal,
    AbortSignal.timeout(ADAPTER_BUDGET_MS),
  ]);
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
    const outcome = await (deps.execute ?? executeTrain)(
      work,
      {
        MERGE_GH_TOKEN: token,
        ...(work.kind === "verify" || work.kind === "land"
          ? { MERGE_WOODPECKER_TOKEN: env.MERGE_WOODPECKER_TOKEN }
          : {}),
      },
      signal,
      record,
    );
    if (work.kind === "land") logLandingReasons(work, outcome);
    return outcome;
  } catch (error) {
    if (work.kind !== "land") throw error;
    deps.signal.throwIfAborted();
    return {
      kind: "unknown",
      reason: "Merge train adapter ended without a landing receipt",
    };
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

async function observeLandedTrain(
  work: MergeTrainWork,
  landedAt: string,
  env: MergeWorkerCredentials,
  deps: MergeTrainDeps,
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

async function consumeTrainLease(
  work: MergeTrainWork,
  env: MergeWorkerCredentials,
  deps: MergeTrainDeps,
  release: ActiveMergeRelease,
): Promise<MergeTrainOutcome> {
  if (work.kind === "reconcile" && work.landedAt !== undefined) {
    return observeLandedTrain(work, work.landedAt, env, deps);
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
    await postHubTrain(
      CLAIM_TRAIN,
      { requestId },
      env.MERGE_WORKER_TOKEN,
      deps,
    ),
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
