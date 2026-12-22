import { Prisma } from "#generated/prisma/client.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import { queueOperation, serializable } from "#automation/store.ts";
import { RETENTION_DEFAULTS } from "#domain/retention.ts";
import { defaultScope } from "#shared/editions/scope.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";
import { lockWatchAuthority, type WatchAuthority } from "./authority.ts";
import type { PreparedWatchBatch } from "./prepare.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { releasedWatchMayKeepWarning } from "./released-interest.ts";
import { quarantinedReleaseObservationOnly } from "#infrastructure/request-interest/quarantine-release.ts";
import {
  watchAwait,
  assertWatchActive,
  type WatchExecution,
} from "./execution.ts";
import {
  buildWatchStateFields,
  recordLiveWatchCompletionIfNew,
} from "./watch-completion.ts";

export type WatchOutcome = {
  userId: string;
  outcome:
    | {
        kind: "observed";
        watched: boolean;
        viewCount?: number | null;
        lastViewedAt?: Date | null;
        scopedAccess: boolean;
      }
    | { kind: "unknown" };
};

export async function queueCurrentRetention(
  tx: Prisma.TransactionClient,
  authority: WatchAuthority,
  bucket: string,
  execution: WatchExecution,
): Promise<void> {
  const intent = await watchAwait(
    execution,
    tx.mediaIntent.findUniqueOrThrow({
      where: targetWhere(defaultScope(authority.media.id)),
    }),
  );
  if (intent.automationEpoch !== authority.runtime.recoveryEpoch) return;
  await watchAwait(
    execution,
    queueOperation(tx, {
      key: `retention:${authority.media.id}:${String(intent.generation)}:${bucket}`,
      kind: "retain_media",
      targetId: authority.media.id,
      payload: { mediaId: authority.media.id, generation: intent.generation },
    }),
  );
}

function sameBinding(
  left: WatchAuthority["binding"],
  right: WatchAuthority["binding"],
): boolean {
  if (left === null || right === null) return false;
  return (
    left.binding.ratingKey === right.binding.ratingKey &&
    left.binding.sectionKey === right.binding.sectionKey &&
    left.binding.assetId === right.binding.assetId &&
    left.binding.partKey === right.binding.partKey &&
    left.binding.filePath === right.binding.filePath &&
    left.quarantined === right.quarantined
  );
}

export async function finalizeWatchBatch(
  context: MediaAutomationContext,
  prepared: PreparedWatchBatch,
  outcomes: readonly WatchOutcome[],
  execution: WatchExecution,
): Promise<"committed" | "unknown" | "superseded"> {
  if (
    new Set(outcomes.map((item) => item.userId)).size !==
      prepared.readers.length ||
    outcomes.length !== prepared.readers.length ||
    prepared.readers.some(
      (reader) => !outcomes.some((item) => item.userId === reader.userId),
    )
  )
    throw new Error("Watch batch outcomes do not match its complete cohort");
  const scope = prepared.authority.scope;
  const bindingScope = scope.bindingScope;
  if (bindingScope === null || prepared.authority.binding === null)
    throw new Error("Prepared watch omitted its binding scope");
  assertWatchActive(execution);
  const access = await context.plexAccess(bindingScope.access.sectionType);
  assertWatchActive(execution);
  const configCurrent =
    identityHash(access) === identityHash(bindingScope.access);
  return await serializable(context.db, async (tx) => {
    const authority = await lockWatchAuthority(tx, scope, execution);
    if (
      authority === null ||
      authority.runtime.recoveryEpoch !==
        prepared.authority.runtime.recoveryEpoch
    )
      return "superseded";
    const same =
      configCurrent &&
      authority.hintCurrent &&
      authority.signature === prepared.authority.signature &&
      sameBinding(authority.binding, prepared.authority.binding);
    await watchAwait(
      execution,
      tx.$queryRaw(
        Prisma.sql`SELECT "mediaId" FROM "WatchObservationFence" WHERE "mediaId" IN (${Prisma.join(bindingScope.mediaIds)}) AND edition='default' ORDER BY "mediaId" FOR UPDATE`,
      ),
    );
    const fence = await watchAwait(
      execution,
      tx.watchObservationFence.findUniqueOrThrow({
        where: {
          mediaId_edition: { mediaId: prepared.mediaId, edition: "default" },
        },
      }),
    );
    if (
      fence.issuedRevision !== prepared.revision ||
      fence.settledRevision >= prepared.revision
    )
      return "superseded";
    const now = Date.now();
    if (
      prepared.startedAt.getTime() > now ||
      now - prepared.startedAt.getTime() > RETENTION_DEFAULTS.maximumWatchAgeMs
    )
      return "superseded";
    if (
      outcomes.some(
        (item) =>
          item.outcome.kind === "observed" &&
          !item.outcome.scopedAccess &&
          authority.participants.some(
            (user) =>
              user.id === item.userId &&
              (user.plexIdentity?.verifiedAt === null ||
                user.plexIdentity?.verifiedAt === undefined ||
                now - user.plexIdentity.verifiedAt.getTime() > 300_000),
          ),
      )
    )
      return "superseded";
    for (const result of outcomes) {
      await applyOutcome(
        tx,
        {
          prepared,
          authority,
          settledRevision: fence.settledRevision,
          result: same
            ? result
            : { userId: result.userId, outcome: { kind: "unknown" } },
        },
        execution,
      );
    }
    await watchAwait(
      execution,
      tx.watchObservationFence.update({
        where: {
          mediaId_edition: { mediaId: prepared.mediaId, edition: "default" },
        },
        data: { settledRevision: prepared.revision },
      }),
    );
    if (prepared.expectedHint !== undefined) {
      await queueCurrentRetention(
        tx,
        authority,
        `plex-hint:${prepared.expectedHint.operationId}`,
        execution,
      );
    }
    assertWatchActive(execution);
    return same ? "committed" : "unknown";
  });
}

