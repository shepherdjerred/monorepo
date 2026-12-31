DROP TRIGGER agent_decision_export_fence_delete;

CREATE TRIGGER agent_decision_export_fence_delete
BEFORE DELETE ON agent_decision
WHEN OLD.ticket_id IS NOT NULL
AND EXISTS (SELECT 1 FROM ticket_export_fence WHERE server = OLD.server)
AND NOT EXISTS (
  SELECT 1 FROM ticket_support_erasure AS erase
  WHERE erase.server = OLD.server
  AND (erase.player_id IN (OLD.player, OLD.overturned_by, OLD.endorsed_by) OR EXISTS (
    SELECT 1 FROM ticket
    WHERE ticket.id = OLD.ticket_id AND ticket.server = erase.server
    AND ticket.reporter = erase.player_id
  ))
)
BEGIN
  SELECT RAISE(ABORT, 'Ticket history is frozen for Support export');
END;
