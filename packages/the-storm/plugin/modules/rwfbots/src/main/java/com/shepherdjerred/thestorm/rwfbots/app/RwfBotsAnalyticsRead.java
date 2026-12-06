package com.shepherdjerred.thestorm.rwfbots.app;

import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/**
 * Cross-module read-only analytics view over bot personality records and player-bot bonds. All
 * methods run off the main thread.
 */
public interface RwfBotsAnalyticsRead {

  /** Aggregate performance and OpenSkill summary for one bot personality. */
  record BotPersonalitySummary(
      String personalityId,
      String displayName,
      int matches,
      int wins,
      int kills,
      int deaths,
      int plants,
      int defuses,
      double mu,
      double sigma) {}

  /** Summary of one player's bond with a bot personality. */
  record PlayerBotBondSummary(
      String personalityId,
      String botName,
      int level,
      int points,
      int matchesTogether,
      int winsTogether,
      int matchesAgainst,
      int clutchSaves,
      int coObjectives) {}

  /**
   * Top {@code limit} personalities with at least one played match, ordered by {@code mu DESC, wins
   * DESC}.
   */
  CompletableFuture<List<BotPersonalitySummary>> topPersonalities(int limit);

  /**
   * Top {@code limit} bonds for {@code player}, ordered by {@code points DESC, matches_together
   * DESC}.
   */
  CompletableFuture<List<PlayerBotBondSummary>> topBonds(UUID player, int limit);
}
