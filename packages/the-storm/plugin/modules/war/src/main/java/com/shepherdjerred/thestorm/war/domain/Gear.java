package com.shepherdjerred.thestorm.war.domain;

import java.util.Arrays;
import java.util.List;
import java.util.Optional;

/** What an army's automatons wear and wield. */
public enum Gear {
  NONE,
  LEATHER,
  COPPER,
  IRON,
  DIAMOND,
  /** A bit of everything, as a town would really bring. */
  MIXED;

  private static final List<Gear> MIX = List.of(IRON, LEATHER, COPPER, NONE, DIAMOND, COPPER);

  /** The name players type. */
  public String key() {
    return switch (this) {
      case NONE -> "none";
      case LEATHER -> "leather";
      case COPPER -> "copper";
      case IRON -> "iron";
      case DIAMOND -> "diamond";
      case MIXED -> "mixed";
    };
  }

  public static Optional<Gear> named(String key) {
    return Arrays.stream(values()).filter(gear -> gear.key().equals(key)).findFirst();
  }

  /** What automaton {@code number} of the army gets; never {@link #MIXED}. */
  public Gear of(int number) {
    return this == MIXED ? MIX.get(Math.floorMod(number, MIX.size())) : this;
  }
}
