package com.shepherdjerred.thestorm.quests.app;

import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/**
 * Read-only quest progression statistics backed by storage for cross-module readers such as stats
 * snapshots.
 */
public interface QuestStatsRead {

  /** Stored quest completions, points, collections, reputations and bounty counts for a player. */
  CompletableFuture<PlayerQuestDetail> playerDetail(UUID player);

  /** Every player with a stored quest profile row. */
  CompletableFuture<Set<UUID>> knownPlayers();

  /**
   * Snapshot of a player's stored quest statistics.
   *
   * @param questsCompleted distinct non-board quests completed at least once
   * @param points total quest points
   * @param collections discovered collection ids, sorted
   * @param reputations reputation per faction
   * @param dailyBountiesCompleted total daily board quest completions
   * @param weeklyBountiesCompleted total weekly board quest completions
   */
  record PlayerQuestDetail(
      int questsCompleted,
      long points,
      List<String> collections,
      Map<String, Long> reputations,
      int dailyBountiesCompleted,
      int weeklyBountiesCompleted) {

    public static final PlayerQuestDetail EMPTY =
        new PlayerQuestDetail(0, 0L, List.of(), Map.of(), 0, 0);

    public PlayerQuestDetail {
      collections = List.copyOf(collections);
      reputations = Map.copyOf(reputations);
    }
  }
}
