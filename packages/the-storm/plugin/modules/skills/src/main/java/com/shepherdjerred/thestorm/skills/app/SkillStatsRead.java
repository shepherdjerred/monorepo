package com.shepherdjerred.thestorm.skills.app;

import com.shepherdjerred.thestorm.core.players.RecordedNames;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Read-only skill statistics backed by storage for cross-module readers. */
public interface SkillStatsRead extends RecordedNames {

  /** Stored power level, per-skill levels, and per-skill experience for {@code player}. */
  CompletableFuture<DetailedSkillProgress> detailedProgress(UUID player);

  /** Every player with a stored skills profile row. */
  CompletableFuture<Set<UUID>> knownPlayers();

  /**
   * Snapshot of a player's skill levels and experience keyed by lowercase skill name.
   *
   * @param powerLevel sum of levels across all skills
   * @param levels lowercase skill name to level
   * @param experience lowercase skill name to total experience
   */
  record DetailedSkillProgress(
      int powerLevel, Map<String, Integer> levels, Map<String, Long> experience) {

    public DetailedSkillProgress {
      levels = Map.copyOf(levels);
      experience = Map.copyOf(experience);
    }
  }
}
