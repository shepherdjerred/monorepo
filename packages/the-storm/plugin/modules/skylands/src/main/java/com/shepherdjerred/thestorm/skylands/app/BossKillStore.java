package com.shepherdjerred.thestorm.skylands.app;

import com.shepherdjerred.thestorm.skylands.domain.EntryBoss;
import java.time.Instant;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Keeps which bosses each player has helped defeat. */
public interface BossKillStore {
  CompletableFuture<Map<UUID, Set<EntryBoss>>> all();

  /** Records one boss for one player. Recording it again changes nothing. */
  CompletableFuture<Void> record(UUID player, EntryBoss boss, Instant at);

  CompletableFuture<Void> reset(UUID player);
}
