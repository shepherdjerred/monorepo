-- SQLite updates foreign key targets when each referenced table is renamed.
ALTER TABLE rwf_snapshots RENAME TO snd_snapshots;
ALTER TABLE rwf_snapshot_effects RENAME TO snd_snapshot_effects;
ALTER TABLE rwf_match RENAME TO snd_match;
ALTER TABLE rwf_match_player RENAME TO snd_match_player;
ALTER TABLE rwf_match_event RENAME TO snd_match_event;
ALTER TABLE rwf_daily_earnings RENAME TO snd_daily_earnings;
ALTER TABLE rwf_player_stats RENAME TO snd_player_stats;
ALTER TABLE rwf_player_kit_stats RENAME TO snd_player_kit_stats;
ALTER TABLE rwf_player_prefs RENAME TO snd_player_prefs;
ALTER TABLE rwf_kit_owned RENAME TO snd_kit_owned;
ALTER TABLE rwf_kit_purchase RENAME TO snd_kit_purchase;
ALTER TABLE rwf_streak_prefs RENAME TO snd_streak_prefs;
DROP INDEX rwf_match_player_status;
CREATE INDEX snd_match_player_status ON snd_match_player (payout_status);
DROP INDEX rwf_player_stats_kills;
CREATE INDEX snd_player_stats_kills ON snd_player_stats (kills);
DROP INDEX rwf_player_stats_wins;
CREATE INDEX snd_player_stats_wins ON snd_player_stats (wins);
DROP INDEX rwf_kit_purchase_pending;
CREATE UNIQUE INDEX snd_kit_purchase_pending ON snd_kit_purchase (player, kit)
  WHERE status = 'PENDING';
