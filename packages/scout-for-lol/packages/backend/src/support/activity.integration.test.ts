import { asyncLocalStorage, Context } from "@temporalio/activity";
import { noopMetricMeter } from "@temporalio/common";
import { REST } from "discord.js";
import { afterAll, afterEach, expect, test, vi } from "vitest";
import { resetConfigurationForTests } from "#src/configuration.ts";
import {
  addFlagOverride,
  resetFlagOverrides,
} from "#src/configuration/flags.ts";
import { dropTestDatabase } from "#src/testing/test-database.ts";
import { stubSupportAdapter } from "#src/support/test-adapter-rpc.ts";
import { testAccountId, testChannelId } from "#src/testing/test-ids.ts";
import { createOfflineTrpcHarness } from "#src/testing/test-trpc-caller.ts";

const harness = await createOfflineTrpcHarness("scout-support-activity");
const db = harness.prisma;
const { createScoutTemporalActivityGroups } =
  await import("#src/temporal/activities.ts");
const conversationFlag = "scout_support_conversations_enabled";
const centralFlag = "scout_support_central_intake_enabled";
const userId = testAccountId("991316");
const channelId = testChannelId("991317");
const replyMessageId = "100000000000099201";
const noticeMessageId = "100000000000099202";
const workerToken = "synthetic-support-activity-token".repeat(2);
const objectKey = "support-central/synthetic-activity-draft";
const exploreKey = "explore/synthetic-expired-draft";
const environment = "beta";

const deletedObjects: string[] = [];
const storage = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    if (request.method !== "DELETE") return new Response(null, { status: 405 });
    deletedObjects.push(new URL(request.url).pathname);
    return new Response(null, { status: 204 });
  },
});

afterEach(async () => {
  await db.$queryRaw`SELECT scout_set_legacy_support_write_freeze(FALSE)`;
  resetFlagOverrides(conversationFlag);
  resetFlagOverrides(centralFlag);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetConfigurationForTests();
});

afterAll(async () => {
  await storage.stop(true);
  await dropTestDatabase(db, harness.dbPath);
});

function configureActivityWorker(central = true) {
  vi.stubEnv("ENVIRONMENT", environment);
  vi.stubEnv("TEMPORAL_NAMESPACE", environment);
  vi.stubEnv("SCOUT_RUNTIME_ROLE", "activity-worker");
  vi.stubEnv("SCOUT_SUPPORT_DELIVERY_TOKEN", workerToken);
  vi.stubEnv("SUPPORT_BUCKET_NAME", "support-fixture");
  vi.stubEnv("AWS_REGION", "us-east-1");
  vi.stubEnv("AWS_ACCESS_KEY_ID", "fixture-key");
  vi.stubEnv("AWS_SECRET_ACCESS_KEY", "fixture-secret");
  vi.stubEnv("AWS_ENDPOINT_URL_S3", storage.url.href);
  addFlagOverride(conversationFlag, true, {});
  addFlagOverride(centralFlag, central, {});
  resetConfigurationForTests();
}

function runSupportActivity() {
  const time = Date.now();
  const log = vi.fn();
  const info = {
    activityId: "synthetic-support-activity",
    activityType: "runBackgroundJob",
    activityNamespace: environment,
    attempt: 1,
    taskToken: new Uint8Array(),
    base64TaskToken: "",
    heartbeatDetails: null,
    currentAttemptScheduledTimestampMs: time,
    scheduledTimestampMs: time,
    namespace: environment,
    taskQueue: "scout-beta-background",
    isLocal: false,
    inWorkflow: true,
    scheduleToCloseTimeoutMs: 60_000,
    startToCloseTimeoutMs: 30_000,
  };
  const context = new Context(
    info,
    Promise.withResolvers<never>().promise,
    new AbortController().signal,
    vi.fn(),
    undefined,
    { log, trace: log, debug: log, info: log, warn: log, error: log },
    noopMetricMeter,
    {},
  );
  return asyncLocalStorage.run(context, async () => {
    await createScoutTemporalActivityGroups().background.runBackgroundJob({
      stage: environment,
      kind: "support-inbox",
    });
  });
}

function serveSupportFixture(replies: Map<string, unknown[]>) {
  const requests: { procedure: string; input: Record<string, unknown> }[] = [];
  stubSupportAdapter((procedure, input, request) => {
    expect(request.headers.get("authorization")).toBe(`Bearer ${workerToken}`);
    const response = replies.get(procedure);
    if (response === undefined || response.length === 0)
      throw new Error(`Unexpected fixture procedure: ${procedure}`);
    requests.push({ procedure, input });
    return response.shift();
  });
  return requests;
}

test.each([true, false])(
  "the scheduled activity leaves central queues alone with an open legacy fence and central intake %s",
  async (central) => {
    configureActivityWorker(central);
    const requests = serveSupportFixture(new Map());
    await runSupportActivity();
    expect(requests).toEqual([]);
  },
);

test("hosted recovery leaves legacy Support jobs owned by the retired writer", async () => {
  configureActivityWorker(false);
  const id = crypto.randomUUID();
  await db.supportJob.create({ data: { id, kind: "ACKNOWLEDGEMENT" } });
  try {
    const requests = serveSupportFixture(new Map());
    await runSupportActivity();
    expect(requests).toEqual([]);
    expect(await db.supportJob.findUnique({ where: { id } })).toMatchObject({
      status: "QUEUED",
    });
  } finally {
    await db.supportJob.delete({ where: { id } });
  }
});

