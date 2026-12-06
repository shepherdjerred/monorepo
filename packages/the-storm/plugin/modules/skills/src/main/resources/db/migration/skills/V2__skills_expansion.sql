CREATE TABLE skills_preferences (
    player_id TEXT NOT NULL PRIMARY KEY REFERENCES skills_player(player_id) ON DELETE CASCADE,
    default_view TEXT NOT NULL DEFAULT 'GUI',
    action_bar_xp INTEGER NOT NULL DEFAULT 1,
    boss_bar_enabled INTEGER NOT NULL DEFAULT 1,
    sounds_enabled INTEGER NOT NULL DEFAULT 1,
    ability_trigger TEXT NOT NULL DEFAULT 'RIGHT_CLICK'
);

CREATE TABLE skills_loadout (
    player_id TEXT NOT NULL REFERENCES skills_player(player_id) ON DELETE CASCADE,
    skill TEXT NOT NULL,
    equipped_active TEXT,
    spec_tier1 TEXT,
    spec_tier2 TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (player_id, skill)
);

CREATE TABLE skills_milestone_claim (
    player_id TEXT NOT NULL REFERENCES skills_player(player_id) ON DELETE CASCADE,
    milestone_key TEXT NOT NULL,
    awarded_at TEXT NOT NULL,
    claimed_at TEXT,
    PRIMARY KEY (player_id, milestone_key)
);
