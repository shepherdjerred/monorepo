package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.OptionalInt;

/**
 * Ground levelled for a structure.
 *
 * @param at the middle, where y is the first air block
 * @param core half the width of a square level core; 0 for a round plot
 * @param edge how far the level part reaches past the core, and the slope after it
 * @param rock what the plot needs below it
 */
record Plot(Spot at, int core, Edge edge, Rock rock) {
  /** Blocks around a hanging building that stay free of rock below its roof. */
  private static final int CLEAR = 34;

  record Edge(double flat, double blend) {}

  /**
   * @param depth rock guaranteed below the surface
   * @param under the fixed underside a building hangs from, if one does
   */
  record Rock(int depth, OptionalInt under) {}

  boolean hangs() {
    return rock.under().isPresent();
  }

  /** How far past the clear space around a hanging building a column lies. */
  double away(int x, int z) {
    return Math.hypot(x - at.x(), z - at.z()) - CLEAR;
  }

  /**
   * How firmly the surface is levelled. A piece hung underneath only needs level ground at its
   * gate, not across its whole width.
   */
  double crest(int x, int z) {
    return hangs() ? 1 - Noise.smooth((Math.hypot(x - at.x(), z - at.z()) - 15) / 14) : hold(x, z);
  }

  /** 1 on the level part, falling to 0 across the blend. */
  double hold(int x, int z) {
    var dx = Math.max(0, Math.abs(x - at.x()) - core);
    var dz = Math.max(0, Math.abs(z - at.z()) - core);
    var far = edge.flat() + edge.blend();
    if (dx >= far || dz >= far) return 0;
    return 1 - Noise.smooth((Math.hypot(dx, dz) - edge.flat()) / edge.blend());
  }
}
