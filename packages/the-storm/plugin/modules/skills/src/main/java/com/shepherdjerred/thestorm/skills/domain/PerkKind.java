package com.shepherdjerred.thestorm.skills.domain;

/**
 * Category of a skill perk: always-active constant passive or mutually exclusive specialization.
 */
public enum PerkKind {
  CONSTANT(25, "Constant Passive"),
  SPECIALIZATION_1(150, "Specialization I"),
  SPECIALIZATION_2(500, "Specialization II");

  private final int defaultUnlockLevel;
  private final String displayName;

  PerkKind(int defaultUnlockLevel, String displayName) {
    this.defaultUnlockLevel = defaultUnlockLevel;
    this.displayName = displayName;
  }

  public int defaultUnlockLevel() {
    return defaultUnlockLevel;
  }

  public String displayName() {
    return displayName;
  }
}
