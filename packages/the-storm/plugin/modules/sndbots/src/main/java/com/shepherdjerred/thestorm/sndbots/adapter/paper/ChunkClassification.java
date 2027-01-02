package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockClassification;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockShape;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockTable;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import com.shepherdjerred.thestorm.sndbots.domain.map.UnknownBlockStateException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import org.bukkit.ChunkSnapshot;
import org.bukkit.block.data.BlockData;

/**
 * Live chunks sorted into shapes through the {@link BlockTable}, once per distinct block state. The
 * snapshots are immutable, so this is built and read off the main thread.
 */
final class ChunkClassification implements BlockClassification {

  private record Entry(BlockTable.Classified classified, int halfSteps, boolean slows) {}

  private final GridBounds bounds;
  private final char[] cells;
  private final List<Entry> palette = new ArrayList<>();

  /**
   * Classifies {@code bounds}, whose every chunk must be in {@code chunks}.
   *
   * @throws UnknownBlockStateException naming every state the table does not know
   */
  ChunkClassification(Map<Cell, ChunkSnapshot> chunks, GridBounds bounds) {
    this.bounds = bounds;
    this.cells = new char[bounds.volume()];
    var known = new HashMap<BlockData, Integer>();
    var unknown = new TreeSet<String>();
    var origin = bounds.origin();
    for (var x = origin.x(); x < origin.x() + bounds.sizeX(); x++) {
      for (var z = origin.z(); z < origin.z() + bounds.sizeZ(); z++) {
        var chunk = chunks.get(Cell.at(x, z));
        if (chunk == null) throw new IllegalArgumentException("no snapshot for " + Cell.at(x, z));
        for (var y = origin.y(); y < origin.y() + bounds.sizeY(); y++) {
          var data = chunk.getBlockData(x & 15, y, z & 15);
          var entry = known.computeIfAbsent(data, state -> learn(state.getAsString(), unknown));
          cells[bounds.index(x, y, z)] = (char) entry.intValue();
        }
      }
    }
    if (!unknown.isEmpty()) {
      throw new UnknownBlockStateException(
          "the sndbots BlockTable does not know " + String.join(", ", unknown));
    }
  }

  /**
   * Adds {@code state} to the palette and returns its place there. A state the table does not know
   * goes to {@code unknown} instead, so that one failure can name them all.
   */
  private int learn(String state, Set<String> unknown) {
    var place = palette.size();
    BlockTable.find(state)
        .ifPresentOrElse(
            classified ->
                palette.add(
                    new Entry(
                        classified,
                        BlockTable.halfStepQuarters(state),
                        BlockTable.slowsMovement(state))),
            () -> unknown.add(state));
    return place;
  }

  private Entry at(int x, int y, int z) {
    return palette.get(cells[bounds.index(x, y, z)]);
  }

  @Override
  public GridBounds bounds() {
    return bounds;
  }

  @Override
  public BlockShape shape(int x, int y, int z) {
    return at(x, y, z).classified().shape();
  }

  @Override
  public boolean blocksSight(int x, int y, int z) {
    return at(x, y, z).classified().blocksSight();
  }

  @Override
  public int halfStepQuarters(int x, int y, int z) {
    return at(x, y, z).halfSteps();
  }

  @Override
  public boolean slowsMovement(int x, int y, int z) {
    return at(x, y, z).slows();
  }
}
