-- Seasonal progress, keyed by event, the year its occurrence starts and the activity id.
-- Door visits used to live in player persistent data under thestorm:seasonal_<event> for the
-- current day only; those keys are no longer read, so a deploy at most lets a player reopen the
-- doors they opened earlier that same day.

CREATE TABLE seasonal_door_visits (
    event_id TEXT NOT NULL,
    year INTEGER NOT NULL,
    activity_id TEXT NOT NULL,
    player_id TEXT NOT NULL,
    period TEXT NOT NULL,
    door INTEGER NOT NULL,
    visited_at BIGINT NOT NULL,
    PRIMARY KEY (event_id, year, activity_id, player_id, period, door)
);

CREATE TABLE seasonal_hunt_finds (
    event_id TEXT NOT NULL,
    year INTEGER NOT NULL,
    activity_id TEXT NOT NULL,
    player_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    found_at BIGINT NOT NULL,
    PRIMARY KEY (event_id, year, activity_id, player_id, item_id)
);

-- Goal contributions and contest scores. A goal's server-wide total is the sum of its rows.
CREATE TABLE seasonal_tallies (
    event_id TEXT NOT NULL,
    year INTEGER NOT NULL,
    activity_id TEXT NOT NULL,
    player_id TEXT NOT NULL,
    amount BIGINT NOT NULL CHECK (amount >= 0),
    updated_at BIGINT NOT NULL,
    PRIMARY KEY (event_id, year, activity_id, player_id)
);

CREATE TABLE seasonal_contest_settlements (
    event_id TEXT NOT NULL,
    year INTEGER NOT NULL,
    activity_id TEXT NOT NULL,
    settled_at BIGINT NOT NULL,
    PRIMARY KEY (event_id, year, activity_id)
);

-- One row per reward a player earned. The primary key makes every grant idempotent; rewards holds
-- the encoded contents so delivery does not depend on later content edits.
CREATE TABLE seasonal_reward_claims (
    event_id TEXT NOT NULL,
    year INTEGER NOT NULL,
    player_id TEXT NOT NULL,
    reward_key TEXT NOT NULL,
    rewards TEXT NOT NULL,
    claimed_at BIGINT NOT NULL,
    delivered_at BIGINT,
    PRIMARY KEY (event_id, year, player_id, reward_key)
);

CREATE INDEX seasonal_reward_claims_pending ON seasonal_reward_claims (player_id, delivered_at);
