package com.shepherdjerred.thestorm.arena.app.store;

import com.shepherdjerred.thestorm.core.players.RecordedNames;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/**
 * Cross-module read-only analytics view over Arena's best waves, vault claims, and survival XP
 * credits. All methods run off the main thread.
 */
public interface ArenaStatsRead extends RecordedNames {

  /**
   * Scope key used for {@code arena_survival_credits}, which tracks survival runs and permanent XP
   * across survival arenas rather than per arena id.
   */
  String SURVIVAL_SCOPE = "survival";

  /** Aggregate survival-run progress for one survival scope. */
  record SurvivalRunProgress(String arenaId, int runs, long xp, int bestEvent) {}

  /**
   * Combined arena summary for a single player.
   *
   * @param favoriteClass the class they have finished the most runs as, the most recent on a tie;
   *     empty until they finish a run
   */
  record PlayerArenaSummary(
      Map<String, Integer> bestWaves,
      int vaultsClaimed,
      Map<String, SurvivalRunProgress> survivalProgress,
      Optional<String> favoriteClass) {

    public PlayerArenaSummary {
      bestWaves = Map.copyOf(bestWaves);
      survivalProgress = Map.copyOf(survivalProgress);
    }
  }

  /**
   * Reads {@code player}'s best waves per arena, total vault claims, aggregated survival progress
   * and favorite class.
   */
  CompletableFuture<PlayerArenaSummary> playerSummary(UUID player);

  /**
   * Distinct player UUIDs present in {@code arena_best_waves}, {@code arena_vault_claims}, or
   * {@code arena_survival_credits}.
   */
  CompletableFuture<Set<UUID>> knownPlayers();
}
