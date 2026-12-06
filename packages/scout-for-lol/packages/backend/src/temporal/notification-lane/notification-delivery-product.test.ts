import { AttachmentBuilder, DiscordAPIError } from "discord.js";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { NotificationIntentKeySchema } from "@scout-for-lol/domain/identity/brands.ts";
import { DiscordChannelIdSchema } from "@scout-for-lol/domain/identity/discord.ts";
import { deliveryAttemptNonce } from "#src/durable/match/delivery-intents.ts";
import { ChannelSendError } from "#src/league/discord/channel.ts";
import { attemptRef } from "#src/temporal/notification-lane/notification-delivery.test-fixtures.ts";

/**
 * A product announcement whose channel Scout can no longer see.
 *
 * Discord answers the channel lookup with Missing Access, so the channel never
 * names its guild. A product channel has no subscription row to fall back on;
 * the frozen announcement is the guild this delivery already knows. Taking it
 * from there lets `send` meet the refusal and report a definite, terminal
 * non-send — instead of a pre-send failure retried every minute forever.
 */

const stubs = vi.hoisted(() => ({
  requireIntentRecord: vi.fn(),
  resolveNotificationGate: vi.fn(),
  fetchChannelForDelivery: vi.fn(),
  subscriptionFindMany: vi.fn(),
  buildProductAnnouncementMessage: vi.fn(),
  productAnnouncementSuppression: vi.fn(),
  send: vi.fn(),
}));

vi.mock("#src/temporal/notification-lane/notification-reads.ts", () => ({
  requireIntentRecord: stubs.requireIntentRecord,
}));
vi.mock("#src/temporal/notification/notification-policy.ts", () => ({
  resolveNotificationGate: stubs.resolveNotificationGate,
}));
vi.mock("#src/temporal/notification/product/artifacts.ts", () => ({
  buildProductAnnouncementMessage: stubs.buildProductAnnouncementMessage,
}));
vi.mock("#src/temporal/notification/product/policy.ts", () => ({
  productAnnouncementSuppression: stubs.productAnnouncementSuppression,
}));
vi.mock("#src/discord/utils/channel.ts", () => ({
  fetchChannelForDelivery: stubs.fetchChannelForDelivery,
}));
vi.mock("#src/database/index.ts", () => ({
  prisma: { subscription: { findMany: stubs.subscriptionFindMany } },
}));
vi.mock("#src/discord/client.ts", () => ({ client: {} }));
vi.mock("#src/league/discord/channel.ts", async () => {
  const { channelModuleWithSend } =
    await import("#src/temporal/notification-lane/notification-delivery.test-fixtures.ts");
  return await channelModuleWithSend(stubs.send);
});

const { deliverNotification } =
  await import("#src/temporal/notification-lane/notification-delivery.ts");

const CHANNEL_ID = DiscordChannelIdSchema.parse("1566167611690061897");
const GUILD_ID = "100000000000000042";
const ANNOUNCEMENT_ID = "competition:26:scheduled:2026-11-09T08:00:00.000Z";
const INTENT_KEY = NotificationIntentKeySchema.parse(
  `product-discord:${ANNOUNCEMENT_ID}:channel:${CHANNEL_ID}`,
);

function missingAccess(): DiscordAPIError {
  return new DiscordAPIError(
    { code: 50_001, message: "Missing Access" },
    50_001,
    403,
    "GET",
    `https://discord.test/channels/${CHANNEL_ID}`,
    {},
  );
}

function productRecord(guildId = GUILD_ID): unknown {
  return {
    announcementId: ANNOUNCEMENT_ID,
    intent: {
      key: INTENT_KEY,
      kind: "product-announcement",
      origin: { kind: "live" },
      createdAt: "2026-11-09T08:00:00.000Z",
      target: { kind: "channel", channelId: CHANNEL_ID },
      announcement: {
        kind: "scout-product-announcement",
        version: 1,
        data: {
          announcementId: ANNOUNCEMENT_ID,
          guildId,
          messageJson: JSON.stringify({ version: 1, content: "Standings" }),
          artifacts: [],
          effect: {
            kind: "competition",
            competitionId: 26,
            phase: "scheduled",
            occurredAt: "2026-11-09T08:00:00.000Z",
          },
        },
      },
    },
  };
}

