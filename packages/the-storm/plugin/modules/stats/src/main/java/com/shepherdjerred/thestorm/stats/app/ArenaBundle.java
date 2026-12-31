package com.shepherdjerred.thestorm.stats.app;

import com.shepherdjerred.thestorm.arena.app.store.ArenaStatsRead;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/** The arena part of a player's snapshot. */
record ArenaBundle(
    Map<String, Integer> bestWaves,
    int vaultsClaimed,
    List<StatsWire.SurvivalArenaProgress> survivalProgress,
    Optional<String> favoriteClass) {

  private static final String SURVIVAL_ROUND_PREFIX = "round_";
  static final ArenaBundle EMPTY = new ArenaBundle(Map.of(), 0, List.of(), Optional.empty());

  static ArenaBundle from(ArenaStatsRead.PlayerArenaSummary summary) {
    var survivalList =
        summary.survivalProgress().values().stream()
            .map(p ->
                new StatsWire.SurvivalArenaProgress(
                    p.arenaId(),
                    Math.max(0, p.runs()),
                    Math.max(0L, p.xp()),
                    p.bestEvent() > 0 ? SURVIVAL_ROUND_PREFIX + p.bestEvent() : null))
            .toList();
    return new ArenaBundle(
        summary.bestWaves(),
        Math.max(0, summary.vaultsClaimed()),
        survivalList,
        summary.favoriteClass());
  }
}
