import { Database } from "bun:sqlite";
import {
  TsmcHistoryScopeSchema,
  type TsmcHistoryScope,
} from "./tsmc-migration-access.ts";
import { parseTsmcSnapshot, TSMC_SNAPSHOT_ROW_LIMIT } from "./tsmc-snapshot.ts";

const limit = TSMC_SNAPSHOT_ROW_LIMIT + 1;

/** Read one staged SQLite snapshot in a single read-only transaction. */
export function readTsmcHistory(file: string, input: TsmcHistoryScope) {
  const scope = TsmcHistoryScopeSchema.parse(input);
  using db = new Database(file, { readonly: true });
  db.run("PRAGMA query_only = ON");
  return db.transaction(() => {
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
