import path from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  createTemplateTestDatabase,
  envWithPostgresBin,
  runCommandAsync,
} from "@shepherdjerred/test-postgres";
import { afterAll, beforeAll, expect, test } from "vitest";
import { PrismaClient } from "#prisma/client.ts";
import {
  AdapterCaseSchema,
  DraftSchema,
  InboundSchema,
  ListSchema,
  type Principal,
  type IngressResult,
  type WriteReceipt,
} from "@shepherdjerred/ops-model/support/contract.ts";
import { SupportStore } from "./index.ts";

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
