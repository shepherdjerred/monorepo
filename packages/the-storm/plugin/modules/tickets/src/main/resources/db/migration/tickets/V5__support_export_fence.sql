-- A migration run fences ticket content in SQLite, including background and
-- administrative writes. Receipt links may still be written separately.
CREATE TABLE ticket_export_fence (
  server TEXT NOT NULL PRIMARY KEY,
  run_id TEXT NOT NULL
);

CREATE TRIGGER ticket_export_fence_insert
BEFORE INSERT ON ticket
WHEN EXISTS (
  SELECT 1 FROM ticket_export_fence
  WHERE server IN (NEW.server)
)
BEGIN
  SELECT RAISE(ABORT, 'Ticket history is frozen for Support export');
END;

CREATE TRIGGER ticket_export_fence_update
BEFORE UPDATE ON ticket
WHEN EXISTS (
  SELECT 1 FROM ticket_export_fence
  WHERE server IN (OLD.server, NEW.server)
)
BEGIN
  SELECT RAISE(ABORT, 'Ticket history is frozen for Support export');
END;

CREATE TRIGGER ticket_export_fence_delete
BEFORE DELETE ON ticket
WHEN EXISTS (
  SELECT 1 FROM ticket_export_fence
  WHERE server IN (OLD.server)
)
BEGIN
  SELECT RAISE(ABORT, 'Ticket history is frozen for Support export');
END;

CREATE TRIGGER ticket_comment_export_fence_insert
BEFORE INSERT ON ticket_comment
WHEN EXISTS (
  SELECT 1 FROM ticket_export_fence AS fence
  JOIN ticket ON ticket.server = fence.server
  WHERE ticket.id IN (NEW.ticket_id)
)
BEGIN
  SELECT RAISE(ABORT, 'Ticket history is frozen for Support export');
END;

CREATE TRIGGER ticket_comment_export_fence_update
BEFORE UPDATE ON ticket_comment
WHEN EXISTS (
  SELECT 1 FROM ticket_export_fence AS fence
  JOIN ticket ON ticket.server = fence.server
  WHERE ticket.id IN (OLD.ticket_id, NEW.ticket_id)
)
BEGIN
  SELECT RAISE(ABORT, 'Ticket history is frozen for Support export');
END;

CREATE TRIGGER ticket_comment_export_fence_delete
BEFORE DELETE ON ticket_comment
WHEN EXISTS (
  SELECT 1 FROM ticket_export_fence AS fence
  JOIN ticket ON ticket.server = fence.server
  WHERE ticket.id IN (OLD.ticket_id)
)
BEGIN
  SELECT RAISE(ABORT, 'Ticket history is frozen for Support export');
END;

CREATE TRIGGER ticket_triage_export_fence_insert
BEFORE INSERT ON ticket_triage
WHEN EXISTS (
  SELECT 1 FROM ticket_export_fence AS fence
  JOIN ticket ON ticket.server = fence.server
  WHERE ticket.id IN (NEW.ticket_id)
)
BEGIN
  SELECT RAISE(ABORT, 'Ticket history is frozen for Support export');
END;

CREATE TRIGGER ticket_triage_export_fence_update
BEFORE UPDATE ON ticket_triage
WHEN EXISTS (
  SELECT 1 FROM ticket_export_fence AS fence
  JOIN ticket ON ticket.server = fence.server
  WHERE ticket.id IN (OLD.ticket_id, NEW.ticket_id)
)
BEGIN
  SELECT RAISE(ABORT, 'Ticket history is frozen for Support export');
END;

CREATE TRIGGER ticket_triage_export_fence_delete
BEFORE DELETE ON ticket_triage
WHEN EXISTS (
  SELECT 1 FROM ticket_export_fence AS fence
  JOIN ticket ON ticket.server = fence.server
  WHERE ticket.id IN (OLD.ticket_id)
)
BEGIN
  SELECT RAISE(ABORT, 'Ticket history is frozen for Support export');
END;

CREATE TRIGGER ticket_triage_duplicate_export_fence_insert
BEFORE INSERT ON ticket_triage_duplicate
WHEN EXISTS (
  SELECT 1 FROM ticket_export_fence AS fence
  JOIN ticket ON ticket.server = fence.server
  WHERE ticket.id IN (NEW.ticket_id)
)
BEGIN
  SELECT RAISE(ABORT, 'Ticket history is frozen for Support export');
END;

CREATE TRIGGER ticket_triage_duplicate_export_fence_update
BEFORE UPDATE ON ticket_triage_duplicate
WHEN EXISTS (
  SELECT 1 FROM ticket_export_fence AS fence
  JOIN ticket ON ticket.server = fence.server
  WHERE ticket.id IN (OLD.ticket_id, NEW.ticket_id)
)
BEGIN
  SELECT RAISE(ABORT, 'Ticket history is frozen for Support export');
END;

CREATE TRIGGER ticket_triage_duplicate_export_fence_delete
BEFORE DELETE ON ticket_triage_duplicate
WHEN EXISTS (
  SELECT 1 FROM ticket_export_fence AS fence
  JOIN ticket ON ticket.server = fence.server
  WHERE ticket.id IN (OLD.ticket_id)
)
BEGIN
  SELECT RAISE(ABORT, 'Ticket history is frozen for Support export');
END;
