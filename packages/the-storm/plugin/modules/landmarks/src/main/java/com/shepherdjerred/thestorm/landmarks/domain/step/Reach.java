package com.shepherdjerred.thestorm.landmarks.domain.step;

import com.shepherdjerred.thestorm.landmarks.domain.Checks;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;

/**
 * How far a room reaches from a spot in the middle of its floor.
 *
 * @param up how far it reaches above that spot
 * @param down how far it reaches below
 */
public record Reach(double radius, double up, double down) {
  public Reach {
    Checks.positive("radius", radius);
    Checks.that(up > 0 && down >= 0, "a room reaches upward from its centre");
  }

  public boolean holds(Spot middle, Spot who) {
    return middle.flat(who) <= radius && who.y() >= middle.y() - down && who.y() <= middle.y() + up;
  }
}
