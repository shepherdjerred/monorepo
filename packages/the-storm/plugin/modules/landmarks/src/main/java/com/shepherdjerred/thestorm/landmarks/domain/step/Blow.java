package com.shepherdjerred.thestorm.landmarks.domain.step;

import com.shepherdjerred.thestorm.landmarks.domain.Checks;

/**
 * One strike of lightning.
 *
 * @param damage at mob level 0, before armour
 * @param radius who it reaches, in blocks
 */
public record Blow(double damage, double radius) {
  public Blow {
    Checks.positive("damage", damage);
    Checks.positive("radius", radius);
  }
}
