package com.shepherdjerred.thestorm.skills.domain;

/** Immutable definition of a constant passive or specialization perk for one skill. */
public record PerkDefinition(Skill skill, PerkKind kind, int unlockLevel, PerkMeta meta) {

  public PerkDefinition {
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
