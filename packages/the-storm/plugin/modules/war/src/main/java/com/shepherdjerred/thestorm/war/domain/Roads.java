package com.shepherdjerred.thestorm.war.domain;

/** How far apart chunks are on foot, which hills and walls make quite unlike a map's distance. */
@FunctionalInterface
public interface Roads {

  /** Blocks walked from {@code from} to {@code to}; infinite when there is no way. */
  double walk(Tile from, Tile to);

  /** Whether anybody can stand in {@code tile}, as nobody can in deep water or on a cliff. */
  default boolean standable(Tile tile) {
    return Double.isFinite(walk(tile, tile));
  }
}
