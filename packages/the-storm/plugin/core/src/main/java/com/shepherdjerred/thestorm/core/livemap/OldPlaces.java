package com.shepherdjerred.thestorm.core.livemap;

/**
 * Places from before the current world began. Each kind has its own marker set beside the current
 * one, and a place is in exactly one of the two. The web map groups every set whose id starts with
 * {@link #PREFIX}.
 */
public final class OldPlaces {

  public static final String PREFIX = "thestorm-old-";

  private OldPlaces() {}

  /**
   * Whether a visitor who never chose sees the old sets hidden. They start visible until the
   * redesigned web map, which groups them, is the one everybody gets.
   */
  public static boolean hiddenByDefault() {
    return false;
  }
}
