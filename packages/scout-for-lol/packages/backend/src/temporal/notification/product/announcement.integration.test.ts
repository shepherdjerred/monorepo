import {
  getSubjectIntent,
  transitionIntent,
} from "#src/database/durable/intent-repository.ts";
import { reserveBudgetedDm } from "#src/discord/utils/dm-budget.ts";
import { sendDM } from "#src/discord/utils/dm.ts";
import { readOutreachState } from "#src/discord/utils/outreach-state.ts";
import {
  mintProductAnnouncement,
  productAnnouncementIntentKey,
  productAnnouncementOf,
} from "#src/temporal/notification/product/announcement.ts";
import { repairProductAnnouncementFollowUps } from "#src/temporal/notification/product/follow-up.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import { testAccountId, testGuildId } from "#src/testing/test-ids.ts";
import { IsoInstantSchema } from "@scout-for-lol/domain/identity/brands.ts";
import { expire } from "@scout-for-lol/domain/notifications/intent-transitions.ts";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";

const { prisma: db } = createTestDatabase("product-announcement");
const guildId = testGuildId("8310");
const accountId = testAccountId("8311");
const now = new Date();
const at = IsoInstantSchema.parse(now.toISOString());

beforeEach(async () => {
  await db.matchNotificationIntent.deleteMany();
  await db.scoutWorkflowStart.deleteMany();
  await db.dmAuditLog.deleteMany();
});
afterAll(async () => {
  await db.$disconnect();
});

describe("durable product announcements", () => {
  test("a failed occurrence commit cannot strand a reservation or a start request", async () => {
    await expect(
      db.$transaction(async (tx) => {
        const reservation = await reserveBudgetedDm(tx, {
          recipientId: accountId,
          guildId,
          kind: "outreach_nudge",
          message: "hello",
          budget: {
            guildId,
            serverName: "Test",
            installedAt: new Date(0),
            ladderStage: 1,
          },
        });
        if (reservation.status !== "reserved")
          throw new Error("Unexpected budget refusal");
        await mintProductAnnouncement(tx, {
          announcementId: "rollback",
          guildId,
          target: { kind: "dm", accountId },
          message: { content: reservation.message },
          effect: {
            kind: "outreach",
            auditId: reservation.id,
            installedAt: at,
            ladderStage: 1,
          },
          occurredAt: now,
          freshnessDeadline: new Date(now.getTime() + 60_000),
        });
        throw new Error("Injected failure after outbox write");
      }),
    ).rejects.toThrow("Injected failure");
    expect(await db.dmAuditLog.count()).toBe(0);
    expect(await db.matchNotificationIntent.count()).toBe(0);
    expect(await db.scoutWorkflowStart.count()).toBe(0);
  });
});

describe("durable publication and DM recovery", () => {
  test("uncertain DMs retain their reservation and never send automatically again", async () => {
    const reservation = await db.$transaction(
      async (tx) =>
        await reserveBudgetedDm(tx, {
          recipientId: accountId,
          guildId,
          kind: "outreach_nudge",
          message: "hello",
          budget: { guildId, serverName: "Test", installedAt: new Date(0) },
        }),
    );
    if (reservation.status !== "reserved")
      throw new Error("Unexpected budget refusal");
    const delivery = vi.fn(async () => {
      throw new Error("Acknowledgement lost after request");
    });
    const options = {
      userId: accountId,
      guildId,
      kind: "outreach_nudge" as const,
      message: reservation.message,
      reservationId: reservation.id,
      prisma: db,
      delivery,
    };
    expect(await sendDM(options)).toBe("unknown");
    expect(await sendDM(options)).toBe("unknown");
    expect(delivery).toHaveBeenCalledTimes(1);
    expect(await readOutreachState(db, guildId, new Date(0))).toMatchObject({
      spent: 1,
    });
  });

  test("expired unsent outreach releases its reservation during maintenance", async () => {
    const target = { kind: "dm" as const, accountId };
    await db.$transaction(async (tx) => {
      const reservation = await reserveBudgetedDm(tx, {
        recipientId: accountId,
        guildId,
        kind: "outreach_nudge",
        message: "hello",
        budget: { guildId, serverName: "Test", installedAt: new Date(0) },
      });
      if (reservation.status !== "reserved")
        throw new Error("Unexpected budget refusal");
      await mintProductAnnouncement(tx, {
        announcementId: "expire",
        guildId,
        target,
        message: { content: reservation.message },
        effect: {
          kind: "outreach",
          auditId: reservation.id,
          installedAt: at,
          ladderStage: 1,
        },
        occurredAt: now,
        freshnessDeadline: now,
      });
    });
    const intentKey = productAnnouncementIntentKey("expire", target);
    const record = await getSubjectIntent(db, { intentKey });
    if (record === null || !("announcementId" in record))
      throw new Error("Expected product intent");
    expect(productAnnouncementOf(record).announcementId).toBe("expire");
    await transitionIntent(db, { intentKey, transition: expire });
    await repairProductAnnouncementFollowUps(db);
    expect(await readOutreachState(db, guildId, new Date(0))).toMatchObject({
      spent: 0,
    });
  });
});
