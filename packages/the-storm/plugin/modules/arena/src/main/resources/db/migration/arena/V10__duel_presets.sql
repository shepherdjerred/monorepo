-- Kits are independent copies. Changing one never silently changes an accepted match.
CREATE TABLE arena_duel_presets (
  player TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('KIT', 'MATCH')),
  label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 20),
  content TEXT NOT NULL,
  PRIMARY KEY (player, kind, label)
);
