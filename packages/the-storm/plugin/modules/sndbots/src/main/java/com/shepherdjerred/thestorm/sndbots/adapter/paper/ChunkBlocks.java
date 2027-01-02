package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import com.shepherdjerred.thestorm.sndbots.domain.map.UnknownBlockStateException;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import org.bukkit.ChunkSnapshot;

/** Copied chunks as the blocks bots know. Snapshots never change, so any thread may read them. */
final class ChunkBlocks {

  private final Map<Cell, ChunkSnapshot> chunks;
  private final BlockStates states;
  private final Set<String> unknown = new TreeSet<>();

  private ChunkBlocks(Map<Cell, ChunkSnapshot> chunks, BlockStates states) {
    this.chunks = chunks;
    this.states = states;
  }

  /**
   * The blocks in {@code bounds}, whose every chunk must be in {@code chunks}.
   *
   * @throws UnknownBlockStateException naming every state the table does not know
   */
  static BlockView read(Map<Cell, ChunkSnapshot> chunks, GridBounds bounds, BlockStates states) {
    var reading = new ChunkBlocks(chunks, states);
    var grid = BlockGrid.of(bounds, reading::at);
    if (!reading.unknown.isEmpty()) {
      throw new UnknownBlockStateException(
          "the sndbots BlockTable does not know " + String.join(", ", reading.unknown));
    }
    return grid.now();
  }

  private Block at(int x, int y, int z) {
    var chunk = chunks.get(Cell.at(x, z));
    if (chunk == null) throw new IllegalArgumentException("no snapshot for " + Cell.at(x, z));
    var data = chunk.getBlockData(x & 15, y, z & 15);
    var block = states.find(data);
    // One failure is to name every unknown state, so reading goes on.
    if (block.isEmpty()) unknown.add(data.getAsString());
    return block.orElse(Block.AIR);
  }
}
