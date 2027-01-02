package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.List;
import java.util.Map;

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

  void draw(BlockChunk c) {
    var part = parts.get(Grid.key(c.x0() >> 4, c.z0() >> 4));
    if (part != null) part.draw(c, palette);
  }
}
