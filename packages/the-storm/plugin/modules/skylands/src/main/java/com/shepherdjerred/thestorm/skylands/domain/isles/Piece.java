package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.ArrayList;
import java.util.List;
import org.jspecify.annotations.Nullable;

/**
 * An authored building in its own frame, where the front faces south. Cells nobody wrote are left
 * alone, so the terrain shows through.
 */
final class Piece {
  private static final List<String> CONTAINERS = List.of("vault", "chest", "barrel");

  private final Box box;
  private final List<Box> clears;
  private final List<String> palette;
  private final short[] cells;
  private final List<Named> named;

  /**
   * @param box the lowest corner and the size
   * @param marks what is emptied before the cells are written, and the cells the author named
   * @param cells palette numbers, by y, then z, then x
   */
  Piece(Box box, Marks marks, List<String> palette, short[] cells) {
    this.box = box;
    this.clears = marks.clears();
    this.palette = List.copyOf(palette);
    this.cells = cells.clone();
    named = named(marks.named());
  }

  /** A cell with a name, in the piece's own frame. */
  record Named(String name, Spot at) {}

  record Marks(List<Box> clears, List<Named> named) {
    Marks {
      clears = List.copyOf(clears);
      named = List.copyOf(named);
    }
  }

  /** The author's names, then every container under the name of its block. */
  private List<Named> named(List<Named> authored) {
    var out = new ArrayList<>(authored);
    var kinds = palette.stream().map(Piece::container).toList();
    if (kinds.stream().allMatch(String::isEmpty)) return List.copyOf(out);
    for (var k = 0; k < cells.length; k++) {
      if (cells[k] < 0 || cells[k] >= kinds.size()) continue;
      var kind = kinds.get(cells[k]);
      if (!kind.isEmpty()) out.add(new Named(kind, at(k)));
    }
    return List.copyOf(out);
  }

  private static String container(String state) {
    var open = state.indexOf('[');
    var name = open < 0 ? state : state.substring(0, open);
    return CONTAINERS.contains(name) ? name : "";
  }

  private Spot at(int k) {
    var layer = box.size().x() * box.size().z();
    return new Spot(
        box.low().x() + k % layer % box.size().x(),
        box.low().y() + k / layer,
        box.low().z() + k % layer / box.size().x());
  }

  List<Named> named() {
    return named;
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
