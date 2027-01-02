package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.List;
import org.jspecify.annotations.Nullable;

/**
 * The biomes of one column. The air takes the biome of the nearest ground above or below, and open
 * sky that of the nearest land. Belongs to the thread that asked for it.
 */
final class BiomeColumn {
  private final List<Span> spans;
  private final @Nullable IsleBiome[] found;
  private final Ground ground;
  private final int x;
  private final int z;
  private final IsleBiome sky;

  BiomeColumn(Ground ground, IsleBiome sky, int x, int z) {
    this.ground = ground;
    this.sky = sky;
    this.x = x;
    this.z = z;
    spans = ground.column(x, z);
    found = new @Nullable IsleBiome[spans.size()];
  }

  boolean stands(int atX, int atZ) {
    return x == atX && z == atZ;
  }

  /** The biome at a height. */
  IsleBiome at(int y) {
    var best = -1;
    var near = 1e9;
    for (var k = 0; k < spans.size(); k++) {
      var d = distance(spans.get(k), y);
      if (d < near) {
        near = d;
        best = k;
      }
    }
    if (best < 0) return sky;
    var known = found[best];
    if (known != null) return known;
    var biome = ground.biomes.biome(spans.get(best).island(), x, z);
    found[best] = biome;
    return biome;
  }

  /** Air belongs to the ground below it more than to the rock above. */
  private static double distance(Span s, int y) {
    if (y > s.top()) return (y - s.top()) * .5;
    return y < s.bottom() ? s.bottom() - y : 0;
  }
}
