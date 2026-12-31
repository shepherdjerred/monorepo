-- Transaction-local permission for one authority-scoped decision mutation.
CREATE TABLE agent_support_decision_write (
  server TEXT NOT NULL PRIMARY KEY REFERENCES ticket_support_authority (server),
  operation TEXT NOT NULL CHECK (operation IN ('record', 'review')),
  number INTEGER NOT NULL
);

DROP TRIGGER agent_decision_export_fence_insert;
CREATE TRIGGER agent_decision_export_fence_insert
BEFORE INSERT ON agent_decision
WHEN NEW.ticket_id IS NOT NULL
AND EXISTS (SELECT 1 FROM ticket_export_fence WHERE server = NEW.server)
AND NOT EXISTS (
  SELECT 1 FROM agent_support_decision_write AS permit
  WHERE permit.server = NEW.server AND permit.operation = 'record' AND permit.number = NEW.ticket_id
)
BEGIN
  SELECT RAISE(ABORT, 'Ticket history is frozen for Support export');
END;

DROP TRIGGER agent_decision_export_fence_update;
CREATE TRIGGER agent_decision_export_fence_update
BEFORE UPDATE OF id, at_ms, player, offense, ticket_id, classification, confidence, model, action, shadow, ladder_step, cost_micros, note, sampled, server ON agent_decision
WHEN EXISTS (
  SELECT 1 FROM ticket_export_fence AS fence
  WHERE (OLD.server = fence.server AND OLD.ticket_id IS NOT NULL)
     OR (NEW.server = fence.server AND NEW.ticket_id IS NOT NULL)
)
BEGIN
  SELECT RAISE(ABORT, 'Ticket history is frozen for Support export');
END;

CREATE TRIGGER agent_review_export_fence_update
BEFORE UPDATE OF overturned_by, overturned_ms, endorsed_by, endorsed_ms ON agent_decision
WHEN OLD.ticket_id IS NOT NULL
AND EXISTS (SELECT 1 FROM ticket_export_fence WHERE server = OLD.server)
AND NOT EXISTS (
  SELECT 1 FROM agent_support_decision_write AS permit
  WHERE permit.server = OLD.server AND permit.operation = 'review' AND permit.number = OLD.id
)
BEGIN
  SELECT RAISE(ABORT, 'Ticket history is frozen for Support export');
END;
