import type { NotificationIntentKey } from "@scout-for-lol/domain/identity/brands.ts";
import {
  notificationIntentRowToRecord,
  type ProductNotificationIntentRecord,
} from "#src/database/durable/intent-row.ts";
import type { Db } from "#src/database/index.ts";
import {
  productAnnouncementOf,
  type ProductAnnouncementEffect,
} from "#src/temporal/notification/product/announcement.ts";

async function settleOutreachBudget(
  db: Db,
  record: ProductNotificationIntentRecord,
  effect: Extract<ProductAnnouncementEffect, { kind: "outreach" }>,
): Promise<void> {
  switch (record.intent.state.kind) {
    case "delivered":
      await db.dmAuditLog.update({
        where: { id: effect.auditId },
        data: { deliveryStatus: "sent" },
      });
      break;
    case "ready":
      // Only an operator's confirmed-unsent resolution returns an ambiguous
      // attempt to ready. The intent lock prevents racing the next send claim.
      await db.dmAuditLog.updateMany({
        where: { id: effect.auditId, deliveryStatus: "unknown" },
        data: { deliveryStatus: "reserved" },
      });
      break;
    case "expired":
    case "suppressed":
    case "permission-denied":
      await db.dmAuditLog.updateMany({
        where: {
          id: effect.auditId,
          deliveryStatus: { in: ["reserved", "unknown"] },
        },
        data: { deliveryStatus: "failed" },
      });
      break;
    case "pending":
    case "sending":
    case "unknown-delivery":
      break;
  }
}

async function settleReportRunDelivery(
  db: Db,
  record: ProductNotificationIntentRecord,
  effect: Extract<ProductAnnouncementEffect, { kind: "report-run" }>,
): Promise<void> {
  switch (record.intent.state.kind) {
    case "delivered":
      await db.reportRun.updateMany({
        where: {
          id: effect.reportRunId,
          deliveryState: { in: ["PENDING", "UNKNOWN"] },
        },
        data: {
          deliveryState: "DELIVERED",
          deliveryError: null,
          deliveredAt: new Date(record.intent.state.deliveredAt),
        },
      });
      break;
    case "ready":
      // Only an operator's confirmed-unsent resolution returns an ambiguous
      // attempt to ready; move the run back from UNKNOWN to PENDING.
      await db.reportRun.updateMany({
        where: { id: effect.reportRunId, deliveryState: "UNKNOWN" },
        data: { deliveryState: "PENDING", deliveryError: null },
      });
      break;
    case "unknown-delivery":
      await db.reportRun.updateMany({
        where: {
          id: effect.reportRunId,
          deliveryState: { in: ["PENDING", "UNKNOWN"] },
        },
        data: {
          deliveryState: "UNKNOWN",
          deliveryError:
            "Discord send outcome was not observed; awaiting operator resolution",
        },
      });
      break;
    case "expired":
      await db.reportRun.updateMany({
        where: {
          id: effect.reportRunId,
          deliveryState: { in: ["PENDING", "UNKNOWN"] },
        },
        data: {
          deliveryState: "FAILED",
          deliveryError: "Report delivery expired before reaching Discord",
        },
      });
      break;
    case "suppressed":
      await db.reportRun.updateMany({
        where: {
          id: effect.reportRunId,
          deliveryState: { in: ["PENDING", "UNKNOWN"] },
        },
        data: {
          deliveryState: "FAILED",
          deliveryError: `Report delivery suppressed: ${record.intent.state.reason}`,
        },
      });
      break;
    case "permission-denied":
      await db.reportRun.updateMany({
        where: {
          id: effect.reportRunId,
          deliveryState: { in: ["PENDING", "UNKNOWN"] },
        },
        data: {
          deliveryState: "FAILED",
          deliveryError:
            record.intent.lastFailure?.reason ?? "permission-denied",
        },
      });
      break;
    case "pending":
    case "sending":
      break;
  }
}

/** Re-read under the intent fence; a stale Activity answer cannot release a live send. */
export async function settleProductAnnouncementBudget(
  db: Db,
  intentKey: NotificationIntentKey,
): Promise<void> {
  await db.$queryRaw`SELECT "intentKey" FROM "MatchNotificationIntent" WHERE "intentKey" = ${intentKey} FOR UPDATE`;
  const row = await db.matchNotificationIntent.findUniqueOrThrow({
    where: { intentKey },
  });
  if (row.kind !== "product-announcement") return;
  const record = notificationIntentRowToRecord(row);
  if (!("announcementId" in record))
    throw new Error("Product announcement has another subject");
  const { effect } = productAnnouncementOf(record);
  if (effect.kind === "outreach") {
    await settleOutreachBudget(db, record, effect);
  } else if (effect.kind === "report-run") {
    await settleReportRunDelivery(db, record, effect);
  }
}
