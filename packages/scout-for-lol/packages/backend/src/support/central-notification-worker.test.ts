import { ChannelType, Collection, REST } from "discord.js";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";
import { resetConfigurationForTests } from "#src/configuration.ts";
import {
  addFlagOverride,
  resetFlagOverrides,
} from "#src/configuration/flags.ts";
import { mockMessage } from "#src/testing/discord-mocks.ts";
import { dropTestDatabase } from "#src/testing/test-database.ts";
import { testAccountId, testChannelId } from "#src/testing/test-ids.ts";
import { stubSupportAdapter } from "#src/support/test-adapter-rpc.ts";
import { createOfflineTrpcHarness } from "#src/testing/test-trpc-caller.ts";

const harness = await createOfflineTrpcHarness("scout-central-notifications");
const db = harness.prisma;
const userId = testAccountId("991314");
const channelId = testChannelId("991315");
const messageId = "100000000000099200";
const flag = "scout_support_central_intake_enabled";
const { drainConfiguredScoutNotifications } =
  await import("#src/support/central-notification-worker.ts");
const { handleSupportDirectMessage } =
  await import("#src/discord/events/direct-message.ts");

beforeEach(() => {
  vi.stubEnv("ENVIRONMENT", "beta");
  vi.stubEnv("TEMPORAL_NAMESPACE", "beta");
  vi.stubEnv("SCOUT_RUNTIME_ROLE", "application");
  vi.stubEnv("SCOUT_SUPPORT_INTAKE_TOKEN", "synthetic-intake-token".repeat(3));
  vi.stubEnv(
    "SCOUT_SUPPORT_DELIVERY_TOKEN",
    "synthetic-worker-token".repeat(3),
  );
  resetConfigurationForTests();
  addFlagOverride(flag, true, {});
});
afterEach(async () => {
  await db.$queryRaw`SELECT scout_set_legacy_support_write_freeze(FALSE)`;
  resetFlagOverrides(flag);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetConfigurationForTests();
});
afterAll(async () => {
  await dropTestDatabase(db, harness.dbPath);
});

test("queues validated DM rejection reasons without sending from the gateway or writing legacy state", async () => {
  const notices = vi.fn();
  stubSupportAdapter((procedure, input) => {
    if (procedure === "adapters.scoutIntakeStatus") return { ready: true };
    expect(procedure).toBe("adapters.scoutNotifications.reject");
    notices(input);
    return { queued: false };
  });
  const message = mockMessage({
    id: messageId,
    author: { id: userId, username: "fixture", bot: false },
    channel: { type: ChannelType.DM },
    channelId,
    content: "x".repeat(4001),
    attachments: new Collection(),
    createdAt: new Date(),
  });
  await expect(handleSupportDirectMessage(message, db)).rejects.toMatchObject({
    code: "SERVICE_UNAVAILABLE",
  });
  expect(notices).not.toHaveBeenCalled();
  await db.$queryRaw`SELECT scout_set_legacy_support_write_freeze(TRUE)`;
  await handleSupportDirectMessage(message, db);
  expect(notices).toHaveBeenCalledExactlyOnceWith({
    environment: "beta",
    requesterId: `discord:${userId}`,
    sourceId: messageId,
    reason: "message-too-long",
  });
  expect(await db.supportSenderThrottle.count()).toBe(0);
  expect(await db.supportJob.count()).toBe(0);
  expect(await db.feedback.count()).toBe(0);
});

test("sends one leased automatic receipt through the existing bot REST identity and skips a revoked lease", async () => {
  const id = crypto.randomUUID();
  const claim = {
    id,
    requesterId: `discord:${userId}`,
    attemptId: crypto.randomUUID(),
  };
  const revoked = {
    ...claim,
    id: crypto.randomUUID(),
    attemptId: crypto.randomUUID(),
  };
  const claims = [revoked, claim];
  const settle = vi.fn();
  stubSupportAdapter((procedure, input) => {
    expect(input["environment"]).toBe("beta");
    if (procedure === "adapters.scoutNotifications.claim")
      return claims.shift() ?? null;
    if (procedure === "adapters.scoutNotifications.check")
      return input["id"] === revoked.id
        ? null
        : { kind: "receipt", pendingScreenshots: true };
    expect(procedure).toBe("adapters.scoutNotifications.settle");
    settle(input);
    return { settled: true };
  });
  const discord = vi
    .spyOn(REST.prototype, "post")
    .mockRejectedValue(new Error("Unexpected Discord REST call in the fixture"))
    .mockResolvedValueOnce({ id: channelId })
    .mockResolvedValueOnce({ id: messageId });
  await db.$queryRaw`SELECT scout_set_legacy_support_write_freeze(TRUE)`;
  await drainConfiguredScoutNotifications(new AbortController().signal);
  await drainConfiguredScoutNotifications(new AbortController().signal);
  expect(discord).toHaveBeenCalledTimes(2);
  expect(discord).toHaveBeenNthCalledWith(1, "/users/@me/channels", {
    body: { recipient_id: userId },
  });
  expect(discord).toHaveBeenLastCalledWith(`/channels/${channelId}/messages`, {
    body: {
      content: expect.stringContaining("Check screenshot status"),
      allowed_mentions: { parse: [] },
      nonce: Buffer.from(id.replaceAll("-", ""), "hex").toString("base64url"),
      enforce_nonce: true,
    },
  });
  expect(settle).toHaveBeenCalledExactlyOnceWith({
    environment: "beta",
    id,
    attemptId: claim.attemptId,
    state: "sent",
  });
  expect(await db.supportJob.count()).toBe(0);
});
