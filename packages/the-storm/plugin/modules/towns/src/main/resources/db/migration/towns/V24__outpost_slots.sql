-- Each paid license survives removal of the last chunk of its base.
CREATE TABLE towns_outpost_slot (
    town_id TEXT NOT NULL REFERENCES towns_town(id) ON DELETE CASCADE,
    world TEXT NOT NULL,
    slot INTEGER NOT NULL CHECK (slot > 0),
    price INTEGER NOT NULL CHECK (price > 0),
    purchase_key TEXT NOT NULL UNIQUE,
    bought_by TEXT NOT NULL,
    bought_at BIGINT NOT NULL,
    PRIMARY KEY (town_id, world, slot)
);
