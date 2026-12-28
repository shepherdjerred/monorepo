import type { Prisma } from "#generated/prisma/client.ts";
import { z } from "zod";
import { defaultIntent, assertDefaultEdition } from "#shared/editions/scope.ts";
import { personalClaimWhere } from "#infrastructure/request-claims.ts";
import {
  effectivePreference,
  isKindEnabledForPreference,
} from "./dispatch/preferences.ts";
import {
  enqueueChunkDeliveries,
  externalChannelPreference,
  queueDeliveryWithDelay,
} from "./dispatch/in-app.ts";
import { queueSeasonBatchedSubtitles } from "./dispatch/subtitle-batch.ts";
import { legacyRecoveryEpoch } from "#shared/legacy-markers.ts";

export type LifecycleKind =
  | "media_available"
  | "media_upgraded"
  | "subtitles_ready"
  | "files_quarantined"
  | "files_purged"
  | "acquisition_failed"
  | "system_intervention";
export type NotificationItem = {
  mediaId: string;
  generation: number;
  assetId?: string;
  assetVersion?: number;
  assetChecksum?: string;
  subtitleId?: string;
  language?: string;
  decisionId?: string;
};
type LifecycleInput = {
  key: string;
  kind: LifecycleKind;
  items: NotificationItem[];
  ownerOnly?: boolean;
  operationId?: string;
  now?: Date;
};
type Recipient = Prisma.MediaUserGetPayload<{
  include: { notificationPreference: true };
}>;

export async function recordItemApplicationEvent(
  tx: Prisma.TransactionClient,
  input: {
    dedupeKey: string;
    mediaId: string;
    kind: string;
    payload: Prisma.InputJsonObject;
  },
): Promise<void> {
  await tx.applicationEvent.upsert({
    where: { dedupeKey: input.dedupeKey },
    create: {
      dedupeKey: input.dedupeKey,
      mediaId: input.mediaId,
      kind: input.kind,
      payload: input.payload,
    },
    update: {},
  });
}

/** Called inside the transaction which commits the verified lifecycle transition. */
export async function queueLifecycleNotifications(
  tx: Prisma.TransactionClient,
  input: LifecycleInput,
): Promise<void> {
  for (const item of input.items) {
    await recordItemApplicationEvent(tx, {
      dedupeKey: `${input.key}:item:${item.mediaId}`,
      mediaId: item.mediaId,
      kind: input.kind,
      payload: {
        ...item,
        ...legacyRecoveryEpoch,
        ...(input.operationId === undefined
          ? {}
          : { operationId: input.operationId }),
      },
    });
  }
  const users =
    input.ownerOnly === true
      ? await tx.mediaUser.findMany({
          where: { role: "owner", restricted: false },
          include: { notificationPreference: true },
        })
      : await tx.mediaUser.findMany({
          where: {
            requests: {
              some: {
                mediaId: { in: input.items.map((item) => item.mediaId) },
                ...personalClaimWhere,
                edition: "default",
              },
            },
          },
          include: { notificationPreference: true },
        });
  for (const user of users) await queueForUser(tx, input, user);
}

async function resolveUserItems(
  tx: Prisma.TransactionClient,
  input: LifecycleInput,
  userId: string,
): Promise<NotificationItem[]> {
  if (input.ownerOnly === true) return input.items;
  const requests = await tx.mediaRequest.findMany({
    where: {
      userId,
      mediaId: { in: input.items.map((item) => item.mediaId) },
      ...personalClaimWhere,
      edition: "default",
    },
  });
  return input.items.filter((item) =>
    requests.some(
      (claim) =>
        claim.mediaId === item.mediaId &&
        (input.kind === "subtitles_ready" ||
          item.language === undefined ||
          claim.subtitleLanguages.includes(item.language)),
    ),
  );
}

