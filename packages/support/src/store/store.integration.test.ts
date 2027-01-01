import path from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  createTemplateTestDatabase,
  envWithPostgresBin,
  runCommandAsync,
} from "@shepherdjerred/test-postgres";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { PrismaClient } from "#prisma/client.ts";
import {
  AdapterCaseSchema,
  caseId,
  caseNumber,
  DraftFromCodeSchema,
  DraftSchema,
  InboundSchema,
  ListSchema,
  type Principal,
  type IngressResult,
  type WriteReceipt,
} from "@shepherdjerred/ops-model/support/contract.ts";
import { mediaSourceEventId } from "@shepherdjerred/ops-model/support/media.ts";
import { SupportStore } from "./index.ts";
import { moderateSupportBatch } from "./moderation-queue.ts";
import {
  ScoutIntakeSchema,
  scoutRequesterId,
  scoutSourceEvent,
} from "@shepherdjerred/ops-model/support/scout.ts";
import type { TrackerIssueClient } from "@shepherdjerred/ops-model/support/tracker-issues.ts";
import {
  importScoutHistory,
  inspectScoutHistory,
} from "./migration/scout-import.ts";

const packageRoot = path.resolve(import.meta.dirname, "../..");
let drop: (() => Promise<void>) | undefined;
let db: PrismaClient | undefined;
let store: SupportStore;

beforeAll(async () => {
  const database = await createTemplateTestDatabase({
    prefix: "support",
    user: "postgres",
    migrationsDir: path.join(packageRoot, "prisma/migrations"),
    populate: async (url) => {
      const result = await runCommandAsync(["bun", "run", "migrate:deploy"], {
        cwd: packageRoot,
        env: envWithPostgresBin({ DATABASE_URL: url }),
      });
      if (result.exitCode !== 0)
        throw new Error(`Support test migration failed: ${result.stderr}`);
    },
  });
  drop = database.drop;
  db = new PrismaClient({
    adapter: new PrismaPg({ connectionString: database.url }),
  });
  store = new SupportStore(db);
}, 60_000);

afterAll(async () => {
  try {
    await db?.$disconnect();
  } finally {
    await drop?.();
  }
});

const operator = { role: "operator", id: "operator" } satisfies Principal;
const moderationEnabled = () => Promise.resolve(true);
const noImageFixture = () => Promise.reject(new Error("No image fixture"));
test("moderation hides pending and flagged text and removes verdicts on deletion", async () => {
  if (db === undefined)
    throw new Error("Support test database not initialized");
  const moderationDb = db;
  const reviewed = new SupportStore(moderationDb, moderationEnabled);
  const hiddenBody = "Synthetic flagged body";
  const hiddenContext = "Synthetic flagged media title";
  const hiddenRequester = "Synthetic flagged requester";
  const title = "Synthetic cleared subject";
  const { id } = await reviewed.create(operator, {
    product: "media",
    requester: hiddenRequester,
    title,
    body: hiddenBody,
    kind: "question",
    context: { title: hiddenContext },
    requestId: crypto.randomUUID(),
  });
  const classifier = vi.fn(
    async (content: { kind: string; text?: string }) => ({
      model: "moderation-fixture",
      flagged: [hiddenBody, hiddenContext, hiddenRequester].includes(
        content.text ?? "",
      ),
      categories: ["fixture"],
    }),
  );
  const pending = await reviewed.get(operator, { id });
  expect(pending.messages[0]).toMatchObject({
    body: "",
    moderation: "pending",
  });
  expect(pending.context).toEqual({});
  expect(pending.contextModeration).toEqual({ title: "pending" });
  const pendingSearch = await reviewed.list(
    operator,
    ListSchema.parse({ search: title }),
  );
  expect(pendingSearch.items).toEqual([]);
  await moderateSupportBatch(moderationDb, classifier, noImageFixture);
  await moderateSupportBatch(moderationDb, classifier, noImageFixture);
  await moderateSupportBatch(moderationDb, classifier, noImageFixture);
  const classified = await reviewed.get(operator, { id });
  const message = classified.messages[0];
  expect(message).toMatchObject({ body: "", moderation: "flagged" });
  expect(classified.context).toEqual({});
  expect(classified.contextModeration).toEqual({ title: "flagged" });
  const flaggedSearch = await reviewed.list(
    operator,
    ListSchema.parse({ search: hiddenRequester }),
  );
  expect(flaggedSearch.items).toEqual([]);
  const clearedSearch = await reviewed.list(
    operator,
    ListSchema.parse({ search: title }),
  );
  expect(clearedSearch.items.map((item) => item.id)).toEqual([id]);
  const number = caseNumber(id);
  const { product, environment, channel, conversationId } =
    await moderationDb.supportCase.delete({ where: { number } });
  expect(
    await moderationDb.supportModerationCheck.count({
      where: { product, environment, channel, conversationId },
    }),
  ).toBe(0);
});
const agent = {
  role: "agent",
  id: "draft-agent",
  products: ["scout"],
} satisfies Principal;
const scout = {
  product: "scout",
  environment: "prod",
  channel: "scout-discord",
} as const;
const media = {
  product: "media",
  environment: "prod",
  channel: "media",
} as const;

function reception(overrides: Record<string, unknown> = {}) {
  return InboundSchema.parse({
    ...scout,
    eventId: crypto.randomUUID(),
    conversationId: crypto.randomUUID(),
    requesterId: "person-1",
    requester: "Aria",
    title: "Private title for a Scout case",
    body: "Personal conversation",
    ...overrides,
  });
}

function created(result: IngressResult): WriteReceipt {
  if ("deleted" in result) throw new Error("Expected an intact Support case");
  return result;
}

