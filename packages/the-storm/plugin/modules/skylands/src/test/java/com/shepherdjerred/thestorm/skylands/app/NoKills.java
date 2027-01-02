package com.shepherdjerred.thestorm.skylands.app;

import com.shepherdjerred.thestorm.skylands.domain.EntryBoss;
import java.time.Instant;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** A store that starts empty and keeps nothing. */
public final class NoKills implements BossKillStore {
  /** Kills that have been read, and of which there are none yet. */
  public static BossKills loaded() {
    var kills = unread();
    var _ = kills.load();
    return kills;
  }

  public static BossKills unread() {
    return new BossKills(new NoKills(), () -> Instant.EPOCH);
  }

  @Override
  public CompletableFuture<Map<UUID, Set<EntryBoss>>> all() {
    return CompletableFuture.completedFuture(Map.of());
  }

  @Override
  public CompletableFuture<Void> record(UUID player, EntryBoss boss, Instant at) {
    return CompletableFuture.completedFuture(null);
  }

  @Override
  public CompletableFuture<Void> reset(UUID player) {
    return CompletableFuture.completedFuture(null);
  }
}
