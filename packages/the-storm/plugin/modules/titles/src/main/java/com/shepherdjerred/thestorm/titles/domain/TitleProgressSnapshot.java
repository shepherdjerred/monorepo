package com.shepherdjerred.thestorm.titles.domain;

import java.util.Map;
import java.util.Set;

/**
 * Pure snapshot of a player's progression across every title source.
 *
 * @param skills skill levels (lowercase skill id -> level) and total power level
 * @param trackLevels track levels (lowercase track id -> level)
 * @param activity playtime, quests, arena wave, and advancement counts
 * @param permissions the catalog's title permission nodes the player holds
 * @param granted ids of the titles the player has been given
 * @param pending sources whose progress is still loading for this player; their titles are neither
 *     unlocked nor locked yet
 */
public record TitleProgressSnapshot(
    SkillSnapshot skills,
    Map<String, Integer> trackLevels,
    ActivitySnapshot activity,
    Set<String> permissions,
    Set<String> granted,
    Set<TitleSource> pending) {

  public TitleProgressSnapshot {
    trackLevels = Map.copyOf(trackLevels);
    permissions = Set.copyOf(permissions);
    granted = Set.copyOf(granted);
    pending = Set.copyOf(pending);
  }

  public static TitleProgressSnapshot empty() {
    return new TitleProgressSnapshot(
        new SkillSnapshot(Map.of(), 0),
        Map.of(),
        new ActivitySnapshot(0, 0, 0, 0),
        Set.of(),
        Set.of(),
        Set.of());
  }

  /** Whether {@code source}'s progress is loaded, so its titles can be judged. */
  public boolean knows(TitleSource source) {
    return !pending.contains(source);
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
