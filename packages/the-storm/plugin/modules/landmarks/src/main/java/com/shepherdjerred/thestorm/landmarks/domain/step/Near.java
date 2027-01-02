package com.shepherdjerred.thestorm.landmarks.domain.step;

import com.shepherdjerred.thestorm.landmarks.domain.Checks;

/**
 * Within so many blocks of a named spot.
 *
 * @param spot its name in the building
 */
public record Near(String spot, double radius) {
  public Near {
    Checks.positive("radius", radius);
  }
}
