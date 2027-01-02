package com.shepherdjerred.thestorm.war.lab;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import com.shepherdjerred.thestorm.sndbots.sim.Matter;
import com.shepherdjerred.thestorm.sndbots.sim.Quarry;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/** A town's blocks and what they are made of, which a battle may dig up, wall off or flood. */
final class Landscape implements Quarry {

  private static final Stuff[] KINDS = Stuff.values();

  private final BlockGrid blocks;
  private final byte[] stuff;
  private final Set<BlockPos> worked = new LinkedHashSet<>();

  Landscape(GridBounds bounds) {
    this(new BlockGrid(bounds), new byte[bounds.volume()]);
  }

  private Landscape(BlockGrid blocks, byte[] stuff) {
    this.blocks = blocks;
    this.stuff = stuff;
  }

  /** The same town, to be changed separately from here on. */
  Landscape copy() {
    return new Landscape(new BlockGrid(blocks.publish()), stuff.clone());
  }

  @Override
  public BlockGrid blocks() {
    return blocks;
  }

  /** The lowest layer stays, as bedrock would. */
  @Override
  public Matter matter(BlockPos cell) {
    return cell.y() > bounds().origin().y() ? at(cell).matter() : Matter.FAST;
  }

  @Override
  public void dug(BlockPos cell, UUID bot) {
    set(cell, Stuff.AIR);
    worked.add(cell);
  }

  @Override
  public void built(BlockPos cell, UUID bot) {
    set(cell, Stuff.RUBBLE);
    worked.add(cell);
  }

  /** The columns bots have dug at or built on since this was last asked. */
  List<Column> worked() {
    var columns = columns(worked);
    worked.clear();
    return columns;
  }

  GridBounds bounds() {
    return blocks.bounds();
  }

  /** The top of a column of blocks. */
  record Column(int x, int z, int height, Stuff top) {}

  Stuff at(BlockPos cell) {
    return bounds().contains(cell) ? KINDS[stuff[bounds().index(cell)]] : Stuff.AIR;
  }

  /** Puts {@code what} at {@code cell}; says whether that changed anything. */
  boolean set(BlockPos cell, Stuff what) {
    var index = bounds().index(cell);
    if (KINDS[stuff[index]] == what) return false;
    stuff[index] = (byte) Arrays.asList(KINDS).indexOf(what);
    blocks.set(cell, what.block());
    return true;
  }

  /** Puts {@code what} in every cell from {@code low} to {@code high}, both inclusive. */
  void fill(BlockPos low, BlockPos high, Stuff what) {
    within(low, high).forEach(cell -> set(cell, what));
  }

  /** The surface of the column at {@code x}, {@code z}, as blocks above the lowest. */
  Column column(int x, int z) {
    var bottom = bounds().origin().y();
    for (var y = bottom + bounds().sizeY() - 1; y >= bottom; y--) {
      var top = at(new BlockPos(x, y, z));
      if (top != Stuff.AIR) return new Column(x, z, y + 1 - bottom, top);
    }
    return new Column(x, z, 0, Stuff.AIR);
  }

  /** Blows a round hole of {@code radius} blocks at {@code middle}; returns the columns changed. */
  List<Column> crater(BlockPos middle, double radius) {
    var reach = (int) Math.ceil(radius);
    var hole =
        within(middle.offset(-reach, -reach, -reach), middle.offset(reach, reach, reach)).stream()
            .filter(cell -> cell.center().distance(middle.center()) <= radius)
            // The lowest layer stays, as bedrock would.
            .filter(cell -> cell.y() > bounds().origin().y())
            .toList();
    return change(hole, Stuff.AIR);
  }

  /** Builds a wall {@code high} blocks high on the ground from {@code from} to {@code to}. */
  List<Column> wall(BlockPos from, BlockPos to, int high) {
    return change(within(from, to.offset(0, high - 1, 0)), Stuff.RUBBLE);
  }

  /** Fills every empty cell between two corners with water. */
  List<Column> flood(BlockPos low, BlockPos high) {
    return change(
        within(low, high).stream().filter(cell -> at(cell) == Stuff.AIR).toList(), Stuff.WATER);
  }

  /** Every cell of the land between two corners. */
  List<BlockPos> within(BlockPos low, BlockPos high) {
    var cells = new ArrayList<BlockPos>();
    for (var x = low.x(); x <= high.x(); x++) {
      for (var z = low.z(); z <= high.z(); z++) {
        for (var y = low.y(); y <= high.y(); y++) {
          var cell = new BlockPos(x, y, z);
          if (bounds().contains(cell)) cells.add(cell);
        }
      }
    }
    return cells;
  }

  private List<Column> change(List<BlockPos> cells, Stuff what) {
    // Everything changes before any column is measured.
    var changed = cells.stream().filter(cell -> set(cell, what)).toList();
    return columns(changed);
  }

  private List<Column> columns(Collection<BlockPos> cells) {
    return cells.stream()
        .map(cell -> new BlockPos(cell.x(), 0, cell.z()))
        .distinct()
        .map(cell -> column(cell.x(), cell.z()))
        .toList();
  }
}
