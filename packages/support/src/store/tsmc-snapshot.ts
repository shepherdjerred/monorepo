import { CaseIdSchema } from "@shepherdjerred/ops-model/support/contract.ts";
import { Database } from "bun:sqlite";
import { z } from "zod";
import { SupportStoreError } from "./primitives.ts";
import {
  TsmcHistoryScopeSchema,
  type TsmcHistoryScope,
} from "@shepherdjerred/ops-model/support/tsmc.ts";

const number = z.int().positive().max(2_147_483_647);
const timestamp = z.int().gte(0).lte(8_640_000_000_000_000);
const priority = z.enum(["low", "normal", "urgent"]);
const flag = z.union([z.literal(0), z.literal(1)]);

const TicketSchema = z.strictObject({
  id: number,
  reporter: z.uuid(),
  category: z.enum([
    "grief",
    "theft",
    "cheat",
    "chat",
    "appeal",
    "feedback",
    "other",
  ]),
  status: z.enum(["open", "claimed", "escalated", "resolved"]),
  priority,
  summary: z.string().min(1).max(500),
  world: z.string().nullable(),
  x: z.int().nullable(),
  y: z.int().nullable(),
  z: z.int().nullable(),
  created_ms: timestamp,
  updated_ms: timestamp,
  claimer: z.uuid().nullable(),
  server: TsmcHistoryScopeSchema.shape.server,
});
const CommentSchema = z.strictObject({
  id: number,
  ticket_id: number,
  author: z.uuid(),
  staff_only: flag,
  body: z.string().min(1).max(8000),
  at_ms: timestamp,
});
const TriageSchema = z.strictObject({
  ticket_id: number,
  priority,
  evidence: z.string(),
  draft_reply: z.string(),
  at_ms: timestamp,
});
const DuplicateSchema = z.strictObject({
  ticket_id: number,
  duplicate_id: number,
});
const DecisionSchema = z.strictObject({
  id: number,
  at_ms: timestamp,
  player: z.uuid(),
  offense: z.string(),
  ticket_id: number,
  classification: z.string(),
  confidence: z.number(),
  model: z.string(),
  action: z.string(),
  shadow: flag,
  ladder_step: z.int().nullable(),
  cost_micros: z.int(),
  note: z.string(),
  overturned_by: z.uuid().nullable(),
  overturned_ms: timestamp.nullable(),
  sampled: flag,
  endorsed_by: z.uuid().nullable(),
  endorsed_ms: timestamp.nullable(),
  server: TsmcHistoryScopeSchema.shape.server,
});

const TSMC_SNAPSHOT_ROW_LIMIT = 5000;

const TsmcSnapshotSchema = TsmcHistoryScopeSchema.extend({
  version: z.literal(1),
  tickets: z.array(TicketSchema).max(TSMC_SNAPSHOT_ROW_LIMIT),
  comments: z.array(CommentSchema).max(TSMC_SNAPSHOT_ROW_LIMIT),
  triages: z.array(TriageSchema).max(TSMC_SNAPSHOT_ROW_LIMIT),
  duplicates: z.array(DuplicateSchema).max(TSMC_SNAPSHOT_ROW_LIMIT),
  decisions: z.array(DecisionSchema).max(TSMC_SNAPSHOT_ROW_LIMIT),
}).strict();

export type TsmcSnapshot = z.infer<typeof TsmcSnapshotSchema>;

export const TsmcStaffEvidenceSchema = z.object({
  ticket: TicketSchema,
  comments: z.array(CommentSchema.extend({ sequence: number })),
  triages: z.array(TriageSchema).max(1),
  duplicateLinks: z.array(DuplicateSchema),
  staffStatus: TicketSchema.shape.status.optional(),
  lastCommentNumber: number.optional(),
});

function hasDuplicates<Row>(
  rows: readonly Row[],
  key: (row: Row) => string | number,
): boolean {
  return new Set(rows.map((row) => key(row))).size !== rows.length;
}