function productAttemptRef() {
  return { ...attemptRef(), intentKey: INTENT_KEY };
}

beforeEach(() => {
  vi.clearAllMocks();
  stubs.resolveNotificationGate.mockResolvedValue({ decision: "permitted" });
  stubs.buildProductAnnouncementMessage.mockResolvedValue({
    content: "Standings",
  });
  stubs.productAnnouncementSuppression.mockResolvedValue(undefined);
});

describe("a product announcement to a channel Scout lost access to", () => {
  test("is a terminal permission denial sent with the announcement's guild", async () => {
    stubs.requireIntentRecord.mockResolvedValue(productRecord());
    stubs.fetchChannelForDelivery.mockRejectedValue(missingAccess());
    stubs.send.mockRejectedValue(
      new ChannelSendError("Missing Access", CHANNEL_ID, true, missingAccess()),
    );

    expect(await deliverNotification(productAttemptRef())).toEqual({
      outcome: "failed",
      failure: { classification: "terminal", reason: "permission-denied" },
    });
    // The announcement's guild reaches `send`, which escalates to its owner.
    expect(stubs.send).toHaveBeenCalledWith(
      expect.anything(),
      CHANNEL_ID,
      GUILD_ID,
    );
    expect(stubs.productAnnouncementSuppression).toHaveBeenCalledWith(
      expect.anything(),
      GUILD_ID,
    );
    // A product channel is not a subscription; it is never asked.
    expect(stubs.subscriptionFindMany).not.toHaveBeenCalled();
  });

  test("a lookup timeout stays a retryable pre-send failure", async () => {
    stubs.requireIntentRecord.mockResolvedValue(productRecord());
    stubs.fetchChannelForDelivery.mockRejectedValue(new Error("rest 500"));

    expect(await deliverNotification(productAttemptRef())).toEqual({
      outcome: "failed",
      failure: { classification: "retryable", reason: "service-unavailable" },
    });
    expect(stubs.send).not.toHaveBeenCalled();
  });
});

function reportRunRecord(additionalMessages?: readonly string[]): unknown {
  const announcementId = "report-run:404";
  const intentKey = NotificationIntentKeySchema.parse(
    `product-discord:${announcementId}:channel:${CHANNEL_ID}`,
  );
  return {
    announcementId,
    intent: {
      key: intentKey,
      kind: "product-announcement",
      origin: { kind: "live" },
      createdAt: "2026-11-09T08:00:00.000Z",
      target: { kind: "channel", channelId: CHANNEL_ID },
      announcement: {
        kind: "scout-product-announcement",
        version: 1,
        data: {
          announcementId,
          guildId: GUILD_ID,
          messageJson: JSON.stringify({ version: 1, content: "Part 1" }),
          ...(additionalMessages === undefined ? {} : { additionalMessages }),
          artifacts: [],
          effect: {
            kind: "report-run",
            reportId: 12,
            reportRunId: 404,
          },
        },
      },
    },
  };
}

function reportRunAttemptRef() {
  return {
    ...attemptRef(),
    intentKey: NotificationIntentKeySchema.parse(
      `product-discord:report-run:404:channel:${CHANNEL_ID}`,
    ),
  };
}

