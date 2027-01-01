package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.Comparator;

/**
 * Where somebody new to the world stands: on the land side of the middlemost skyport, looking
 * through it at the open sky.
 *
 * @param at the block their feet are in
 * @param yaw the way they look, in degrees clockwise from south
 */
public record Arrival(Spot at, int yaw) {
  /** How far inland to look for a clear spot. */
  private static final int SEARCH = 12;

  static Arrival find(Isles isles) {
    var port =
        isles.plan().built().structures().stream()
            .map(Structure::site)
            .filter(s -> s.kind() == Kind.SKYPORT)
            .min(Comparator.comparingDouble(s -> Math.hypot(s.x(), s.z())))
            .orElseThrow();
    for (var k = 2; k < SEARCH; k++) {
      var back = port.kind().radius() + k;
      var x = port.x() - Turn.dx(port.turn()) * back;
      var z = port.z() - Turn.dz(port.turn()) * back;
      var y = floor(isles, port.host(), x, z) + 1;
      var c = isles.chunk(x >> 4, z >> 4);
      if (c.get(x, y - 1, z) != null && c.open(x, y, z) && c.open(x, y + 1, z)) {
        return new Arrival(new Spot(x, y, z), port.turn() * 90);
      }
    }
    throw new IllegalStateException("Nowhere to stand before the skyport at " + port.line().from());
  }

  /** Top of the road, or of the ground beside it. */
  private static int floor(Isles isles, Island land, int x, int z) {
    var road = isles.plan().road().at(x, z);
    if (road != null && !road.slab()) return road.feet() - 1;
    var ground = isles.ground().span(land, x, z);
    return ground == null ? BlockChunk.LOW : ground.top();
  }
}
