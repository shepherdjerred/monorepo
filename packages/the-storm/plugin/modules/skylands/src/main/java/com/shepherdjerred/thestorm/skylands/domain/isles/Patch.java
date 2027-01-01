package com.shepherdjerred.thestorm.skylands.domain.isles;

import org.jspecify.annotations.Nullable;

/**
 * The columns one island or arch fills in a chunk, and two more on every side so that slopes and
 * shores can be read at its edge.
 */
final class Patch {
  private static final int WIDE = 20;

  final BlockChunk chunk;

  /** An arch gives way to whatever is already there. */
  final boolean arch;

  private final @Nullable Span[] spans = new @Nullable Span[WIDE * WIDE];
  private final @Nullable IsleBiome[] skins = new @Nullable IsleBiome[BlockChunk.LAYER];
  private final BiomeMap biomes;

  private Patch(BlockChunk chunk, BiomeMap biomes, boolean arch) {
    this.chunk = chunk;
    this.biomes = biomes;
    this.arch = arch;
  }

  /** Measures one column of whatever the patch is made from. */
  @FunctionalInterface
  interface Source {
    @Nullable Span at(int x, int z);
  }

  /** Measures a patch, or null when it holds nothing. */
  static @Nullable Patch measure(BlockChunk chunk, BiomeMap biomes, boolean arch, Source source) {
    var out = new Patch(chunk, biomes, arch);
    var any = false;
    for (var k = 0; k < WIDE * WIDE; k++) {
      out.spans[k] = source.at(chunk.x0() - 2 + k % WIDE, chunk.z0() - 2 + k / WIDE);
      any |= out.spans[k] != null;
    }
    return any ? out : null;
  }

  /** A column by its place in the chunk, from -2 to 17. */
  @Nullable Span at(int dx, int dz) {
    return spans[(dz + 2) * WIDE + dx + 2];
  }

  int x(int dx) {
    return chunk.x0() + dx;
  }

  int z(int dz) {
    return chunk.z0() + dz;
  }

  /** What covers the ground of a column of the chunk that is not empty. */
  IsleBiome skin(Span s, int dx, int dz) {
    var known = skins[dz * 16 + dx];
    if (known != null) return known;
    var skin = biomes.skin(s.island(), x(dx), z(dz));
    skins[dz * 16 + dx] = skin;
    return skin;
  }

  /** The largest step from a column to those two blocks away. */
  int slope(Span s, int dx, int dz) {
    var most = 0;
    for (var k = 0; k < 4; k++) {
      var o = at(dx + Turn.dx(k) * 2, dz + Turn.dz(k) * 2);
      if (o != null) most = Math.max(most, Math.abs(o.top() - s.top()));
    }
    return most;
  }

  /** Lowest and highest ground among the columns thick enough to hold something, or null. */
  @Nullable Reach reach(int thick) {
    var low = Integer.MAX_VALUE;
    var high = Integer.MIN_VALUE;
    for (var s : spans) {
      if (s == null || s.top() - s.bottom() <= thick) continue;
      low = Math.min(low, s.bottom());
      high = Math.max(high, s.top());
    }
    return low > high ? null : new Reach(low, high);
  }

  record Reach(int low, int high) {}
}
