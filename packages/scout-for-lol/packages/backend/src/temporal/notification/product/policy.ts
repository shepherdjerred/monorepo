import type { ProductNotificationIntentRecord } from "#src/database/durable/intent-row.ts";
import { prisma, type ExtendedPrismaClient } from "#src/database/index.ts";
import {
  productAnnouncementOf,
  type ProductAnnouncementEffect,
} from "#src/temporal/notification/product/announcement.ts";
import type { DiscordGuildId } from "@scout-for-lol/domain/identity/discord.ts";
import type { NotificationPolicySuppressionReason } from "@scout-for-lol/domain/notifications/intent.ts";
type Suppression = NotificationPolicySuppressionReason | undefined;

async function competitionSuppression(
  record: ProductNotificationIntentRecord,
  effect: Extract<ProductAnnouncementEffect, { kind: "competition" }>,
  guildId: DiscordGuildId,
  database: ExtendedPrismaClient,
): Promise<Suppression> {
  const competition = await database.competition.findUnique({
    where: { id: effect.competitionId, serverId: guildId },
  });
  if (competition === null || competition.isCancelled)
    return "recipient-preference";
  return competition.serverId === guildId &&
    record.intent.target.kind === "channel" &&
    competition.channelId === record.intent.target.channelId
    ? undefined
    : "recipient-preference";
}

async function reportRunSuppression(
  record: ProductNotificationIntentRecord,
  effect: Extract<ProductAnnouncementEffect, { kind: "report-run" }>,
  guildId: DiscordGuildId,
  database: ExtendedPrismaClient,
): Promise<Suppression> {
  if (record.intent.target.kind !== "channel") return "recipient-preference";
  const [report, run] = await Promise.all([
    database.report.findUnique({
      where: { id: effect.reportId, serverId: guildId },
    }),
    database.reportRun.findUnique({ where: { id: effect.reportRunId } }),
  ]);
  if (
    report?.serverId !== guildId ||
    run?.reportId !== effect.reportId ||
    run.deliveryState === "DELIVERED"
  ) {
    return "recipient-preference";
  }
  const destinationChannelId = run.deliveryChannelId ?? report.channelId;
  return destinationChannelId === record.intent.target.channelId
    ? undefined
    : "recipient-preference";
}

export async function productAnnouncementSuppression(
  record: ProductNotificationIntentRecord,
  deliveryGuildId?: DiscordGuildId,
  database: ExtendedPrismaClient = prisma,
): Promise<Suppression> {
  const announcement = productAnnouncementOf(record);
  if (deliveryGuildId !== undefined && deliveryGuildId !== announcement.guildId)
    throw new Error(
      `Product announcement ${record.intent.key} resolved to another guild`,
    );
  const { effect, guildId } = announcement;
  const install = await database.guildInstall.findUnique({
    where: { serverId: guildId },
  });
  if (
    install !== null &&
    (install.removedAt !== null ||
      install.installedAt.getTime() > Date.parse(record.intent.createdAt))
  )
    return "recipient-preference";
  switch (effect.kind) {
    case "competition":
      return await competitionSuppression(record, effect, guildId, database);
    case "outreach":
      return install?.installedAt.toISOString() === effect.installedAt
        ? undefined
        : "recipient-preference";
    case "offline-recovery":
      // Owed to every subscribed channel, as v1's notice was; the install
      // check above already withholds it from a guild Scout has left.
      return undefined;
    case "report-run":
      return await reportRunSuppression(record, effect, guildId, database);
  }
}
