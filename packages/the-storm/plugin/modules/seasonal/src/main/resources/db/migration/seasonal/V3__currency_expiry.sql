-- Tracks post-event seasonal currency expirations so each event occurrence is swept once.
CREATE TABLE seasonal_currency_expirations (
    event_id TEXT NOT NULL,
    year INTEGER NOT NULL,
    expired_at BIGINT NOT NULL,
    players_swept INTEGER NOT NULL,
    total_expired BIGINT NOT NULL,
    PRIMARY KEY (event_id, year)
);
