package com.shepherdjerred.thestorm.stats.app;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Supplier;

/** Asynchronous SQLite persistence port for player stats summaries, open sessions, and outbox. */
public interface StatsStore {

  record PendingEvent(UUID eventId, String eventJson) {}

  record PlayerCounters(
      Map<String, Integer> spellCasts,
      int highestMobLevel,
      int highestStormTier,
      int arenaRuns,
      int arenaVictories) {

    public static final PlayerCounters EMPTY = new PlayerCounters(Map.of(), 0, 0, 0, 0);

    public PlayerCounters {
      spellCasts = Map.copyOf(spellCasts);
    }
  }

  CompletableFuture<Void> save(StatsWrite write);

  CompletableFuture<Integer> recoverInterrupted(Instant recoveredAt, Supplier<UUID> eventIds);

  CompletableFuture<Optional<PlayerStatsSummary>> findPlayer(String nameOrUuid);

  CompletableFuture<Integer> countPlayers();

  CompletableFuture<List<PendingEvent>> pendingEvents(int limit);

  CompletableFuture<Void> acknowledgeEvents(List<UUID> eventIds);

  CompletableFuture<Void> recordSpellCast(UUID player, String spellId);

  CompletableFuture<Void> recordHighestMobLevel(UUID player, int mobLevel);

  CompletableFuture<Void> recordHighestStormTier(UUID player, int tier);

  CompletableFuture<Void> recordArenaRun(UUID player, boolean victory);

  CompletableFuture<PlayerCounters> readPlayerCounters(UUID player);

  CompletableFuture<Map<UUID, String>> knownPlayerNames();

  CompletableFuture<Void> resetPlayer(UUID playerUuid);
}
