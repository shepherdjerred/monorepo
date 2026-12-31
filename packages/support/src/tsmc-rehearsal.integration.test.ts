import { Database } from "bun:sqlite";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import type { ConsoleIdentity } from "@shepherdjerred/console-server";
import { caseId } from "@shepherdjerred/ops-model/support/contract.ts";
import { createMigratedTestDatabase } from "@shepherdjerred/test-postgres";
import { afterAll, beforeAll, expect, test } from "vitest";
import { PrismaClient } from "#prisma/client.ts";
import { createApp } from "./server.ts";
import { SupportStore } from "./store/index.ts";
import { prepareTsmcCases } from "./store/tsmc-cases.ts";
import { importTsmcHistory, inspectTsmcHistory } from "./store/tsmc-history.ts";
import { tsmcHistoryScope } from "@shepherdjerred/ops-model/support/tsmc.ts";
import { readTsmcHistory, type TsmcSnapshot } from "./store/tsmc-snapshot.ts";

const packageRoot = path.resolve(import.meta.dirname, "..");
const modules = path.resolve(packageRoot, "../the-storm/plugin/modules");
const scope = { environment: "prod", server: "survival" } as const;
const requester = "d217996c-1661-4a38-82fd-c188139957f4";
const staff = "3c91ab12-d438-4627-83c9-86d2cd805080";
const systemReporter = "13b3a4ff-6627-36ef-a8de-ace4c970cd23";
const createdMs = 1_760_000_000_123;
const updatedMs = 1_760_000_010_567;
const legacyId = "82e82e52-8af9-3f4b-a0e8-bd085bb1885e";
const agentReply = `Flag reviewed for ${staff} and ${requester.replaceAll("-", "")}`;
const visibleAgentReply = "Flag reviewed for Unknown player and Unknown player";
const identity: ConsoleIdentity = {
  kind: "machine",
  id: "tsmc-survival-migration-test",
  scopes: [tsmcHistoryScope(scope)],
};

let directory: string | undefined;
let drop: (() => Promise<void>) | undefined;
let db: PrismaClient;
let snapshot: TsmcSnapshot;

async function syntheticSqlite(file: string) {
  using sqlite = new Database(file);
  const migrations = {
    tickets: ["V1__tickets.sql", "V2__server.sql"],
    agent: ["V1__agent.sql", "V2__review.sql", "V3__server.sql"],
  };
  for (const [moduleName, files] of Object.entries(migrations)) {
    for (const sql of files) {
      const source = path.join(
        modules,
        moduleName,
        "src/main/resources/db/migration",
        moduleName,
        sql,
      );
      sqlite.run(await Bun.file(source).text());
    }
  }
  sqlite.run(
    `INSERT INTO ticket
     (id, reporter, category, status, priority, summary, world, x, y, z,
      created_ms, updated_ms, claimer, server) VALUES
     (42, ?, 'grief', 'claimed', 'urgent', 'Missing blocks', 'world', 4, 70, -9, ?, ?, ?, 'survival'),
     (43, ?, 'cheat', 'resolved', 'normal', 'Automated observation', NULL, NULL, NULL, NULL, ?, ?, NULL, 'survival'),
     (44, ?, 'feedback', 'open', 'low', 'Other server', NULL, NULL, NULL, NULL, ?, ?, NULL, 'creative')`,
    [
      requester,
      createdMs,
      updatedMs,
      staff,
      systemReporter,
      createdMs,
      updatedMs,
      requester,
      createdMs,
      updatedMs,
    ],
  );
  sqlite.run(
    `INSERT INTO ticket_comment (id, ticket_id, author, staff_only, body, at_ms) VALUES
     (71, 42, ?, 0, 'I found another missing block', ?),
     (72, 42, ?, 1, 'Private moderation note', ?),
     (73, 42, ?, 0, 'Staff checked the area', ?),
     (74, 43, ?, 0, 'Automated ticket discussion', ?),
     (75, 44, ?, 0, 'Other server note', ?),
     (76, 42, ?, 0, ?, ?)`,
    [
      requester,
      createdMs + 104,
      staff,
      createdMs + 205,
      staff,
      updatedMs - 1,
      staff,
      updatedMs,
      staff,
      updatedMs,
      systemReporter,
      agentReply,
      updatedMs,
    ],
  );
  sqlite.run(
    "INSERT INTO ticket_triage VALUES (42, 'urgent', 'Private evidence', 'Unsent draft', ?)",
    [createdMs + 300],
  );
  sqlite.run("INSERT INTO ticket_triage_duplicate VALUES (42, 43)");
  sqlite.run(
    `INSERT INTO agent_decision
     (id, at_ms, player, offense, ticket_id, classification, confidence, model, action,
      shadow, ladder_step, cost_micros, note, overturned_by, overturned_ms, sampled,
      endorsed_by, endorsed_ms, server)
     VALUES (91, ?, ?, 'grief', 42, 'moderate', 0.8, 'fixture', 'review',
             1, 2, 500, 'Prior agent decision', NULL, NULL, 1, ?, ?, 'survival'),
            (92, ?, ?, 'grief', NULL, 'moderate', 0.8, 'fixture', 'review',
             1, 2, 500, 'Unrelated decision', NULL, NULL, 0, NULL, NULL, 'survival'),
            (93, ?, ?, 'grief', 44, 'moderate', 0.8, 'fixture', 'review',
             1, 2, 500, 'Other server decision', NULL, NULL, 0, NULL, NULL, 'creative')`,
    [
      createdMs + 500,
      requester,
      staff,
      updatedMs,
      createdMs,
      requester,
      createdMs,
      requester,
    ],
  );
}

beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "support-tsmc-rehearsal-"));
  const file = path.join(directory, "legacy.sqlite");
  await syntheticSqlite(file);
  const before = await Bun.file(file).bytes();
  snapshot = readTsmcHistory(file, scope);
  expect(await Bun.file(file).bytes()).toEqual(before);

  const database = await createMigratedTestDatabase({
    prefix: "support",
    packageRoot,
    packageName: "Support",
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
    if (directory !== undefined) await rm(directory, { recursive: true });
  }
});

test("reads only the selected server and generates the Java legacy alias", () => {
  expect(snapshot.tickets.map(({ id }) => id)).toEqual([42, 43]);
  expect(snapshot.comments.map(({ id }) => id)).toEqual([71, 72, 73, 74, 76]);
  expect(snapshot.decisions.map(({ id }) => id)).toEqual([91]);
  const aliases = prepareTsmcCases(snapshot);
  expect(
    aliases.find(({ history }) => history.legacyNumber === 42n)?.history
      .privateEvidence.submissionId,
  ).toBe(legacyId);
  for (const changed of [
    { created_ms: createdMs + 1 },
    { server: "creative" },
  ]) {
    const changedTickets = snapshot.tickets.map((ticket) => ({
      ...ticket,
      ...changed,
    }));
    const changedAliases = prepareTsmcCases({
      ...snapshot,
      tickets: changedTickets,
    });
    expect(
      changedAliases.map(({ history }) => history.privateEvidence.submissionId),
    ).not.toContain(legacyId);
  }
});

