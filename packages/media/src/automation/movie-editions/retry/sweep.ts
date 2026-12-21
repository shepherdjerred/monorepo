import { readRuntimeProof } from "#infrastructure/handoff/runtime-proof.ts";
import type { Prisma } from "#generated/prisma/client.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import type { MovieEditionScope } from "#shared/movie-editions/registry.ts";
import { MediaError } from "#application/errors.ts";
import {
  selectMovieRetryV4,
  movieRetrySelectionDetails,
} from "#infrastructure/movie-editions/lifecycle/retry/retry-selection.ts";
import { movieRetryAuthorityV4 } from "#infrastructure/movie-editions/lifecycle/retry/retry-authority.ts";
import { assertNoPendingMovieRetryV4 } from "#infrastructure/movie-editions/lifecycle/retry/retry-command.ts";
import { lockMovieCommand } from "#infrastructure/movie-editions/locks.ts";
import { lockRuntimeAuthority } from "#infrastructure/handoff/authority.ts";
import { assertNoPublicationCompensationFence } from "#infrastructure/native-compensation/fence.ts";
import { networkMovieAccess } from "#automation/editions/access.ts";
import { requireMovieChoiceAccess } from "#infrastructure/movie-editions/access.ts";
import { queueOperation, serializable } from "#automation/store.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import {
  bindPlexTransactionDeadline,
  plexBindingFreshness,
} from "#infrastructure/plex-binding/freshness.ts";
import type { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import {
  movieRetryTerminalV1,
  readClosedMovieRetryWorkflow,
} from "./terminal.ts";
import { readChoiceRejectedPreparedMovieRetry } from "./choice-revalidation.ts";
import { prepareMovieCatalogRefresh } from "./catalog-refresh.ts";
import {
  corroborateMissingMovieTransfer,
  retireMissingMovieTransfer,
} from "./missing.ts";
import { refreshMovieAttemptRequesterAccessV4 } from "#automation/movie-editions/requester-access.ts";
import {
  PLEX_EXCLUSION_PROOF_REQUIRED,
  PlexExclusionProofError,
  requireLibraryPlexExclusionDatabaseProof,
} from "#automation/plex-exclusion/proof.ts";

function requiresMovieRetryExclusionProof(
  selected: Awaited<ReturnType<typeof selectMovieRetryV4>>,
): boolean {
  return (
    selected.kind === "initial" ||
    (selected.kind === "continuation" &&
      selected.capture.continuation.phase === "prepared")
  );
}

async function readPriorExclusionBlockedMovieRetriesV4(
  tx: Prisma.TransactionClient,
  current: Awaited<ReturnType<typeof selectMovieRetryV4>>["source"],
  budget: PublicationAuthorityReadBudget,
): Promise<{ count: number; reconcilingIds: string[] }> {
  const excludedIds =
    current.attempt.coordinatorOperationId === null
      ? [current.attempt.operationId]
      : [current.attempt.operationId, current.attempt.coordinatorOperationId];
  const rows = await tx.operation.findMany({
    where: {
      id: { notIn: excludedIds },
      kind: "reconcile_movie_edition_v4",
      status: { in: ["reconciling", "completed"] },
      result: { path: ["reason"], equals: PLEX_EXCLUSION_PROOF_REQUIRED },
      OR: ["movieRetryV1", "movieRetryV2"].map((marker) => ({
        AND: [
          {
            payload: {
              path: [marker, "attemptId"],
              equals: current.attempt.id,
            },
          },
          {
            payload: {
              path: [marker, "previousCoordinatorOperationId"],
              equals: current.operation.id,
            },
          },
        ],
      })),
    },
    select: { id: true, status: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: budget.take,
  });
  budget.consume(rows.length);
  return {
    count: rows.length,
    reconcilingIds: rows
      .filter((row) => row.status === "reconciling")
      .map((row) => row.id),
  };
}

async function completeSupersededBlockedMovieRetriesV4(
  tx: Prisma.TransactionClient,
  reconcilingIds: readonly string[],
  queuedOperationId: string,
): Promise<void> {
  const patch = JSON.stringify({
    supersededByOperationId: queuedOperationId,
  });
  for (const id of reconcilingIds) {
    if (id === queuedOperationId) {
      continue;
    }
    await tx.$executeRaw`UPDATE "Operation" SET status = 'completed'::"OperationStatus", result = COALESCE(result, '{}'::jsonb) || ${patch}::jsonb, "updatedAt" = NOW() WHERE id = ${id} AND status = 'reconciling'::"OperationStatus"`;
  }
}

/** Real movie identity selects this route for default and named attempts; ordinary recovery remains literal. */
export async function queueTerminalMovieRetryV4(
  context: MediaAutomationContext,
  input: { attemptId: string; scope: MovieEditionScope },
) {
  const invocation = context.movieManagement;
  if (invocation === undefined)
    throw new Error(
      "Movie retry sweep requires its original invocation and allowance",
    );
  const { execution, budget } = invocation;
  execution.assertActive();
  try {
    const selected = await selectMovieRetryV4(
      context.db,
      { scope: input.scope, mode: "automatic" },
      budget,
    );
    const source = selected.source;
    if (source.attempt.id !== input.attemptId) return;
    if (requiresMovieRetryExclusionProof(selected)) {
      await requireLibraryPlexExclusionDatabaseProof(context.db, "movies");
    }
    const terminal = await movieRetryTerminalV1(
      context,
      {
        attemptId: source.attempt.id,
        previousCoordinatorOperationId: source.operation.id,
        reservedWithoutTorrent:
          source.attempt.state === "reserved" &&
          source.attempt.torrent === null,
      },
      execution,
    );
    if (terminal === null) return;
    const baseKey = `movie-retry-recover-v4:${source.attempt.id}:${source.operation.id}:${terminal.root.runId}:${terminal.child?.runId ?? "unstarted"}`;
    const missing = await corroborateMissingMovieTransfer(
      context,
      selected,
      invocation,
      baseKey,
    );
    const prepared =
      missing === null
        ? await prepareMovieCatalogRefresh(context, source, budget)
        : undefined;
    execution.assertActive();
    const choiceRejectedId = await readChoiceRejectedPreparedMovieRetry(
      context.db,
      { baseKey, scope: input.scope, selection: selected },
      budget,
    );
    const choiceRejectedRoot =
      choiceRejectedId === null
        ? null
        : await readClosedMovieRetryWorkflow(
            context,
            `media-operation-${choiceRejectedId}`,
            execution,
          );
    if (source.attempt.state !== "completed")
      await refreshMovieAttemptRequesterAccessV4(
        context,
        input.scope,
        source.attempt,
      );
    const access = requireMovieChoiceAccess(
      (await networkMovieAccess(context, [input.scope.mediaId])) ?? {},
    );
    execution.assertActive();
    await serializable(context.db, async (tx) => {
      await lockMovieCommand(tx, input.scope);
      await assertNoPublicationCompensationFence(tx, {
        mediaIds: [input.scope.mediaId],
      });
      if (!(await lockRuntimeAuthority(tx, source.attempt.recoveryEpoch)))
        return;
      const currentSelection = await selectMovieRetryV4(
        tx,
        { scope: input.scope, mode: "automatic" },
        budget,
      );
      const current = currentSelection.source;
      if (
        identityHash(currentSelection.capture) !==
        identityHash(selected.capture)
      )
        return;
      if (requiresMovieRetryExclusionProof(currentSelection)) {
        await requireLibraryPlexExclusionDatabaseProof(tx, "movies");
      }
      const authority = await movieRetryAuthorityV4(tx, {
        scope: input.scope,
        source: current,
        access,
        invocation,
        budget,
        prepared,
        ...(current.attempt.state === "completed"
          ? { purpose: "completed_ack" as const }
          : {}),
      });
      await assertNoPendingMovieRetryV4(tx, current, budget);
      const blocked = await readPriorExclusionBlockedMovieRetriesV4(
        tx,
        current,
        budget,
      );
      const lease = await readRuntimeProof(tx);
      const freshness = plexBindingFreshness({
        observed: execution.observed,
        expiresAtMs: Math.min(
          execution.expiresAtMs,
          lease.expiresAt.getTime(),
          authority.expiresAtMs,
        ),
        guards: [execution, authority],
      });
      await bindPlexTransactionDeadline(tx, freshness);
      const configured = requireMovieChoiceAccess(
        (await networkMovieAccess(context, [input.scope.mediaId])) ?? {},
      );
      freshness.assertActive();
      if (identityHash(configured) !== identityHash(access))
        throw new MediaError(
          "plex_scope_unconfigured",
          "Movie retry configured library changed",
          409,
        );
      const key = await movieRetrySweepKey(
        tx,
        {
          baseKey,
          scope: input.scope,
          selection: currentSelection,
          priorExclusionBlocks: blocked.count,
          closedChoiceRejectedId:
            choiceRejectedRoot === null ? null : choiceRejectedId,
        },
        budget,
      );
      if (
        missing !== null &&
        !(await retireMissingMovieTransfer(tx, context, currentSelection, {
          scope: input.scope,
          snapshot: missing,
          retryKey: baseKey,
          budget,
          access,
        }))
      )
        return;
      const queuedOperationId = await queueOperation(tx, {
        key:
          missing === null
            ? key
            : `movie-missing-rediscover-v4:${current.attempt.id}`,
        kind: "reconcile_movie_edition_v4",
        targetId: input.scope.mediaId,
        createdAt: new Date(),
        availableAt: new Date(),
        payload: {
          schemaVersion: 4,
          scope: input.scope,
          mediaId: input.scope.mediaId,
          generation: current.generation,
          ...(missing === null
            ? movieRetrySelectionDetails(currentSelection)
            : {}),
        },
      });
      if (missing !== null) {
        await recordMissingMovieEvent(tx, {
          scope: input.scope,
          attemptId: current.attempt.id,
          previousOperationId: current.operation.id,
          queuedOperationId,
          terminal,
          snapshot: missing,
          key,
          budget,
          reconcilingIds: blocked.reconcilingIds,
        });
      }
      await completeSupersededBlockedMovieRetriesV4(
        tx,
        blocked.reconcilingIds,
        queuedOperationId,
      );
      freshness.assertActive();
    });
    execution.assertActive();
  } catch (error) {
    execution.assertActive();
    execution.signal.throwIfAborted();
    if (
      !(error instanceof MediaError) &&
      !(error instanceof PlexExclusionProofError)
    )
      throw error;
  }
}

async function recordMissingMovieEvent(
  tx: Prisma.TransactionClient,
  input: {
    scope: MovieEditionScope;
    attemptId: string;
    previousOperationId: string;
    queuedOperationId: string;
    terminal: NonNullable<Awaited<ReturnType<typeof movieRetryTerminalV1>>>;
    snapshot: string;
    key: string;
    budget: PublicationAuthorityReadBudget;
    reconcilingIds: string[];
  },
) {
  await tx.applicationEvent.create({
    data: {
      mediaId: input.scope.mediaId,
      kind: "movie_torrent_missing",
      payload: {
        attemptId: input.attemptId,
        previousOperationId: input.previousOperationId,
        operationId: input.queuedOperationId,
        edition: input.scope.edition,
        rootRunId: input.terminal.root.runId,
        childRunId: input.terminal.child?.runId ?? null,
        snapshot: input.snapshot,
      },
    },
  });
  input.reconcilingIds.push(input.previousOperationId);
  const prior = await tx.operation.findUnique({
    where: { idempotencyKey: input.key },
  });
  if (prior !== null) {
    input.budget.consume(1);
    input.reconcilingIds.push(prior.id);
  }
}

async function movieRetrySweepKey(
  tx: Prisma.TransactionClient,
  input: Parameters<typeof readChoiceRejectedPreparedMovieRetry>[1] & {
    priorExclusionBlocks: number;
    closedChoiceRejectedId: string | null;
  },
  budget: PublicationAuthorityReadBudget,
) {
  const { baseKey, priorExclusionBlocks, closedChoiceRejectedId } = input;
  if (priorExclusionBlocks > 0)
    return `${baseKey}:blocked:${String(priorExclusionBlocks)}`;
  if (closedChoiceRejectedId === null) return baseKey;
  const current = await readChoiceRejectedPreparedMovieRetry(tx, input, budget);
  return current === closedChoiceRejectedId
    ? `${baseKey}:choice-revalidated`
    : baseKey;
}
