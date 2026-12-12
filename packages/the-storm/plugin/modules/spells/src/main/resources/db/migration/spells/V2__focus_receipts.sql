CREATE TABLE spells_focus_receipt (
  player_id TEXT NOT NULL,
  spell TEXT NOT NULL,
  PRIMARY KEY (player_id, spell)
);
