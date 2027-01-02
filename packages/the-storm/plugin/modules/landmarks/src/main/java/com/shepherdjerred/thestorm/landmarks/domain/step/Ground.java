package com.shepherdjerred.thestorm.landmarks.domain.step;

import com.shepherdjerred.thestorm.landmarks.domain.Spot;

/**
 * The room a fight happens in. Its mobs are brought back when they leave it.
 *
 * @param centre the named spot in the middle of its floor
 * @param up how far it reaches above that spot
 * @param down how far it reaches below
 */
public record Ground(String centre, double radius, double up, double down) {
  public Ground {
    var _ = new Reach(radius, up, down);
  }

  public boolean holds(Spot middle, Spot who) {
    return new Reach(radius, up, down).holds(middle, who);
  }
}
