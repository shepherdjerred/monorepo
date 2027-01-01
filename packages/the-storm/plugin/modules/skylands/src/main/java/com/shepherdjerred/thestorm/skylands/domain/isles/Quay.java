package com.shepherdjerred.thestorm.skylands.domain.isles;

/**
 * A dock: within {@code half} of its middle the coast is a straight line with level ground behind
 * and open sky in front. Past that, and below, it is rough rock.
 */
record Quay(Spot at, int turn, int half, Depth depth) {
  /**
   * @param back level ground behind the line
   * @param rock rock guaranteed below it
   */
  record Depth(int back, int rock) {}

  /** Blocks in front of the line; negative behind it. */
  int ahead(int x, int z) {
    return (x - at.x()) * Turn.dx(turn) + (z - at.z()) * Turn.dz(turn);
  }

  /** Blocks past the straight part, to either side. */
  int aside(int x, int z) {
    var across = Math.abs((x - at.x()) * Turn.dz(turn) - (z - at.z()) * Turn.dx(turn));
    return Math.max(0, across - half);
  }

  /** How far past the straight part the coast is reshaped. */
  double flare() {
    return 6 + half * .5;
  }

  /** Whether it has any say over a column. */
  boolean reaches(int x, int z) {
    var ahead = ahead(x, z);
    return aside(x, z) < flare() && ahead >= -depth.back() - 30 && ahead <= 70;
  }
}
