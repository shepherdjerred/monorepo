package com.shepherdjerred.thestorm.spells.domain.lasting;

import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;

/**
 * A zone that travels in a straight line (Vortex's tornado, Glacier's ice wall): it starts at
 * {@code start} and moves {@code step} further with every pulse, so its {@code index}th pulse
 * happens at {@link #at}. A late tick skips a pulse rather than firing it twice ({@link Zones}), so
 * the zone never jumps backwards and never lands twice in one place.
 *
 * @param start where the first pulse happens
 * @param step how far it moves between pulses
 */
public record Travel(Vec3 start, Vec3 step) {

  /** Where the {@code index}th pulse (0 for the first) happens. */
  public Vec3 at(int index) {
    if (index < 0) {
      throw new IllegalArgumentException("pulses count from 0: " + index);
    }
    return start.plus(step.times(index));
  }
}
