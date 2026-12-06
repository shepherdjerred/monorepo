package com.shepherdjerred.thestorm.skills.domain;

import java.util.Locale;

/** Broad progression category grouping the twenty skills. */
public enum SkillCategory {
  GATHERING("Gathering"),
  COMBAT("Combat"),
  CRAFT_UTILITY("Craft & Utility"),
  ADVENTURE_ARCANE("Adventure & Arcane");

  private final String displayName;

  SkillCategory(String displayName) {
    this.displayName = displayName;
  }

  public String id() {
    return name().toLowerCase(Locale.ROOT);
  }

  public String displayName() {
    return displayName;
  }
}
