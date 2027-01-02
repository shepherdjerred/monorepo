package com.shepherdjerred.thestorm.stats.app;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Supplier;
import org.jspecify.annotations.Nullable;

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

  /**
   * A player's Spawn Town departure as observed since tracking began.
   *
   * @param leftSpawnAt when they were first seen in survival play outside Spawn Town, or null
   */
  record Journey(@Nullable Instant leftSpawnAt) {}

  /**
   * What is stored about a player's Mojang skin.
   *
   * @param textureHash last known skin texture hash, or null when no custom skin is known
   * @param lookupAttemptedAt when a Mojang session server lookup last ran for the player, or null
   */
  record Skin(@Nullable String textureHash, @Nullable Instant lookupAttemptedAt) {

    public static final Skin UNKNOWN = new Skin(null, null);
  }

  CompletableFuture<Void> save(StatsWrite write);

  CompletableFuture<Integer> recoverInterrupted(Instant recoveredAt, Supplier<UUID> eventIds);

  CompletableFuture<Optional<PlayerStatsSummary>> findPlayer(String nameOrUuid);

  CompletableFuture<Integer> countPlayers();

  record Formats(boolean survival, boolean duels) {}

  default CompletableFuture<List<PendingEvent>> pendingEvents(int limit) {
    return pendingEvents(limit, new Formats(true, true));
  }

  /** The oldest queued events the receiver understands. */
  CompletableFuture<List<PendingEvent>> pendingEvents(int limit, Formats formats);

  CompletableFuture<Void> acknowledgeEvents(List<UUID> eventIds);

  /** Sets the refused events aside with why each was refused. Returns how many left the queue. */
  CompletableFuture<Integer> quarantineEvents(Map<UUID, String> reasons, Instant at);

  CompletableFuture<Void> recordSpellCast(UUID player, String spellId);

  CompletableFuture<Void> recordHighestMobLevel(UUID player, int mobLevel);

  CompletableFuture<Void> recordHighestStormTier(UUID player, int tier);

  CompletableFuture<Void> recordArenaRun(UUID player, boolean victory);

  CompletableFuture<PlayerCounters> readPlayerCounters(UUID player);

  CompletableFuture<Map<UUID, String>> knownPlayerNames();

  /**
   * Starts tracking {@code player}'s departure if it is not tracked yet; returns what is stored.
   */
  CompletableFuture<Journey> beginJourney(UUID player, Instant trackedSince);

  /** Records the first departure; a departure already stored is kept. */
  CompletableFuture<Void> recordLeftSpawn(UUID player, Instant leftAt);

  /** The stored journey, or empty when this server has never tracked {@code player}. */
  CompletableFuture<Optional<Journey>> readJourney(UUID player);

  /** The stored skin of {@code player}; {@link Skin#UNKNOWN} when nothing is stored. */
  CompletableFuture<Skin> readSkin(UUID player);

  /** The stored skin of every player that has one. */
  CompletableFuture<Map<UUID, Skin>> readSkins();

  /**
   * Stores the skin texture hash observed from a live profile (null: no custom skin); a lookup
   * attempt already stored is kept.
   */
  CompletableFuture<Void> recordSkinTextureHash(UUID player, @Nullable String textureHash);

  /**
   * Stores the outcome of a session server lookup. A null hash keeps the stored one, so a lookup
   * that finds no custom skin never erases a hash a live profile reported.
   */
  CompletableFuture<Void> recordSkinLookup(
      UUID player, @Nullable String textureHash, Instant attemptedAt);

  CompletableFuture<Void> resetPlayer(UUID playerUuid, Instant at);
}
