import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import {
  IsoInstantSchema,
  DiscordMessageIdSchema,
  Sha256DigestSchema,
} from "@scout-for-lol/domain/identity/brands.ts";
import {
  beginSend,
  confirmDelivered,
  expire,
  markReady,
  recordFailure,
  recordUnknownDelivery,
  suppress,
} from "@scout-for-lol/domain/notifications/intent-transitions.ts";
import { NotificationAttemptNonceSchema } from "@scout-for-lol/domain/notifications/intent.ts";
import { OperationsIntentPayloadSchema } from "@scout-for-lol/data";
import {
  getSubjectIntent,
  transitionIntent,
} from "#src/database/durable/intent-repository.ts";
import { splitMessageIntoChunks } from "#src/discord/utils/message.ts";
import { executeOperationsIntent } from "#src/operations/operations-execution.ts";
import {
  mintProductAnnouncement,
  productAnnouncementIntentKey,
  productAnnouncementOf,
  reportRunAnnouncementId,
} from "#src/temporal/notification/product/announcement.ts";
import { settleProductAnnouncementBudget } from "#src/temporal/notification/product/budget.ts";
import {
  afterProductAnnouncementDelivered,
  repairProductAnnouncementFollowUps,
} from "#src/temporal/notification/product/follow-up.ts";
import { productAnnouncementSuppression } from "#src/temporal/notification/product/policy.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import {
  testAccountId,
  testChannelId,
  testGuildId,
} from "#src/testing/test-ids.ts";

const mocks = vi.hoisted(() => ({
  recordCoreOutputDelivered: vi.fn(),
}));
vi.mock("#src/analytics/guild-lifecycle.ts", () => ({
  recordCoreOutputDelivered: mocks.recordCoreOutputDelivered,
}));

const { prisma: db } = createTestDatabase("report-delivery-intent");
const guildId = testGuildId("93001");
const channelId = testChannelId("93002");
const ownerId = testAccountId("93003");
const target = { kind: "channel" as const, channelId };
const NONCE = NotificationAttemptNonceSchema.parse("run-93:attempt-1");
const MESSAGE_ID = DiscordMessageIdSchema.parse("100000000000000099");

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.recordCoreOutputDelivered.mockResolvedValue(undefined);
  await db.matchNotificationIntent.deleteMany();
  await db.scoutWorkflowStart.deleteMany();
  await db.guildInstall.deleteMany();
  await db.reportRun.deleteMany();
  await db.report.deleteMany();
});

afterAll(async () => {
  await db.$disconnect();
});

async function seedReportRun(
  options: {
    trigger?: "SCHEDULED" | "MANUAL";
    content?: string;
    withArtifact?: boolean;
  } = {},
) {
  const trigger = options.trigger ?? "SCHEDULED";
  const content = options.content ?? "Frozen report output";
  const now = new Date("2026-11-10T12:00:00.000Z");
  const report = await db.report.create({
    data: {
      title: "Unified report delivery",
      serverId: guildId,
      channelId,
      ownerId,
      queryText: "SELECT games FROM match_participants GROUP BY all",
      cronExpression: "0 0 * * *",
      createdTime: now,
      updatedTime: now,
    },
  });
  const run = await db.reportRun.create({
    data: {
      reportId: report.id,
      serverId: guildId,
      deliveryChannelId: channelId,
      deliveryServerId: guildId,
      trigger,
      status: "SUCCESS",
      startedAt: now,
      completedAt: now,
      renderedContent: content,
      deliveryState: "PENDING",
    },
  });
  const chunks = splitMessageIntoChunks(content);
  const announcementId = reportRunAnnouncementId(run.id);
  const artifact =
    options.withArtifact === true
      ? {
          key: `product-announcements/${"b".repeat(64)}`,
          digest: Sha256DigestSchema.parse("b".repeat(64)),
          bytes: 42,
          name: "report-bar-chart.png",
        }
      : null;

  await db.$transaction(async (tx) => {
    await mintProductAnnouncement(tx, {
      announcementId,
      guildId,
      target,
      message: { content: chunks[0] ?? "" },
      ...(chunks.length > 1 ? { additionalMessages: chunks.slice(1) } : {}),
      ...(artifact === null ? {} : { artifacts: [artifact] }),
      effect: {
        kind: "report-run",
        reportId: report.id,
        reportRunId: run.id,
      },
      occurredAt: now,
      freshnessDeadline: new Date(now.getTime() + 24 * 60 * 60 * 1000),
    });
  });

  const intentKey = productAnnouncementIntentKey(announcementId, target);
  return { report, run, intentKey, announcementId, chunks, now };
}

