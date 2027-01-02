package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.fl;

import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import org.jspecify.annotations.Nullable;

/** The ground of one island, each column measured once. */
final class Columns {
  final Island island;
  private final Ground ground;
  private final Map<Long, Optional<Span>> known = new HashMap<>();

  Columns(Ground ground, Island island) {
    this.ground = ground;
    this.island = island;
  }

  @Nullable Span at(int x, int z) {
    return known
        .computeIfAbsent(Grid.key(x, z), k -> Optional.ofNullable(ground.span(island, x, z)))
        .orElse(null);
  }

  /** Whether there is ground all around a column, a little way off. */
  boolean inland(int x, int z) {
    for (var q = 0; q < 8; q++) {
      var a = q * Math.PI / 4;
      if (at(fl(x + Math.cos(a) * 6), fl(z + Math.sin(a) * 6)) == null) return false;
    }
    return true;
  }

  /** The water near a column that a road must stay over, or a very low number. */
  double flood(int x, int z) {
    var flood = -999.0;
    for (var dx = -5; dx <= 5; dx++) {
      for (var dz = -5; dz <= 5; dz++) {
        var s = at(x + dx, z + dz);
        if (s != null && s.wet()) flood = Math.max(flood, s.water() + 2);
      }
    }
    return flood;
  }
}
