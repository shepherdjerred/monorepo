package com.shepherdjerred.thestorm.skills.domain;

import java.util.Optional;

/** Mastery rank tiers across the 0–1000 skill progression scale. */
public enum SkillTier {
  NOVICE(0, SkillsCopy.tierNovice(), "#9E9E9E"),
  INITIATE(50, SkillsCopy.tierInitiate(), "#E0E0E0"),
  APPRENTICE(100, SkillsCopy.tierApprentice(), "#55FF55"),
  JOURNEYMAN(250, SkillsCopy.tierJourneyman(), "#55FFFF"),
  EXPERT(500, SkillsCopy.tierExpert(), "#AA55FF"),
  MASTER(750, SkillsCopy.tierMaster(), "#FFAA00"),
  GRANDMASTER(1000, SkillsCopy.tierGrandmaster(), "#FFD700");

  private final int minLevel;
  private final String displayName;
  private final String hexColor;

  SkillTier(int minLevel, String displayName, String hexColor) {
    this.minLevel = minLevel;
    this.displayName = displayName;
    this.hexColor = hexColor;
  }

  public int minLevel() {
    return minLevel;
  }

  public String displayName() {
    return displayName;
  }

  public String hexColor() {
    return hexColor;
  }

  /** Returns the highest tier whose threshold {@code level} has reached. */
  public static SkillTier forLevel(int level) {
    if (level < 0 || level > Experience.MAX_LEVEL) {
      throw new IllegalArgumentException(
          "level must be between 0 and " + Experience.MAX_LEVEL + ": " + level);
    }
    var tiers = values();
    for (int i = tiers.length - 1; i >= 0; i--) {
      if (level >= tiers[i].minLevel) {
        return tiers[i];
      }
    }
    return NOVICE;
  }

  /** Returns the next tier above this one, or empty for {@link #GRANDMASTER}. */
  public Optional<SkillTier> next() {
    return switch (this) {
      case NOVICE -> Optional.of(INITIATE);
      case INITIATE -> Optional.of(APPRENTICE);
      case APPRENTICE -> Optional.of(JOURNEYMAN);
      case JOURNEYMAN -> Optional.of(EXPERT);
      case EXPERT -> Optional.of(MASTER);
      case MASTER -> Optional.of(GRANDMASTER);
      case GRANDMASTER -> Optional.empty();
    };
  }
}
