-- Rebuild the checked currency columns without changing outbox IDs or state.
CREATE TABLE rwf_match_player_v8 (
  match_id TEXT NOT NULL REFERENCES rwf_match (id) ON DELETE CASCADE,
  player TEXT NOT NULL, team TEXT NOT NULL, kit TEXT NOT NULL,
  kills INTEGER NOT NULL, deaths INTEGER NOT NULL, result TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (currency IN ('crystals', 'snd_credits')),
  credits_owed BIGINT NOT NULL, payout_status TEXT NOT NULL, credits_paid BIGINT NOT NULL,
  assists INTEGER, damage_dealt DOUBLE, damage_taken DOUBLE, arms INTEGER, defuses INTEGER,
  explosions INTEGER, streaks_earned INTEGER, ability_uses INTEGER, shots_fired INTEGER,
  shots_hit INTEGER, steaks INTEGER, time_alive_ms BIGINT, distance DOUBLE,
  kit_switches INTEGER, afk BOOLEAN,
  PRIMARY KEY (match_id, player)
);
INSERT INTO rwf_match_player_v8
SELECT match_id, player, team, kit, kills, deaths, result,
       CASE currency WHEN 'rwf_credits' THEN 'snd_credits' ELSE currency END,
       credits_owed, payout_status, credits_paid, assists, damage_dealt, damage_taken,
       arms, defuses, explosions, streaks_earned, ability_uses, shots_fired, shots_hit,
       steaks, time_alive_ms, distance, kit_switches, afk
FROM rwf_match_player;
DROP TABLE rwf_match_player;
ALTER TABLE rwf_match_player_v8 RENAME TO rwf_match_player;
CREATE INDEX rwf_match_player_status ON rwf_match_player (payout_status);

CREATE TABLE rwf_kit_purchase_v8 (
  id TEXT PRIMARY KEY NOT NULL, player TEXT NOT NULL, kit TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (currency = 'snd_credits'),
  price BIGINT NOT NULL CHECK (price > 0),
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'GRANTED', 'CANCELLED')),
  created_at BIGINT NOT NULL, settled_at BIGINT
);
INSERT INTO rwf_kit_purchase_v8
SELECT id, player, kit, 'snd_credits', price, status, created_at, settled_at
FROM rwf_kit_purchase;
DROP TABLE rwf_kit_purchase;
ALTER TABLE rwf_kit_purchase_v8 RENAME TO rwf_kit_purchase;
CREATE UNIQUE INDEX rwf_kit_purchase_pending ON rwf_kit_purchase (player, kit)
  WHERE status = 'PENDING';
