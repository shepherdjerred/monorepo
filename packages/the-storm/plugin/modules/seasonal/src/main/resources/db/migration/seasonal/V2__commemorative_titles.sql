CREATE TABLE seasonal_title_outbox (
    event_id TEXT NOT NULL,
    year INTEGER NOT NULL,
    player_id TEXT NOT NULL,
    event_title TEXT NOT NULL,
    earned_at BIGINT NOT NULL,
    delivered_at BIGINT,
    PRIMARY KEY (event_id, year, player_id)
);
