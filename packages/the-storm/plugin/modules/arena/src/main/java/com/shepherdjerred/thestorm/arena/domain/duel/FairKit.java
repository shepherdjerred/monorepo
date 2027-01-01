package com.shepherdjerred.thestorm.arena.domain.duel;

import java.util.Locale;

/** The host selects one preset for every fighter in a Fair match. */
public enum FairKit {
  SWORD,
  AXE_AND_SHIELD,
  SPEAR,
  ARCHER,
  CROSSBOW,
  SKIRMISHER,
  ALCHEMIST,
  SCOUT,
  HEAVY,
  BOXER;

  public String id() {
    return name().toLowerCase(Locale.ROOT).replace('_', '-');
  }

  static FairKit fromId(String id) {
    return valueOf(id.toUpperCase(Locale.ROOT).replace('-', '_'));
  }
}
