CREATE TABLE core_hidden_hud (
  player TEXT NOT NULL,
  preference TEXT NOT NULL CHECK (preference IN ('QUEST_SIDEBAR', 'COMBAT_BAR', 'BOSS_BARS', 'SOUNDS')),
  PRIMARY KEY (player, preference)
);
