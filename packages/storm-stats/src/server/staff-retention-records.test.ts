import { Database } from "bun:sqlite";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  StaffRetentionPageSchema,
  type StaffRetentionMode,
  type StaffRetentionPage,
} from "@shepherdjerred/storm-stats/shared/staff-retention.ts";
import type { IngestEventSchema } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import type { z } from "zod";
import {
  createIngestApp,
  createStaffApp,
} from "@shepherdjerred/storm-stats/server/app.ts";
import { ingestBatchInTransaction } from "@shepherdjerred/storm-stats/server/ingest/batch.ts";
import {
  STAFF_RETENTION_DELETE_ROWS,
  runStaffRetentionPage,
  staffRetentionCutoffDay,
} from "./staff-records/records.ts";
import { SkinTextureService } from "@shepherdjerred/storm-stats/server/skin-textures.ts";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";

const NOW = new Date("2026-12-25T07:00:00.000Z");
const CUTOFF = "2026-11-25";
const TOKEN = "retention-test-token-0123456789";
const PLAYER_A = "00000000-0000-4000-8000-00000000000a";
const PLAYER_B = "00000000-0000-4000-8000-00000000000b";

let directory: string;
let file: string;
let store: StormStatsStore;
let db: Database;
let sequence: number;

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "storm-staff-records-"));
  file = path.join(directory, "stats.sqlite");
  store = StormStatsStore.open(file);
  db = new Database(file);
  sequence = 0;
});

afterEach(async () => {
  db.close();
  store.close();
  await rm(directory, { recursive: true, force: true });
});

function evidence(occurredAt: string, playerUuid = PLAYER_A) {
  sequence += 1;
  return {
    type: "staff_evidence" as const,
    sourceSequence: sequence,
    eventId: crypto.randomUUID(),
    occurredAt,
    playerUuid,
    playerName: "TestPlayer",
    source: "safety" as const,
    surface: "chat",
    audience: "staff",
    text: "Example",
    outcome: "allowed",
    details: "",
    objectRef: "example",
  };
}

function ban(occurredAt: string, playerUuid = PLAYER_A) {
  sequence += 1;
  return {
    type: "staff_moderation" as const,
    sourceSequence: sequence,
    eventId: crypto.randomUUID(),
    occurredAt,
    playerUuid,
    source: "essentials" as const,
    actorUuid: null,
    actorName: "Console",
    action: "ban",
    reason: "Example",
    expiresAt: null,
  };
}

function ingest(events: z.infer<typeof IngestEventSchema>[]): void {
  // The contract allows 200 events a batch.
  for (let start = 0; start < events.length; start += 200) {
    ingestBatchInTransaction(db, {
      schemaVersion: 3,
      batchId: crypto.randomUUID(),
      serverName: "The Storm",
      sentAt: NOW.toISOString(),
      events: events.slice(start, start + 200),
      playerSnapshots: [],
      serverSnapshot: null,
      domainSnapshots: null,
    });
  }
}

const times = () =>
  db
    .query<{ occurred_at: string }, []>(
      "SELECT occurred_at FROM staff_records ORDER BY occurred_at",
    )
    .all()
    .map((row) => row.occurred_at);

function otherTables(): Record<string, unknown[]> {
  const names = db
    .query<{ name: string }, []>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'staff_records' ORDER BY name",
    )
    .all();
  return Object.fromEntries(
    names.map(({ name }) => [name, db.query(`SELECT * FROM "${name}"`).all()]),
  );
}

function retentionApp(mode: () => StaffRetentionMode) {
  return createIngestApp({
    store,
    ingestToken: TOKEN,
    ingestEnabled: async () => true,
    staffRetentionMode: async () => mode(),
    now: () => NOW,
  });
}

