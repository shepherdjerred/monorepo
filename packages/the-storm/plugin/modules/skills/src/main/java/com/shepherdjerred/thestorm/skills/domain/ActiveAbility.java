package com.shepherdjerred.thestorm.skills.domain;

/** Immutable definition of a player-activated skill ability. */
public record ActiveAbility(Skill skill, int unlockLevel, PerkMeta meta) {

  public ActiveAbility {
    if (unlockLevel < 0 || unlockLevel > Experience.MAX_LEVEL) {
      throw new IllegalArgumentException("unlockLevel must be between 0 and 1000: " + unlockLevel);
    }
  }

  public String id() {
    return meta.id();
  }

  public String name() {
    return meta.name();
  }

  public String description() {
    return meta.description();
  }
}
