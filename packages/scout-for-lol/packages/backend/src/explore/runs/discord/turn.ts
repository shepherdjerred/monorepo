import {
  EXPLORE_TIMEOUT_MS,
  type DiscordChannelId,
  type DiscordGuildId,
  type ExploreMessage,
  type ExploreQuotaSnapshot,
  type ExploreRunOutcome,
  type ExploreTurnRequest,
} from "@scout-for-lol/data";
import { prisma, type ExtendedPrismaClient } from "#src/database/index.ts";
import type { ExploreRateLimitIdentity } from "#src/explore/rate-limit.ts";
import { awaitExploreRunResult } from "#src/explore/runs/await-outcome.ts";
import {
  exploreRunManager,
  type ExploreRunManager,
} from "#src/explore/runs/run-manager.ts";
import { durableExploreQuotaStatus } from "#src/temporal/durable-quota.ts";

export type DiscordExploreTurnInput = {
  readonly identity: ExploreRateLimitIdentity;
  readonly request: ExploreTurnRequest;
  readonly guildIds: DiscordGuildId[];
  readonly originChannelId?: DiscordChannelId | undefined;
};

export type DiscordExploreTurnResult =
  | {
      readonly type: "final";
      readonly conversationId: string;
      readonly message: ExploreMessage;
      readonly quota: ExploreQuotaSnapshot[];
      readonly outcome: ExploreRunOutcome;
    }
  | {
      readonly type: "error";
      readonly conversationId: string;
      readonly message: string;
      readonly outcome: ExploreRunOutcome;
      readonly retryAfterSeconds: null;
      readonly quota: null;
    };

/** Discord transports observe the same durable execution as web and voice. */
export async function runDurableDiscordExploreTurn(
  input: DiscordExploreTurnInput,
  dependencies: {
    database?: ExtendedPrismaClient;
    manager?: ExploreRunManager;
    timeoutMs?: number;
  } = {},
): Promise<DiscordExploreTurnResult> {
  const database = dependencies.database ?? prisma;
  const manager = dependencies.manager ?? exploreRunManager;
  const run = await manager.start(
    input.identity,
    input.request,
    input.guildIds,
    {
      surface: "discord",
      ...(input.originChannelId === undefined
        ? {}
        : { originChannelId: input.originChannelId }),
    },
  );
  const controller = new AbortController();
  const timeout = setTimeout(
    () => {
      controller.abort();
    },
    (dependencies.timeoutMs ?? EXPLORE_TIMEOUT_MS) + 60_000,
  );
  let awaited;
  try {
    awaited = await awaitExploreRunResult({
      runId: run.runId,
      conversationId: run.conversationId,
      userId: input.identity.userId,
      database,
      signal: controller.signal,
      loadOnFailure: true,
      settle: (runId, outcome) => {
        manager.settleDurablePlaceholder(runId, outcome);
      },
    });
  } finally {
    clearTimeout(timeout);
  }
  if (awaited.aborted) {
    manager.settleDurablePlaceholder(run.runId, "interrupted");
    throw new Error(
      `Explore run ${run.runId} did not finish before its deadline`,
    );
  }
  const { outcome, result } = awaited;
  if (result !== null) {
    const { quota } = await durableExploreQuotaStatus(
      input.identity.userId,
      Date.now(),
      database,
    );
    return {
      type: "final",
      conversationId: run.conversationId,
      message: result.answer,
      quota,
      outcome,
    };
  }
  if (outcome === "succeeded") {
    throw new Error(`Succeeded Explore run ${run.runId} has no saved answer`);
  }
  return {
    type: "error",
    conversationId: run.conversationId,
    message:
      "Scout could not finish this answer. Your question is saved in Explore.",
    outcome,
    retryAfterSeconds: null,
    quota: null,
  };
}
