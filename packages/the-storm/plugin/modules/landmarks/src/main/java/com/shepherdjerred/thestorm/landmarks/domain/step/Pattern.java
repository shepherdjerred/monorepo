package com.shepherdjerred.thestorm.landmarks.domain.step;

/**
 * Which parts of a round floor lightning strikes. From anywhere on the floor, every pattern leaves
 * room to stand within five blocks, which a player can walk before the strike.
 */
public enum Pattern {
  /** Every other ring. The floor of the summit is laid in the same rings. */
  RINGS,
  /** Every other slice. */
  SLICES,
  /** Two broad bars across the middle. */
  CROSS,
  /** Broad stripes from wall to wall. */
  STRIPES;

  /** Width of one ring, as the floor is laid. */
  static final double RING = 2.4;

  private static final int SLICES_AROUND = 8;
  private static final double BAR = 2.6;
  private static final double STRIPE = 4;

  /**
   * Whether a part of the floor is struck.
   *
   * @param dx east of the centre
   * @param dz south of it
   * @param turn any number: shifts the pattern
   */
  public boolean strikes(double dx, double dz, int turn) {
    var r = Math.hypot(dx, dz);
    return switch (this) {
      case RINGS -> Math.floorMod((int) (r / RING) + turn, 2) == 0;
      case SLICES -> {
        var slice = (Math.atan2(dx, dz) / (2 * Math.PI) + 1) * SLICES_AROUND;
        yield Math.floorMod((int) slice + turn, 2) == 0;
      }
      case CROSS -> {
        // Upright one time, leaning the next.
        var half = Math.sqrt(0.5);
        var a = Math.floorMod(turn, 2) == 0 ? dx : (dx + dz) * half;
        var b = Math.floorMod(turn, 2) == 0 ? dz : (dx - dz) * half;
        yield Math.min(Math.abs(a), Math.abs(b)) <= BAR;
      }
      case STRIPES -> {
        var angle = Math.floorMod(turn, 4) * Math.PI / 4;
        var across = dx * Math.sin(angle) + dz * Math.cos(angle);
        yield Math.floorMod((int) Math.floor(across / STRIPE) + Math.floorDiv(turn, 4), 2) == 0;
      }
    };
  }
}
