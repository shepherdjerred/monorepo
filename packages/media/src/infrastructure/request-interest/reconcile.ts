import type { Database } from "#infrastructure/database.ts";
import type {
  MediaRequest,
  MediaKind,
  Prisma,
} from "#generated/prisma/client.ts";
import {
  evaluateRequestInterest,
  type InterestEvaluation,
} from "#domain/household/interests.ts";
import { InterestCheckNoticeSchema } from "#shared/household/interests.ts";
import { MediaError } from "#application/errors.ts";
import { queueOperation } from "#automation/store.ts";
import { lockDefaultScopes } from "#infrastructure/editions/locks.ts";
import { retryConflicts } from "#infrastructure/locks.ts";
import { readStaleLibraryRules } from "#infrastructure/system/service.ts";
import { DAY_MS } from "#domain/retention.ts";
import { nativeInterestFacts } from "./facts.ts";
import { noticeAcceptance } from "./acceptance.ts";
import {
  automaticallyExpired,
  renewExpiredInterest,
  advanceInterestScope,
} from "./playback-renewal.ts";
import {
  interestPlaybackIncomplete,
  lockInterestPlayback,
} from "./pending-progress.ts";

/** One Temporal activity page, not a timer or a broad all-library transaction. */
export async function reconcileRequestInterests(
  db: Database,
  input: {
    cursor: string | null;
    now?: Date;
    refreshNotice?: (eventId: string) => Promise<boolean>;
  },
): Promise<{ processed: number; nextCursor: string | null }> {
  const requests = await db.mediaRequest.findMany({
    where: {
      direct: true,
      active: true,
      excluded: false,
      origin: "person",
      keepingPolicy: "temporary",
      OR: [
        { interestState: "following" },
        { interestState: "expired", interestReleaseReason: "lost_interest" },
      ],
      ...(input.cursor === null ? {} : { id: { gt: input.cursor } }),
    },
    orderBy: { id: "asc" },
    take: 1,
    select: { id: true, mediaId: true, interestNoticeEventId: true },
  });
  const staleRules = await readStaleLibraryRules(db);
  const policyThresholds = {
    neverStartedMs: staleRules.unwatchedStaleDays * DAY_MS,
    lostInterestMs: staleRules.watchedStaleDays * DAY_MS,
  };
  for (const snapshot of requests) {
    // Providers are queried before locks. The transaction still rechecks exact
    // event/revision, recipient and reconciledAt, so a concurrent renewal wins.
    if (
      snapshot.interestNoticeEventId !== null &&
      input.refreshNotice !== undefined
    )
      await input.refreshNotice(snapshot.interestNoticeEventId);
    const now = input.now ?? new Date();
    await retryConflicts(() =>
      db.$transaction(
        (tx) => reconcileSingleRequest(tx, snapshot, now, policyThresholds),
        { isolationLevel: "Serializable", timeout: 30_000 },
      ),
    );
  }
  return {
    processed: requests.length,
    nextCursor: requests.at(-1)?.id ?? null,
  };
}

async function lockAndLoadRequest(
  tx: Prisma.TransactionClient,
  snapshot: { id: string; mediaId: string },
) {
  try {
    await lockDefaultScopes(
      tx,
      [{ mediaId: snapshot.mediaId, edition: "default" }],
      { createMissing: false },
    );
  } catch (error) {
    if (error instanceof MediaError && error.code === "media_not_found")
      return null;
    throw error;
  }
  await tx.$queryRaw`SELECT id FROM "MediaRequest" WHERE id=${snapshot.id} FOR UPDATE`;
  return tx.mediaRequest.findUnique({
    where: { id: snapshot.id },
    include: { media: true },
  });
}

function isReconcilableRequest(request: MediaRequest): boolean {
  return (
    request.active &&
    !request.excluded &&
    request.direct &&
    request.keepingPolicy === "temporary" &&
    (request.interestState === "following" || automaticallyExpired(request))
  );
}

