import { LeaguePuuidSchema } from "@scout-for-lol/data";
import type {
  InitialHistoryPageResult,
  ScoutInitialHistoryInput,
} from "@scout-for-lol/temporal";
import type { InitialMatchHistoryImport } from "#generated/prisma/client/index.js";
import {
  unscopedPrisma,
  type UnscopedPrismaClient,
} from "#src/database/tenancy/unscoped.ts";
import { lockInitialMatchHistoryImport } from "#src/league/initial-history/enqueue.ts";
import { PermanentImportError } from "#src/league/initial-history/errors.ts";
import {
  claimTrackedJobOrCompleteUntracked,
  persistFailure,
  processRiotPhases,
  refreshQueueMetrics,
} from "#src/league/initial-history/worker.ts";
import { createLogger } from "#src/logger.ts";
import { initialHistoryImportPhasesTotal } from "#src/metrics/initial-history-import.ts";

const logger = createLogger("initial-history-workflow-page");

function workflowCursor(job: InitialMatchHistoryImport): string {
  return `${job.requestedAt.toISOString()}:${job.phase}:${job.nextMatchIndex.toString()}`;
}

/** Workflows that were already running may hold this cursor, without a request. */
const LAKE_FOLDED_CURSOR = "lake-folded";

/**
 * Asks for a fold and remembers which request it is for. The fold also copies
 * the tracked accounts, so another server that asks during the fold is not in
 * it and needs the next one.
 */
function foldPage(job: InitialMatchHistoryImport) {
  return {
    nextCursor: `${LAKE_FOLDED_CURSOR}:${job.requestedAt.toISOString()}`,
    complete: false,
    nextAction: "fold-lake",
  } as const;
}

export async function processInitialHistoryWorkflowPage(
  input: ScoutInitialHistoryInput,
  db: UnscopedPrismaClient = unscopedPrisma,
  now = new Date(),
): Promise<InitialHistoryPageResult> {
  const puuid = LeaguePuuidSchema.parse(input.puuid);
  const selected = await db.initialMatchHistoryImport.findUnique({
    where: { puuid },
  });
  if (selected === null) {
    throw new PermanentImportError(
      "contract",
      `Initial history import ${puuid} does not exist`,
    );
  }
  if (selected.phase === "complete") {
    return { persistedMatches: 0, complete: true, nextAction: "continue" };
  }
  if (selected.phase === "failed") {
    const code =
      selected.errorCode === "authentication" ? "authentication" : "contract";
    throw new PermanentImportError(
      code,
      `Initial history import ${puuid} is permanently failed`,
    );
  }
  if (selected.phase === "publish") {
    const fold = foldPage(selected);
    if (
      input.cursor !== fold.nextCursor &&
      input.cursor !== LAKE_FOLDED_CURSOR
    ) {
      return { persistedMatches: 0, ...fold };
    }
    // The lock a new request takes, so one that has already read this import as
    // open commits first and is seen here.
    const completed = await db.$transaction(async (tx) => {
      await lockInitialMatchHistoryImport(tx, puuid);
      return await tx.initialMatchHistoryImport.updateMany({
        where: { puuid, phase: "publish", requestedAt: selected.requestedAt },
        data: {
          phase: "complete",
          errorCode: null,
          completedAt: now,
          lastAttemptAt: now,
        },
      });
    });
    // A request that arrived since the read above: the next page folds for it.
    if (completed.count === 0) {
      return {
        nextCursor: workflowCursor(selected),
        persistedMatches: 0,
        complete: false,
        nextAction: "continue",
      };
    }
    initialHistoryImportPhasesTotal.inc({
      phase: "publish",
      outcome: "complete",
    });
    await refreshQueueMetrics(db);
    return { persistedMatches: 0, complete: true, nextAction: "continue" };
  }

  if (selected.nextAttemptAt > now) {
    return {
      nextAttemptAt: selected.nextAttemptAt.toISOString(),
      persistedMatches: 0,
      complete: false,
      nextAction: "continue",
    };
  }

  const shouldProcess = await claimTrackedJobOrCompleteUntracked(
    db,
    selected,
    now,
  );
  if (!shouldProcess) {
    await refreshQueueMetrics(db);
    return { persistedMatches: 0, complete: true, nextAction: "continue" };
  }
  try {
    await processRiotPhases(db, selected, now, 1);
  } catch (error) {
    logger.error("Initial match history workflow activity failed", error);
    const latest = await db.initialMatchHistoryImport.findUniqueOrThrow({
      where: { puuid },
    });
    await persistFailure(db, latest, error, now);
    throw error;
  }
  const latest = await db.initialMatchHistoryImport.findUniqueOrThrow({
    where: { puuid },
  });
  await refreshQueueMetrics(db);
  const persistedMatches = Math.max(
    0,
    latest.nextMatchIndex - selected.nextMatchIndex,
  );
  if (latest.phase === "publish")
    return { persistedMatches, ...foldPage(latest) };
  return {
    nextCursor: workflowCursor(latest),
    persistedMatches,
    complete: latest.phase === "complete",
    nextAction: "continue",
  };
}