describe("report delivery through MatchNotificationIntent", () => {
  test("freezes multi-chunk report output and attachment atomically with its workflow start", async () => {
    const longContent = "Report row output line\n".repeat(250);
    const { run, intentKey, chunks } = await seedReportRun({
      content: longContent,
      withArtifact: true,
    });
    expect(chunks.length).toBeGreaterThan(1);

    const record = await getSubjectIntent(db, { intentKey });
    if (record === null || !("announcementId" in record)) {
      throw new Error("Expected product announcement intent");
    }
    const announcement = productAnnouncementOf(record);
    expect(announcement.additionalMessages).toEqual(chunks.slice(1));
    expect(announcement.artifacts).toHaveLength(1);
    expect(announcement.effect).toEqual({
      kind: "report-run",
      reportId: run.reportId,
      reportRunId: run.id,
    });
    expect(
      await db.scoutWorkflowStart.count({
        where: { requestSource: "product-announcement:report-run" },
      }),
    ).toBe(1);

    // Re-minting with different content keeps the first committed snapshot.
    const outcome = await db.$transaction(
      async (tx) =>
        await mintProductAnnouncement(tx, {
          announcementId: reportRunAnnouncementId(run.id),
          guildId,
          target,
          message: { content: "Different output" },
          effect: {
            kind: "report-run",
            reportId: run.reportId,
            reportRunId: run.id,
          },
          occurredAt: new Date(),
          freshnessDeadline: new Date(Date.now() + 60_000),
        }),
    );
    expect(outcome).toBe("existing");
  });

  test.each([
    ["SCHEDULED", "report_scheduled"],
    ["MANUAL", "report_manual"],
  ] as const)(
    "delivers a %s report run, stamps DELIVERED, and emits %s analytics exactly once",
    async (trigger, expectedOutputKind) => {
      const { run, intentKey, now } = await seedReportRun({ trigger });
      const startedAt = IsoInstantSchema.parse(now.toISOString());
      const deliveredAt = IsoInstantSchema.parse(
        new Date(now.getTime() + 5000).toISOString(),
      );

      await transitionIntent(db, { intentKey, transition: markReady });
      await transitionIntent(db, {
        intentKey,
        transition: (intent) =>
          beginSend(intent, { attemptNonce: NONCE, startedAt }),
      });
      await transitionIntent(db, {
        intentKey,
        transition: (intent) =>
          confirmDelivered(intent, {
            attemptNonce: NONCE,
            messageId: MESSAGE_ID,
            deliveredAt,
          }),
      });
      await db.$transaction(async (tx) => {
        await settleProductAnnouncementBudget(tx, intentKey);
      });

      const deliveredRecord = await getSubjectIntent(db, { intentKey });
      if (deliveredRecord === null || !("announcementId" in deliveredRecord)) {
        throw new Error("Expected delivered product announcement");
      }

      await afterProductAnnouncementDelivered(deliveredRecord, db);
      // Retrying follow-up or running maintenance repair must never double-count.
      await afterProductAnnouncementDelivered(deliveredRecord, db);
      await repairProductAnnouncementFollowUps(db);

      expect(mocks.recordCoreOutputDelivered).toHaveBeenCalledTimes(1);
      expect(mocks.recordCoreOutputDelivered).toHaveBeenCalledWith(
        guildId,
        expectedOutputKind,
        { db },
      );
      expect(
        await db.reportRun.findUniqueOrThrow({ where: { id: run.id } }),
      ).toMatchObject({
        deliveryState: "DELIVERED",
        deliveryError: null,
        deliveredAt: new Date(deliveredAt),
      });
    },
  );

  test("terminal permission-denied failure marks ReportRun FAILED without emitting analytics", async () => {
    const { run, intentKey, now } = await seedReportRun();
    const startedAt = IsoInstantSchema.parse(now.toISOString());

    await transitionIntent(db, { intentKey, transition: markReady });
    await transitionIntent(db, {
      intentKey,
      transition: (intent) =>
        beginSend(intent, { attemptNonce: NONCE, startedAt }),
    });
    await transitionIntent(db, {
      intentKey,
      transition: (intent) =>
        recordFailure(intent, {
          attemptNonce: NONCE,
          failure: { classification: "terminal", reason: "permission-denied" },
        }),
    });
    await db.$transaction(async (tx) => {
      await settleProductAnnouncementBudget(tx, intentKey);
    });
    await repairProductAnnouncementFollowUps(db);

    expect(mocks.recordCoreOutputDelivered).not.toHaveBeenCalled();
    expect(
      await db.reportRun.findUniqueOrThrow({ where: { id: run.id } }),
    ).toMatchObject({
      deliveryState: "FAILED",
      deliveryError: "permission-denied",
      deliveredAt: null,
    });
  });

  test("suppression and expiry mark ReportRun FAILED via maintenance repair", async () => {
    const expired = await seedReportRun();
    await transitionIntent(db, {
      intentKey: expired.intentKey,
      transition: expire,
    });
    await repairProductAnnouncementFollowUps(db);
    expect(
      await db.reportRun.findUniqueOrThrow({ where: { id: expired.run.id } }),
    ).toMatchObject({
      deliveryState: "FAILED",
      deliveryError: "Report delivery expired before reaching Discord",
    });

    const suppressed = await seedReportRun();
    await transitionIntent(db, {
      intentKey: suppressed.intentKey,
      transition: (intent) =>
        suppress(intent, { reason: "recipient-preference" }),
    });
    await repairProductAnnouncementFollowUps(db);
    expect(
      await db.reportRun.findUniqueOrThrow({
        where: { id: suppressed.run.id },
      }),
    ).toMatchObject({
      deliveryState: "FAILED",
      deliveryError: "Report delivery suppressed: recipient-preference",
    });
    expect(mocks.recordCoreOutputDelivered).not.toHaveBeenCalled();
  });
});

