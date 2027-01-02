package com.shepherdjerred.thestorm.war.domain;

import java.util.ArrayList;

/** A battlefield of 6 by 6 chunks with nothing in the way, which attackers enter at x = 0. */
final class Plain {

  static final Roads FLAT =
      (from, to) -> 16.0 * (Math.abs(from.x() - to.x()) + Math.abs(from.z() - to.z()));

  private Plain() {}

  static Conquest field(double captureSeconds) {
    var tiles = new ArrayList<Tile>();
    for (var x = 0; x < 6; x++) {
      for (var z = 0; z < 6; z++) tiles.add(new Tile(x, z));
    }
    return new Conquest(
        tiles, tiles.stream().filter(tile -> tile.x() == 0).toList(), captureSeconds, 0.5);
  }
}
