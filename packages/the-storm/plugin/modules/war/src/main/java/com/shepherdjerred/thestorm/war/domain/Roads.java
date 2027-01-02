package com.shepherdjerred.thestorm.war.domain;

/** How far apart chunks are on foot, which hills and walls make quite unlike a map's distance. */
@FunctionalInterface
public interface Roads {

  /** Blocks walked from {@code from} to {@code to}; infinite when there is no way. */
  double walk(Tile from, Tile to);
}
