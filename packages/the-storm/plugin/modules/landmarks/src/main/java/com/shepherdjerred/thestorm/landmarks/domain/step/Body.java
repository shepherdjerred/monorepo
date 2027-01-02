package com.shepherdjerred.thestorm.landmarks.domain.step;

import com.shepherdjerred.thestorm.landmarks.domain.Checks;

/**
 * A mob before its level is added.
 *
 * @param health hit points for one player
 * @param damage of one hit
 * @param speed the movement speed attribute
 * @param scale its size; 1 is the vanilla size
 */
public record Body(double health, double damage, double speed, double scale) {
  public Body {
    Checks.positive("health", health);
    Checks.that(damage >= 0, "damage must not be negative: " + damage);
    Checks.that(speed > 0 && speed <= 1, "speed must be above 0 and at most 1: " + speed);
    Checks.that(scale >= 0.25 && scale <= 4, "scale must be 0.25 to 4: " + scale);
  }
}
