package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.List;
import org.jspecify.annotations.Nullable;

/**
 * An authored building in its own frame, where the front faces south. Cells nobody wrote are left
 * alone, so the terrain shows through.
 */
final class Piece {
  private final Box box;
  private final List<Box> clears;
  private final List<String> palette;
  private final short[] cells;

  /**
   * @param box the lowest corner and the size
   * @param clears boxes emptied before the cells are written
   * @param cells palette numbers, by y, then z, then x
   */
  Piece(Box box, List<Box> clears, List<String> palette, short[] cells) {
    this.box = box;
    this.clears = List.copyOf(clears);
    this.palette = List.copyOf(palette);
    this.cells = cells.clone();
  }

  Box box() {
    return box;
  }

  List<Box> clears() {
    return clears;
  }

  /** Palette number of a cell. */
  int cell(int k) {
    return cells[k];
  }

  record Box(Spot low, Spot size) {
    int endX() {
      return low.x() + size.x();
    }

    int endY() {
      return low.y() + size.y();
    }

    int endZ() {
      return low.z() + size.z();
    }

    int volume() {
      return size.x() * size.y() * size.z();
    }
  }

  /** The palette as it reads after a quarter turn or more. */
  @Nullable Block[] turned(int turn) {
    var out = new @Nullable Block[palette.size()];
    for (var k = 0; k < out.length; k++) {
      var state = palette.get(k);
      out[k] = state.equals("air") ? null : Block.of(Turn.state(state, turn));
    }
    return out;
  }
}
