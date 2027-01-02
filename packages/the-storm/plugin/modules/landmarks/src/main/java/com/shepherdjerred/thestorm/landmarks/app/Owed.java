package com.shepherdjerred.thestorm.landmarks.app;

/**
 * Rewards a player has earned at one site and not taken yet.
 *
 * @param first how many for a first win, which is 0 or 1
 * @param again how many for later wins
 */
public record Owed(int first, int again) {
  public static final Owed NOTHING = new Owed(0, 0);

  public boolean nothing() {
    return first == 0 && again == 0;
  }
}
