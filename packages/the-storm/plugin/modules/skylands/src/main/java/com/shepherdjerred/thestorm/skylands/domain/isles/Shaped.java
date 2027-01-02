package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * A structure shaped for the gap it crosses, block by block. Air that is written clears what was
 * there.
 *
 * @param parts what it fills, by chunk
 */
record Shaped(List<Block> palette, Map<Long, Part> parts) {
  /** Nothing written in this run of cells. */
  static final int SKIP = -1;

  Shaped {
    palette = List.copyOf(palette);
    parts = Map.copyOf(parts);
  }

  /** The blocks in one chunk, as runs of cells from the bottom up. */
  static final class Part {
    private final int low;
    private final int high;
    private final int[] runs;

    /**
     * @param low height of the first layer
     * @param high height of the last
     * @param runs pairs of palette number, or {@link #SKIP}, and length
     */
    Part(int low, int high, int[] runs) {
      this.low = low;
      this.high = high;
      this.runs = runs.clone();
    }

    int low() {
      return low;
    }

    int high() {
      return high;
    }

    /** The box around its blocks, or null when it only clears. */
    private @Nullable Bounds box(int x0, int z0, List<Block> palette) {
      var least = new int[] {16, Integer.MAX_VALUE, 16};
      var most = new int[] {-1, Integer.MIN_VALUE, -1};
      var cell = 0;
      for (var k = 0; k < runs.length; k += 2) {
        var end = cell + runs[k + 1];
        if (runs[k] == SKIP || palette.get(runs[k]) == Block.AIR) cell = end;
        for (; cell < end; cell++) {
          var at = new int[] {cell & 15, low + (cell >> 8), cell >> 4 & 15};
          for (var side = 0; side < 3; side++) {
            least[side] = Math.min(least[side], at[side]);
            most[side] = Math.max(most[side], at[side]);
          }
        }
      }
      if (most[0] < 0) return null;
      return new Bounds(
          new Spot(x0 + least[0], least[1], z0 + least[2]),
          new Spot(x0 + most[0], most[1], z0 + most[2]));
    }

    private void draw(BlockChunk c, List<Block> palette) {
      var cell = (low - BlockChunk.LOW) * BlockChunk.LAYER;
      for (var k = 0; k < runs.length; k += 2) {
        var end = cell + runs[k + 1];
        if (runs[k] == SKIP) {
          cell = end;
          continue;
        }
        var block = palette.get(runs[k]);
        while (cell < end) c.put(cell++, block);
      }
    }
  }

  /** Boxes around what it fills, one for each chunk, from west to east. */
  List<Bounds> boxes() {
    var out = new ArrayList<Bounds>();
    parts.keySet().stream()
        .sorted()
        .forEach(key -> {
          var part = parts.get(key);
          var box =
              part == null ? null : part.box(Grid.keyX(key) * 16, Grid.keyZ(key) * 16, palette);
          if (box != null) out.add(box);
        });
    return out;
  }

  void draw(BlockChunk c) {
    var part = parts.get(Grid.key(c.x0() >> 4, c.z0() >> 4));
    if (part != null) part.draw(c, palette);
  }
}
