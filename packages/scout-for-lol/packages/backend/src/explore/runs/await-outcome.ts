import type { DiscordAccountId, ExploreRunOutcome } from "@scout-for-lol/data";
import { prisma, type ExtendedPrismaClient } from "#src/database/index.ts";
import { subscribeDurableExploreRun } from "#src/explore/runs/durable-runs.ts";
import { exploreRunManager } from "#src/explore/runs/run-manager.ts";
import { loadExploreRunResult } from "#src/explore/store.ts";

export type ExploreRunResult = NonNullable<
  Awaited<ReturnType<typeof loadExploreRunResult>>
>;

export type AwaitedExploreRunResult =
  | { readonly aborted: true }
  | {
      readonly aborted: false;
      readonly outcome: ExploreRunOutcome;
      readonly result: ExploreRunResult | null;
    };

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/**
 * Observe a persisted durable Explore run until it reaches a terminal outcome,
 * or return `null` when `signal` aborts the wait first.
 *
 * Observes the shared database row directly rather than a process-local run
 * placeholder so callers on the gateway or another replica still observe
 * completions written by the Temporal Activity worker.
 */
export async function awaitExploreRunOutcome(input: {
  readonly runId: string;
  readonly userId: DiscordAccountId;
  readonly database?: ExtendedPrismaClient;
  readonly signal?: AbortSignal;
}): Promise<ExploreRunOutcome | null> {
  if (isAborted(input.signal)) return null;
  const database = input.database ?? prisma;
  const deferred = Promise.withResolvers<ExploreRunOutcome | null>();
  const unsubscribe = await subscribeDurableExploreRun(
    database,
    input.runId,
    input.userId,
    (event) => {
      if (event.type === "done") deferred.resolve(event.outcome);
    },
  );
  if (unsubscribe === null) {
    throw new Error(`Explore run ${input.runId} could not be observed`);
  }
  if (isAborted(input.signal)) {
    unsubscribe();
    return null;
  }
  const abandon = (): void => {
    deferred.resolve(null);
  };
  input.signal?.addEventListener("abort", abandon, { once: true });
  try {
    return await deferred.promise;
  } finally {
    input.signal?.removeEventListener("abort", abandon);
    unsubscribe();
  }
}

/**
 * Wait for a durable Explore run to reach a terminal outcome, load its saved
 * result when appropriate, and always settle the caller's local placeholder
 * once an outcome is observed.
 *
 * If `signal` aborts before completion, the wait ends with `{ aborted: true }`
 * and the placeholder is left unsettled so the remote run can continue.
 */
export async function awaitExploreRunResult(input: {
  readonly runId: string;
  readonly conversationId: string;
  readonly userId: DiscordAccountId;
  readonly database?: ExtendedPrismaClient;
  readonly signal?: AbortSignal;
  /**
   * When true, also load any saved (e.g. salvaged partial) answer on
   * non-`succeeded` outcomes. Defaults to false.
   */
  readonly loadOnFailure?: boolean;
  readonly settle?: (runId: string, outcome: ExploreRunOutcome) => void;
}): Promise<AwaitedExploreRunResult> {
  const database = input.database ?? prisma;
  const outcome = await awaitExploreRunOutcome({
    runId: input.runId,
    userId: input.userId,
    database,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });
  if (outcome === null) {
    return { aborted: true };
  }
  const settle =
    input.settle ??
    ((runId: string, terminal: ExploreRunOutcome) => {
      exploreRunManager.settleDurablePlaceholder(runId, terminal);
    });
  try {
    const result =
      outcome === "succeeded" || input.loadOnFailure === true
        ? await loadExploreRunResult(database, {
            runId: input.runId,
            conversationId: input.conversationId,
            userId: input.userId,
          })
        : null;
    return { aborted: false, outcome, result };
  } finally {
    settle(input.runId, outcome);
  }
}
