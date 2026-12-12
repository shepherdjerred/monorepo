-- The stopped-save maintenance tool writes this receipt with the balance changes.
CREATE TABLE IF NOT EXISTS economy_rebalance_receipt (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    applied_at BIGINT NOT NULL,
    source_sha256 TEXT NOT NULL CHECK (length(source_sha256) = 64),
    candidate_sha256 TEXT NOT NULL CHECK (length(candidate_sha256) = 64),
    candidate_image TEXT NOT NULL
);
