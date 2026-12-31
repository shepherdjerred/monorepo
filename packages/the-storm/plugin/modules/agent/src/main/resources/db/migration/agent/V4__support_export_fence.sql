-- Only ticket-linked decisions are part of the Support snapshot. Standalone
-- moderation stays local and available during the ticket migration.
CREATE TRIGGER agent_decision_export_fence_insert
BEFORE INSERT ON agent_decision
WHEN EXISTS (
  SELECT 1 FROM ticket_export_fence AS fence
  WHERE (NEW.server = fence.server AND NEW.ticket_id IS NOT NULL)
)
BEGIN
  SELECT RAISE(ABORT, 'Ticket history is frozen for Support export');
END;

CREATE TRIGGER agent_decision_export_fence_update
BEFORE UPDATE ON agent_decision
WHEN EXISTS (
  SELECT 1 FROM ticket_export_fence AS fence
  WHERE (OLD.server = fence.server AND OLD.ticket_id IS NOT NULL)
     OR (NEW.server = fence.server AND NEW.ticket_id IS NOT NULL)
)
BEGIN
  SELECT RAISE(ABORT, 'Ticket history is frozen for Support export');
END;

CREATE TRIGGER agent_decision_export_fence_delete
BEFORE DELETE ON agent_decision
WHEN EXISTS (
  SELECT 1 FROM ticket_export_fence AS fence
  WHERE (OLD.server = fence.server AND OLD.ticket_id IS NOT NULL)
)
BEGIN
  SELECT RAISE(ABORT, 'Ticket history is frozen for Support export');
END;