describe("report delivery unknown-delivery resolution and suppression", () => {
  test("unknown-delivery moves ReportRun to UNKNOWN and ops_resolve_unknown_delivery resolves both outcomes", async () => {
    const { run, intentKey, now } = await seedReportRun();
    const startedAt = IsoInstantSchema.parse(now.toISOString());
    const observedAt = IsoInstantSchema.parse(
      new Date(now.getTime() + 1000).toISOString(),
    );

    await transitionIntent(db, { intentKey, transition: markReady });
    await transitionIntent(db, {
      intentKey,
      transition: (intent) =>
        beginSend(intent, { attemptNonce: NONCE, startedAt }),
    });
    await transitionIntent(db, {
      intentKey,
      transition: (intent) =>
        recordUnknownDelivery(intent, { attemptNonce: NONCE, observedAt }),
    });
    await db.$transaction(async (tx) => {
      await settleProductAnnouncementBudget(tx, intentKey);
    });
    expect(
      await db.reportRun.findUniqueOrThrow({ where: { id: run.id } }),
    ).toMatchObject({
      deliveryState: "UNKNOWN",
    });

    // Operator confirms not-delivered -> releases intent to ready & run back to PENDING.
    const releasePayload = OperationsIntentPayloadSchema.parse({
      kind: "ops_resolve_unknown_delivery",
      version: 1,
      intentKey,
      answer: { outcome: "not-delivered", attemptNonce: NONCE },
    });
    const released = await db.$transaction(
      async (tx) =>
        await executeOperationsIntent(tx, {
          payload: releasePayload,
          now: new Date(now.getTime() + 2000),
        }),
    );
    expect(released.outcome).toEqual({
      kind: "delivery-resolved",
      intentKey,
      intentState: "ready",
    });
    expect(
      await db.reportRun.findUniqueOrThrow({ where: { id: run.id } }),
    ).toMatchObject({
      deliveryState: "PENDING",
      deliveryError: null,
    });

    // A second attempt becomes unknown; stale operator view with old nonce is refused.
    const secondNonce =
      NotificationAttemptNonceSchema.parse("run-93:attempt-2");
    await transitionIntent(db, {
      intentKey,
      transition: (intent) =>
        beginSend(intent, {
          attemptNonce: secondNonce,
          startedAt: IsoInstantSchema.parse(
            new Date(now.getTime() + 3000).toISOString(),
          ),
        }),
    });
    await transitionIntent(db, {
      intentKey,
      transition: (intent) =>
        recordUnknownDelivery(intent, {
          attemptNonce: secondNonce,
          observedAt: IsoInstantSchema.parse(
            new Date(now.getTime() + 4000).toISOString(),
          ),
        }),
    });
    await db.$transaction(async (tx) => {
      await settleProductAnnouncementBudget(tx, intentKey);
    });

    const staleAttempt = await db.$transaction(
      async (tx) =>
        await executeOperationsIntent(tx, {
          payload: releasePayload,
          now: new Date(now.getTime() + 5000),
        }),
    );
    expect(staleAttempt.outcome).toEqual({
      kind: "machine-refused",
      reason: "stale-operator-view",
    });

    // Operator confirms delivered against the second attempt nonce.
    const deliveredAt = IsoInstantSchema.parse(
      new Date(now.getTime() + 6000).toISOString(),
    );
    const confirmPayload = OperationsIntentPayloadSchema.parse({
      kind: "ops_resolve_unknown_delivery",
      version: 1,
      intentKey,
      answer: {
        outcome: "delivered",
        attemptNonce: secondNonce,
        messageId: MESSAGE_ID,
        deliveredAt,
      },
    });
    const confirmed = await db.$transaction(
      async (tx) =>
        await executeOperationsIntent(tx, {
          payload: confirmPayload,
          now: new Date(now.getTime() + 7000),
        }),
    );
    expect(confirmed.outcome).toEqual({
      kind: "delivery-resolved",
      intentKey,
      intentState: "delivered",
    });
    expect(
      await db.reportRun.findUniqueOrThrow({ where: { id: run.id } }),
    ).toMatchObject({
      deliveryState: "DELIVERED",
      deliveryError: null,
      deliveredAt: new Date(deliveredAt),
    });

    // Maintenance repair finishes follow-up and records analytics once.
    await repairProductAnnouncementFollowUps(db);
    await repairProductAnnouncementFollowUps(db);
    expect(mocks.recordCoreOutputDelivered).toHaveBeenCalledTimes(1);
    expect(mocks.recordCoreOutputDelivered).toHaveBeenCalledWith(
      guildId,
      "report_scheduled",
      { db },
    );
  });

  test("productAnnouncementSuppression permits active report runs and suppresses deleted reports or removed guilds", async () => {
    const { report, intentKey, now } = await seedReportRun();
    const record = await getSubjectIntent(db, { intentKey });
    if (record === null || !("announcementId" in record)) {
      throw new Error("Expected product announcement intent");
    }

    expect(
      await productAnnouncementSuppression(record, guildId, db),
    ).toBeUndefined();

    await db.guildInstall.create({
      data: {
        serverId: guildId,
        serverName: "Test Guild",
        ownerDiscordId: ownerId,
        addedByDiscordId: ownerId,
        memberCount: 10,
        installedAt: new Date(now.getTime() - 10_000),
        removedAt: new Date(now.getTime() + 1000),
      },
    });
    expect(await productAnnouncementSuppression(record, guildId, db)).toBe(
      "recipient-preference",
    );

    await db.guildInstall.deleteMany();
    await db.report.delete({ where: { id: report.id } });
    expect(await productAnnouncementSuppression(record, guildId, db)).toBe(
      "recipient-preference",
    );
  });
});
