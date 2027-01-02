package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import org.bukkit.ChunkSnapshot;
import org.bukkit.World;
import org.bukkit.block.data.BlockData;

/**
 * Exactly what each block of a battlefield is, for whoever works out how long it takes to break.
 * The main thread writes it; any thread may read it. It is a copy of each chunk, and what has
 * changed there since.
 */
final class Makeup {

  private record Layer(ChunkSnapshot copy, Map<BlockPos, BlockData> since) {}

  private final World world;
  private final Map<Cell, Layer> chunks = new ConcurrentHashMap<>();

  Makeup(World world) {
    this.world = world;
  }

  /** {@code chunk} was copied just now. */
  void copied(Cell chunk, ChunkSnapshot copy) {
    chunks.put(chunk, new Layer(copy, new ConcurrentHashMap<>()));
  }

  /** {@code cell} was found to be {@code data} just now. */
  void set(BlockPos cell, BlockData data) {
    var layer = chunks.get(Cell.at(cell.x(), cell.z()));
    // A chunk not copied yet will have it in its copy.
    if (layer != null) layer.since().put(cell, data);
  }

  /** What is in {@code cell}; empty outside the world and until its chunk is copied. */
  Optional<BlockData> at(BlockPos cell) {
    if (cell.y() < world.getMinHeight() || cell.y() >= world.getMaxHeight()) {
      return Optional.empty();
    }
    var layer = chunks.get(Cell.at(cell.x(), cell.z()));
    if (layer == null) return Optional.empty();
    var changed = layer.since().get(cell);
    return Optional.of(
        changed == null
            ? layer.copy().getBlockData(cell.x() & 15, cell.y(), cell.z() & 15)
            : changed);
  }
}
