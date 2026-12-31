import path from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { caseId } from "@shepherdjerred/ops-model/support/contract.ts";
import { createMigratedTestDatabase } from "@shepherdjerred/test-postgres";
import { afterAll, beforeAll, expect, test } from "vitest";
import { PrismaClient } from "#prisma/client.ts";
import { loadBootstrap, machineCredentials } from "./config.ts";
import { createApp } from "./server.ts";
import { SupportStore } from "./store/index.ts";
import {
  eraseTsmcHistory,
  importTsmcHistory,
  inspectTsmcHistory,
} from "./store/tsmc-history.ts";
import {
  tsmcHistoryScope,
  type TsmcHistoryScope,
} from "@shepherdjerred/ops-model/support/tsmc.ts";
import type { TsmcSnapshot } from "./store/tsmc-snapshot.ts";

const playerId = "a9106101-d518-4479-bd1c-68c126c120ad";
const reporter = "2ded5b59-dd33-4690-bd4b-5c1c077cd87e";
const happenedAt = 1_760_000_000_135;
const scope = { environment: "prod", server: "survival" } as const;
const sourceEventKey = "tsmc:fixture:requester";
const erasedReply = "Public reply authored by the erased player";

let db: PrismaClient;
let drop: (() => Promise<void>) | undefined;

beforeAll(async () => {
  const database = await createMigratedTestDatabase({
    prefix: "support",
    packageRoot: path.resolve(import.meta.dirname, ".."),
    packageName: "TSMC erasure",
  });
  drop = database.drop;
  db = new PrismaClient({
    adapter: new PrismaPg({ connectionString: database.url }),
  });
}, 60_000);

afterAll(async () => {
  try {
    await db?.$disconnect();
  } finally {
    await drop?.();
  }
});

function credential(
  target: TsmcHistoryScope,
  operation: "erase" | "import" = "erase",
) {
  return {
    kind: "machine",
    id: "tsmc-fixture",
    scopes: [tsmcHistoryScope(target, operation)],
  } as const;
}

function snapshotFor(target: TsmcHistoryScope): TsmcSnapshot {
  const ticket = {
    id: 42,
    reporter,
    server: target.server,
    category: "grief",
    status: "resolved",
    priority: "normal",
    world: null,
    x: null,
    y: null,
    z: null,
    claimer: playerId,
    summary: "My base is missing blocks",
    created_ms: happenedAt,
    updated_ms: happenedAt + 700,
  } as const;
  const decision = {
    id: 91,
    at_ms: happenedAt + 10,
    player: reporter,
    offense: "grief",
    ticket_id: ticket.id,
    classification: "fixture",
    confidence: 0.75,
    model: "fixture",
    action: "review",
    shadow: 1,
    ladder_step: null,
    cost_micros: 200,
    note: "Unrelated retained decision",
    overturned_by: null,
    overturned_ms: null,
    sampled: 0,
    endorsed_by: null,
    endorsed_ms: null,
    server: target.server,
  } as const;
  return {
    ...target,
    version: 1,
    tickets: [ticket, { ...ticket, id: 43, reporter: playerId }],
    comments: [
      {
        id: 1,
        author: reporter,
        ticket_id: 42,
        staff_only: 0,
        body: "Still happening",
        at_ms: happenedAt + 70,
      },
      {
        id: 2,
        author: reporter,
        ticket_id: 42,
        staff_only: 1,
        body: "Private note",
        at_ms: happenedAt + 700,
      },
      {
        id: 3,
        author: playerId,
        ticket_id: 42,
        staff_only: 0,
        body: erasedReply,
        at_ms: happenedAt + 700,
      },
      {
        id: 4,
        author: playerId,
        ticket_id: 42,
        staff_only: 1,
        body: "Staff note authored by the erased player",
        at_ms: happenedAt + 700,
      },
    ],
    triages: [],
    duplicates: [],
    decisions: [
      decision,
      {
        ...decision,
        id: 92,
        player: playerId.toUpperCase(),
        note: "Subject evidence",
      },
      {
        ...decision,
        id: 93,
        overturned_by: playerId,
        overturned_ms: happenedAt + 20,
        note: "Overturn evidence",
      },
      {
        ...decision,
        id: 94,
        endorsed_by: playerId,
        endorsed_ms: happenedAt + 30,
        note: "Endorsement evidence",
      },
    ],
  };
}

