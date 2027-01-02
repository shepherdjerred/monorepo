package com.shepherdjerred.thestorm.war.domain;

/** Which way one chunk is from another, as a compass has it. */
public enum Bearing {
  HERE,
  NORTH,
  NORTHEAST,
  EAST,
  SOUTHEAST,
  SOUTH,
  SOUTHWEST,
  WEST,
  NORTHWEST;

  private static final double PART = Math.PI / 8;

  /** Which way {@code to} is from {@code from}; north is towards lower z. */
  static Bearing of(Tile from, Tile to) {
    if (from.equals(to)) return HERE;
    var angle = Math.atan2(to.x() - from.x(), from.z() - to.z());
    if (Math.abs(angle) <= PART) return NORTH;
    if (Math.abs(angle) >= 7 * PART) return SOUTH;
    var east = angle > 0;
    if (Math.abs(angle) < 3 * PART) return east ? NORTHEAST : NORTHWEST;
    if (Math.abs(angle) <= 5 * PART) return east ? EAST : WEST;
    return east ? SOUTHEAST : SOUTHWEST;
  }
}