async function reconcileSingleRequest(
  tx: Prisma.TransactionClient,
  snapshot: { id: string; mediaId: string },
  now: Date,
  policyThresholds: { neverStartedMs: number; lostInterestMs: number },
) {
  const row = await lockAndLoadRequest(tx, snapshot);
  if (row === null) return;
  const { media, ...request } = row;
  if (!isReconcilableRequest(request)) return;
  if (
    automaticallyExpired(request) &&
    !(await lockInterestPlayback(tx, [request.id]))
  )
    return;
  const facts = await nativeInterestFacts(tx, request, now);
  if (automaticallyExpired(request)) {
    await renewExpiredInterest(tx, request, facts.progressAt, now);
    return;
  }
  if (await advanceProgress(tx, request, facts, now)) return;
  const acceptance = await noticeAcceptance(tx, request, now);
  const evaluation = currentInterestEvaluation({
    request,
    facts,
    acceptance,
    kind: media.kind,
    now,
    policyThresholds,
  });
  // Collection freshness uses the real clock, not the policy clock.
  if (
    evaluation.state === "release" &&
    evaluation.reason === "lost_interest" &&
    (await interestPlaybackIncomplete(tx, request.id, new Date()))
  )
    return;
  await applyEvaluation(tx, {
    request,
    kind: media.kind,
    evaluation,
    acceptance,
    now,
  });
}

function currentInterestEvaluation(input: {
  request: MediaRequest;
  facts: Awaited<ReturnType<typeof nativeInterestFacts>>;
  acceptance: Date | null;
  kind: MediaKind;
  now: Date;
  policyThresholds: { neverStartedMs: number; lostInterestMs: number };
}) {
  const { request, facts, acceptance, kind, now, policyThresholds } = input;
  return evaluateRequestInterest({
    now: now.getTime(),
    kind,
    policy: request.keepingPolicy,
    state: request.interestState,
    revision: request.interestRevision,
    renewedAt: request.interestRenewedAt.getTime(),
    completionRequiredAfter: request.completionRequiredAfter?.getTime() ?? null,
    completionComplete: facts.completionComplete,
    usableUnwatchedSince: request.usableUnwatchedSince?.getTime() ?? null,
    lastProgressAt: request.lastMeaningfulProgressAt?.getTime() ?? null,
    usableUnwatched: facts.usableUnwatched,
    watchedComplete: facts.watchedComplete,
    requestedCoverageComplete: facts.requestedCoverageComplete,
    terminalStatus: facts.terminalStatus,
    terminalObservedAt: facts.terminalObservedAt,
    policyThresholds,
    notice:
      request.interestNoticeEventId === null
        ? null
        : {
            revision: request.interestNoticeRevision ?? -1,
            acceptedAt: acceptance?.getTime() ?? null,
            failed: acceptance === null,
          },
  });
}

async function advanceProgress(
  tx: Prisma.TransactionClient,
  request: MediaRequest,
  facts: Awaited<ReturnType<typeof nativeInterestFacts>>,
  now: Date,
) {
  if (
    facts.progressAt === null ||
    facts.progressAt <= (request.lastMeaningfulProgressAt?.getTime() ?? 0)
  )
    return false;
  await tx.mediaRequest.update({
    where: { id: request.id },
    data: {
      lastMeaningfulProgressAt: new Date(facts.progressAt),
      usableUnwatchedSince: facts.usableUnwatched ? now : null,
      interestNoticeEventId: null,
      interestNoticeRevision: null,
      interestNoticeAcceptedAt: null,
      interestNoticeViewedAt: null,
      interestRevision: { increment: 1 },
      version: { increment: 1 },
    },
  });
  return true;
}

