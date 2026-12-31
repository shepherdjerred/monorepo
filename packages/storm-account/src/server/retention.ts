import type { Database } from "bun:sqlite";
import { LOGIN_TTL_SECONDS } from "./auth.ts";

/** How long a notice waits for its player to join. */
const NOTICE_TTL_SECONDS = 90 * 24 * 60 * 60;
const ERASE_AFTER_SECONDS = 90 * 24 * 60 * 60;

/** Drops what has run out. Call it inside a write transaction. */
export function prune(db: Database, now: number): void {
  db.run("DELETE FROM login_nonces WHERE expires_at <= ?", [now]);
  db.run("DELETE FROM account_sessions WHERE expires_at <= ?", [now]);
  db.run("DELETE FROM connection_changes WHERE expires_at <= ?", [now]);
  db.run("DELETE FROM ended_sessions WHERE expires_at <= ?", [now]);
  db.run("DELETE FROM player_notices WHERE at <= ?", [
    now - NOTICE_TTL_SECONDS,
  ]);
  // No proof lives longer than this, so every one it refused has expired. That
  // holds on any issuer's clock: a proof's expiry is on the clock of its cutoff.
  db.run("DELETE FROM identity_cutoffs WHERE issued_through <= ?", [
    now - LOGIN_TTL_SECONDS,
  ]);
  // An unlinked identity's ID leaves the record. One linked again keeps it.
  db.run(
    `UPDATE identity_events SET subject = NULL
     WHERE subject IS NOT NULL AND (kind, subject) IN (
       SELECT e.kind, e.subject FROM identity_events e
       WHERE e.action = 'unlink' AND e.subject IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM identities i WHERE i.kind = e.kind AND i.subject = e.subject)
       GROUP BY e.kind, e.subject
       HAVING max(e.at) <= ?
     )`,
    [now - ERASE_AFTER_SECONDS],
  );
}
