package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.shepherdjerred.thestorm.core.compute.ComputePool;
import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.domain.battle.Rounds;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.map.Cube;
import com.shepherdjerred.thestorm.sndbots.domain.map.UnknownBlockStateException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.Executor;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.ChunkSnapshot;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.data.BlockData;
import org.bukkit.event.HandlerList;
import org.bukkit.plugin.Plugin;
import org.jspecify.annotations.Nullable;

/**
 * Keeps a battlefield's {@link BlockGrid} as the world is. Main thread only, except for {@link
 * #now}.
 *
 * <p>Nothing but a cell read from the world on the main thread is ever written to the grid. Block
 * events only name cells to read, which happens at the start of the next tick, when what the event
 * announced is over. Changes without an event are found by going the {@link Rounds}: chunks are
 * copied a few at a time and compared on the compute pool, and the cells that differ are read like
 * any other.
 */
final class LiveWorldFeed implements AutoCloseable {

  /** What a feed needs of the plugin. */
  record Host(Plugin plugin, ComputePool compute, Executor mainThread, ComponentLogger logger) {}

  private final Host host;
  private final World world;
  private final BlockGrid grid;
  private final BlockStates states;
  private final BlockWatch watch = new BlockWatch(this::changing);
  private final Rounds rounds;
  private final Makeup makeup;

  private Set<BlockPos> touched = new LinkedHashSet<>();
  private boolean comparing;
  private boolean closed;
  private long tick;

  /** A feed over {@code surveyed}, the blocks {@code chunks} of {@code world} had. */
  LiveWorldFeed(Host host, World world, BlockView surveyed, List<Cell> chunks) {
    this.host = host;
    this.world = world;
    makeup = new Makeup(world);
    grid = new BlockGrid(surveyed);
    states = new BlockStates();
    // The survey may be minutes old, so the rounds begin with every chunk due.
    rounds = new Rounds(chunks);
    host.plugin().getServer().getPluginManager().registerEvents(watch, host.plugin());
  }

  /** The blocks as of the last tick. Any thread may ask. */
  BlockView now() {
    return grid.now();
  }

  /** What the blocks are exactly. Any thread may ask. */
  Makeup makeup() {
    return makeup;
  }

  /** How many cells are to be read next tick. */
  int waiting() {
    return touched.size();
  }

  /**
   * Something may be about to happen to {@code block}, or just has, and so to what stands on or
   * under it: they are read next tick.
   */
  void changing(Block block) {
    if (!block.getWorld().equals(world)) return;
    for (var dy = -1; dy <= 1; dy++) {
      touch(new BlockPos(block.getX(), block.getY() + dy, block.getZ()));
    }
  }

  private void touch(BlockPos cell) {
    if (grid.bounds().contains(cell)) touched.add(cell);
  }

  /**
   * Takes in what has changed, and looks over a few chunks, those near {@code bots} first.
   *
   * @throws UnknownBlockStateException when a block has become something the table does not know;
   *     what the grid says is then no longer so, and the feed is of no more use
   */
  void tick(Set<Cell> bots) {
    tick++;
    var cells = touched;
    touched = new LinkedHashSet<>();
    for (var cell : cells) read(cell);
    grid.publish();
    if (!comparing) lookOver(rounds.next(bots, tick));
  }

  private void read(BlockPos cell) {
    // The battle holds its chunks loaded. Were one ever not, its next round finds what it missed;
    // reading it now would hold up the server while it loads.
    if (!loaded(Cell.at(cell.x(), cell.z()))) return;
    var data = world.getBlockData(cell.x(), cell.y(), cell.z());
    if (data.getMaterial() == Material.MOVING_PISTON) {
      // It is still on its way, and becomes a block again within a few ticks.
      touched.add(cell);
      return;
    }
    makeup.set(cell, data);
    grid.set(cell, states.find(data).orElseThrow(() -> unknown(cell, data)));
  }

  private static UnknownBlockStateException unknown(BlockPos cell, BlockData data) {
    return new UnknownBlockStateException(
        "the sndbots BlockTable does not know " + data.getAsString() + ", now at " + cell);
  }

  private boolean loaded(Cell chunk) {
    return world.isChunkLoaded(chunk.x(), chunk.z());
  }

  private void lookOver(List<Cell> chunks) {
    var copies = new HashMap<Cell, ChunkSnapshot>();
    for (var chunk : chunks) {
      if (loaded(chunk)) {
        var copy = world.getChunkAt(chunk.x(), chunk.z()).getChunkSnapshot(false, false, false);
        copies.put(chunk, copy);
        makeup.copied(chunk, copy);
      }
    }
    if (copies.isEmpty()) return;
    comparing = true;
    var view = grid.now();
    // compared() is told of a failure too.
    var _ =
        host.compute()
            .submit(() -> differences(copies, view))
            .whenCompleteAsync(this::compared, host.mainThread());
  }

  /** The cells of {@code copies} that {@code view} has wrong. Runs on the compute pool. */
  private List<BlockPos> differences(Map<Cell, ChunkSnapshot> copies, BlockView view) {
    var cells = new ArrayList<BlockPos>();
    var bounds = view.bounds();
    var bottom = bounds.origin().y();
    copies.forEach((chunk, copy) -> {
      for (var y = bottom; y < bottom + bounds.sizeY(); y++) {
        for (var z = 0; z < Cube.SIZE; z++) {
          for (var x = 0; x < Cube.SIZE; x++) {
            var cell = new BlockPos(chunk.x() * Cube.SIZE + x, y, chunk.z() * Cube.SIZE + z);
            if (differs(copy.getBlockData(x, y, z), view.at(cell))) cells.add(cell);
          }
        }
      }
    });
    return cells;
  }

  private boolean differs(
      BlockData data, com.shepherdjerred.thestorm.sndbots.domain.map.Block seen) {
    // One the table lacks differs too: reading it is what reports it.
    return !states.find(data).equals(Optional.of(seen));
  }

  private void compared(@Nullable List<BlockPos> cells, @Nullable Throwable failure) {
    comparing = false;
    if (closed) return;
    if (failure != null) {
      host.logger().error("battlebots: could not compare the battlefield", failure);
      return;
    }
    Objects.requireNonNull(cells).forEach(this::touch);
  }

  @Override
  public void close() {
    closed = true;
    HandlerList.unregisterAll(watch);
    touched.clear();
  }
}
