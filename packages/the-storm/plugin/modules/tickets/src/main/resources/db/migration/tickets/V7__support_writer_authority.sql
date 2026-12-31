CREATE TABLE ticket_support_authority (
  server TEXT NOT NULL PRIMARY KEY REFERENCES ticket_export_fence (server),
  environment TEXT NOT NULL CHECK (environment IN ('beta', 'prod')),
  run_id TEXT NOT NULL,
  receipt_digest TEXT NOT NULL CHECK (length(receipt_digest) = 64)
);

CREATE TRIGGER ticket_support_authority_blocks_thaw
BEFORE DELETE ON ticket_export_fence
WHEN EXISTS (SELECT 1 FROM ticket_support_authority WHERE server = OLD.server)
BEGIN
  SELECT RAISE(ABORT, 'Support is authoritative for this ticket server');
END;

CREATE TRIGGER ticket_support_authority_keeps_fence
BEFORE UPDATE ON ticket_export_fence
WHEN EXISTS (SELECT 1 FROM ticket_support_authority WHERE server = OLD.server)
BEGIN
  SELECT RAISE(ABORT, 'Support is authoritative for this ticket server');
END;

-- Only populated during the same transaction as an authorized subject reset.
CREATE TABLE ticket_support_erasure (
  server TEXT NOT NULL PRIMARY KEY REFERENCES ticket_support_authority (server),
  player_id TEXT NOT NULL
);

DROP TRIGGER ticket_export_fence_update;
CREATE TRIGGER ticket_export_fence_update
BEFORE UPDATE OF id, reporter, category, status, priority, summary, world, x, y, z, created_ms, updated_ms, server ON ticket
WHEN EXISTS (SELECT 1 FROM ticket_export_fence WHERE server IN (OLD.server, NEW.server))
BEGIN
  SELECT RAISE(ABORT, 'Ticket history is frozen for Support export');
END;

CREATE TRIGGER ticket_claimer_export_fence_update
BEFORE UPDATE OF claimer ON ticket
WHEN EXISTS (SELECT 1 FROM ticket_export_fence WHERE server = OLD.server)
AND NOT EXISTS (
  SELECT 1 FROM ticket_support_erasure
  WHERE server = OLD.server AND player_id = OLD.claimer AND NEW.claimer IS NULL
)
BEGIN
  SELECT RAISE(ABORT, 'Ticket history is frozen for Support export');
END;

DROP TRIGGER ticket_export_fence_delete;
CREATE TRIGGER ticket_export_fence_delete
BEFORE DELETE ON ticket
WHEN EXISTS (SELECT 1 FROM ticket_export_fence WHERE server = OLD.server)
AND NOT EXISTS (
  SELECT 1 FROM ticket_support_erasure WHERE server = OLD.server AND player_id = OLD.reporter
)
BEGIN
  SELECT RAISE(ABORT, 'Ticket history is frozen for Support export');
END;

DROP TRIGGER ticket_comment_export_fence_delete;
CREATE TRIGGER ticket_comment_export_fence_delete
BEFORE DELETE ON ticket_comment
WHEN EXISTS (
  SELECT 1 FROM ticket
  JOIN ticket_export_fence AS fence ON fence.server = ticket.server
  WHERE ticket.id = OLD.ticket_id
  AND NOT EXISTS (
    SELECT 1 FROM ticket_support_erasure
    WHERE server = fence.server AND player_id IN (ticket.reporter, OLD.author)
  )
)
BEGIN
  SELECT RAISE(ABORT, 'Ticket history is frozen for Support export');
END;

DROP TRIGGER ticket_triage_export_fence_delete;
CREATE TRIGGER ticket_triage_export_fence_delete
BEFORE DELETE ON ticket_triage
WHEN EXISTS (
  SELECT 1 FROM ticket
  JOIN ticket_export_fence AS fence ON fence.server = ticket.server
  WHERE ticket.id = OLD.ticket_id
  AND NOT EXISTS (
    SELECT 1 FROM ticket_support_erasure WHERE server = fence.server AND player_id = ticket.reporter
  )
)
BEGIN
  SELECT RAISE(ABORT, 'Ticket history is frozen for Support export');
END;

DROP TRIGGER ticket_triage_duplicate_export_fence_delete;
CREATE TRIGGER ticket_triage_duplicate_export_fence_delete
BEFORE DELETE ON ticket_triage_duplicate
WHEN EXISTS (
  SELECT 1 FROM ticket AS owner
  JOIN ticket_export_fence AS fence ON fence.server = owner.server
  WHERE owner.id = OLD.ticket_id
  AND NOT EXISTS (
    SELECT 1 FROM ticket_support_erasure AS erase
    WHERE erase.server = fence.server
    AND (erase.player_id = owner.reporter OR EXISTS (
      SELECT 1 FROM ticket AS duplicate
      WHERE duplicate.id = OLD.duplicate_id
      AND duplicate.server = erase.server
      AND duplicate.reporter = erase.player_id
    ))
  )
)
BEGIN
  SELECT RAISE(ABORT, 'Ticket history is frozen for Support export');
END;