test("rejects cross-server, cross-stage and normal channel credentials", async () => {
  const { digest } = inspectTsmcHistory(snapshot);
  const scopes = [
    tsmcHistoryScope({ ...scope, server: "creative" }),
    tsmcHistoryScope({ ...scope, environment: "beta" }),
    "support:adapter:tsmc:prod:minecraft",
  ];
  for (const grant of scopes) {
    await expect(
      importTsmcHistory({
        db,
        snapshot,
        expectedDigest: digest,
        identity: { ...identity, scopes: [grant] },
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  }
  await expect(
    importTsmcHistory({
      db,
      snapshot,
      expectedDigest: "different review",
      identity,
    }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await db.supportTsmcImportReceipt.count()).toBe(0);
});

test("rejects stale agent evidence after a legacy ticket number was reused", () => {
  const stale = {
    ...snapshot,
    decisions: snapshot.decisions.map((decision) => ({
      ...decision,
      at_ms: createdMs - 1,
    })),
  };
  expect(() => inspectTsmcHistory(stale)).toThrow(
    "inconsistent ticket ownership",
  );
});

test("replays concurrently and preserves exact history without creating deliveries", async () => {
  const { digest, ticketCount } = inspectTsmcHistory(snapshot);
  const load = { db, snapshot, expectedDigest: digest, identity };
  const first = await Promise.all([
    importTsmcHistory(load),
    importTsmcHistory(load),
  ]);
  expect(ticketCount).toBe(2);
  expect(first.map(({ replayed }) => replayed)).toEqual(
    expect.arrayContaining([false, true]),
  );
  expect(first.at(0)?.links).toEqual(first.at(1)?.links);
  expect(await db.supportTsmcImportReceipt.count()).toBe(1);
  expect(await db.supportDelivery.count()).toBe(0);
  expect(await db.supportDraft.count()).toBe(0);

  const row = await db.supportCase.findFirstOrThrow({
    where: { conversationId: `tsmc:survival:ticket:${legacyId}` },
    include: {
      messages: { orderBy: { sequence: "asc" } },
      tsmcHistory: true,
      events: true,
    },
  });
  expect(first.at(0)?.links).toContainEqual({
    legacyNumber: 42,
    createdMillis: createdMs,
    submissionId: legacyId,
    caseId: caseId(row.number),
  });
  expect(row).toMatchObject({
    requesterId: `survival:${requester}`,
    createdAt: new Date(createdMs),
    updatedAt: new Date(updatedMs),
    state: "investigating",
    priority: "high",
    owner: staff,
    revision: 5,
    lastInboundRevision: 2,
    context: {
      server: "survival",
      category: "grief",
      ticketNumber: "42",
      location: "world 4 70 -9",
    },
    tsmcHistory: {
      legacyNumber: 42n,
      legacyCreatedAt: new Date(createdMs),
      privateEvidence: {
        comments: expect.arrayContaining([
          {
            id: 76,
            ticket_id: 42,
            author: systemReporter,
            staff_only: 0,
            body: agentReply,
            at_ms: updatedMs,
            sequence: 5,
          },
        ]),
        triages: [
          { evidence: "Private evidence", draft_reply: "Unsent draft" },
        ],
        duplicateLinks: [{ duplicate_id: 43 }],
        agentDecisions: [
          {
            id: 91,
            note: "Prior agent decision",
            endorsed_by: staff,
            endorsed_ms: updatedMs,
          },
        ],
      },
    },
    events: [
      {
        createdAt: new Date(createdMs),
        actor: "migration:tsmc:tsmc-survival-migration-test",
      },
    ],
  });
  expect(
    row.messages.map(({ kind, body, createdAt }) => [
      kind,
      body,
      createdAt.getTime(),
    ]),
  ).toEqual([
    ["inbound", "Missing blocks", createdMs],
    ["inbound", "I found another missing block", createdMs + 104],
    ["note", "Private moderation note", createdMs + 205],
    ["reply", "Staff checked the area", updatedMs - 1],
    ["reply", visibleAgentReply, updatedMs],
  ]);

  const store = new SupportStore(db);
  const requesterScope = {
    product: "tsmc",
    environment: "prod",
    channel: "minecraft",
    requesterId: `survival:${requester}`,
    id: caseId(row.number),
  } as const;
  const history = await store.requesterGet(requesterScope);
  expect(history.messages.map(({ body }) => body)).toEqual([
    "Missing blocks",
    "I found another missing block",
    "Staff checked the area",
    visibleAgentReply,
  ]);
  expect(history.messages.map(({ author }) => author)).toEqual([
    "Reporter",
    "Reporter",
    "Staff",
    "The Storm",
  ]);
  await expect(
    store.requesterGet({
      ...requesterScope,
      requesterId: `creative:${requester}`,
    }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  const system = await db.supportCase.findFirstOrThrow({
    where: { requester: "The Storm" },
    include: { messages: true },
  });
  expect(system.requesterId).toBeNull();
  expect(system.messages.map(({ kind }) => kind)).toEqual(["note", "note"]);
  await expect(
    store.requesterGet({
      ...requesterScope,
      id: caseId(system.number),
      requesterId: `survival:${systemReporter}`,
    }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });

  const modified = { ...snapshot, comments: snapshot.comments.slice(0, -1) };
  await expect(
    importTsmcHistory({
      ...load,
      snapshot: modified,
      expectedDigest: inspectTsmcHistory(modified).digest,
    }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await store.deleteCase(
    { role: "operator", id: "fixture-operator" },
    {
      id: requesterScope.id,
      expectedRevision: row.revision,
      requestId: crypto.randomUUID(),
    },
  );
  expect(
    await db.supportTsmcHistory.count({ where: { legacyNumber: 42n } }),
  ).toBe(0);
  expect(await importTsmcHistory(load)).toMatchObject({
    digest,
    ticketCount,
    replayed: true,
    links: [{ legacyNumber: 43 }],
  });
  expect(await db.supportCase.count({ where: { number: row.number } })).toBe(0);
});

test("rolls back an entire server snapshot when a canonical case already exists", async () => {
  const environment = "beta";
  const beta = { ...snapshot, environment } as const;
  const overlapping = beta.tickets.find(({ id }) => id === 43);
  if (overlapping === undefined)
    throw new Error("Missing overlapping ticket fixture");
  const prepared = prepareTsmcCases(beta).find(
    ({ history }) => history.legacyNumber === BigInt(overlapping.id),
  );
  if (prepared === undefined) throw new Error("Missing prepared fixture");
  const { conversationId } = prepared.case;
  await db.supportCase.create({
    data: {
      product: "tsmc",
      environment,
      channel: "minecraft",
      conversationId,
      requester: "Fixture",
      state: "needs-reply",
      title: "Previously created fixture",
      context: {},
      kind: "question",
    },
  });
  await expect(
    importTsmcHistory({
      db,
      snapshot: beta,
      expectedDigest: inspectTsmcHistory(beta).digest,
      identity: { ...identity, scopes: [tsmcHistoryScope(beta)] },
    }),
  ).rejects.toMatchObject({
    code: "CONFLICT",
    message: "TSMC history overlaps a Support case",
  });
  expect(await db.supportCase.count({ where: { environment } })).toBe(1);
  expect(await db.supportTsmcHistory.count({ where: { environment } })).toBe(0);
  expect(
    await db.supportTsmcImportReceipt.count({ where: { environment } }),
  ).toBe(0);
});

test("runs preview and reviewed import through the staged operator tool", async () => {
  if (directory === undefined) throw new Error("Missing staged fixture");
  const file = path.join(directory, "legacy.sqlite");
  const receipt = path.join(directory, "staged-receipt.json");
  const target = { ...scope, server: "creative" };
  const run = "c9643238-7072-467b-9d47-911ed672a5aa";
  {
    using sqlite = new Database(file);
    sqlite.run(
      "CREATE TABLE ticket_export_fence (server TEXT PRIMARY KEY, run_id TEXT NOT NULL)",
    );
    sqlite.run("INSERT INTO ticket_export_fence VALUES (?, ?)", [
      target.server,
      run,
    ]);
  }
  const before = await Bun.file(file).bytes();
  const source = readTsmcHistory(file, target, run);
  expect(() =>
    readTsmcHistory(file, target, "bb9fd51f-f40e-44fa-996b-fe32ecacb7e7"),
  ).toThrow("SQLite snapshot belongs to a different ticket export fence");
  const { digest } = inspectTsmcHistory(source);
  const token = crypto.randomUUID();
  const setup = {
    cwd: packageRoot,
    env: { TSMC_SUPPORT_IMPORT_TOKEN: token },
  };
  const command = [process.execPath, "run", "migrate:tsmc"];
  const invocation = [target.environment, target.server, file];
  const inspect = Bun.spawn([...command, "inspect", ...invocation, run], {
    ...setup,
    windowsHide: true,
  });
  expect(await inspect.exited).toBe(0);
  const summary: unknown = await new Response(inspect.stdout).json();
  expect(summary).toMatchObject({
    digest,
    exportFenceRun: run,
    ticketCount: 1,
    linkedDecisions: 1,
  });
  const app = createApp({
    store: new SupportStore(db),
    hostname: "127.0.0.1",
    port: 0,
    credentials: [{ ...identity, token, scopes: [tsmcHistoryScope(target)] }],
  });
  const listener = app.start({ handleSignals: false });
  try {
    const apply = Bun.spawn(
      [
        ...command,
        "import",
        ...invocation,
        digest,
        listener.url.origin,
        receipt,
        run,
      ],
      { ...setup, windowsHide: true },
    );
    expect(await apply.exited).toBe(0);
    const imported: unknown = await Bun.file(receipt).json();
    expect(imported).toMatchObject({
      exportFenceRun: run,
      result: { data: { ...target, digest, links: [{ legacyNumber: 44 }] } },
    });
    const metadata = await stat(receipt);
    expect(metadata.mode & 0o777).toBe(0o600);
    expect(await Bun.file(file).bytes()).toEqual(before);
  } finally {
    await app.stop();
  }
});