async function applyOutcome(
  tx: Prisma.TransactionClient,
  input: {
    prepared: PreparedWatchBatch;
    authority: WatchAuthority;
    settledRevision: bigint;
    result: WatchOutcome;
  },
  execution: WatchExecution,
) {
  const { prepared, result } = input;
  const original = prepared.authority.binding;
  if (original === null) throw new Error("Prepared watch omitted its binding");
  const key = {
    userId: result.userId,
    mediaId: prepared.mediaId,
    edition: "default",
  };
  if (result.outcome.kind === "unknown") {
    await watchAwait(execution, tx.watchState.deleteMany({ where: key }));
    return;
  }
  const prior = await watchAwait(
    execution,
    tx.watchState.findUnique({ where: { userId_mediaId_edition: key } }),
  );
  const participant = input.authority.participants.find(
    (user) => user.id === result.userId,
  );
  const watchFields = buildWatchStateFields({
    prior,
    binding: original,
    serverAccountId: participant?.plexIdentity?.serverAccountId ?? null,
    watched: result.outcome.watched,
    viewCount: result.outcome.viewCount ?? null,
    observedAt: prepared.startedAt,
    revision: prepared.revision,
    settledRevision: input.settledRevision,
  });
  await watchAwait(
    execution,
    tx.watchState.upsert({
      where: { userId_mediaId_edition: key },
      create: { ...key, ...watchFields },
      update: watchFields,
    }),
  );
  if (result.outcome.watched) {
    await watchAwait(
      execution,
      recordLiveWatchCompletionIfNew(tx, {
        prior,
        userId: result.userId,
        mediaId: prepared.mediaId,
        outcome: result.outcome,
        observedAt: prepared.startedAt,
      }),
    );
    return;
  }
  if (original.quarantined) {
    if (
      quarantinedReleaseObservationOnly(
        input.authority,
        result.userId,
        new Date(),
      )
    )
      return;
    await queueQuarantineRestore(tx, prepared, result.userId, execution);
    return;
  }
  const stableReleasedUnwatched =
    prior?.watched === false &&
    prior.source === "plex_current" &&
    Date.now() - prior.observedAt.getTime() <=
      RETENTION_DEFAULTS.maximumWatchAgeMs &&
    releasedWatchMayKeepWarning(input.authority, result.userId, new Date());
  if (stableReleasedUnwatched) return;
  await cancelPendingRetention(tx, execution, {
    prepared,
    prior,
    userId: result.userId,
  });
}

async function queueQuarantineRestore(
  tx: Prisma.TransactionClient,
  prepared: PreparedWatchBatch,
  userId: string,
  execution: WatchExecution,
) {
  const intent = await watchAwait(
    execution,
    tx.mediaIntent.findUniqueOrThrow({
      where: {
        mediaId_edition: { mediaId: prepared.mediaId, edition: "default" },
      },
    }),
  );
  const nextGeneration = intent.generation + 1;
  await watchAwait(
    execution,
    tx.mediaIntent.update({
      where: {
        mediaId_edition: { mediaId: prepared.mediaId, edition: "default" },
      },
      data: {
        desiredPresence: true,
        generation: nextGeneration,
        version: { increment: 1 },
      },
    }),
  );
  await watchAwait(
    execution,
    queueOperation(tx, {
      key: `restore:unwatched:${prepared.mediaId}:${String(prepared.revision)}:${userId}`,
      kind: "restore_media",
      targetId: prepared.mediaId,
      userId,
      payload: {
        mediaId: prepared.mediaId,
        generation: nextGeneration,
      },
    }),
  );
}

async function cancelPendingRetention(
  tx: Prisma.TransactionClient,
  execution: WatchExecution,
  input: {
    prepared: PreparedWatchBatch;
    prior: { watched: boolean } | null;
    userId: string;
  },
) {
  const { prepared, prior, userId } = input;
  const mediaIds = prepared.authority.scope.bindingScope?.mediaIds;
  if (mediaIds === undefined) throw new Error("Watch group disappeared");
  const outstanding = await watchAwait(
    execution,
    tx.retentionDecision.count({
      where: {
        mediaId: { in: mediaIds },
        edition: "default",
        state: { in: ["eligible", "warning_pending", "grace_period"] },
      },
    }),
  );
  if (outstanding === 0 && prior?.watched !== true) return;
  await watchAwait(
    execution,
    tx.mediaItem.updateMany({
      where: { id: { in: mediaIds } },
      data: { version: { increment: 1 } },
    }),
  );
  await watchAwait(
    execution,
    tx.mediaIntent.updateMany({
      where: { mediaId: { in: mediaIds }, edition: "default" },
      data: { generation: { increment: 1 }, version: { increment: 1 } },
    }),
  );
  await watchAwait(
    execution,
    tx.retentionDecision.updateMany({
      where: {
        mediaId: { in: mediaIds },
        edition: "default",
        state: { in: ["eligible", "warning_pending", "grace_period"] },
      },
      data: { state: "cancelled", version: { increment: 1 } },
    }),
  );
  const intent = await watchAwait(
    execution,
    tx.mediaIntent.findUniqueOrThrow({
      where: {
        mediaId_edition: { mediaId: prepared.mediaId, edition: "default" },
      },
    }),
  );
  await watchAwait(
    execution,
    tx.applicationEvent.create({
      data: {
        mediaId: prepared.mediaId,
        actorId: userId,
        kind: "media_marked_unwatched",
        payload: { generation: intent.generation },
      },
    }),
  );
}