test("the activity drains all central queues when intake is paused and the legacy fence stays frozen", async () => {
  configureActivityWorker(false);
  const approvalId = crypto.randomUUID();
  const approvalAttemptId = crypto.randomUUID();
  const notificationId = crypto.randomUUID();
  const requesterId = `discord:${userId}`;
  const exploreJobId = `delete:explore:${crypto.randomUUID()}`;
  await db.$queryRaw`SELECT scout_set_legacy_support_write_freeze(TRUE)`;
  await db.supportJob.create({
    data: { id: exploreJobId, kind: "DELETE_OBJECT", objectKey: exploreKey },
  });
  await expect(
    db.$queryRaw`SELECT scout_require_legacy_support_writes_open()`,
  ).rejects.toThrow("Legacy Scout support writes are frozen");
  const requests = serveSupportFixture(
    new Map<string, unknown[]>([
      [
        "adapters.claimDelivery",
        [
          {
            id: approvalId,
            attemptId: approvalAttemptId,
            requesterId,
            conversationId: requesterId,
            body: "Synthetic operator-approved reply",
          },
        ],
      ],
      ["adapters.checkDelivery", ["ready"]],
      ["adapters.updateDelivery", [{ updated: true }]],
      [
        "adapters.scoutNotifications.claim",
        [
          { id: notificationId, attemptId: crypto.randomUUID(), requesterId },
          null,
        ],
      ],
      [
        "adapters.scoutNotifications.check",
        [{ kind: "receipt", pendingScreenshots: false }],
      ],
      ["adapters.scoutNotifications.settle", [{ settled: true }]],
      [
        "adapters.scoutAttachments.claim",
        [
          {
            kind: "delete",
            objectKey,
            attemptId: crypto.randomUUID(),
            requesterId,
          },
          null,
        ],
      ],
      ["adapters.scoutAttachments.check", [{ kind: "delete", objectKey }]],
      ["adapters.scoutAttachments.settle", [{ settled: true }]],
    ]),
  );
  const discord = vi
    .spyOn(REST.prototype, "post")
    .mockRejectedValue(new Error("Unexpected Discord REST call in the fixture"))
    .mockResolvedValueOnce({ id: channelId })
    .mockResolvedValueOnce({ id: replyMessageId })
    .mockResolvedValueOnce({ id: channelId })
    .mockResolvedValueOnce({ id: noticeMessageId });
  await runSupportActivity();
  const approvedReply = requests.find(
    ({ procedure }) => procedure === "adapters.updateDelivery",
  );
  expect(approvedReply?.input).toMatchObject({
    environment,
    id: approvalId,
    state: "delivered",
    externalReceipt: `https://discord.com/channels/@me/${channelId}/${replyMessageId}`,
  });
  expect(requests).toEqual(
    expect.arrayContaining([
      {
        procedure: "adapters.checkDelivery",
        input: {
          product: "scout",
          environment,
          channel: "scout-discord",
          id: approvalId,
          attemptId: approvalAttemptId,
          includeMute: true,
        },
      },
      {
        procedure: "adapters.scoutNotifications.settle",
        input: expect.objectContaining({
          environment,
          id: notificationId,
          state: "sent",
        }),
      },
      {
        procedure: "adapters.scoutAttachments.settle",
        input: expect.objectContaining({
          environment,
          objectKey,
          outcome: { status: "deleted" },
        }),
      },
    ]),
  );
  expect(discord).toHaveBeenCalledTimes(4);
  expect(deletedObjects).toEqual([
    `/support-fixture/${exploreKey}`,
    `/support-fixture/${objectKey}`,
  ]);
  expect(await db.supportJob.findMany()).toMatchObject([
    {
      id: exploreJobId,
      status: "SKIPPED",
      errorCode: "explore-outbox-transfer",
    },
  ]);
  expect(await db.exploreAttachmentDeletion.count()).toBe(0);
  expect(await db.supportAttachment.count()).toBe(0);
  expect(await db.supportSenderThrottle.count()).toBe(0);
  expect(await db.feedback.count()).toBe(0);
});

test.each(["stale", "muted"] as const)(
  "a %s central reply never reaches Discord",
  async (permission) => {
    configureActivityWorker();
    await db.$queryRaw`SELECT scout_set_legacy_support_write_freeze(TRUE)`;
    const delivery = {
      id: crypto.randomUUID(),
      attemptId: crypto.randomUUID(),
      requesterId: `discord:${userId}`,
      conversationId: `discord:${userId}`,
      body: "Synthetic reply reviewed before the requester became unavailable",
    };
    const requests = serveSupportFixture(
      new Map<string, unknown[]>([
        ["adapters.scoutAttachments.claim", [null]],
        ["adapters.claimDelivery", [delivery]],
        ["adapters.checkDelivery", [permission]],
        ["adapters.updateDelivery", [{ updated: true }]],
        ["adapters.scoutNotifications.claim", [null]],
      ]),
    );
    const discord = vi
      .spyOn(REST.prototype, "post")
      .mockRejectedValue(
        new Error("An unavailable reply must never reach Discord"),
      );
    await runSupportActivity();
    expect(requests.map(({ procedure }) => procedure)).toEqual([
      "adapters.scoutAttachments.claim",
      "adapters.claimDelivery",
      "adapters.checkDelivery",
      ...(permission === "muted" ? ["adapters.updateDelivery"] : []),
      "adapters.scoutNotifications.claim",
    ]);
    if (permission === "muted") {
      expect(
        requests.find(
          ({ procedure }) => procedure === "adapters.updateDelivery",
        )?.input,
      ).toMatchObject({
        id: delivery.id,
        attemptId: delivery.attemptId,
        state: "failed",
      });
    }
    expect(discord).not.toHaveBeenCalled();
  },
);
