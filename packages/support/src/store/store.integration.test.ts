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
  DraftFromCodeSchema,
  DraftSchema,
  InboundSchema,
  ListSchema,
  type Principal,
  type IngressResult,
  type WriteReceipt,
} from "@shepherdjerred/ops-model/support/contract.ts";
import { SupportStore } from "./index.ts";
import {
  ScoutIntakeSchema,
  scoutRequesterId,
  scoutSourceEvent,
} from "@shepherdjerred/ops-model/support/scout.ts";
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
    throttles: [],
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
  expect(timeline.unreadReplies).toBe(1);
  expect(timeline.messages).toMatchObject([
    { kind: "reply", legacyId: 2, attachments: [] },
    {
      kind: "inbound",
      legacyId: 1,
      attachments: [{ id: "synthetic-screenshot" }],
    },
  ]);
  expect(JSON.stringify(timeline)).not.toContain("private/key");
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
  expect(seenTimeline.unreadReplies).toBe(0);
  const unchanged = await store.requesterGet(request);
  expect(unchanged.updatedAt).toBe(repliedAt);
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
