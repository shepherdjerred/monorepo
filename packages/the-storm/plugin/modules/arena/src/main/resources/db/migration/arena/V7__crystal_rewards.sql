-- Wave payouts commit here before the economy ledger receives the keyed transfer.
CREATE TABLE arena_crystal_rewards (
  id TEXT PRIMARY KEY NOT NULL,
  player TEXT NOT NULL,
  amount BIGINT NOT NULL CHECK (amount > 0),
  reason TEXT NOT NULL,
  paid INTEGER NOT NULL DEFAULT 0 CHECK (paid IN (0, 1))
);

CREATE INDEX arena_crystal_rewards_pending ON arena_crystal_rewards (id) WHERE paid = 0;
CREATE INDEX arena_crystal_rewards_player ON arena_crystal_rewards (player);