async function applyEvaluation(
  tx: Prisma.TransactionClient,
  options: {
    request: MediaRequest;
    kind: MediaKind;
    evaluation: InterestEvaluation;
    acceptance: Date | null;
    now: Date;
  },
) {
  const { request, kind, evaluation, acceptance, now } = options;
  if (evaluation.state === "protected") {
    if (
      evaluation.resetUsableClock &&
      (request.usableUnwatchedSince !== null ||
        request.interestNoticeEventId !== null)
    )
      await tx.mediaRequest.update({
        where: { id: request.id },
        data: {
          usableUnwatchedSince: null,
          interestNoticeEventId: null,
          interestNoticeRevision: null,
          interestNoticeAcceptedAt: null,
          interestNoticeViewedAt: null,
          interestRevision: { increment: 1 },
          version: { increment: 1 },
        },
      });
    return;
  }
  if (evaluation.state === "release")
    return releaseInterest(tx, { request, kind, evaluation, now });
  await tx.mediaRequest.update({
    where: { id: request.id },
    data: {
      usableUnwatchedSince: new Date(evaluation.usableSince),
      interestNoticeAcceptedAt: acceptance,
    },
  });
  if (
    evaluation.state === "notice_pending" &&
    request.interestNoticeEventId === null
  )
    await queueInterestNotice(tx, request, now);
}

async function releaseInterest(
  tx: Prisma.TransactionClient,
  options: {
    request: MediaRequest;
    kind: MediaKind;
    evaluation: Extract<InterestEvaluation, { state: "release" }>;
    now: Date;
  },
) {
  const { request, kind, evaluation, now } = options;
  const changed = await tx.mediaRequest.update({
    where: { id: request.id },
    data: {
      interestState: evaluation.stateAfter,
      interestReleasedAt: now,
      interestReleaseReason: evaluation.reason,
      interestRevision: { increment: 1 },
      version: { increment: 1 },
    },
  });
  const target = await advanceInterestScope(tx, request);
  await tx.applicationEvent.create({
    data: {
      mediaId: request.mediaId,
      kind: "request_interest_released",
      payload: {
        requestId: request.id,
        userId: request.userId,
        interestRevision: changed.interestRevision,
        reason: evaluation.reason,
      },
    },
  });
  if (request.edition === "default")
    await queueOperation(tx, {
      key: `interest-release:${request.id}:${String(changed.interestRevision)}`,
      kind:
        kind === "series" || kind === "season"
          ? "expand_request"
          : "retain_media",
      targetId: request.mediaId,
      userId: request.userId,
      payload: {
        mediaId: request.mediaId,
        generation: target.generation,
        requestId: request.id,
        requestVersion: changed.version,
        cursor: null,
      },
    });
}

async function queueInterestNotice(
  tx: Prisma.TransactionClient,
  request: MediaRequest,
  now: Date,
) {
  const user = await tx.mediaUser.findUniqueOrThrow({
    where: { id: request.userId },
    include: { notificationPreference: true },
  });
  const event = await tx.applicationEvent.create({
    data: {
      mediaId: request.mediaId,
      kind: "interest_check",
      payload: InterestCheckNoticeSchema.parse({
        schemaVersion: 1,
        requestId: request.id,
        userId: request.userId,
        interestRevision: request.interestRevision,
        mediaId: request.mediaId,
        edition: request.edition,
      }),
    },
  });
  await tx.mediaRequest.update({
    where: { id: request.id },
    data: {
      interestNoticeEventId: event.id,
      interestNoticeRevision: request.interestRevision,
      interestNoticeAcceptedAt: null,
      interestNoticeViewedAt: null,
      version: { increment: 1 },
    },
  });
  const preference = user.notificationPreference;
  const channels = [
    preference?.emailEnabled === true &&
    user.emailVerifiedAt !== null &&
    user.email !== null
      ? "email"
      : null,
    preference?.discordEnabled === true && user.discordId !== null
      ? "discord"
      : null,
  ].filter((channel) => channel !== null);
  for (const channel of channels) {
    const delivery = await tx.notificationDelivery.create({
      data: {
        eventId: event.id,
        userId: user.id,
        channel,
        state: "pending",
      },
    });
    await queueOperation(tx, {
      key: `notification:${delivery.id}`,
      kind: "deliver_notification",
      targetId: delivery.id,
      userId: user.id,
      payload: { notificationId: delivery.id },
    });
  }
  if (channels.length === 0)
    await tx.applicationEvent.create({
      data: {
        mediaId: request.mediaId,
        kind: "interest_notice_needs_owner_attention",
        createdAt: now,
        payload: {
          requestId: request.id,
          userId: request.userId,
          noticeEventId: event.id,
          reason: "verified_private_channel_missing",
        },
      },
    });
}