function importScope(target: TsmcHistoryScope) {
  const snapshot = snapshotFor(target);
  return importTsmcHistory({
    db,
    identity: credential(target, "import"),
    snapshot,
    expectedDigest: inspectTsmcHistory(snapshot).digest,
  });
}

async function history(target: TsmcHistoryScope, legacyNumber: number) {
  const row = await db.supportTsmcHistory.findFirstOrThrow({
    where: { ...target, legacyNumber: BigInt(legacyNumber) },
    include: { supportCase: { select: { number: true } } },
  });
  return { ...row, caseNumber: row.supportCase.number };
}

test("requires a valid player, an exact erase grant, and a completed import", async () => {
  const request = { ...scope, playerId };
  for (const identity of [
    credential({ ...scope, server: "creative" }),
    credential({ ...scope, environment: "beta" }),
    credential(scope, "import"),
  ]) {
    await expect(
      eraseTsmcHistory({ db, request, identity }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  }
  const identity = credential(scope);
  await expect(
    eraseTsmcHistory({
      db,
      request: { ...request, playerId: `creative:${playerId}` },
      identity,
    }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  await expect(
    eraseTsmcHistory({ db, request, identity }),
  ).rejects.toMatchObject({
    code: "CONFLICT",
    message: "TSMC history import is incomplete",
  });
});

test("erases authored comments and linked decisions while preserving other players' history", async () => {
  const creative = { ...scope, server: "creative" } as const;
  const beta = { ...scope, environment: "beta" } as const;
  await Promise.all([
    importScope(scope),
    importScope(creative),
    importScope(beta),
  ]);

  const store = new SupportStore(db);
  const owned = await history(scope, 43);
  const surviving = await history(scope, 42);
  const otherServer = await history(creative, 42);
  const otherStage = await history(beta, 42);
  await db.supportSourceEvent.create({
    data: {
      key: sourceEventKey,
      caseNumber: owned.caseNumber,
      signature: "fixture",
      revision: 1,
    },
  });
  const access = {
    product: "tsmc",
    environment: scope.environment,
    channel: "minecraft",
    requesterId: `${scope.server}:${reporter}`,
    id: caseId(surviving.caseNumber),
  } as const;
  const publicBefore = await store.requesterGet(access);
  expect(publicBefore.messages.map(({ body }) => body)).toContain(erasedReply);
  const erase = {
    db,
    identity: credential(scope),
    request: { ...scope, playerId },
  };
  expect(await eraseTsmcHistory(erase)).toEqual({
    erasedCases: 1,
    erasedComments: 2,
    clearedClaims: 1,
    updatedEvidence: 1,
  });
  expect(
    await db.supportCase.count({ where: { number: owned.caseNumber } }),
  ).toBe(0);
  expect(
    await db.supportTsmcHistory.count({
      where: { ...scope, legacyNumber: owned.legacyNumber },
    }),
  ).toBe(0);
  expect(
    await db.supportSourceEvent.findUnique({ where: { key: sourceEventKey } }),
  ).toMatchObject({
    caseNumber: null,
    signature: null,
  });

  const expected = snapshotFor(scope);
  const [after, otherServerAfter, otherStageAfter] = await Promise.all([
    history(scope, 42),
    history(creative, 42),
    history(beta, 42),
  ]);
  expect(after.privateEvidence).toMatchObject({
    agentDecisions: expected.decisions.slice(0, 1),
    comments: expected.comments.filter(({ author }) => author !== playerId),
    ticket: { claimer: null },
  });
  expect(await store.requesterGet(access)).toEqual({
    ...publicBefore,
    messages: publicBefore.messages.filter(({ body }) => body !== erasedReply),
  });
  const survivingCase = await db.supportCase.findUniqueOrThrow({
    where: { number: surviving.caseNumber },
    include: { messages: true },
  });
  expect(survivingCase.owner).toBeNull();
  expect(
    survivingCase.messages
      .map(({ sequence }) => sequence)
      .toSorted((left, right) => left - right),
  ).toEqual([1, 2, 3]);
  expect(otherServerAfter.privateEvidence).toEqual(otherServer.privateEvidence);
  expect(otherStageAfter.privateEvidence).toEqual(otherStage.privateEvidence);
  expect(await importScope(scope)).toMatchObject({ replayed: true });
  expect(await eraseTsmcHistory(erase)).toEqual({
    erasedCases: 0,
    erasedComments: 0,
    clearedClaims: 0,
    updatedEvidence: 0,
  });
});

type FixtureOperation = "import" | "intake" | "erase" | "staff";
type FixtureRpc = (
  procedure: string,
  operation: FixtureOperation,
  input: unknown,
  query?: boolean,
) => Promise<Response>;

async function expectScopedStaffHistory(
  rpc: FixtureRpc,
  target: TsmcHistoryScope,
  requesterRead: unknown,
) {
  const staffRequest = { ...target, view: "ticket", ticketNumber: 42 };
  const deniedStaff = await Promise.all([
    rpc("tsmcStaffRead", "intake", staffRequest, true),
    rpc(
      "tsmcStaffRead",
      "staff",
      { ...staffRequest, server: "another-server" },
      true,
    ),
    rpc(
      "tsmcStaffRead",
      "staff",
      { ...staffRequest, environment: "prod" },
      true,
    ),
    rpc("get", "staff", requesterRead, true),
  ]);
  expect(deniedStaff.map(({ status }) => status)).toEqual([403, 403, 403, 403]);
  const staff = await rpc("tsmcStaffRead", "staff", staffRequest, true);
  expect(await staff.json()).toMatchObject({
    result: {
      data: {
        ticket: {
          ticket: { id: 42, reporter, status: "resolved" },
          messages: expect.arrayContaining([
            expect.objectContaining({
              body: "Private note",
              staffOnly: true,
              authorId: reporter,
            }),
            expect.objectContaining({
              body: "An extra detail",
              staffOnly: false,
            }),
          ]),
        },
      },
    },
  });
  const queue = await rpc(
    "tsmcStaffRead",
    "staff",
    { ...target, view: "queue" },
    true,
  );
  expect(await queue.json()).toMatchObject({
    result: {
      data: { tickets: [{ ticket: { id: 42 } }, { ticket: { id: 43 } }] },
    },
  });
}

async function expectScopedStaffWrites(
  rpc: FixtureRpc,
  target: TsmcHistoryScope,
  id: string,
  expectedRevision: number,
) {
  const base = { ...target, id, ticketNumber: 42, expectedRevision };
  const handling = {
    ...base,
    requestId: crypto.randomUUID(),
    change: {
      type: "handling",
      status: "claimed",
      claimer: playerId,
      priority: "urgent",
    },
  };
  const denied = await Promise.all([
    rpc("tsmcStaffWrite", "intake", handling),
    rpc("tsmcStaffWrite", "staff", { ...handling, server: "another-server" }),
    rpc("tsmcStaffWrite", "staff", { ...handling, ticketNumber: 43 }),
  ]);
  expect(denied.map(({ status }) => status)).toEqual([403, 403, 404]);
  const claimed = await rpc("tsmcStaffWrite", "staff", handling);
  const claimedBody: unknown = await claimed.json();
  expect(claimedBody).toMatchObject({
    result: { data: { id, revision: expectedRevision + 1 } },
  });
  const replay = await rpc("tsmcStaffWrite", "staff", handling);
  expect(await replay.json()).toEqual(claimedBody);
  const stale = await rpc("tsmcStaffWrite", "staff", {
    ...handling,
    requestId: crypto.randomUUID(),
  });
  expect(stale.status).toBe(409);
  const triaged = await rpc("tsmcStaffWrite", "staff", {
    ...base,
    expectedRevision: expectedRevision + 1,
    requestId: crypto.randomUUID(),
    change: {
      type: "triage",
      priority: "urgent",
      duplicateNumbers: [43],
      evidence: "Private evidence",
      draftReply: "Draft for review",
      atMillis: happenedAt + 1000,
    },
  });
  expect(triaged.status).toBe(200);
  const note = await rpc("tsmcStaffWrite", "staff", {
    ...base,
    expectedRevision: expectedRevision + 2,
    requestId: crypto.randomUUID(),
    change: {
      type: "comment",
      authorId: playerId,
      author: "Fixture staff",
      staffOnly: true,
      body: "New private note",
      atMillis: happenedAt + 1001,
    },
  });
  expect(note.status).toBe(200);
  const paused = await rpc("tsmcStaffWrite", "staff", {
    ...base,
    expectedRevision: expectedRevision + 3,
    requestId: crypto.randomUUID(),
    change: {
      type: "comment",
      authorId: playerId,
      author: "Fixture staff",
      staffOnly: false,
      body: "Paused reply",
      atMillis: happenedAt + 1002,
    },
  });
  expect(paused.status).toBe(503);
  const staff = await rpc(
    "tsmcStaffRead",
    "staff",
    { ...target, view: "ticket", ticketNumber: 42 },
    true,
  );
  expect(await staff.json()).toMatchObject({
    result: {
      data: {
        ticket: {
          staffStatus: "claimed",
          duplicateNumbers: [43],
          triage: { evidence: "Private evidence" },
          support: {
            owner: playerId,
            state: "investigating",
            priority: "high",
          },
          messages: expect.arrayContaining([
            expect.objectContaining({
              body: "New private note",
              staffOnly: true,
            }),
          ]),
        },
      },
    },
  });
}

async function expectNativeFiling(rpc: FixtureRpc, target: TsmcHistoryScope) {
  const reserved = {
    ...target,
    reporter: playerId,
    requester: "Fixture requester",
    category: "grief",
    summary: "A native Minecraft ticket",
    ticketNumber: 77,
    createdMillis: happenedAt + 1500,
  };
  const denied = await rpc("tsmcNativeIntake", "staff", reserved);
  expect(denied.status).toBe(403);
  const duplicate = await rpc("tsmcNativeIntake", "intake", {
    ...reserved,
    ticketNumber: 42,
  });
  expect(duplicate.status).toBe(409);
  const filed = await rpc("tsmcNativeIntake", "intake", reserved);
  expect(filed.status).toBe(200);
  const receipt: unknown = await filed.json();
  const replay = await rpc("tsmcNativeIntake", "intake", reserved);
  expect(await replay.json()).toEqual(receipt);
  const viewed = await rpc(
    "tsmcStaffRead",
    "staff",
    {
      ...target,
      view: "ticket",
      ticketNumber: 77,
    },
    true,
  );
  expect(await viewed.json()).toMatchObject({
    result: {
      data: {
        ticket: {
          ticket: { id: 77, reporter: playerId, summary: reserved.summary },
          staffStatus: "open",
        },
      },
    },
  });
  return reserved;
}

test("applies the configured stage and server grants from import to requester follow-up and reset", async () => {
  const target = { environment: "beta", server: "fixture-server" } as const;
  const source = snapshotFor(target);
  const { digest } = inspectTsmcHistory(source);
  const operations = ["import", "intake", "erase", "staff"] as const;
  const entries = operations.map((operation) => ({
    id: `fixture-${operation}`,
    token: crypto.randomUUID(),
    grants: [{ ...target, product: "tsmc", channel: "minecraft", operation }],
  }));
  const credentials = machineCredentials(
    loadBootstrap({
      DATABASE_URL: "postgresql://localhost/unused",
      SUPPORT_ADAPTER_CREDENTIALS: JSON.stringify(entries),
    }),
  );
  const app = createApp({
    store: new SupportStore(db),
    credentials,
    repliesEnabled: () => Promise.resolve(false),
  });
  function rpc(
    procedure: string,
    operation: FixtureOperation,
    input: unknown,
    query = false,
  ) {
    const entry = entries.find(({ id }) => id === `fixture-${operation}`);
    if (entry === undefined) throw new Error("Missing fixture credential");
    const headers = {
      Authorization: `Bearer ${entry.token}`,
      "Content-Type": "application/json",
    };
    const encoded = JSON.stringify(input);
    const url = `http://localhost/trpc/adapters.${procedure}`;
    return app.fetch(
      new Request(query ? `${url}?input=${encodeURIComponent(encoded)}` : url, {
        headers,
        ...(query ? {} : { method: "POST", body: encoded }),
      }),
      "127.0.0.1",
    );
  }

  const importRequest = { snapshot: source, expectedDigest: digest };
  const channel = {
    product: "tsmc",
    channel: "minecraft",
    environment: target.environment,
  };
  const newEventId = `${target.server}:ticket:${crypto.randomUUID()}`;
  const newTicket = {
    ...channel,
    requesterId: `${target.server}:${playerId}`,
    requester: "Fixture player",
    title: "New Minecraft ticket",
    body: "A new ticket filed after the import",
    eventId: newEventId,
    conversationId: `tsmc:${newEventId}`,
    context: { server: target.server },
  };
  const premature = await rpc("ingest", "intake", newTicket);
  expect(premature.status).toBe(409);
  const deniedImport = await rpc("tsmcImport", "intake", importRequest);
  expect(deniedImport.status).toBe(403);
  const imported = await rpc("tsmcImport", "import", importRequest);
  expect(imported.status).toBe(200);
  const legacy = await history(target, 42);
  const importedCase = await db.supportCase.findUniqueOrThrow({
    where: { number: legacy.caseNumber },
  });
  expect(await imported.json()).toMatchObject({
    result: {
      data: {
        ...target,
        digest,
        ticketCount: 2,
        links: [
          {
            legacyNumber: 42,
            createdMillis: happenedAt,
            caseId: caseId(legacy.caseNumber),
          },
          { legacyNumber: 43, createdMillis: happenedAt },
        ],
      },
    },
  });

  const filed = await rpc("ingest", "intake", newTicket);
  expect(filed.status).toBe(200);
  const newCase = await db.supportCase.findUniqueOrThrow({
    where: {
      product_environment_channel_conversationId: {
        ...channel,
        conversationId: newTicket.conversationId,
      },
    },
  });
  const requester = { ...channel, requesterId: `${target.server}:${reporter}` };
  const read = { ...requester, id: caseId(legacy.caseNumber) };
  const wrongServer = { ...read, requesterId: `another-server:${reporter}` };
  const wrongStage = { ...read, environment: "prod" };
  const deniedReads = await Promise.all([
    rpc("get", "intake", wrongServer, true),
    rpc("get", "intake", wrongStage, true),
    rpc("get", "import", read, true),
  ]);
  expect(deniedReads.map(({ status }) => status)).toEqual([403, 403, 403]);
  const followUp = {
    ...requester,
    context: {},
    requester: "Fixture player",
    title: "Minecraft ticket update",
    body: "An extra detail",
    caseId: read.id,
    conversationId: importedCase.conversationId,
    eventId: `${target.server}:comment:${crypto.randomUUID()}`,
  };
  const wrongEvent = await rpc("ingest", "intake", {
    ...followUp,
    eventId: `another-server:comment:${crypto.randomUUID()}`,
  });
  expect(wrongEvent.status).toBe(400);
  const accepted = await rpc("ingest", "intake", followUp);
  expect(accepted.status).toBe(200);
  await expectScopedStaffHistory(rpc, target, read);
  await expectScopedStaffWrites(
    rpc,
    target,
    read.id,
    importedCase.revision + 1,
  );
  const reserved = await expectNativeFiling(rpc, target);
  const fresh = await rpc("get", "intake", read, true);
  expect(await fresh.json()).toMatchObject({
    result: {
      data: {
        messages: [
          { body: "My base is missing blocks" },
          { body: "Still happening" },
          { body: erasedReply },
          { body: "An extra detail" },
        ],
      },
    },
  });

  const erase = { ...target, playerId };
  await db.supportCase.update({
    where: { number: legacy.caseNumber },
    data: { owner: "newer-support-operator" },
  });
  const deniedErase = await rpc("tsmcErase", "intake", erase);
  expect(deniedErase.status).toBe(403);
  const result = await rpc("tsmcErase", "erase", erase);
  expect(await result.json()).toMatchObject({
    result: {
      data: {
        erasedCases: 3,
        erasedComments: 3,
        clearedClaims: 1,
        updatedEvidence: 1,
      },
    },
  });
  const reconciled = await db.supportCase.findUniqueOrThrow({
    where: { number: legacy.caseNumber },
  });
  expect(reconciled.owner).toBe("newer-support-operator");
  expect(
    await db.supportCase.findUnique({ where: { number: newCase.number } }),
  ).toBeNull();
  const replay = await rpc("ingest", "intake", newTicket);
  expect(await replay.json()).toMatchObject({
    result: { data: { deleted: true } },
  });
  const nativeReplay = await rpc("tsmcNativeIntake", "intake", reserved);
  expect(await nativeReplay.json()).toMatchObject({
    result: { data: { deleted: true } },
  });
});
