-- Retain only non-content identifiers so a later ticket with the same number
-- never inherits an earlier Support case. The creation time identifies the
-- original row even for numbers reused before the counter migration.
CREATE TABLE ticket_support_link (
  server TEXT NOT NULL,
  legacy_id INTEGER NOT NULL,
  legacy_created_ms BIGINT NOT NULL,
  case_id TEXT NOT NULL UNIQUE,
  PRIMARY KEY (server, legacy_id, legacy_created_ms)
);
