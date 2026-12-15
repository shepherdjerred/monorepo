ALTER TABLE rwfbots_personality_stats RENAME TO sndbots_personality_stats;
ALTER TABLE rwfbots_player_bonds RENAME TO sndbots_player_bonds;
ALTER TABLE rwfbots_bond_memories RENAME TO sndbots_bond_memories;
DROP INDEX idx_rwfbots_player_bonds_player;
CREATE INDEX idx_sndbots_player_bonds_player ON sndbots_player_bonds (player_uuid);
DROP INDEX idx_rwfbots_bond_memories_pair;
CREATE INDEX idx_sndbots_bond_memories_pair ON sndbots_bond_memories (player_uuid, personality_id);
