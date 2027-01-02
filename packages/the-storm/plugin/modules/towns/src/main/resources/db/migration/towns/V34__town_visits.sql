-- Who has visited each town this week, kept only to count different people. The names are deleted
-- once the week is over, and are never exported.
CREATE TABLE towns_visitor (
    town_id TEXT NOT NULL REFERENCES towns_town(id) ON DELETE CASCADE,
    week_start TEXT NOT NULL,
    player_id TEXT NOT NULL,
    PRIMARY KEY (town_id, week_start, player_id)
);

-- How many people visited in a finished week. A town with too few to stay anonymous has no row.
CREATE TABLE towns_week_visitors (
    town_id TEXT NOT NULL REFERENCES towns_town(id) ON DELETE CASCADE,
    week_start TEXT NOT NULL,
    visitors INTEGER NOT NULL,
    PRIMARY KEY (town_id, week_start)
);

-- One row: when counting began, and the first week that isn't counted up yet.
CREATE TABLE towns_visit_progress (
    id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
    started_at BIGINT NOT NULL,
    open_week TEXT NOT NULL
);
