import { ResolveTargetOutputSchema } from "@shepherdjerred/agent-identity/registry-contract";
import {
  EnqueueWakeupOutputSchema,
  type WakeupEventKind,
} from "@shepherdjerred/agent-identity/wakeup-contract";
import { managedBooleanDefault } from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";
import { TEMPORAL_OWNER_WAKEUP_FLAG } from "#config/owner-wakeups.ts";
import {
  fetchAgentsMutation,
  fetchAgentsQuery,
  type FetchLike,
  type HttpTarget,
} from "./delivery-sync-http.ts";

/**
 * Managed default for autonomous PR owner wakeups (`temporal-owner-wakeup-enabled`).
 */
export const DEFAULT_OWNER_WAKEUP_ENABLED = managedBooleanDefault(
  TEMPORAL_OWNER_WAKEUP_FLAG,
  "prod",
);

export type EnqueuePrOwnerWakeupInput = {
  readonly agentsTarget: HttpTarget;
  readonly owner: string;
  readonly repo: string;
  readonly prNumber: number;
  readonly eventKind: WakeupEventKind;
  readonly headSha: string;
  readonly baseSha: string;
  readonly message: string;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
  readonly ttlSeconds?: number | undefined;
  readonly ownerWakeupEnabled?: boolean | undefined;
};

export type EnqueuePrOwnerWakeupResult =
  | { readonly outcome: "disabled" }
  | { readonly outcome: "no-owner" }
  | {
      readonly outcome: "enqueued" | "deduplicated" | "suppressed";
      readonly agentKey: string;
      readonly wakeupId: string | null;
      readonly reason: string | null;
    };

export function buildConflictWakeupMessage(params: {
  readonly prNumber: number;
  readonly baseSha: string;
  readonly conflictPaths: readonly string[];
}): string {
  const shortBase = params.baseSha.slice(0, 7);
  const paths = params.conflictPaths;
  const location =
    paths.length === 0
      ? "conflicts with main"
      : paths.length <= 3
        ? `conflicts in ${paths.join(", ")}`
        : `conflicts in ${paths.slice(0, 3).join(", ")} (+${String(paths.length - 3)} more)`;
  return `PR #${String(params.prNumber)} now ${location} after main advanced to ${shortBase}. Rebase onto main and push to restore ci/merge-conflict.`;
}

export function resolveAgentsTargetFromEnv(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
  options?: {
    readonly fetch?: FetchLike | undefined;
    readonly signal?: AbortSignal | undefined;
  },
): HttpTarget | null {
  const baseUrl = env["AGENTS_API_URL"]?.trim();
  const token = env["AGENTS_SCHEDULER_TOKEN"]?.trim();
  if (
    baseUrl === undefined ||
    token === undefined ||
    baseUrl.length === 0 ||
    token.length === 0
  ) {
    return null;
  }
  return {
    baseUrl,
    token,
    fetch: options?.fetch ?? ((input, init) => globalThis.fetch(input, init)),
    signal: options?.signal,
  };
}

/**
 * Resolves the primary owner of `owner/repo#prNumber` from `packages/agents`
 * and enqueues an idempotent wakeup (suppressed automatically if owner is blocked/not live).
 */
export async function enqueuePrOwnerWakeup(
  input: EnqueuePrOwnerWakeupInput,
): Promise<EnqueuePrOwnerWakeupResult> {
  if (!(input.ownerWakeupEnabled ?? DEFAULT_OWNER_WAKEUP_ENABLED)) {
    return { outcome: "disabled" };
  }

  const target = `${input.owner}/${input.repo}#${String(input.prNumber)}`;
  const resolved = await fetchAgentsQuery(
    input.agentsTarget,
    "agents.resolveTarget",
    { target },
    ResolveTargetOutputSchema,
  );
  const ownerAgent = resolved.primaryAgent;
  if (ownerAgent === null) {
    return { outcome: "no-owner" };
  }

  const enqueued = await fetchAgentsMutation(
    input.agentsTarget,
    "wakeups.enqueue",
    {
      agentKey: ownerAgent.key,
      prNumber: input.prNumber,
      eventKind: input.eventKind,
      headSha: input.headSha,
      baseSha: input.baseSha,
      message: input.message,
      ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
      ...(input.ttlSeconds === undefined
        ? {}
        : { ttlSeconds: input.ttlSeconds }),
    },
    EnqueueWakeupOutputSchema,
  );

  const outcome = enqueued.suppressed
    ? "suppressed"
    : enqueued.deduplicated
      ? "deduplicated"
      : "enqueued";

  return {
    outcome,
    agentKey: ownerAgent.key,
    wakeupId: enqueued.wakeup?.id ?? null,
    reason: enqueued.reason,
  };
}

/** Best-effort helper for `check-pr-merge-conflicts` when a PR transitions `success -> failure`. */
export async function notifyConflictTransitionWakeup(params: {
  readonly agentsTarget: HttpTarget | null;
  readonly ownerWakeupEnabled: boolean;
  readonly owner: string;
  readonly repo: string;
  readonly prNumber: number;
  readonly headSha: string;
  readonly baseSha: string;
  readonly conflictPaths: readonly string[];
  readonly trigger: "main" | "pr";
  readonly onLog: (
    level: "info" | "warning",
    msg: string,
    fields: Record<string, unknown>,
  ) => void;
}): Promise<void> {
  if (!params.ownerWakeupEnabled || params.agentsTarget === null) return;
  try {
    const result = await enqueuePrOwnerWakeup({
      agentsTarget: params.agentsTarget,
      owner: params.owner,
      repo: params.repo,
      prNumber: params.prNumber,
      eventKind: "pr-merge-conflict",
      headSha: params.headSha,
      baseSha: params.baseSha,
      message: buildConflictWakeupMessage({
        prNumber: params.prNumber,
        baseSha: params.baseSha,
        conflictPaths: params.conflictPaths,
      }),
      metadata: {
        owner: params.owner,
        repo: params.repo,
        trigger: params.trigger,
        conflictCount: params.conflictPaths.length,
        conflictPaths: params.conflictPaths.slice(0, 10),
      },
      ownerWakeupEnabled: params.ownerWakeupEnabled,
    });
    params.onLog("info", "processed pr-merge-conflict owner wakeup", {
      prNumber: params.prNumber,
      baseSha: params.baseSha,
      outcome: result.outcome,
      ...("agentKey" in result ? { agentKey: result.agentKey } : {}),
    });
  } catch (error: unknown) {
    params.onLog(
      "warning",
      "failed to enqueue pr-merge-conflict owner wakeup",
      {
        prNumber: params.prNumber,
        baseSha: params.baseSha,
        error: error instanceof Error ? error.message : String(error),
      },
    );
  }
}