function call(
  app: ReturnType<typeof retentionApp>,
  body: unknown,
  token = TOKEN,
) {
  return app.request("/api/v1/staff-records/retention", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

async function page(
  app: ReturnType<typeof retentionApp>,
  cutoffDay: string | null,
  cursor: string | null,
): Promise<StaffRetentionPage> {
  const response = await call(app, { cutoffDay, cursor });
  expect(response.status).toBe(200);
  return StaffRetentionPageSchema.parse(await response.json());
}

async function runAll(app: ReturnType<typeof retentionApp>) {
  const pages = [await page(app, null, null)];
  for (;;) {
    const last = pages.at(-1);
    if (typeof last?.nextCursor !== "string") return pages;
    pages.push(await page(app, last.cutoffDay, last.nextCursor));
  }
}

const sum = (
  pages: StaffRetentionPage[],
  key: "expired" | "kept" | "deleted",
) => pages.reduce((total, entry) => total + entry[key], 0);

const cursorText = (after: [string, string, number]) =>
  Buffer.from(JSON.stringify(after)).toString("base64url");

const chunkedEvidence = (occurredAt: string) => {
  const evidenceId = crypto.randomUUID();
  sequence += 1;
  const sourceSequence = sequence;
  return [0, 1].map((chunkIndex) => ({
    type: "staff_evidence_chunk" as const,
    eventId: crypto.randomUUID(),
    evidenceId,
    occurredAt,
    sourceSequence,
    playerUuid: PLAYER_A,
    chunkIndex,
    chunkCount: 2,
    data: Buffer.from("part").toString("base64"),
  }));
};

const chunkOwners = () =>
  db
    .query<{ id: string }, []>(
      "SELECT evidence_id AS id FROM staff_evidence_chunks",
    )
    .all()
    .map((row) => row.id);

test("the cutoff is midnight UTC 30 days ago, whatever the time of day", () => {
  expect(staffRetentionCutoffDay(new Date("2026-12-25T00:00:00.000Z"))).toBe(
    CUTOFF,
  );
  expect(staffRetentionCutoffDay(new Date("2026-12-25T23:59:59.999Z"))).toBe(
    CUTOFF,
  );
});

test("deletes the last instant before the cutoff and keeps the first one after", async () => {
  ingest([
    evidence("2026-11-24T23:59:59.999Z"),
    evidence("2026-11-25T00:00:00.000Z"),
  ]);
  const pages = await runAll(retentionApp(() => "delete"));
  expect(sum(pages, "deleted")).toBe(1);
  expect(times()).toEqual(["2026-11-25T00:00:00.000Z"]);
});

test("report mode counts and dates expired records but deletes nothing", async () => {
  ingest([
    evidence("2026-10-17T10:00:00.000Z"),
    evidence("2026-11-20T10:00:00.000Z", PLAYER_B),
    ban("2026-11-01T10:00:00.000Z"),
    evidence("2026-12-20T10:00:00.000Z"),
  ]);
  expect(await runAll(retentionApp(() => "report"))).toEqual([
    {
      mode: "report",
      cutoffDay: CUTOFF,
      expired: 2,
      kept: 1,
      deleted: 0,
      oldest: "2026-10-17T10:00:00.000Z",
      newest: "2026-11-20T10:00:00.000Z",
      nextCursor: null,
    },
  ]);
  expect(times()).toHaveLength(4);
});

test("off mode examines nothing", async () => {
  ingest([evidence("2026-10-17T10:00:00.000Z")]);
  const [only] = await runAll(retentionApp(() => "off"));
  expect(only).toMatchObject({ mode: "off", expired: 0, deleted: 0 });
  expect(times()).toHaveLength(1);
});

test("small pages reach every expired record, past kept bans and equal times", () => {
  const same = "2026-11-10T10:00:00.000Z";
  ingest([
    ...Array.from({ length: 7 }, () => evidence(same)),
    ...Array.from({ length: 5 }, () => ban("2026-11-09T10:00:00.000Z")),
    ...Array.from({ length: 4 }, () => evidence(same, PLAYER_B)),
    evidence("2026-12-01T10:00:00.000Z", PLAYER_B),
  ]);
  for (const mode of ["report", "delete"] as const) {
    let expired = 0;
    let after: [string, string, number] | null = null;
    for (;;) {
      const result = runStaffRetentionPage(db, {
        mode,
        cutoffDay: CUTOFF,
        after,
        limit: 2,
        onDelete: vi.fn(),
      });
      expect(result.expired + result.kept).toBeLessThanOrEqual(2);
      expired += result.expired;
      if (result.nextCursor === null) break;
      after = JSON.parse(
        Buffer.from(result.nextCursor, "base64url").toString("utf8"),
      );
    }
    expect(expired).toBe(11);
  }
  expect(times()).toEqual([
    ...Array.from({ length: 5 }, () => "2026-11-09T10:00:00.000Z"),
    "2026-12-01T10:00:00.000Z",
  ]);
});

test("a run restarted in the middle finishes, and running again deletes nothing", async () => {
  ingest(
    Array.from({ length: STAFF_RETENTION_DELETE_ROWS + 20 }, () =>
      evidence("2026-11-01T10:00:00.000Z"),
    ),
  );
  const app = retentionApp(() => "delete");
  const first = await page(app, null, null);
  expect(first.deleted).toBe(STAFF_RETENTION_DELETE_ROWS);
  // The caller lost its place, so it starts over without a cursor.
  expect(sum(await runAll(app), "deleted")).toBe(20);
  expect(sum(await runAll(app), "deleted")).toBe(0);
  expect(times()).toEqual([]);
});

test("deleting leaves every other table exactly as it was", async () => {
  ingest([
    evidence("2026-11-01T10:00:00.000Z"),
    ban("2026-11-01T10:00:00.000Z"),
  ]);
  const before = otherTables();
  await runAll(retentionApp(() => "delete"));
  expect(times()).toHaveLength(1);
  expect(otherTables()).toEqual(before);
});

test("events are accepted between pages, and an expired one sent again stays gone", async () => {
  const old = Array.from({ length: STAFF_RETENTION_DELETE_ROWS + 1 }, () =>
    evidence("2026-11-01T10:00:00.000Z"),
  );
  ingest(old);
  const app = retentionApp(() => "delete");
  const first = await page(app, null, null);
  const fresh = evidence("2026-12-25T06:00:00.000Z");
  expect(
    store.ingestBatch({
      schemaVersion: 3,
      batchId: crypto.randomUUID(),
      serverName: "The Storm",
      sentAt: NOW.toISOString(),
      events: [fresh, ...old.slice(0, 1)],
      playerSnapshots: [],
      serverSnapshot: null,
      domainSnapshots: null,
    }),
  ).toMatchObject({ acceptedEvents: 1, duplicateEvents: 1 });
  await page(app, first.cutoffDay, first.nextCursor);
  expect(times()).toEqual([fresh.occurredAt]);
});

test("switching the flag to report stops deletion at the next page", async () => {
  ingest(
    Array.from({ length: STAFF_RETENTION_DELETE_ROWS + 5 }, () =>
      evidence("2026-11-01T10:00:00.000Z"),
    ),
  );
  let mode: StaffRetentionMode = "delete";
  const app = retentionApp(() => mode);
  const first = await page(app, null, null);
  mode = "report";
  const second = await page(app, first.cutoffDay, first.nextCursor);
  expect(second).toMatchObject({ expired: 5, deleted: 0 });
  expect(times()).toHaveLength(5);
});

test("the endpoint refuses bad tokens, recent cutoffs and foreign cursors", async () => {
  ingest([evidence("2026-11-25T10:00:00.000Z")]);
  const app = retentionApp(() => "delete");
  const statuses = await Promise.all([
    call(
      app,
      { cutoffDay: null, cursor: null },
      "wrong-token-0123456789abcdef",
    ),
    call(app, { cutoffDay: "2026-11-26", cursor: null }),
    call(app, { cutoffDay: null, cursor: "not-a-cursor" }),
    call(app, { cutoffDay: null }),
  ]);
  expect(statuses.map((response) => response.status)).toEqual([
    401, 400, 400, 400,
  ]);
  expect(times()).toHaveLength(1);
});

test("a cursor from beyond the cutoff can't reach records that are still kept", async () => {
  ingest([
    evidence("2026-11-01T10:00:00.000Z"),
    evidence("2026-12-01T10:00:00.000Z"),
    evidence("2026-12-24T10:00:00.000Z"),
  ]);
  const app = retentionApp(() => "delete");
  // Equal to a kept record's time, then later than every record.
  for (const time of ["2026-12-01T10:00:00.000Z", "9999"])
    await page(app, CUTOFF, cursorText([PLAYER_A, time, 0]));
  expect(times()).toEqual([
    "2026-12-01T10:00:00.000Z",
    "2026-12-24T10:00:00.000Z",
  ]);
});

test("a chunked record's parts go with it, and other records' parts stay", async () => {
  const old = chunkedEvidence("2026-11-01T10:00:00.000Z");
  const recent = chunkedEvidence("2026-12-20T10:00:00.000Z");
  ingest([...old, ...recent]);
  await runAll(retentionApp(() => "report"));
  expect(chunkOwners()).toHaveLength(4);
  expect(sum(await runAll(retentionApp(() => "delete")), "deleted")).toBe(1);
  expect(chunkOwners()).toEqual(recent.map((chunk) => chunk.evidenceId));
  expect(times()).toEqual(["2026-12-20T10:00:00.000Z"]);
});

test("an expired record says so; an unknown one is still not found", async () => {
  const old = evidence("2026-11-01T10:00:00.000Z");
  const recent = evidence("2026-12-20T10:00:00.000Z");
  ingest([old, recent]);
  await runAll(retentionApp(() => "delete"));
  const staff = createStaffApp({
    store,
    skinTextures: new SkinTextureService({
      storage: store,
      port: { fetchTexture: async () => ({ kind: "not_found" }) },
    }),
    publicEnabled: async () => true,
    now: () => NOW,
  });
  const get = async (id: string, part = 0) => {
    const response = await staff.request(
      `/api/staff/evidence/${id}/chunks/${String(part)}`,
    );
    const body: unknown = await response.json();
    return { status: response.status, body };
  };
  expect(await get(old.eventId)).toMatchObject({
    status: 200,
    body: { expired: true, retentionDays: 30 },
  });
  expect(await get(recent.eventId)).toMatchObject({
    status: 200,
    body: { index: 0, count: 1 },
  });
  expect(await get(recent.eventId, 99)).toMatchObject({ status: 404 });
  expect(await get(crypto.randomUUID())).toMatchObject({ status: 404 });
});

test("only this module names the staff_records table", async () => {
  const root = path.join(import.meta.dirname, "..");
  const names = await readdir(root, { recursive: true });
  const files = names.filter(
    (name) => /\.tsx?$/u.test(name) && !/\.test\.tsx?$/u.test(name),
  );
  const users: string[] = [];
  for (const name of files) {
    const text = await Bun.file(path.join(root, name)).text();
    if (text.includes("staff_records")) users.push(name.replaceAll("\\", "/"));
  }
  expect(users).toEqual(["server/staff-records/records.ts"]);
});
