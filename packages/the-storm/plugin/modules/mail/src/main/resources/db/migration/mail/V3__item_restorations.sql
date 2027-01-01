CREATE TABLE mail_item_restorations (
    idempotency_key TEXT NOT NULL PRIMARY KEY,
    message_id TEXT NOT NULL UNIQUE REFERENCES mail_messages(message_id) ON DELETE CASCADE,
    issuer_id TEXT NOT NULL,
    item_summary TEXT NOT NULL,
    reason TEXT NOT NULL,
    issued_at TEXT NOT NULL
);

-- The mailbox owns the recipient and the acknowledged delivery cursor. A
-- reservation alone does not count as claimed. Account reset erases both rows.
CREATE VIEW mail_item_restoration_audit AS
SELECT r.idempotency_key, r.message_id, r.issuer_id,
       m.owner_id AS recipient_id, r.item_summary, r.reason, r.issued_at,
       (m.delivered = 1) AS claimed
FROM mail_item_restorations r
JOIN mail_messages m ON m.message_id = r.message_id;
