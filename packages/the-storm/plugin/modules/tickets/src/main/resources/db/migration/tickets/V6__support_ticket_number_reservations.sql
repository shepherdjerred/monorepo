-- Reserve the original Minecraft identity before a Support filing call.
-- Retain only the request identity and assigned number, without ticket content.
CREATE TABLE ticket_support_submission (
  server TEXT NOT NULL,
  submission_id TEXT NOT NULL,
  legacy_id INTEGER NOT NULL UNIQUE,
  legacy_created_ms BIGINT NOT NULL,
  PRIMARY KEY (server, submission_id)
);
