package com.shepherdjerred.thestorm.skylands.app;

import com.shepherdjerred.thestorm.skylands.domain.EntryBoss;
import java.time.InstantSource;
import java.util.EnumSet;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Which bosses each player has helped defeat, held in memory because a login asks off the main
 * thread and cannot wait. Safe from any thread.
 */
public final class BossKills {
  private final Map<UUID, Set<EntryBoss>> kills = new ConcurrentHashMap<>();
  private final BossKillStore store;
  private final InstantSource time;
  private volatile boolean loaded;

  public BossKills(BossKillStore store, InstantSource time) {
    this.store = store;
    this.time = time;
  }

  /** Reads what earlier runs recorded. Until this completes {@link #missing} answers nothing. */
  public CompletableFuture<Void> load() {
    return store
        .all()
        .thenAccept(stored -> {
          stored.forEach((player, bosses) -> bosses.forEach(boss -> remember(player, boss)));
          loaded = true;
        });
  }

  /** Credits {@code player} with {@code boss}, and stores it the first time. */
  public CompletableFuture<Void> credit(UUID player, EntryBoss boss) {
    return remember(player, boss)
        ? store.record(player, boss, time.instant())
        : CompletableFuture.completedFuture(null);
  }

  /** The bosses {@code player} has still to help defeat, or empty while that is not known yet. */
  public Optional<Set<EntryBoss>> missing(UUID player) {
    if (!loaded) return Optional.empty();
    var left = EnumSet.allOf(EntryBoss.class);
    left.removeAll(kills.getOrDefault(player, Set.of()));
    return Optional.of(left);
  }

  /** Forgets {@code player}, whose account starts again. */
  public CompletableFuture<Void> reset(UUID player) {
    kills.remove(player);
    return store.reset(player);
  }

  private boolean remember(UUID player, EntryBoss boss) {
    return kills.computeIfAbsent(player, _ -> ConcurrentHashMap.newKeySet()).add(boss);
  }
}
