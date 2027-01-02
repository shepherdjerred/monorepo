package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.stream.IntStream;
import org.jspecify.annotations.Nullable;

/** A region of the world as colours, to send rays through. */
final class Volume {
  static final int SIDE = 1024;
  private static final int CHUNKS = SIDE / 16;
  private static final int HEIGHT = BlockChunk.HIGH - BlockChunk.LOW;
  private static final double EDGE = 1e-6;

  /** Colour of each block, with this bit set; 0 is air. */
  private static final int SOLID = 1 << 24;

  private final int x0;
  private final int z0;
  private final int[] cells = new int[SIDE * SIDE * HEIGHT];

  /**
   * @param low the corner with the lowest coordinates
   */
  Volume(Isles isles, Colors colors, Spot low) {
    x0 = low.x() & ~15;
    z0 = low.z() & ~15;
    IntStream.range(0, CHUNKS * CHUNKS)
        .parallel()
        .mapToObj(k -> TreeShapes.chunk(isles, (x0 >> 4) + k % CHUNKS, (z0 >> 4) + k / CHUNKS))
        .forEach(c -> c.each((x, y, z, b) -> add(colors, new Spot(x, y, z), b)));
  }

  private void add(Colors colors, Spot at, Block b) {
    if (slight(b.name())) return;
    cells[((at.y() - BlockChunk.LOW) * SIDE + at.z() - z0) * SIDE + at.x() - x0] =
        SOLID | colors.of(b);
  }

  /** Too small to fill a whole block with colour. */
  private static boolean slight(String name) {
    return name.equals("short_grass")
        || name.equals("fern")
        || name.equals("seagrass")
        || name.equals("dead_bush")
        || name.equals("light");
  }

  /**
   * Where a ray first meets a block.
   *
   * @param far distance along the ray
   * @param side 0, 1 or 2 for a face across x, y or z
   * @param out 1 when the face looks toward higher coordinates, otherwise -1
   */
  record Hit(double far, int side, int out, int color) {}

  /**
   * Steps from block to block along a ray.
   *
   * @param way of length 1
   */
  @Nullable Hit cast(Vec from, Vec way, double most) {
    return new Ray(from, way).run(most);
  }

  /** A walk through the grid. Each array holds x, y and z. */
  private final class Ray {
    private static final int[] LIMIT = {SIDE, HEIGHT, SIDE};
    private static final int[] STRIDE = {1, SIDE * SIDE, SIDE};

    private final double[] from;
    private final double[] way;
    private final int[] at = new int[3];
    private final double[] next = new double[3];

    Ray(Vec from, Vec way) {
      this.from = new double[] {from.x() - x0, from.y() - BlockChunk.LOW, from.z() - z0};
      this.way = new double[] {way.x(), way.y(), way.z()};
    }

    @Nullable Hit run(double most) {
      var t = 0.0;
      var end = most;
      for (var a = 0; a < 3; a++) {
        var in = -from[a] / way[a];
        var out = (LIMIT[a] - from[a]) / way[a];
        t = Math.max(t, Math.min(in, out));
        end = Math.min(end, Math.max(in, out));
      }
      if (t >= end) return null;
      return march(t > 0 ? t + EDGE : 0, end);
    }

    private @Nullable Hit march(double start, double end) {
      var cell = 0;
      for (var a = 0; a < 3; a++) {
        at[a] = Math.clamp((int) Math.floor(from[a] + way[a] * start), 0, LIMIT[a] - 1);
        next[a] = (at[a] + (way[a] > 0 ? 1 : 0) - from[a]) / way[a];
        cell += at[a] * STRIDE[a];
      }
      var side = 1;
      for (var t = start; t < end; ) {
        var color = cells[cell];
        if (color != 0) return new Hit(t, side, way[side] > 0 ? -1 : 1, color & ~SOLID);
        side = nearest();
        var step = way[side] > 0 ? 1 : -1;
        t = next[side];
        next[side] += Math.abs(1 / way[side]);
        at[side] += step;
        if (at[side] < 0 || at[side] >= LIMIT[side]) return null;
        cell += step * STRIDE[side];
      }
      return null;
    }

    private int nearest() {
      if (next[0] < next[1] && next[0] < next[2]) return 0;
      return next[1] < next[2] ? 1 : 2;
    }
  }
}
