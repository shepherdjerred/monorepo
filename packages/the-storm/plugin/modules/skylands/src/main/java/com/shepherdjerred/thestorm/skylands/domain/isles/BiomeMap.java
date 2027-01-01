package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.fl;

/** Which biome each column of an island belongs to. */
final class BiomeMap {
  /** Width of one biome cell. */
  private static final double CELL = 215.0;

  private final Noise noise;

  BiomeMap(Noise noise) {
    this.noise = noise;
  }

  /**
   * @param border distance to the nearest different biome
   * @param next that biome
   */
  record Patch(IsleBiome biome, double border, IsleBiome next) {}

  IsleBiome biome(Island i, int x, int z) {
    return i.biomes.size() == 1 ? i.biomes.getFirst() : patch(i, x, z).biome();
  }

  /** Jittered cells with wandering edges. */
  Patch patch(Island i, int x, int z) {
    if (i.biomes.size() == 1) return new Patch(i.biomes.getFirst(), 99, i.biomes.getFirst());
    var wideX = 34 * noise.at(x / 90.0, z / 90.0, 61);
    var wideZ = 34 * noise.at(x / 90.0, z / 90.0, 62);
    var px = x + wideX + 5 * noise.at(x / 12.0, z / 12.0, 63);
    var pz = z + wideZ + 5 * noise.at(x / 12.0, z / 12.0, 64);
    var cx = fl(px / CELL);
    var cz = fl(pz / CELL);
    var far = new double[9];
    var owner = new IsleBiome[9];
    var best = 0;
    for (var k = 0; k < 9; k++) {
      var gx = cx + k % 3 - 1;
      var gz = cz + k / 3 - 1;
      var dx = (gx + .15 + .7 * noise.unit(gx, 0, gz, 65)) * CELL - px;
      var dz = (gz + .15 + .7 * noise.unit(gx, 1, gz, 65)) * CELL - pz;
      far[k] = Math.hypot(dx, dz);
      owner[k] = owner(i, gx, gz);
      if (far[k] < far[best]) best = k;
    }
    var next = 1e9;
    var other = owner[best];
    for (var k = 0; k < 9; k++) {
      if (owner[k] != owner[best] && far[k] < next) {
        next = far[k];
        other = owner[k];
      }
    }
    return new Patch(owner[best], (next - far[best]) / 2, other);
  }

  private static IsleBiome owner(Island i, int gx, int gz) {
    var size = i.biomes.size();
    var deal = gx * 2 + gz * (size == 4 ? 1 : 3) + (int) (i.seed >>> 40 & 7);
    return i.biomes.get(Math.floorMod(deal, size));
  }

  /**
   * What covers the ground. Near a border the two biomes mix in clumps: a wide band where snow
   * ends, a narrow one elsewhere.
   */
  IsleBiome skin(Island i, int x, int z) {
    if (i.biomes.size() == 1) return i.biomes.getFirst();
    var p = patch(i, x, z);
    if (p.biome().boggy() || p.next().boggy()) return p.biome();
    var band = p.biome().snowy() != p.next().snowy() ? 8.0 : 3.0;
    if (p.border() >= band) return p.biome();
    var clump = .5 + .5 * noise.at(x / 5.0, z / 5.0, 66);
    return clump < .5 - .5 * p.border() / band ? p.next() : p.biome();
  }
}
