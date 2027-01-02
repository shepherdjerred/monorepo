package com.shepherdjerred.thestorm.skylands.domain.isles;

import com.shepherdjerred.thestorm.skylands.domain.isles.Island.Shape;
import org.jspecify.annotations.Nullable;

/** Fills the columns of an island with rock, soil and liquid. */
final class Rock {
  static final Block ANDESITE = Block.of("andesite");
  static final Block WATER = Block.of("water");
  static final Block LAVA = Block.of("lava");
  private static final Block DEEPSLATE = Block.of("deepslate[axis=y]");
  private static final Block TUFF = Block.of("tuff");
  private static final Block GRANITE = Block.of("granite");
  private static final Block DIORITE = Block.of("diorite");
  private static final Block ICE = Block.of("ice");
  private static final Block MAGMA = Block.of("magma_block");
  private static final Block BLACKSTONE = Block.of("blackstone");
  private static final Block BASALT = Block.of("basalt");

  private final Noise noise;
  private final BiomeMap biomes;

  Rock(Noise noise, BiomeMap biomes) {
    this.noise = noise;
    this.biomes = biomes;
  }

  void lay(Patch patch) {
    for (var dz = 0; dz < 16; dz++) {
      for (var dx = 0; dx < 16; dx++) {
        var s = patch.at(dx, dz);
        if (s == null) continue;
        var column = new Column(patch, s, dx, dz);
        column.fill();
        column.flood();
      }
    }
  }

  private final class Column {
    private final BlockChunk c;
    private final boolean over;
    private final Span s;
    private final Family family;
    private final int x;
    private final int z;
    private final Soil soil;

    /** Depth at which the rock turns to deepslate, less the depth itself. */
    private final double deep;

    /** Shift of the level seams in this column. */
    private final int seam;

    Column(Patch patch, Span s, int dx, int dz) {
      this.s = s;
      c = patch.chunk;
      over = patch.arch;
      family = s.island().family;
      x = patch.x(dx);
      z = patch.z(dz);
      var skin = patch.skin(s, dx, dz);
      soil =
          new Soil(
              skin,
              cliff(skin, patch.slope(s, dx, dz)),
              noise.at(x / 13.0, z / 13.0, 11),
              noise.at(x / 5.0, z / 5.0, 12));
      deep = 7 * noise.at(x / 19.0, z / 19.0, 13);
      seam = (int) Math.round(3 * noise.at(x / 37.0, z / 37.0, 16));
    }

    /** How far past walkable the slope is, and now and then bare rock along a coast. */
    private int cliff(IsleBiome skin, int slope) {
      if (s.island().shape == Shape.SPIRE) return 9;
      var limit = skin.family() == Family.STORM ? 4 : 5;
      if (slope >= limit && s.hold() < .5) return slope - limit + 1;
      var coast = s.r() > .93 && s.island().land() && s.hold() == 0;
      return coast && noise.at(x / 31.0, z / 31.0, 15) > .3 ? 4 : 0;
    }

    void fill() {
      var thin = s.top() - s.bottom() < 5;
      for (var y = s.bottom(); y <= s.top(); y++) {
        if (over && !c.open(x, y, z)) continue;
        var depth = s.top() - y;
        var ground = thin || y > s.bottom() + 2 ? ground(depth, y) : null;
        c.set(x, y, z, ground == null ? stone(depth, y) : ground);
      }
    }

    private @Nullable Block ground(int depth, int y) {
      return s.wet() ? soil.bed(depth) : soil.at(depth, y);
    }

    private Block stone(int depth, int y) {
      return soil.cliff() > 0 && depth < 14 && strata(y) ? ANDESITE : rock(depth, y);
    }

    /** Thin level seams, so a bare cliff reads as layered rock. */
    private boolean strata(int y) {
      var q = Math.floorMod(y + seam, 11);
      return (q == 0 || q == 1 || q == 7) && noise.at(x / 41.0, y / 19.0, z / 41.0, 17) > -.05;
    }

    private Block rock(int depth, int y) {
      var v = noise.at(x / 11.0, y / 8.0, z / 11.0, 14);
      var storm = family == Family.STORM;
      if (depth + deep > (storm ? 16 : 30)) return v > .62 ? TUFF : DEEPSLATE;
      if (v > .6) return storm ? TUFF : ANDESITE;
      if (v < -.7 && depth > 9) return family == Family.FROST ? DIORITE : GRANITE;
      return storm && v > .3 ? TUFF : Soil.STONE;
    }

    void flood() {
      if (!s.wet()) return;
      var lava = s.island().lava;
      var frozen = !lava && biomes.biome(s.island(), x, z).snowy();
      for (var y = s.top() + 1; y <= s.water(); y++) {
        c.set(x, y, z, lava ? LAVA : frozen && y == s.water() ? ICE : WATER);
      }
      if (!lava) return;
      c.set(x, s.top(), z, soil.fine() > .3 ? MAGMA : soil.fine() > -.2 ? BLACKSTONE : BASALT);
    }
  }
}
