package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.List;
import org.jspecify.annotations.Nullable;

/** A piece at one place in the world. */
final class Stamp {
  private final Piece piece;
  private final Spot at;
  private final int turn;
  private final @Nullable Block[] blocks;
  private final Bounds bounds;

  /**
   * @param blocks the piece's palette for this turn
   */
  Stamp(Piece piece, Spot at, int turn, @Nullable Block[] blocks) {
    this.piece = piece;
    this.at = at;
    this.turn = turn;
    this.blocks = blocks;
    bounds = bounds(piece.box());
  }

  Spot at() {
    return at;
  }

  int turn() {
    return turn;
  }

  /** The blocks it covers, turned and in place. */
  Bounds bounds() {
    return bounds;
  }

  /** Its named cells, turned and in place. */
  List<Piece.Named> named() {
    return piece.named().stream()
        .map(named -> {
          var in = named.at();
          return new Piece.Named(
              named.name(),
              new Spot(
                  at.x() + Turn.x(in.x(), in.z(), turn),
                  at.y() + in.y(),
                  at.z() + Turn.z(in.x(), in.z(), turn)));
        })
        .toList();
  }

  private Bounds bounds(Piece.Box box) {
    var x0 = box.low().x();
    var z0 = box.low().z();
    var x1 = box.endX() - 1;
    var z1 = box.endZ() - 1;
    return Bounds.of(
        new Spot(
            at.x() + Turn.x(x0, z0, turn), at.y() + box.low().y(), at.z() + Turn.z(x0, z0, turn)),
        new Spot(
            at.x() + Turn.x(x1, z1, turn), at.y() + box.endY() - 1, at.z() + Turn.z(x1, z1, turn)));
  }

  /** Writes the part inside a chunk. */
  void draw(BlockChunk c) {
    if (!bounds.touches(c)) return;
    for (var box : piece.clears()) clear(c, box);
    var box = piece.box();
    var view = view(c, box);
    var w = box.size().x();
    var d = box.size().z();
    for (var y = 0; y < box.size().y(); y++) {
      for (var z = view.z0(); z < view.z1(); z++) {
        var row = (y * d + z - box.low().z()) * w - box.low().x();
        for (var x = view.x0(); x < view.x1(); x++) {
          var block = blocks[piece.cell(row + x)];
          if (block != null) place(c, new Spot(x, y + box.low().y(), z), block);
        }
      }
    }
  }

  private void clear(BlockChunk c, Piece.Box box) {
    var view = view(c, box);
    for (var y = box.low().y(); y < box.endY(); y++) {
      for (var z = view.z0(); z < view.z1(); z++) {
        for (var x = view.x0(); x < view.x1(); x++) {
          c.set(at.x() + Turn.x(x, z, turn), at.y() + y, at.z() + Turn.z(x, z, turn), null);
        }
      }
    }
  }

  /** The columns of a box that fall in a chunk, in the piece's own frame. */
  private record View(int x0, int z0, int x1, int z1) {}

  private View view(BlockChunk c, Piece.Box box) {
    var back = (4 - turn) % 4;
    var ax = c.x0() - at.x();
    var az = c.z0() - at.z();
    var x0 = Turn.x(ax, az, back);
    var z0 = Turn.z(ax, az, back);
    var x1 = Turn.x(ax + 15, az + 15, back);
    var z1 = Turn.z(ax + 15, az + 15, back);
    return new View(
        Math.max(box.low().x(), Math.min(x0, x1)),
        Math.max(box.low().z(), Math.min(z0, z1)),
        Math.min(box.endX(), Math.max(x0, x1) + 1),
        Math.min(box.endZ(), Math.max(z0, z1) + 1));
  }

  /**
   * A piece's own lawn gives way to the local ground, and its plants to ground they cannot grow on.
   */
  private void place(BlockChunk c, Spot local, Block block) {
    var x = at.x() + Turn.x(local.x(), local.z(), turn);
    var y = at.y() + local.y();
    var z = at.z() + Turn.z(local.x(), local.z(), turn);
    var lawn = local.y() < 0 && (block.name().equals("grass_block") || block.name().equals("dirt"));
    if (lawn && !c.open(x, y, z)) return;
    if (block.plant() && !stands(block, c.get(x, y - 1, z))) return;
    c.set(x, y, z, block);
  }

  private static boolean stands(Block plant, @Nullable Block below) {
    if (below == null) return false;
    return below.soil()
        || (plant.state().contains("half=upper") && below.name().equals(plant.name()));
  }
}
