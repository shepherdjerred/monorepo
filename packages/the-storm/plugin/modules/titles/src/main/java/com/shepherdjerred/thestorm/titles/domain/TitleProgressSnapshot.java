package com.shepherdjerred.thestorm.titles.domain;

import java.util.Map;

/**
 * Pure snapshot of a player's progression across every title source.
 *
 * @param skills skill levels (lowercase skill id -> level) and total power level
 * @param trackLevels track levels (lowercase track id -> level)
 * @param activity playtime, quests, arena wave, and advancement counts
 */
public record TitleProgressSnapshot(
    SkillSnapshot skills, Map<String, Integer> trackLevels, ActivitySnapshot activity) {

  public TitleProgressSnapshot {
    trackLevels = Map.copyOf(trackLevels);
  }

  public static TitleProgressSnapshot empty() {
    return new TitleProgressSnapshot(
        new SkillSnapshot(Map.of(), 0), Map.of(), new ActivitySnapshot(0, 0, 0, 0));
  }

  /** Skill levels and total power level. */
  public record SkillSnapshot(Map<String, Integer> levels, int powerLevel) {
    public SkillSnapshot {
      levels = Map.copyOf(levels);
      if (powerLevel < 0) {
        throw new IllegalArgumentException("powerLevel must be >= 0: " + powerLevel);
      }
    }

    public int level(String skillId) {
      return levels.getOrDefault(skillId, 0);
    }
  }

  /** Playtime, quest, arena, and advancement progress. */
  public record ActivitySnapshot(
      int playtimeHours, int completedQuests, int bestArenaWave, int completedAdvancements) {
    public ActivitySnapshot {
      if (playtimeHours < 0
          || completedQuests < 0
          || bestArenaWave < 0
          || completedAdvancements < 0) {
        throw new IllegalArgumentException("activity counters must be >= 0");
      }
    }
  }
}