function write({ id, revision }: WriteReceipt) {
  return { id, expectedRevision: revision, requestId: crypto.randomUUID() };
}

test("looks up only a live Media receipt for the original requester and stage", async () => {
  if (db === undefined) throw new Error("Expected Support database");
  const requesterId = "synthetic-media-requester";
  const requestId = crypto.randomUUID();
  const query = { environment: media.environment, requesterId, requestId };
  const eventId = mediaSourceEventId(requesterId, requestId);
  await expect(store.mediaReceipt(query)).resolves.toBeNull();
  const report = created(
    await store.ingest(reception({ ...media, requesterId, eventId })),
  );
  await expect(store.mediaReceipt(query)).resolves.toEqual({ id: report.id });
  await expect(
    store.mediaReceipt({ ...query, environment: "beta" }),
  ).resolves.toBeNull();
  await expect(
    store.mediaReceipt({ ...query, requesterId: "another-requester" }),
  ).resolves.toBeNull();

  const mismatchedRequest = crypto.randomUUID();
  await store.ingest(
    reception({
      ...media,
      requesterId: "another-requester",
      eventId: mediaSourceEventId(requesterId, mismatchedRequest),
    }),
  );
  await expect(
    store.mediaReceipt({ ...query, requestId: mismatchedRequest }),
  ).resolves.toBeNull();

  await db.supportCase.delete({ where: { number: caseNumber(report.id) } });
  await expect(store.mediaReceipt(query)).resolves.toBeNull();
  await expect(
    db.supportCase.findUnique({ where: { number: caseNumber(report.id) } }),
  ).resolves.toBeNull();
});

function legacyNotificationThrottle(discordId: string, stamp: string) {
  return {
    discordId,
    inboundAt: [],
    uploadAt: [],
    lastAlertAt: null,
    lastReceiptAt: stamp,
    lastFailureNoticeAt: stamp,
  };
}

async function expectImportedScoutState(
  database: PrismaClient,
  requesterId: string,
  stampedAt: string,
) {
  const policy = await database.scoutSenderPolicy.findUnique({
    where: { environment_requesterId: { environment: "beta", requesterId } },
  });
  expect(policy).toMatchObject({
    lastReceiptAt: new Date(stampedAt),
    lastFailureNoticeAt: new Date(stampedAt),
  });
  expect(await database.scoutNotification.count()).toBe(0);
  await expect(store.scoutHistoryImported("beta")).resolves.toBe(true);
  await expect(store.scoutHistoryImported("prod")).resolves.toBe(false);
}

