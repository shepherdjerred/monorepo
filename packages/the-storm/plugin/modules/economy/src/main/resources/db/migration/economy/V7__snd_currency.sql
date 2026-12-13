-- Rebuild the checked currency columns while preserving balances, receipts,
-- transfer keys and the ledger's AUTOINCREMENT high-water mark.
CREATE TABLE economy_account_v7 (
    kind TEXT NOT NULL CHECK (kind IN ('player', 'town')),
    id TEXT NOT NULL,
    currency TEXT NOT NULL CHECK (currency IN ('crystals', 'snd_credits', 'festival_tokens')),
    balance BIGINT NOT NULL CHECK (balance >= 0),
    PRIMARY KEY (kind, id, currency)
);
INSERT INTO economy_account_v7
SELECT kind, id, CASE currency WHEN 'rwf_credits' THEN 'snd_credits' ELSE currency END, balance
FROM economy_account;
DROP TABLE economy_account;
ALTER TABLE economy_account_v7 RENAME TO economy_account;
CREATE INDEX economy_account_by_balance ON economy_account (kind, currency, balance DESC);

CREATE TABLE economy_ledger_v7 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    from_kind TEXT NOT NULL CHECK (from_kind IN ('player', 'town', 'server')),
    from_id TEXT NOT NULL,
    to_kind TEXT NOT NULL CHECK (to_kind IN ('player', 'town', 'server')),
    to_id TEXT NOT NULL,
    currency TEXT NOT NULL CHECK (currency IN ('crystals', 'snd_credits', 'festival_tokens')),
    amount BIGINT NOT NULL CHECK (amount > 0),
    reason TEXT NOT NULL CHECK (length(reason) > 0),
    at BIGINT NOT NULL,
    idempotency_key TEXT,
    CHECK (from_kind <> to_kind OR from_id <> to_id)
);
INSERT INTO economy_ledger_v7
SELECT id, from_kind, from_id, to_kind, to_id,
       CASE currency WHEN 'rwf_credits' THEN 'snd_credits' ELSE currency END,
       amount, reason, at, idempotency_key
FROM economy_ledger;
INSERT INTO sqlite_sequence (name, seq)
SELECT 'economy_ledger_v7', seq FROM sqlite_sequence
WHERE name = 'economy_ledger'
  AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'economy_ledger_v7');
UPDATE sqlite_sequence
SET seq = (SELECT seq FROM sqlite_sequence WHERE name = 'economy_ledger')
WHERE name = 'economy_ledger_v7'
  AND EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'economy_ledger');
DROP TABLE economy_ledger;
ALTER TABLE economy_ledger_v7 RENAME TO economy_ledger;
CREATE UNIQUE INDEX economy_ledger_idempotency_key ON economy_ledger (idempotency_key)
    WHERE idempotency_key IS NOT NULL;
