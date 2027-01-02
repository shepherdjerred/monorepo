package com.shepherdjerred.thestorm.war.domain;

/**
 * An arrow in the air, by the server's own rule: each tick it moves, slows a little and drops.
 *
 * @param at where it is
 * @param velocity how far it moves in a tick
 */
public record Flight(Point at, Point velocity) {

  private static final double DRAG = 0.99;
  private static final Point GRAVITY = new Point(0, -0.05, 0);

  /** The arrow a tick later, if nothing is in its way. */
  public Flight next() {
    return new Flight(at.plus(velocity), velocity.times(DRAG).plus(GRAVITY));
  }
}