async function expectPrivateHistoricalAttachment(requesterId: string) {
  const file = {
    environment: "beta",
    requesterId,
    id: "synthetic-screenshot",
  } as const;
  await expect(store.scoutAttachments.download(file)).resolves.toMatchObject({
    id: "synthetic-screenshot",
    objectKey: "private/key",
  });
  await expect(
    store.scoutAttachments.download({
      ...file,
      requesterId: scoutRequesterId("100000000000000002"),
    }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(
    store.scoutAttachments.download({
      ...file,
      requesterId: scoutRequesterId("100000000000000002"),
      operator: true,
    }),
  ).resolves.toMatchObject({ objectKey: "private/key" });
}

test("imports Scout history once without sending or exposing private attachment references", async () => {
  if (db === undefined) throw new Error("Expected Support database");
  const createdAt = "2026-10-04T01:02:03.000Z";
  const repliedAt = "2026-10-05T01:02:03.000Z";
  const discordId = "100000000000000001";
  const requesterId = scoutRequesterId(discordId);
  const conversationId = "synthetic-scout-history";
  const webSubmission = "synthetic-web-submission";
  const visibility = "requester-and-operator";
  const baseMessage = {
    conversationId,
    discordId,
    discordUsername: "Synthetic user",
    authorDiscordId: null,
    serverId: null,
    rating: null,
    source: "WEB",
    context: {},
    submissionId: null,
    discordMessageId: null,
    discordChannelId: null,
    readAt: repliedAt,
    deliveryStatus: null,
    deliveryCompletedAt: null,
    visibility,
  };
  const snapshot = {
    version: 1,
    environment: "beta",
    conversations: [
      {
        id: conversationId,
        discordId,
        username: "Synthetic user",
        status: "WAITING_ON_USER",
        category: "BUG",
        muted: true,
        userReadAt: createdAt,
        userReadMessageId: 1,
        createdAt,
        lastMessageAt: repliedAt,
        visibility,
      },
    ],
    messages: [
      {
        ...baseMessage,
        id: 2,
        direction: "OUTBOUND",
        body: "Historical reply",
        createdAt: repliedAt,
        deliveryStatus: "SENT",
        deliveryCompletedAt: repliedAt,
      },
      {
        ...baseMessage,
        id: 1,
        direction: "INBOUND",
        body: "Historical report",
        submissionId: webSubmission,
        createdAt,
      },
    ],
    attachments: [
      {
        id: "synthetic-screenshot",
        conversationId,
        feedbackId: 1,
        name: "fixture.png",
        contentType: "image/png",
        size: 1024,
        digest: null,
        objectKey: "private/key",
        status: "STORED",
        createdAt,
        visibility,
      },
    ],
    throttles: [legacyNotificationThrottle(discordId, createdAt)],
    jobs: [],
  };
  const report = inspectScoutHistory(snapshot);
  await expect(importScoutHistory(db, snapshot, "wrong")).rejects.toThrow(
    "changed after inspection",
  );
  const attempts = await Promise.all([
    importScoutHistory(db, snapshot, report.digest),
    importScoutHistory(db, snapshot, report.digest),
  ]);
  expect(attempts.filter((attempt) => attempt.created)).toHaveLength(1);
  await expectImportedScoutState(db, requesterId, createdAt);
  const cases = await db.supportCase.findMany({
    where: { conversationId: requesterId },
    include: { scoutHistory: true, deliveries: true },
  });
  expect(cases).toHaveLength(1);
  const [row] = cases;
  if (row === undefined) throw new Error("Expected imported case");
  expect(row).toMatchObject({
    kind: "bug",
    revision: 2,
    lastInboundRevision: 1,
    deliveries: [],
    scoutHistory: { muted: true },
  });
  const request = AdapterCaseSchema.parse({
    ...scout,
    environment: "beta",
    channel: "scout-web",
    requesterId,
    id: caseId(row.number),
  });
  const history = await store.requesterGet(request);
  expect(history.state).toBe("waiting-on-customer");
  expect(history.updatedAt).toBe(repliedAt);
  expect(
    history.messages.map(({ kind, body, createdAt: stamp }) => ({
      kind,
      body,
      stamp,
    })),
  ).toEqual([
    { kind: "inbound", body: "Historical report", stamp: createdAt },
    { kind: "reply", body: "Historical reply", stamp: repliedAt },
  ]);
  expect(JSON.stringify(row.scoutHistory)).not.toContain("private/key");
  expect(JSON.stringify(history)).not.toContain("synthetic-screenshot");
  await expect(
    store.requesterGet({ ...request, requesterId: "other" }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(
    store.approve(operator, {
      ...write({ id: request.id, revision: row.revision }),
      body: "New reply",
    }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  const revisedSnapshot = {
    ...snapshot,
    messages: [
      { ...snapshot.messages[0], body: "A different reply" },
      snapshot.messages[1],
    ],
  };
  const revised = inspectScoutHistory(revisedSnapshot);
  await expect(
    importScoutHistory(db, revisedSnapshot, revised.digest),
  ).rejects.toThrow("already been imported");
  const replay = reception({
    ...scout,
    environment: "beta",
    channel: "scout-web",
    eventId: scoutSourceEvent("WEB", requesterId, webSubmission),
    requesterId,
    conversationId: requesterId,
    body: "Historical report",
  });
  expect(await store.ingest(replay)).toEqual({ id: request.id, revision: 1 });
  await expect(
    store.ingest({ ...replay, body: "Changed report" }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  const next = reception({
    ...replay,
    channel: "scout-discord",
    eventId: scoutSourceEvent("DISCORD_DM", requesterId, "synthetic-new-event"),
    body: "Follow-up from Discord",
  });
  await expect(store.ingest(next)).rejects.toMatchObject({ code: "FORBIDDEN" });
  const afterMutedAttempt = await store.requesterGet(request);
  expect(afterMutedAttempt.messages).toHaveLength(2);
  const native = { environment: "beta", requesterId } as const;
  const timeline = await store.scoutConversation(native);
  expect(await store.scoutUnread(native)).toEqual({ count: 1 });
  expect(timeline.messages).toMatchObject([
    { kind: "reply", legacyId: 2, attachments: [] },
    {
      kind: "inbound",
      legacyId: 1,
      attachments: [{ id: "synthetic-screenshot" }],
    },
  ]);
  expect(JSON.stringify(timeline)).not.toContain("private/key");
  await expectPrivateHistoricalAttachment(requesterId);
  const reply = timeline.messages[0];
  if (reply === undefined) throw new Error("Expected historical reply");
  await expect(
    store.scoutMarkRead({
      ...native,
      requesterId: scoutRequesterId("100000000000000009"),
      messageId: reply.id,
    }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(await store.scoutMarkRead({ ...native, messageId: reply.id })).toEqual(
    { read: true },
  );
  const seenTimeline = await store.scoutConversation(native);
  expect(seenTimeline.userReadAt).toBe(reply.createdAt);
  expect(await store.scoutUnread(native)).toEqual({ count: 0 });
  const unchanged = await store.requesterGet(request);
  expect(unchanged.updatedAt).toBe(repliedAt);
});

function screenshotDraft(environment: "beta" | "prod", suffix: string) {
  return {
    environment,
    requesterId: scoutRequesterId(suffix),
    id: crypto.randomUUID(),
    name: "synthetic.png",
    size: 12,
    contentType: "image/png",
    digest: "a".repeat(64),
  } as const;
}

test("coalesces Discord receipts for five minutes and claims them once", async () => {
  if (db === undefined) throw new Error("Expected Support database");
  const environment = "beta";
  const requesterId = scoutRequesterId("100000000000000117");
  const input = (
    sourceId: string,
    source: "DISCORD_DM" | "DISCORD_MODAL" = "DISCORD_DM",
  ) =>
    ScoutIntakeSchema.parse({
      environment,
      requesterId,
      requester: "Synthetic user",
      source,
      sourceId,
      body: "Synthetic feedback",
    });
  const first = input("100000000000000118");
  const initial = await store.scoutIngest(first);
  expect(await store.scoutIngest(first)).toEqual(initial);
  await store.scoutIngest(input("100000000000000119"));
  await store.scoutIngest(input("100000000000000120", "DISCORD_MODAL"));
  const attempts = await Promise.all([
    store.scoutNotifications.claim(environment),
    store.scoutNotifications.claim(environment),
  ]);
  const claimed = attempts.find((attempt) => attempt !== null);
  if (claimed === undefined) throw new Error("Missing receipt claim");
  expect(attempts.filter((attempt) => attempt === null)).toHaveLength(1);
  const notice = {
    environment,
    id: claimed.id,
    attemptId: claimed.attemptId,
  } as const;
  expect(await store.scoutNotifications.check(notice)).toEqual({
    kind: "receipt",
    pendingScreenshots: false,
  });
  await db.scoutNotification.update({
    where: { id: notice.id },
    data: { claimedAt: new Date(0) },
  });
  expect(await store.scoutNotifications.claim(environment)).toBeNull();
  expect(await store.scoutNotifications.check(notice)).toBeNull();
  expect(
    await store.scoutNotifications.settle({ ...notice, state: "sent" }),
  ).toEqual({ settled: false });
  await db.scoutSenderPolicy.update({
    where: { environment_requesterId: { environment, requesterId } },
    data: { lastReceiptAt: new Date(Date.now() - 5 * 60_000) },
  });
  await store.scoutIngest(input("100000000000000121"));
  const afterWindow = await store.scoutNotifications.claim(environment);
  if (afterWindow === null)
    throw new Error("Missing receipt after coalescing window");
  expect(
    await store.scoutNotifications.settle({
      id: afterWindow.id,
      attemptId: afterWindow.attemptId,
      environment,
      state: "sent",
    }),
  ).toEqual({ settled: true });
});

test("coalesces typed rejection notices for one minute and ignores accepted events", async () => {
  if (db === undefined) throw new Error("Expected Support database");
  const environment = "beta";
  const requesterId = scoutRequesterId("100000000000000122");
  const rejected = {
    environment,
    requesterId,
    sourceId: "100000000000000123",
    reason: "invalid-screenshots",
  } as const;
  expect(await store.scoutNotifications.reject(rejected)).toEqual({
    queued: true,
  });
  expect(
    await store.scoutNotifications.reject({
      ...rejected,
      sourceId: "100000000000000124",
    }),
  ).toEqual({ queued: false });
  const claim = await store.scoutNotifications.claim(environment);
  if (claim === null) throw new Error("Missing rejection notice");
  const attempt = {
    environment,
    id: claim.id,
    attemptId: claim.attemptId,
  } as const;
  expect(await store.scoutNotifications.check(attempt)).toEqual({
    kind: "rejection",
    reason: "invalid-screenshots",
  });
  await store.scoutNotifications.settle({ ...attempt, state: "sent" });
  await db.scoutSenderPolicy.update({
    where: { environment_requesterId: { environment, requesterId } },
    data: { lastFailureNoticeAt: new Date(Date.now() - 60_000) },
  });
  expect(await store.scoutNotifications.reject(rejected)).toEqual({
    queued: false,
  });
  const { sourceId } = rejected;
  await store.scoutIngest(
    ScoutIntakeSchema.parse({
      environment,
      requesterId,
      sourceId,
      source: "DISCORD_DM",
      requester: "Synthetic user",
      body: "Accepted after retry",
    }),
  );
  expect(
    await store.scoutNotifications.reject({ ...rejected, sourceId }),
  ).toEqual({ queued: false });
  expect(
    await store.scoutNotifications.reject({
      ...rejected,
      sourceId: "100000000000000125",
    }),
  ).toEqual({ queued: true });
});

test("reserves owner-scoped screenshot drafts and attaches a stored screenshot once", async () => {
  const draft = screenshotDraft("prod", "100000000000000104");
  const reserved = await store.scoutAttachments.reserve(draft);
  expect(await store.scoutAttachments.reserve(draft)).toEqual(reserved);
  await expect(
    store.scoutAttachments.reserve({ ...draft, digest: "b".repeat(64) }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  const ref = {
    environment: draft.environment,
    requesterId: draft.requesterId,
    id: draft.id,
  };
  const event = ScoutIntakeSchema.parse({
    ...ref,
    requester: "Synthetic user",
    source: "WEB",
    sourceId: crypto.randomUUID(),
    body: "",
    attachmentIds: [ref.id],
  });
  await expect(store.scoutIngest(event)).rejects.toMatchObject({
    code: "BAD_REQUEST",
  });
  await store.scoutAttachments.complete({
    ...ref,
    objectKey: reserved.objectKey,
  });
  await expect(
    store.scoutAttachments.download({ ...ref, environment: "beta" }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  const accepted = await store.scoutIngest(event);
  expect(await store.scoutIngest(event)).toEqual(accepted);
  expect(await store.scoutAttachments.remove(ref)).toEqual({
    removed: false,
    saved: true,
  });
  expect(
    await store.scoutAttachments.drafts({
      environment: ref.environment,
      requesterId: ref.requesterId,
    }),
  ).toEqual([]);
  const history = await store.scoutConversation({
    environment: ref.environment,
    requesterId: ref.requesterId,
  });
  expect(history.messages).toMatchObject([
    { body: "", attachments: [{ id: ref.id, status: "STORED" }] },
  ]);
  expect(JSON.stringify(history)).not.toContain(reserved.objectKey);
});

function discordScreenshot(id: string) {
  return {
    id,
    url: `https://cdn.discordapp.com/attachments/100000000000000999/${id}/synthetic.png`,
    name: "synthetic.png",
    size: 12,
    contentType: "image/png",
  };
}

test("shares the five screenshot limit across web drafts and Discord with a durable archive", async () => {
  const base = screenshotDraft("prod", "100000000000000105");
  const owner = {
    environment: base.environment,
    requesterId: base.requesterId,
  };
  await Promise.all(
    Array.from({ length: 4 }, () =>
      store.scoutAttachments.reserve({ ...base, id: crypto.randomUUID() }),
    ),
  );
  const file = discordScreenshot("100000000000000106");
  const input = ScoutIntakeSchema.parse({
    ...owner,
    requester: "Synthetic user",
    source: "DISCORD_DM",
    sourceId: "100000000000000107",
    body: "",
    discordAttachments: [file],
  });
  expect(
    ScoutIntakeSchema.safeParse({
      ...input,
      discordAttachments: [
        { ...file, url: "https://example.test/attachments/invalid" },
      ],
    }).success,
  ).toBe(false);
  expect(
    ScoutIntakeSchema.safeParse({
      ...input,
      discordAttachments: [{ ...file, url: "invalid" }],
    }).success,
  ).toBe(false);
  const received = await store.scoutIngest(input);
  const replay = ScoutIntakeSchema.parse({
    ...input,
    discordAttachments: [{ ...file, url: `${file.url}?updated=signature` }],
  });
  expect(await store.scoutIngest(replay)).toEqual(received);
  await expect(store.scoutAttachments.reserve(base)).rejects.toMatchObject({
    code: "TOO_MANY_REQUESTS",
  });
  expect(await store.scoutAttachments.claim("beta")).toBeNull();
  const job = await store.scoutAttachments.claim("prod");
  if (job === null) throw new Error("Expected a queued archive");
  const attempt = {
    environment: "prod",
    objectKey: job.objectKey,
    kind: job.kind,
    attemptId: job.attemptId,
  } as const;
  expect(await store.scoutAttachments.check(attempt)).toMatchObject({
    kind: "archive",
    sourceUrl: file.url,
  });
  expect(
    await store.scoutAttachments.check({
      ...attempt,
      attemptId: crypto.randomUUID(),
    }),
  ).toBeNull();
  expect(
    await store.scoutAttachments.settle({
      ...attempt,
      outcome: { status: "stored", size: 12, digest: base.digest },
    }),
  ).toEqual({ settled: true });
  expect(await store.scoutAttachments.check(attempt)).toBeNull();
  const history = await store.scoutConversation(owner);
  expect(history.messages).toMatchObject([
    { attachments: [{ status: "STORED", size: 12 }] },
  ]);
  expect(JSON.stringify(history)).not.toContain("cdn.discordapp.com");
});

test("queues private object deletion on both expired drafts and case erasure", async () => {
  if (db === undefined) throw new Error("Expected Support database");
  const draft = screenshotDraft("prod", "100000000000000108");
  const owner = {
    environment: draft.environment,
    requesterId: draft.requesterId,
  };
  const reserved = await store.scoutAttachments.reserve(draft);
  const { id } = draft;
  await db.scoutAttachment.update({
    where: { environment_id: { environment: draft.environment, id } },
    data: { expiresAt: new Date(0) },
  });
  const cleanup = await store.scoutAttachments.claim("prod");
  expect(cleanup).toMatchObject({
    kind: "delete",
    objectKey: reserved.objectKey,
  });
  await expect(store.scoutAttachments.reserve(draft)).rejects.toMatchObject({
    code: "CONFLICT",
  });
  await expect(
    store.scoutAttachments.complete({
      ...owner,
      id,
      objectKey: reserved.objectKey,
    }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  const source = ScoutIntakeSchema.parse({
    ...owner,
    requester: "Synthetic user",
    source: "DISCORD_DM",
    sourceId: "100000000000000109",
    body: "",
    discordAttachments: [discordScreenshot("100000000000000110")],
  });
  const accepted = created(await store.scoutIngest(source));
  const claimed = await store.scoutAttachments.claim("prod");
  if (claimed === null) throw new Error("Expected archive before case erasure");
  await store.deleteCase(operator, write(accepted));
  const scope = {
    environment: owner.environment,
    objectKey: claimed.objectKey,
  };
  expect(
    await store.scoutAttachments.check({
      ...scope,
      kind: claimed.kind,
      attemptId: claimed.attemptId,
    }),
  ).toBeNull();
  expect(
    await db.scoutAttachmentJob.findUnique({
      where: { environment_objectKey_kind: { ...scope, kind: "delete" } },
    }),
  ).toMatchObject({ requesterId: owner.requesterId, sourceUrl: null });
  expect(await store.scoutIngest(source)).toEqual({ deleted: true });
});

test("merges concurrent initial Scout web and Discord intake into a single case", async () => {
  const requesterId = scoutRequesterId("100000000000000002");
  const attempts = await Promise.all([
    store.ingest(reception({ requesterId, conversationId: requesterId })),
    store.ingest(
      reception({
        channel: "scout-web",
        requesterId,
        conversationId: requesterId,
      }),
    ),
  ]);
  expect(new Set(attempts.map((attempt) => created(attempt).id)).size).toBe(1);
  expect(
    attempts
      .map((attempt) => created(attempt).revision)
      .toSorted((a, b) => a - b),
  ).toEqual([1, 2]);
});

test("shares one Scout sender budget across channels and charges a replay once", async () => {
  const base = {
    requesterId: scoutRequesterId("100000000000000003"),
    requester: "Synthetic user",
    environment: "prod",
    body: "Synthetic request",
  };
  const web = ScoutIntakeSchema.parse({
    ...base,
    source: "WEB",
    sourceId: crypto.randomUUID(),
  });
  const [first, retry] = await Promise.all([
    store.scoutIngest(web),
    store.scoutIngest(web),
  ]);
  expect(first).toEqual(retry);
  const dm = ScoutIntakeSchema.parse({
    ...base,
    source: "DISCORD_DM",
    sourceId: "100000000000000010",
  });
  const remaining = [
    store.scoutIngest(dm),
    ...Array.from({ length: 8 }, () =>
      store.scoutIngest({ ...web, sourceId: crypto.randomUUID() }),
    ),
  ];
  const accepted = await Promise.all(remaining);
  expect(
    accepted.every((event) => created(event).id === created(first).id),
  ).toBe(true);
  await expect(
    store.scoutIngest({ ...dm, sourceId: "100000000000000011" }),
  ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
  expect(await store.scoutIngest(dm)).toEqual(accepted[0]);
});

test("drafts from a general question without forwarding private case data or sending a reply", async () => {
  const report = reception({
    body: "Private message with confidential details",
  });
  const ticket = created(await store.ingest(report));
  const input = DraftFromCodeSchema.parse({
    ...write(ticket),
    question: "Can Scout disable automatic match notifications?",
  });
  const generate = vi.fn(async () => ({
    body: "You can configure match notifications in account settings.",
    evidence: [{ path: "notifications.ts", revision: "demo" }],
  }));
  await expect(
    store.draftFromCode(agent, input, generate),
  ).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  const receipt = await store.draftFromCode(operator, input, generate);
  await expect(store.draftFromCode(operator, input, generate)).resolves.toEqual(
    receipt,
  );
  expect(generate.mock.calls).toEqual([["scout", input.question]]);
  const detailed = await store.get(operator, { id: ticket.id });
  expect(detailed.draft).toMatchObject({
    body: "You can configure match notifications in account settings.",
    evidence: [{ path: "notifications.ts", revision: "demo" }],
  });
  expect(detailed.messages.map(({ body }) => body)).toEqual([report.body]);
});

test("Scout erasure revokes case and draft files, preserving other stages and replay tombstones", async () => {
  if (db === undefined) throw new Error("Expected Support database");
  const requesterId = scoutRequesterId("100000000000000004");
  const report = ScoutIntakeSchema.parse({
    requesterId,
    requester: "Synthetic user",
    environment: "prod",
    source: "WEB",
    sourceId: crypto.randomUUID(),
    body: "Synthetic report to delete",
  });
  const receipt = created(await store.scoutIngest(report));
  const message = await db.supportMessage.findFirstOrThrow({
    where: { caseNumber: caseNumber(receipt.id) },
    select: { id: true },
  });
  const file = {
    requesterId,
    name: "fixture.png",
    contentType: "image/png",
    size: 64,
    state: "STORED",
  };
  const expiresAt = new Date(Date.now() + 60_000);
  await db.scoutAttachment.createMany({
    data: [
      {
        ...file,
        id: "attached",
        environment: "prod",
        objectKey: "case/file",
        messageId: message.id,
      },
      {
        ...file,
        id: "draft",
        environment: "prod",
        objectKey: "draft/file",
        expiresAt,
      },
      {
        ...file,
        id: "other-stage",
        environment: "beta",
        objectKey: "beta/file",
        expiresAt,
      },
    ],
  });
  const confirmation = {
    environment: "prod",
    requesterId,
    confirmation: "DELETE",
  } as const;
  await db.scoutNotification.createMany({
    data: [
      {
        environment: "prod",
        requesterId,
        sourceKey: "erase-prod",
        kind: "rejection",
        reason: "message-too-long",
      },
      {
        environment: "beta",
        requesterId,
        sourceKey: "erase-beta",
        kind: "rejection",
        reason: "message-too-long",
      },
    ],
  });
  expect(await store.scoutErase(confirmation)).toEqual({ deleted: true });
  expect(await store.scoutErase(confirmation)).toEqual({ deleted: true });
  expect(await store.scoutIngest(report)).toEqual({ deleted: true });
  expect(
    await db.scoutAttachment.findMany({
      where: { requesterId },
      select: { environment: true, id: true },
    }),
  ).toEqual([{ environment: "beta", id: "other-stage" }]);
  expect(
    await db.scoutNotification.findMany({
      where: { requesterId },
      select: { environment: true, sourceKey: true },
    }),
  ).toEqual([{ environment: "beta", sourceKey: "erase-beta" }]);
  expect(
    await db.scoutAttachmentJob.findMany({
      where: { requesterId, environment: "prod" },
      orderBy: { objectKey: "asc" },
      select: { kind: true, objectKey: true },
    }),
  ).toEqual([
    { kind: "delete", objectKey: "case/file" },
    { kind: "delete", objectKey: "draft/file" },
  ]);
  const policy = await db.scoutSenderPolicy.findUniqueOrThrow({
    where: { environment_requesterId: { environment: "prod", requesterId } },
  });
  expect(policy.erasedAt).toBeInstanceOf(Date);
  expect(policy.inboundAt).toHaveLength(1);
});

test("deduplicates concurrent intake and rejects a mismatched event retry", async () => {
  const report = reception();
  const [first, retry] = await Promise.all([
    store.ingest(report),
    store.ingest(report),
  ]);
  expect(first).toEqual(retry);
  const ticket = created(first);
  await expect(
    store.ingest({ ...report, body: "Different message" }),
  ).rejects.toMatchObject({
    code: "CONFLICT",
  });
  const joined = created(
    await store.ingest(
      reception({
        channel: "scout-web",
        caseId: ticket.id,
        body: "Following up from web",
      }),
    ),
  );
  expect(joined).toEqual({ id: ticket.id, revision: ticket.revision + 1 });
  const historyInput = AdapterCaseSchema.parse({
    ...scout,
    channel: "scout-web",
    id: ticket.id,
    requesterId: report.requesterId,
  });
  const history = await store.requesterGet(historyInput);
  expect(history.messages.map(({ body }) => body)).toEqual([
    "Personal conversation",
    "Following up from web",
  ]);
  await expect(
    store.requesterGet({ ...historyInput, requesterId: "someone-else" }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(
    store.requesterGet({ ...historyInput, environment: "beta" }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(
    store.ingest(
      reception({
        conversationId: report.conversationId,
        requesterId: "wrong-person",
      }),
    ),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
});

test("keeps agent metadata scoped and applies request receipts after a write races", async () => {
  const ticket = created(await store.ingest(reception()));
  const other = created(
    await store.ingest(reception({ ...media, title: "Media only" })),
  );
  const claimInput = write(ticket);
  const [claimed, replay] = await Promise.all([
    store.claim(agent, claimInput),
    store.claim(agent, claimInput),
  ]);
  expect(claimed).toEqual(replay);
  await expect(store.get(agent, other)).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  expect(await store.get(agent, ticket)).toMatchObject({
    id: ticket.id,
    title: null,
    requester: null,
    state: "needs-reply",
    owner: agent.id,
    context: {},
    messages: [],
    draft: null,
    destination: null,
  });
  const filtered = await store.list(
    agent,
    ListSchema.parse({ search: "Private title" }),
  );
  expect(filtered.items).toEqual([]);
  await expect(
    store.triage(agent, { ...write(claimed), state: "resolved" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(
    store.note(agent, { ...claimInput, body: "Reused request ID" }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  const eventPage = await store.watch(agent, ticket);
  expect(eventPage.items.map(({ type }) => type)).toEqual([
    "created",
    "claimed",
  ]);
  const followingEvents = await store.watch(agent, {
    id: ticket.id,
    cursor: eventPage.nextCursor,
  });
  expect(followingEvents.items).toEqual([]);
});

test("rejects stale approvals and only sends the operator's reviewed text", async () => {
  const report = reception();
  const ticket = created(await store.ingest(report));
  const note = await store.note(operator, {
    ...write(ticket),
    body: "Keep this internal",
  });
  const draft = await store.draft(
    agent,
    DraftSchema.parse({
      ...write(note),
      topic: "Queue filters",
      body: "First draft",
      evidence: [{ path: "route.md", revision: "abc" }],
    }),
  );
  const followUp = created(
    await store.ingest({
      ...report,
      eventId: "followup",
      body: "I meant ARAM",
    }),
  );
  await expect(
    store.approve(operator, { ...write(draft), body: "Old reply" }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  const stale = await store.get(operator, ticket);
  expect(stale.draft?.stale).toBe(true);
  await expect(
    store.approve(operator, { ...write(followUp), body: "Old reply" }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(
    store.approve(agent, { ...write(followUp), body: "Forbidden" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  const refreshed = await store.draft(
    operator,
    DraftSchema.parse({ ...write(followUp), body: "Draft updated" }),
  );
  const input = { ...write(refreshed), body: "Reviewed answer only" };
  const approved = await store.approve(operator, input);
  expect(await store.approve(operator, input)).toEqual(approved);
  const claim = {
    ...scout,
    workerId: "discord-bot",
    requestId: crypto.randomUUID(),
  };
  const delivery = await store.claimDelivery(claim);
  expect(delivery).toMatchObject({
    caseId: ticket.id,
    body: input.body,
    conversationId: report.conversationId,
  });
  if (delivery === null) throw new Error("Expected a queued Discord delivery");
  const attempt = { ...scout, id: delivery.id, attemptId: delivery.attemptId };
  await expect(store.checkDelivery(attempt)).resolves.toBe("ready");
  await expect(
    store.checkDelivery({ ...attempt, environment: "beta" }),
  ).resolves.toBe("stale");
  await expect(
    store.checkDelivery({ ...attempt, attemptId: crypto.randomUUID() }),
  ).resolves.toBe("stale");
  expect(await store.claimDelivery(claim)).toEqual(delivery);
  expect(
    await store.claimDelivery({ ...claim, requestId: crypto.randomUUID() }),
  ).toBeNull();
  await expect(
    store.updateDelivery({
      ...media,
      id: delivery.id,
      attemptId: delivery.attemptId,
      state: "delivered",
    }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await store.updateDelivery({
    ...scout,
    id: delivery.id,
    attemptId: delivery.attemptId,
    state: "failed",
  });
  await expect(store.checkDelivery(attempt)).resolves.toBe("stale");
  expect(await store.get(operator, ticket)).toMatchObject({
    state: "needs-reply",
    deliveryProblem: true,
    draft: null,
  });
  const history = await store.requesterGet({
    ...scout,
    requesterId: "person-1",
    id: ticket.id,
  });
  expect(history.messages.map(({ body }) => body)).toEqual([
    report.body,
    "I meant ARAM",
    input.body,
  ]);
});

test("an exact Scout reply lease observes committed sender mute changes before Discord delivery", async () => {
  if (db === undefined) throw new Error("Expected Support database");
  const requesterId = scoutRequesterId("100000000000000812");
  const scope = { environment: scout.environment, requesterId };
  const ticket = created(
    await store.ingest(
      reception({
        requesterId,
        conversationId: requesterId,
      }),
    ),
  );
  await store.approve(operator, { ...write(ticket), body: "Synthetic reply" });
  const delivery = await db.supportDelivery.findFirstOrThrow({
    where: { caseNumber: caseNumber(ticket.id) },
  });
  const attempt = { ...scout, id: delivery.id, attemptId: crypto.randomUUID() };
  await db.supportDelivery.update({
    where: { id: attempt.id },
    data: {
      state: "sending",
      attemptId: attempt.attemptId,
      claimedAt: new Date(),
    },
  });

  await db.$transaction(async (tx) => {
    await tx.scoutSenderPolicy.upsert({
      where: { environment_requesterId: scope },
      create: { ...scope, muted: true },
      update: { muted: true },
    });
    await expect(store.checkDelivery(attempt)).resolves.toBe("ready");
  });
  await expect(store.checkDelivery(attempt)).resolves.toBe("muted");
  await expect(
    store.checkDelivery({ ...attempt, environment: "beta" }),
  ).resolves.toBe("stale");
  await expect(
    store.checkDelivery({
      ...attempt,
      attemptId: crypto.randomUUID(),
    }),
  ).resolves.toBe("stale");

  await store.updateDelivery({ ...attempt, state: "failed" });
  await expect(store.checkDelivery(attempt)).resolves.toBe("stale");
  await expect(store.get(operator, ticket)).resolves.toMatchObject({
    state: "needs-reply",
    deliveryProblem: true,
  });
});

test("erases case content, edits and pending outbox work and honors source tombstones", async () => {
  const report = reception();
  const ticket = created(await store.ingest(report));
  const approved = await store.approve(operator, {
    ...write(ticket),
    body: "Pending",
  });
  await store.deleteCase(operator, write(approved));
  await expect(store.get(operator, ticket)).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  expect(
    await store.claimDelivery({
      ...scout,
      workerId: "discord-bot",
      requestId: crypto.randomUUID(),
    }),
  ).toBeNull();
  expect(await store.ingest(report)).toEqual({ deleted: true });
});

test("isolates exact Tracker links and exposes only per-case reply metadata", async () => {
  const trackerId = "AI-420";
  const linked = await Promise.all(
    Array.from({ length: 3 }, async () => {
      const report = reception({
        requester: "Private follow-up requester",
        title: "Private follow-up subject",
        body: "Private follow-up inbound",
      });
      const receipt = created(await store.ingest(report));
      return store.link(operator, { ...write(receipt), trackerId });
    }),
  );
  const [target, ...others] = linked;
  if (target === undefined) throw new Error("Expected a linked case");
  const decoy = created(await store.ingest(reception()));
  await store.link(operator, { ...write(decoy), trackerId: "AI-4200" });
  await store.approve(operator, {
    ...write(target),
    body: "Private follow-up reply",
  });

  const result = await store.trackerFollowups({ trackerId });
  expect(result.items.map(({ id }) => id)).toEqual(
    linked.map(({ id }) => id).sort((a, b) => caseNumber(b) - caseNumber(a)),
  );
  expect(result.items.find(({ id }) => id === target.id)?.lastReply).toEqual({
    createdAt: expect.any(String),
    delivery: "pending",
  });
  for (const other of others) {
    expect(result.items.find(({ id }) => id === other.id)).toMatchObject({
      lastReply: null,
      state: "needs-reply",
    });
  }
  expect(JSON.stringify(result)).not.toMatch(/private follow-up/iu);
});

test("pages linked Tracker cases and reviews each reply independently", async () => {
  async function link(trackerId: string) {
    const ticket = created(await store.ingest(reception()));
    return store.link(operator, { ...write(ticket), trackerId });
  }

  const closedAt = "2026-12-30T18:00:00.000Z";
  const completed = await link("AI-701");
  const answered = await link("AI-701");
  await store.approve(operator, {
    ...write(answered),
    body: "Synthetic reply",
  });
  const canceled = await link("AI-702");
  const resolved = await link("AI-702");
  await store.triage(operator, { ...write(resolved), state: "resolved" });
  await link("AI-703");
  await link("AI-704");
  await store.ingest(reception());
  await Promise.all(Array.from({ length: 20 }, () => link("AI-705")));

  const trackerLifecycle = vi.fn(async (id: string) => {
    switch (id) {
      case "AI-701":
        return { kind: "completed", closedAt } as const;
      case "AI-702":
        return { kind: "canceled", closedAt } as const;
      case "AI-703":
        return null;
      case "AI-704":
        throw new Error("Synthetic Tracker failure");
      default:
        return { kind: "other" } as const;
    }
  });
  const first = await store.trackerFollowupQueue({}, trackerLifecycle);
  expect(first).toMatchObject({ unavailable: 0, items: [] });
  expect(trackerLifecycle).toHaveBeenCalledExactlyOnceWith("AI-705");
  if (first.nextCursor === null)
    throw new Error("Expected another candidate page");
  const next = await store.trackerFollowupQueue(
    { cursor: first.nextCursor },
    trackerLifecycle,
  );
  expect(next.items.map(({ id }) => id)).toEqual([canceled.id, completed.id]);
  expect(next.items.map(({ terminal }) => terminal.kind)).toEqual([
    "canceled",
    "completed",
  ]);
  expect(next.unavailable).toBe(2);
  expect(JSON.stringify(next)).not.toMatch(
    /Private title|Personal conversation|Synthetic reply/iu,
  );
});

test("links an existing Tracker receipt after a reply is lost", async () => {
  const ticket = created(await store.ingest(reception()));
  const input = {
    ...write(ticket),
    title: "Operator-written symptom",
    summary: "A filter is missing its default value.",
  };
  let knownIssue: string | undefined;
  const createIssue = vi.fn<TrackerIssueClient["create"]>(async () => {
    if (knownIssue !== undefined) return { ok: true, data: { id: knownIssue } };
    knownIssue = "AI-801";
    return {
      ok: false,
      code: "SERVICE_UNAVAILABLE",
      message: "Synthetic lost response",
    };
  });
  await expect(
    store.trackerCreate(operator, input, createIssue),
  ).rejects.toMatchObject({
    code: "SERVICE_UNAVAILABLE",
  });
  await expect(store.get(operator, ticket)).resolves.toMatchObject({
    trackerId: null,
    revision: ticket.revision,
  });
  const linked = await store.trackerCreate(operator, input, createIssue);
  await expect(
    store.trackerCreate(operator, input, createIssue),
  ).resolves.toEqual(linked);
  await expect(store.get(operator, ticket)).resolves.toMatchObject({
    trackerId: knownIssue,
    revision: linked.revision,
  });
  expect(createIssue).toHaveBeenCalledTimes(2);
  expect(createIssue).toHaveBeenCalledWith({
    id: ticket.id,
    requestId: input.requestId,
    title: input.title,
    summary: input.summary,
  });
  await expect(
    store.trackerCreate(
      operator,
      {
        ...write(linked),
        title: input.title,
        summary: input.summary,
      },
      createIssue,
    ),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(createIssue).toHaveBeenCalledTimes(2);
});