describe("single-chunk and multi-chunk report-run product announcements", () => {
  test("delivers a single-chunk report with attachment and attempt nonce", async () => {
    const attachment = new AttachmentBuilder(Buffer.from("png-bytes"), {
      name: "report-bar-chart.png",
    });
    stubs.requireIntentRecord.mockResolvedValue(reportRunRecord());
    stubs.fetchChannelForDelivery.mockResolvedValue({ guildId: GUILD_ID });
    stubs.buildProductAnnouncementMessage.mockResolvedValue({
      content: "**Win Rate**",
      files: [attachment],
      allowedMentions: { parse: [] },
    });
    stubs.send.mockResolvedValueOnce({ id: "200000000000000001" });

    const ref = reportRunAttemptRef();
    expect(await deliverNotification(ref)).toEqual({
      outcome: "delivered",
      messageId: "200000000000000001",
    });
    expect(stubs.send).toHaveBeenCalledTimes(1);
    expect(stubs.send).toHaveBeenCalledWith(
      expect.objectContaining({
        content: "**Win Rate**",
        files: [attachment],
        nonce: deliveryAttemptNonce(ref.attemptNonce),
        enforceNonce: true,
      }),
      CHANNEL_ID,
      GUILD_ID,
    );
  });

  test("delivers multi-chunk report sequentially with attachment only on chunk 0 and deterministic per-chunk nonces", async () => {
    const attachment = new AttachmentBuilder(Buffer.from("png-bytes"), {
      name: "report-table-sparklines.png",
    });
    stubs.requireIntentRecord.mockResolvedValue(
      reportRunRecord(["Part 2", "Part 3"]),
    );
    stubs.fetchChannelForDelivery.mockResolvedValue({ guildId: GUILD_ID });
    stubs.buildProductAnnouncementMessage.mockResolvedValue({
      content: "Part 1",
      files: [attachment],
      allowedMentions: { parse: [] },
    });
    const order: string[] = [];
    stubs.send.mockImplementation(async (options: { content?: string }) => {
      order.push(`start:${options.content ?? ""}`);
      await Promise.resolve();
      order.push(`end:${options.content ?? ""}`);
      const index = order.length / 2;
      return { id: `20000000000000000${index.toString()}` };
    });

    const ref = reportRunAttemptRef();
    expect(await deliverNotification(ref)).toEqual({
      outcome: "delivered",
      messageId: "200000000000000001",
    });
    expect(order).toEqual([
      "start:Part 1",
      "end:Part 1",
      "start:Part 2",
      "end:Part 2",
      "start:Part 3",
      "end:Part 3",
    ]);
    expect(stubs.send).toHaveBeenCalledTimes(3);
    expect(stubs.send).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        content: "Part 1",
        files: [attachment],
        allowedMentions: { parse: [] },
        nonce: deliveryAttemptNonce(ref.attemptNonce),
        enforceNonce: true,
      }),
      CHANNEL_ID,
      GUILD_ID,
    );
    expect(stubs.send).toHaveBeenNthCalledWith(
      2,
      {
        content: "Part 2",
        allowedMentions: { parse: [] },
        nonce: deliveryAttemptNonce(`${ref.attemptNonce}:1`),
        enforceNonce: true,
      },
      CHANNEL_ID,
      GUILD_ID,
    );
    expect(stubs.send).toHaveBeenNthCalledWith(
      3,
      {
        content: "Part 3",
        allowedMentions: { parse: [] },
        nonce: deliveryAttemptNonce(`${ref.attemptNonce}:2`),
        enforceNonce: true,
      },
      CHANNEL_ID,
      GUILD_ID,
    );
  });

  test("chunk 0 permission denial returns terminal failed and skips subsequent chunks", async () => {
    stubs.requireIntentRecord.mockResolvedValue(
      reportRunRecord(["Part 2", "Part 3"]),
    );
    stubs.fetchChannelForDelivery.mockResolvedValue({ guildId: GUILD_ID });
    stubs.buildProductAnnouncementMessage.mockResolvedValue({
      content: "Part 1",
      allowedMentions: { parse: [] },
    });
    stubs.send.mockRejectedValueOnce(
      new ChannelSendError("Missing Access", CHANNEL_ID, true, missingAccess()),
    );

    expect(await deliverNotification(reportRunAttemptRef())).toEqual({
      outcome: "failed",
      failure: { classification: "terminal", reason: "permission-denied" },
    });
    expect(stubs.send).toHaveBeenCalledTimes(1);
  });

  test("failure on a follow-up chunk after chunk 0 landed returns unknown and stops", async () => {
    stubs.requireIntentRecord.mockResolvedValue(
      reportRunRecord(["Part 2", "Part 3"]),
    );
    stubs.fetchChannelForDelivery.mockResolvedValue({ guildId: GUILD_ID });
    stubs.buildProductAnnouncementMessage.mockResolvedValue({
      content: "Part 1",
      allowedMentions: { parse: [] },
    });
    stubs.send
      .mockResolvedValueOnce({ id: "200000000000000001" })
      .mockRejectedValueOnce(
        new ChannelSendError(
          "Missing Access",
          CHANNEL_ID,
          true,
          missingAccess(),
        ),
      );

    expect(await deliverNotification(reportRunAttemptRef())).toEqual({
      outcome: "unknown",
    });
    expect(stubs.send).toHaveBeenCalledTimes(2);
  });
});
