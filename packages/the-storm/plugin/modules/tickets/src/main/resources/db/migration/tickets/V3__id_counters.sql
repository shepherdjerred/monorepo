-- Ticket numbers are persistent references in Discord and in the agent decision log.
-- Keep each high-water mark after player erasure removes the last row.
CREATE TABLE ticket_id_counter (
  kind TEXT PRIMARY KEY NOT NULL CHECK (kind IN ('ticket', 'comment')),
  last_id INTEGER NOT NULL CHECK (last_id BETWEEN 0 AND 2147483647)
);

INSERT INTO ticket_id_counter (kind, last_id)
SELECT 'ticket', COALESCE(MAX(id), 0) FROM ticket
UNION ALL
SELECT 'comment', COALESCE(MAX(id), 0) FROM ticket_comment;
