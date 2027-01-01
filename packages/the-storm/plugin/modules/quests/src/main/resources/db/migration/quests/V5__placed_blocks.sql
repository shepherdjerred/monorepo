CREATE TABLE quests_placed_block (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    world TEXT NOT NULL,
    x INTEGER NOT NULL,
    y INTEGER NOT NULL,
    z INTEGER NOT NULL,
    material TEXT NOT NULL,
    expires_at BIGINT NOT NULL,
    UNIQUE (world, x, y, z)
);

CREATE INDEX quests_placed_block_expiry ON quests_placed_block (expires_at);