const ticketFields = TsmcStaffEvidenceSchema.shape.ticket.shape;
const millis = ticketFields.updated_ms;
const cleanText = (limit: number) => z.string().trim().min(1).max(limit);
const staffChange = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("handling"),
    status: ticketFields.status.optional(),
    priority,
    claimer: z.uuid().nullable().optional(),
  }),
  z.strictObject({
    type: z.literal("triage"),
    priority,
    duplicateNumbers: z.array(number).max(500),
    evidence: cleanText(2000),
    draftReply: cleanText(2000),
    atMillis: millis,
  }),
  z.strictObject({
    type: z.literal("comment"),
    authorId: z.uuid(),
    author: cleanText(100),
    staffOnly: z.boolean(),
    body: cleanText(1000),
    atMillis: millis,
  }),
]);
export const TsmcStaffWriteSchema = TsmcHistoryScopeSchema.extend({
  id: CaseIdSchema,
  ticketNumber: number,
  requestId: z.uuid(),
  expectedRevision: z.int().positive(),
  change: staffChange,
}).strict();

export function parseTsmcSnapshot(input: unknown): TsmcSnapshot {
  const snapshot = TsmcSnapshotSchema.safeParse(input).data;
  if (snapshot === undefined) {
    throw new SupportStoreError(
      "BAD_REQUEST",
      "Invalid TSMC migration snapshot",
    );
  }
  const tickets = new Map(
    snapshot.tickets.map((ticket) => [ticket.id, ticket]),
  );
  const childRows = [
    snapshot.comments,
    snapshot.triages,
    snapshot.duplicates,
  ].flat();
  if (
    tickets.size !== snapshot.tickets.length ||
    snapshot.tickets.some(
      (ticket) =>
        ticket.server !== snapshot.server ||
        ticket.updated_ms < ticket.created_ms,
    ) ||
    childRows.some((row) => !tickets.has(row.ticket_id)) ||
    hasDuplicates(snapshot.comments, (row) => row.id) ||
    hasDuplicates(snapshot.triages, (row) => row.ticket_id) ||
    hasDuplicates(
      snapshot.duplicates,
      (row) => `${String(row.ticket_id)}:${String(row.duplicate_id)}`,
    ) ||
    hasDuplicates(snapshot.decisions, (row) => row.id) ||
    snapshot.decisions.some((decision) => {
      const ticket = tickets.get(decision.ticket_id);
      return (
        ticket === undefined ||
        decision.server !== snapshot.server ||
        decision.at_ms < ticket.created_ms
      );
    })
  ) {
    throw new SupportStoreError(
      "BAD_REQUEST",
      "TSMC migration snapshot has inconsistent ticket ownership",
    );
  }
  return snapshot;
}

const limit = TSMC_SNAPSHOT_ROW_LIMIT + 1;

/** Read one staged SQLite snapshot in a single read-only transaction. */
export function readTsmcHistory(
  file: string,
  input: TsmcHistoryScope,
  expectedFenceRun?: string,
) {
  const scope = TsmcHistoryScopeSchema.parse(input);
  using db = new Database(file, { readonly: true });
  db.run("PRAGMA query_only = ON");
  return db.transaction(() => {
    if (expectedFenceRun !== undefined) {
      const run = z.uuid().parse(expectedFenceRun);
      const fence = db
        .query("SELECT run_id FROM ticket_export_fence WHERE server = ?")
        .get(scope.server);
      if (
        z.object({ run_id: z.string() }).safeParse(fence).data?.run_id !== run
      ) {
        throw new Error(
          "SQLite snapshot belongs to a different ticket export fence",
        );
      }
    }
    const tickets = db
      .query("SELECT * FROM ticket WHERE server = ? ORDER BY id LIMIT ?")
      .all(scope.server, limit);
    const comments = db
      .query(
        `SELECT c.* FROM ticket_comment c JOIN ticket t ON t.id = c.ticket_id
       WHERE t.server = ? ORDER BY c.id LIMIT ?`,
      )
      .all(scope.server, limit);
    const triages = db
      .query(
        `SELECT tr.* FROM ticket_triage tr JOIN ticket t ON t.id = tr.ticket_id
       WHERE t.server = ? ORDER BY tr.ticket_id LIMIT ?`,
      )
      .all(scope.server, limit);
    const duplicates = db
      .query(
        `SELECT d.* FROM ticket_triage_duplicate d JOIN ticket t ON t.id = d.ticket_id
       WHERE t.server = ? ORDER BY d.ticket_id, d.duplicate_id LIMIT ?`,
      )
      .all(scope.server, limit);
    const decisions = db
      .query(
        `SELECT d.* FROM agent_decision d JOIN ticket t ON t.id = d.ticket_id
       WHERE t.server = ? ORDER BY d.id LIMIT ?`,
      )
      .all(scope.server, limit);
    return parseTsmcSnapshot({
      version: 1,
      ...scope,
      tickets,
      comments,
      triages,
      duplicates,
      decisions,
    });
  })();
}
