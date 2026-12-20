import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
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
import {
  MERGE_RELEASE,
  type MergeRelease,
} from "@shepherdjerred/ops-model/merge-release.ts";
import { z } from "zod";
import { observeMergeMain } from "./merge-main.ts";
import { verifyMergePolicy } from "./merge-policy.ts";

const credentials = z.object({
  MERGE_WORKER_TOKEN: z.string().trim().min(1),
  MERGE_WOODPECKER_TOKEN: z.string().trim().min(1),
  MERGE_GITHUB_APP_ID: z.string().trim().regex(/^\d+$/u),
  MERGE_GITHUB_APP_INSTALLATION_ID: z.string().trim().regex(/^\d+$/u),
  MERGE_GITHUB_APP_PRIVATE_KEY: z.string().trim().min(1),
});
type Credentials = z.infer<typeof credentials>;
type ActiveRelease = Extract<MergeRelease, { stage: "active" }>;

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
};

const execute: Adapter = async (work, env, signal) => {
  // Use the image's compiled CLI, never a workspace binary. Do not inherit
  // the parent worker's GitHub App private key, Hub bearer or other grants.
  signal.throwIfAborted();
  const child = Bun.spawn(
    ["/usr/local/bin/toolkit", "merge", "execute", "--json"],
    {
      env,
      stdin: new Blob([JSON.stringify(work)]),
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
      signal,
    },
  );
  const [code, output] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
  ]);
  if (code !== 0) throw new Error("Merge adapter exited unsuccessfully");
  return MergeOutcomeSchema.parse(JSON.parse(output));
};

async function postHub(
  action: "claim" | "result",
  body: { requestId: string } | MergeResult,
  token: string,
  deps: MergeDeps,
): Promise<unknown> {
  const host = deps.env["OPS_HUB_URL"]?.trim();
  const base =
    host === undefined || host === ""
      ? "http://alert-dashboard-alert-dashboard-service.alert-dashboard:7341"
      : host;
  const url = new URL("/api/merge/internal/v1/" + action, base);
  const response = await (deps.request ?? fetch)(url.href, {
    method: "POST",
    redirect: "error",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.any([deps.signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) {
    const message =
      "Merge " + action + " failed with HTTP " + String(response.status);
    if (
      response.status >= 400 &&
      response.status < 500 &&
      response.status !== 429
    ) {
      throw ApplicationFailure.nonRetryable(message, "MergeRequestRejected");
    }
    throw new Error(message);
  }
  return response.json();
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
  env: Credentials,
  deps: MergeDeps,
  release: ActiveRelease,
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
  env: Credentials,
  deps: MergeDeps,
  release: ActiveRelease,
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
  const release = deps.release ?? MERGE_RELEASE;
  if (release.stage !== "active") return null;
  const configured = credentials.safeParse(deps.env);
  if (!configured.success) {
    throw ApplicationFailure.nonRetryable(
      "Incomplete Merge worker credentials",
      "MergeConfigurationError",
    );
  }
  const env = configured.data;
  const { work } = MergeClaimResponseSchema.parse(
    await postHub("claim", { requestId }, env.MERGE_WORKER_TOKEN, deps),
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
  return { id: status.id, state: status.state };
}

export const mergeActivities = {
  async claimAndRunMerge(requestId: string, resultId: string) {
    const context = Context.current();
    const heartbeat = setInterval(() => {
      context.heartbeat();
    }, 10_000);
    try {
      return await claimAndRunMergeImpl(requestId, resultId, {
        env: Bun.env,
        signal: context.cancellationSignal,
      });
    } finally {
      clearInterval(heartbeat);
    }
  },
  async recordMergeResult(result: MergeResult) {
    return recordMergeResultImpl(result, {
      env: Bun.env,
      signal: Context.current().cancellationSignal,
    });
  },
};
export type MergeActivities = typeof mergeActivities;
