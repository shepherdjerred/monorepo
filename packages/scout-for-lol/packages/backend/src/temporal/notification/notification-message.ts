import type { DiscordGuildId } from "@scout-for-lol/domain/identity/discord.ts";
import type { MessageCreateOptions } from "discord.js";
import { DiscordGuildIdSchema } from "@scout-for-lol/data";
import { prisma } from "#src/database/index.ts";
import { freezeNotificationMessage } from "#src/temporal/notification/notification-presentation.ts";
import type {
  MatchNotificationIntentRecord,
  NotificationIntentRecord,
} from "#src/database/durable/intent-row.ts";
import { buildDuelStatusNotificationMessage } from "#src/temporal/notification/duel-status-notification.ts";
import { buildDareStatusNotificationMessage } from "#src/temporal/notification/dare-status-notification.ts";
import { buildProductAnnouncementMessage } from "#src/temporal/notification/product/artifacts.ts";
import { buildHallRecordBreakNotificationMessage } from "#src/temporal/notification/hall-record-break-notification.ts";
import {
  readAttestedPrematchArtifact,
  readAttestedPostmatchArtifact,
} from "#src/temporal/notification/notification-artifact.ts";
import {
  buildPostmatchNotificationMessage,
  buildPreparedPostmatchNotificationMessage,
  buildUnsupportedQueueNotificationMessage,
} from "#src/temporal/notification/postmatch-notification.ts";
import {
  buildPrematchNotificationMessage,
  buildPreparedPrematchNotificationMessage,
} from "#src/temporal/notification/prematch-notification.ts";
import {
  readLegacyGlobalPostmatchPreparation,
  readLegacyGlobalPrematchPreparation,
  readPostmatchPreparation,
  readPrematchPreparation,
} from "#src/temporal/notification-lane/notification-preparation.ts";

async function buildPostmatchMessage(
  record: MatchNotificationIntentRecord,
  abortSignal: AbortSignal,
  deliveryGuildId?: DiscordGuildId,
): Promise<MessageCreateOptions> {
  const matchId = record.matchId;
  const saved = await prisma.notificationPresentation.findUnique({
    where: { intentKey: record.intent.key },
  });
  const guildId =
    deliveryGuildId ??
    (saved === null ? undefined : DiscordGuildIdSchema.parse(saved.serverId));
  // Only fall back to a legacy global preparation when no guild-scoped
  // presentation was recorded for this intent (pre-deploy rolling upgrade).
  const prepared =
    (guildId === undefined
      ? null
      : await readPostmatchPreparation(matchId, guildId)) ??
    (saved === null
      ? await readLegacyGlobalPostmatchPreparation(matchId)
      : null);
  if (prepared?.artifact === "unsupported-queue") {
    return buildUnsupportedQueueNotificationMessage({ evidence: prepared });
  }
  let message: MessageCreateOptions;
  if (prepared === null) {
    const attested = await readAttestedPostmatchArtifact(matchId, abortSignal);
    if (!("image" in attested)) {
      return buildUnsupportedQueueNotificationMessage(attested);
    }
    message = buildPostmatchNotificationMessage(matchId, attested);
  } else {
    abortSignal.throwIfAborted();
    message = await buildPreparedPostmatchNotificationMessage(
      matchId,
      prepared,
      abortSignal,
    );
  }
  abortSignal.throwIfAborted();
  return await freezeNotificationMessage(record, message, deliveryGuildId);
}

async function buildPrematchMessage(
  record: MatchNotificationIntentRecord,
  abortSignal: AbortSignal,
  deliveryGuildId?: DiscordGuildId,
): Promise<MessageCreateOptions> {
  const matchId = record.matchId;
  const saved = await prisma.notificationPresentation.findUnique({
    where: { intentKey: record.intent.key },
  });
  const artifactPresentation =
    saved?.guildPrematchArtifact === true
      ? {
          guildId: DiscordGuildIdSchema.parse(saved.serverId),
          clashEnabled: saved.clashEnabled,
        }
      : undefined;
  const prepared =
    artifactPresentation === undefined
      ? await readLegacyGlobalPrematchPreparation(matchId)
      : await readPrematchPreparation(matchId, artifactPresentation);
  abortSignal.throwIfAborted();
  let message: MessageCreateOptions;
  if (prepared === null) {
    const resolvedGuildId =
      artifactPresentation?.guildId ??
      deliveryGuildId ??
      (saved === null ? undefined : DiscordGuildIdSchema.parse(saved.serverId));
    if (resolvedGuildId === undefined) {
      throw new Error(
        `Prematch delivery for ${matchId} cannot establish its target guild`,
      );
    }
    message = await buildPrematchNotificationMessage(
      matchId,
      await readAttestedPrematchArtifact(
        matchId,
        abortSignal,
        artifactPresentation,
      ),
      {
        guildId: resolvedGuildId,
        clashEnabled:
          artifactPresentation?.clashEnabled ?? saved?.clashEnabled ?? false,
      },
      abortSignal,
    );
  } else {
    message = await buildPreparedPrematchNotificationMessage(
      prepared.message,
      abortSignal,
    );
  }
  abortSignal.throwIfAborted();
  return await freezeNotificationMessage(record, message, deliveryGuildId);
}

/**
 * Render the prepared JSON into a Discord attachment in memory. Persisted
 * image receipts still work for deliveries prepared before the migration.
 * Both paths finish before the first Discord send or mark a definite non-send.
 */
export async function buildAttestedMessage(
  record: NotificationIntentRecord,
  abortSignal: AbortSignal,
  deliveryGuildId?: DiscordGuildId,
): Promise<MessageCreateOptions> {
  if ("announcementId" in record) {
    return await buildProductAnnouncementMessage(record, abortSignal);
  }
  if ("duelId" in record) {
    return await buildDuelStatusNotificationMessage(record, deliveryGuildId);
  }
  if ("dareId" in record) {
    return buildDareStatusNotificationMessage(record);
  }
  if (record.intent.kind === "duel-status") {
    throw new Error(
      `Intent ${record.intent.key}: duel-status requires a Duel subject`,
    );
  }
  if (record.intent.kind === "dare-status") {
    throw new Error(
      `Intent ${record.intent.key}: dare-status requires a Dare subject`,
    );
  }
  if (record.intent.kind === "product-announcement") {
    throw new Error(
      `Intent ${record.intent.key}: product announcement requires an occurrence subject`,
    );
  }
  switch (record.intent.kind) {
    case "hall-record-break":
      return buildHallRecordBreakNotificationMessage(record);
    case "postmatch":
      return await buildPostmatchMessage(record, abortSignal, deliveryGuildId);
    case "prematch":
      return await buildPrematchMessage(record, abortSignal, deliveryGuildId);
  }
}