async function queueForUser(
  tx: Prisma.TransactionClient,
  input: LifecycleInput,
  user: Recipient,
): Promise<void> {
  const preference = externalChannelPreference(
    effectivePreference(user.notificationPreference),
    user,
  );
  if (!isKindEnabledForPreference(input.kind, preference)) return;
  const items = await resolveUserItems(tx, input, user.id);
  if (items.length === 0 && input.ownerOnly !== true) return;
  const sorted = [...items].sort((left, right) =>
    left.mediaId.localeCompare(right.mediaId),
  );
  const remaining =
    input.kind === "subtitles_ready" && input.ownerOnly !== true
      ? await queueSeasonBatchedSubtitles(tx, {
          key: input.key,
          userId: user.id,
          preference,
          items: sorted,
          ...(input.now === undefined ? {} : { now: input.now }),
        })
      : sorted;
  if (remaining.length === 0 && input.ownerOnly !== true) return;
  const chunks = Array.from(
    { length: Math.max(1, Math.ceil(remaining.length / 1000)) },
    (_, index) => remaining.slice(index * 1000, (index + 1) * 1000),
  );
  for (const [index, chunk] of chunks.entries()) {
    const key = `${input.key}:recipient:${user.id}:batch:${String(index)}`;
    const event = await tx.applicationEvent.upsert({
      where: { dedupeKey: key },
      create: {
        dedupeKey: key,
        mediaId: chunk[0]?.mediaId ?? null,
        kind: input.kind,
        payload: {
          items: chunk,
          ownerOnly: input.ownerOnly === true,
          ...legacyRecoveryEpoch,
          ...(input.operationId === undefined
            ? {}
            : { operationId: input.operationId }),
        },
      },
      update: {},
    });
    await enqueueChunkDeliveries(tx, {
      eventId: event.id,
      kind: input.kind,
      mediaIds: chunk.map((item) => item.mediaId),
      userId: user.id,
      preference,
      recipient: user,
      ...(input.now === undefined ? {} : { now: input.now }),
    });
  }
}

export function queueDelivery(
  tx: Prisma.TransactionClient,
  notificationId: string,
  userId: string,
  key: string,
): Promise<void> {
  return queueDeliveryWithDelay(tx, { notificationId, userId, key });
}

export async function queuePublicationNotifications(
  tx: Prisma.TransactionClient,
  attemptId: string,
): Promise<void> {
  const attempt = await tx.acquisitionAttempt.findUniqueOrThrow({
    where: { id: attemptId },
  });
  assertDefaultEdition(attempt.edition);
  // Retry adopts current intent authority without rewriting the immutable file-effect plan.
  const generations = z
    .record(z.string(), z.number().int().nonnegative())
    .parse(attempt.generations);
  const plan = z
    .array(
      z.object({
        assetId: z.string(),
        checksum: z.string(),
        mediaIds: z.array(z.string()),
        generations: z.record(z.string(), z.number().int()),
        previousAssetId: z.string().nullable(),
      }),
    )
    .parse(attempt.filePlan);
  const coverages = await tx.assetCoverage.findMany({
    where: {
      mediaId: { in: attempt.mediaIds },
      current: true,
      edition: "default",
    },
    include: {
      asset: true,
      media: { include: { intents: { where: { edition: "default" } } } },
    },
  });
  const groups: Record<
    "media_available" | "media_upgraded",
    NotificationItem[]
  > = { media_available: [], media_upgraded: [] };
  for (const coverage of coverages) {
    assertDefaultEdition(coverage.asset.edition);
    const intent = defaultIntent(coverage.media.intents);
    const entry = plan.find(
      (file) =>
        file.assetId === coverage.assetId &&
        file.mediaIds.includes(coverage.mediaId),
    );
    if (
      entry === undefined ||
      coverage.asset.version !== 0 ||
      coverage.asset.checksum !== entry.checksum ||
      intent?.generation !== generations[coverage.mediaId]
    )
      continue;
    if (
      intent === null ||
      coverage.media.availability !== "available" ||
      coverage.asset.plexPublishedAt === null ||
      coverage.asset.state !== "published"
    )
      throw new Error("Notification publication evidence is unverified");
    const predecessor =
      entry.previousAssetId === null
        ? null
        : await tx.libraryAsset.findFirst({
            where: {
              id: entry.previousAssetId,
              edition: "default",
              supersededByAssetId: coverage.assetId,
              plexPublishedAt: { not: null },
              coverage: {
                some: { mediaId: coverage.mediaId, edition: "default" },
              },
            },
          });
    groups[predecessor === null ? "media_available" : "media_upgraded"].push({
      mediaId: coverage.mediaId,
      generation: intent.generation,
      assetId: coverage.assetId,
      assetVersion: coverage.asset.version,
      assetChecksum: coverage.asset.checksum,
    });
  }
  for (const kind of ["media_available", "media_upgraded"] as const) {
    if (groups[kind].length > 0)
      await queueLifecycleNotifications(tx, {
        key: `publication:${attemptId}:${kind}`,
        kind,
        items: groups[kind],
      });
  }
}
