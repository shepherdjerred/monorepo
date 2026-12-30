import path from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { caseId } from "@shepherdjerred/ops-model/support/contract.ts";
import { createMigratedTestDatabase } from "@shepherdjerred/test-postgres";
import { afterAll, beforeAll, expect, test } from "vitest";
import { PrismaClient } from "#prisma/client.ts";
import { SupportStore } from "./index.ts";
import {
  eraseTsmcHistory,
  importTsmcHistory,
  inspectTsmcHistory,
} from "./tsmc-history.ts";
import {
  tsmcHistoryScope,
  type TsmcHistoryScope,
} from "./tsmc-migration-access.ts";
import type { TsmcSnapshot } from "./tsmc-snapshot.ts";

const playerId = "a9106101-d518-4479-bd1c-68c126c120ad";
const reporter = "2ded5b59-dd33-4690-bd4b-5c1c077cd87e";
const happenedAt = 1_760_000_000_135;
const scope = { environment: "prod", server: "survival" } as const;
const sourceEventKey = "tsmc:fixture:requester";

let db: PrismaClient;
let drop: (() => Promise<void>) | undefined;

beforeAll(async () => {
  const database = await createMigratedTestDatabase({
    prefix: "support",
    packageRoot: path.resolve(import.meta.dirname, "../.."),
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
    claimer: null,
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

function history(target: TsmcHistoryScope, legacyNumber: number) {
  return db.supportTsmcHistory.findFirstOrThrow({
    where: { ...target, legacyNumber },
  });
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

test("erases linked decisions on another player's case without changing public history", async () => {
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
  const erase = {
    db,
    identity: credential(scope),
    request: { ...scope, playerId },
  };
  expect(await eraseTsmcHistory(erase)).toEqual({
    erasedCases: 1,
    updatedEvidence: 1,
  });
  expect(
    await db.supportCase.count({ where: { number: owned.caseNumber } }),
  ).toBe(0);
  expect(
    await db.supportTsmcHistory.count({
      where: { caseNumber: owned.caseNumber },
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
    comments: expected.comments,
  });
  expect(await store.requesterGet(access)).toEqual(publicBefore);
  expect(otherServerAfter.privateEvidence).toEqual(otherServer.privateEvidence);
  expect(otherStageAfter.privateEvidence).toEqual(otherStage.privateEvidence);
  expect(await importScope(scope)).toMatchObject({ replayed: true });
  expect(await eraseTsmcHistory(erase)).toEqual({
    erasedCases: 0,
    updatedEvidence: 0,
  });
});
