package com.shepherdjerred.thestorm.towns.domain.region;

/** Safety is independent of a player's permission to edit or use a region. */
public enum RegionProfile {
  /** Public arrivals: no player damage or natural changes to the preserved build. */
  SAFE,
  /** Games keep their own damage rules while the surrounding build remains protected. */
  ARENA,
  /** Preserved buildings allow ordinary survival damage. */
  PRESERVE,
  /**
   * A building out in a survival world. It is preserved, but life goes on in and around it: crops
   * and grass grow, and what falls to the ground is anyone's.
   */
  PLACE,
  /** The part of a {@link #PLACE} where players arrive, which is also safe like {@link #SAFE}. */
  HAVEN;

  public boolean preventsPlayerDamage() {
    return this == SAFE || this == HAVEN;
  }

  /** True for buildings that belong to the survival world around them. */
  public boolean isPlace() {
    return this == PLACE || this == HAVEN;
  }
}
