package com.shepherdjerred.thestorm.landmarks.domain.step;

/**
 * The health of a boss. The server allows an entity 1,024 points, so a boss with more takes less
 * from each hit instead.
 *
 * @param pool its real hit points
 */
public record Vitality(double pool) {
  static final double MOST = 1024;

  /** What the entity gets. */
  public double entity() {
    return Math.min(MOST, pool);
  }

  /** How much of each hit the entity feels. */
  public double felt() {
    return entity() / pool;
  }
}
