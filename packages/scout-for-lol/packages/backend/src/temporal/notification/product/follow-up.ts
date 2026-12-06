import { recordCoreOutputDelivered } from "#src/analytics/guild-lifecycle.ts";
import {
  notificationIntentRowToRecord,
  type ProductNotificationIntentRecord,
} from "#src/database/durable/intent-row.ts";
import { prisma, type ExtendedPrismaClient } from "#src/database/index.ts";
import { productAnnouncementOf } from "#src/temporal/notification/product/announcement.ts";
import { settleProductAnnouncementBudget } from "#src/temporal/notification/product/budget.ts";
import { NotificationIntentKeySchema } from "@scout-for-lol/domain/identity/brands.ts";

/** All required bookkeeping and its completion marker commit together. */
export async function afterProductAnnouncementDelivered(
  record: ProductNotificationIntentRecord,
  database: ExtendedPrismaClient = prisma,
): Promise<void> {
  const outcome = await database.$transaction(async (db) => {
    await db.$queryRaw`SELECT "intentKey" FROM "MatchNotificationIntent" WHERE "intentKey" = ${record.intent.key} FOR UPDATE`;
    const stored = await db.matchNotificationIntent.findUniqueOrThrow({
      where: { intentKey: record.intent.key },
    });
    if (stored.state !== "delivered" || stored.followUpCompletedAt !== null)
      return { completed: false as const, reportOutputKind: null };
    const { effect } = productAnnouncementOf(record);
    let reportOutputKind: "report_scheduled" | "report_manual" | null = null;
    switch (effect.kind) {
      case "competition":
        if (effect.phase === "start")
          await db.competition.update({
            where: { id: effect.competitionId },
            data: {
              startNotifiedAt: stored.deliveredAt,
              startNotificationMessageId: stored.messageId,
            },
          });
        if (effect.phase === "end")
          await db.competition.update({
            where: { id: effect.competitionId },
            data: {
              endNotifiedAt: stored.deliveredAt,
              endNotificationMessageId: stored.messageId,
            },
          });
        break;
      case "outreach":
        await db.dmAuditLog.update({
          where: { id: effect.auditId },
          data: { deliveryStatus: "sent" },
        });
        break;
      case "offline-recovery":
        // The notice has no domain row to stamp; delivery is the whole effect.
        break;
      case "report-run": {
        const run = await db.reportRun.findUnique({
          where: { id: effect.reportRunId },
          select: { trigger: true },
        });
        if (run !== null) {
          await db.reportRun.updateMany({
            where: {
              id: effect.reportRunId,
              deliveryState: { in: ["PENDING", "UNKNOWN"] },
            },
            data: {
              deliveryState: "DELIVERED",
              deliveryError: null,
              deliveredAt: stored.deliveredAt ?? new Date(),
            },
          });
          reportOutputKind =
            run.trigger === "SCHEDULED" ? "report_scheduled" : "report_manual";
        }
        break;
      }
    }
    await db.matchNotificationIntent.update({
      where: { intentKey: record.intent.key },
      data: { followUpCompletedAt: new Date() },
    });
    return { completed: true as const, reportOutputKind };
  });
  const { effect, guildId } = productAnnouncementOf(record);
  if (outcome.completed && effect.kind === "competition")
    await recordCoreOutputDelivered(
      guildId,
      effect.phase === "start"
        ? "competition_started"
        : effect.phase === "end"
          ? "competition_ended"
          : "competition_leaderboard",
      { db: database },
    );
  if (
    outcome.completed &&
    effect.kind === "report-run" &&
    outcome.reportOutputKind !== null
  )
    await recordCoreOutputDelivered(guildId, outcome.reportOutputKind, {
      db: database,
    });
}

/** The existing reconciliation Schedule repairs exhausted post-send attempts. */
export async function repairProductAnnouncementFollowUps(
  database: ExtendedPrismaClient = prisma,
): Promise<void> {
  const rows = await database.matchNotificationIntent.findMany({
    where: {
      kind: "product-announcement",
      state: {
        in: ["delivered", "expired", "suppressed", "permission-denied"],
      },
      followUpCompletedAt: null,
    },
    orderBy: [{ deliveredAt: "asc" }, { intentKey: "asc" }],
    take: 100,
  });
  const failures: unknown[] = [];
  for (const row of rows) {
    try {
      const record = notificationIntentRowToRecord(row);
      if (!("announcementId" in record))
        throw new Error(
          `Announcement ${NotificationIntentKeySchema.parse(row.intentKey)} has another subject`,
        );
      await (record.intent.state.kind === "delivered"
        ? afterProductAnnouncementDelivered(record, database)
        : database.$transaction(async (db) => {
            await settleProductAnnouncementBudget(db, record.intent.key);
            await db.matchNotificationIntent.updateMany({
              where: {
                intentKey: record.intent.key,
                state: { in: ["expired", "suppressed", "permission-denied"] },
                followUpCompletedAt: null,
              },
              data: { followUpCompletedAt: new Date() },
            });
          }));
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0)
    throw new AggregateError(
      failures,
      "Product announcement bookkeeping needs repair",
    );
}
