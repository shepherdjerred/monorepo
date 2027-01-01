package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.IntSummaryStatistics;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The Great Skyway on land: a paved, lit road that joins the bridge ends on each island it visits,
 * and branches to the front door of a village or a port.
 *
 * @param slabs the road by chunk
 */
record Road(Map<Long, Slab> slabs, List<Lamp> lamps) {
  Road {
    slabs = Map.copyOf(slabs);
    lamps = List.copyOf(lamps);
  }

  /**
   * One column of road.
   *
   * @param half height of somebody's feet in half blocks
   * @param band how near the kerb
   */
  record Cell(int half, Band band, Island land) {
    /** Height of the block that feet stand in. */
    int feet() {
      return Math.floorDiv(half, 2);
    }

    boolean slab() {
      return (half & 1) == 1;
    }
  }

  /** Strips of road from the middle to the kerb, each with the distance at which it ends. */
  enum Band {
    MIDDLE(.2),
    STRIPE(.22),
    INNER(.3),
    PAVING(.6),
    SHOULDER(.7),
    POSTS(.8),
    KERB(.82),
    EDGE(1);

    private final double end;

    Band(double end) {
      this.end = end;
    }

    /**
     * @param edge 0 in the middle, 1 at the kerb
     */
    static Band of(double edge) {
      for (var band : values()) if (edge <= band.end) return band;
      throw new IllegalArgumentException("Past the kerb: " + edge);
    }

    boolean past(Band other) {
      return compareTo(other) > 0;
    }
  }

  /** The cells of one chunk, and the heights the road takes up there. */
  static final class Slab {
    private final @Nullable Cell[] cells;
    private final int low;
    private final int high;

    Slab(@Nullable Cell[] cells, int low, int high) {
      this.cells = cells.clone();
      this.low = low;
      this.high = high;
    }

    /** By z, then x. */
    @Nullable Cell cell(int k) {
      return cells[k];
    }

    private Bounds box(int x0, int z0) {
      var x = new IntSummaryStatistics();
      var z = new IntSummaryStatistics();
      for (var k = 0; k < cells.length; k++) {
        if (cells[k] == null) continue;
        x.accept(x0 + k % 16);
        z.accept(z0 + k / 16);
      }
      return new Bounds(
          new Spot(x.getMin(), low, z.getMin()), new Spot(x.getMax(), high, z.getMax()));
    }

    int low() {
      return low;
    }

    int high() {
      return high;
    }
  }

  /** A lamp beside the road. */
  record Lamp(Spot feet, Island land) {}

  /** A box around the road of each chunk, from west to east. */
  List<Bounds> boxes() {
    return slabs.entrySet().stream()
        .sorted(Map.Entry.comparingByKey())
        .map(e -> e.getValue().box(Grid.keyX(e.getKey()) * 16, Grid.keyZ(e.getKey()) * 16))
        .toList();
  }

  @Nullable Cell at(int x, int z) {
    var slab = slabs.get(Grid.key(x >> 4, z >> 4));
    return slab == null ? null : slab.cell((z & 15) * 16 + (x & 15));
  }

  /** True when there is road at a column or a given distance from it. */
  boolean near(int x, int z, int distance) {
    for (var dx = -distance; dx <= distance; dx += distance) {
      for (var dz = -distance; dz <= distance; dz += distance) {
        if (at(x + dx, z + dz) != null) return true;
      }
    }
    return false;
  }
}
