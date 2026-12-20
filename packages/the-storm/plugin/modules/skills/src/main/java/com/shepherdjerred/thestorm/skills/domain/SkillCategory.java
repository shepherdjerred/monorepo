package com.shepherdjerred.thestorm.skills.domain;

import java.util.Locale;

/** Broad progression category grouping the twenty skills. */
public enum SkillCategory {
  GATHERING(SkillsCopy.categoryGathering()),
  COMBAT(SkillsCopy.categoryCombat()),
  CRAFT_UTILITY(SkillsCopy.categoryCraftUtility()),
  ADVENTURE_ARCANE(SkillsCopy.categoryAdventureArcane());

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
