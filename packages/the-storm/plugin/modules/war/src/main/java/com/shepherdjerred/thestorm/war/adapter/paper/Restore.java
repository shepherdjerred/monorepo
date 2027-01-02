package com.shepherdjerred.thestorm.war.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.world.ChunkTickets;
import com.shepherdjerred.thestorm.war.domain.Comparison;
import com.shepherdjerred.thestorm.war.domain.Tile;
import com.shepherdjerred.thestorm.war.domain.WarConfig;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.function.Function;
import java.util.function.IntConsumer;
import org.bukkit.Chunk;
import org.bukkit.ChunkSnapshot;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.BlockState;
import org.bukkit.block.data.BlockData;
import org.bukkit.entity.ExperienceOrb;
import org.bukkit.entity.FallingBlock;
import org.bukkit.entity.Projectile;
import org.bukkit.entity.TNTPrimed;
import org.bukkit.event.HandlerList;

/**
 * Puts a battlefield back exactly as it was. It copies the ground before a war, and afterwards
 * compares every block with the copy and writes back those that differ, with what was in them and
 * on them. Main thread only; the comparing runs off it.
 *
 * <p>Nothing may move meanwhile ({@link Stillness}). Water and sand that were about to move when
 * the war ended get their turn in that time and lose it, and another look makes sure that nothing
 * came of it. Then the ground is let go.
 */
final class Restore {

  private static final int CHUNKS_PER_TICK = 12;
  private static final int BLOCKS_PER_TICK = 2_000;
  private static final int CONTENTS_PER_TICK = 100;
  private static final Duration TICK = Duration.ofMillis(50);

  /** Longer than water, sand and anything else but lava waits before it moves. */
  private static final Duration SETTLE = Duration.ofSeconds(2);

  /** Longer than lava does: up to four times its usual 30 ticks. */
  private static final Duration LAVA_SETTLE = Duration.ofMillis(6_250);

  private static final int MOST_PASSES = 5;

  /** A block and the six it touches. */
  private static final List<BlockFace> TOUCHING =
      List.of(
          BlockFace.SELF,
          BlockFace.UP,
          BlockFace.DOWN,
          BlockFace.NORTH,
          BlockFace.EAST,
          BlockFace.SOUTH,
          BlockFace.WEST);

  /**
   * The ground to put back.
   *
   * @param context what the module runs on
   * @param world its world
   * @param area the chunks a war may change
   * @param contents copies of a chunk's blocks that hold something: chests, signs, banners
   */
  record Plot(
      ModuleContext context,
      World world,
      WarConfig.Area area,
      Function<Chunk, List<BlockState>> contents) {

    /**
     * The chunks that are put back: one more on every side, because a block that goes takes
     * torches, leaves and the other half of a bed next to it along.
     */
    WarConfig.Area kept() {
      return area.grown(1);
    }

    /** Whether a war may change {@code block}. */
    boolean covers(Block block) {
      return within(area, block.getWorld(), Tile.at(block.getX(), block.getZ()));
    }

    /** Whether {@code block} is put back. */
    boolean keeps(Block block) {
      return within(kept(), block.getWorld(), Tile.at(block.getX(), block.getZ()));
    }

    boolean keeps(Location at) {
      return within(kept(), at.getWorld(), Tile.at(at.getBlockX(), at.getBlockZ()));
    }

    private boolean within(WarConfig.Area chunks, World where, Tile tile) {
      return where.equals(world) && chunks.contains(tile);
    }
  }

  private final Plot plot;
  private final Owed owed;
  private final List<Tile> tiles;
  private final List<Tile> held = new ArrayList<>();
  private final Map<Tile, ChunkSnapshot> before = new HashMap<>();
  private final Map<Block, BlockState> contents = new LinkedHashMap<>();
  private final Fixtures fixtures;
  private boolean lava;
  private boolean copied;
  private boolean finished;

  /**
   * @param owed what earlier wars left undone; this one adds what it cannot put back
   */
  Restore(Plot plot, Owed owed) {
    this.plot = plot;
    this.owed = owed;
    this.tiles = plot.kept().tiles();
    this.fixtures = new Fixtures(plot);
  }

  Plot plot() {
    return plot;
  }

  /** Loads the ground, holds it loaded and copies it, a few chunks a tick. */
  CompletableFuture<Void> copy() {
    var loads =
        tiles.stream()
            .map(tile ->
                plot.world()
                    .getChunkAtAsync(tile.x(), tile.z())
                    .thenAcceptAsync(loaded -> hold(tile), plot.context().scheduler().mainThread()))
            .toArray(CompletableFuture[]::new);
    return CompletableFuture.allOf(loads)
        .thenCompose(
            ignored -> batches(tiles.size(), CHUNKS_PER_TICK, index -> copy(tiles.get(index))))
        .thenRun(() -> {
          if (finished) return;
          owed.correct(plot.world(), plot::keeps, contents);
          fixtures.hold();
          copied = true;
        });
  }

  private void hold(Tile tile) {
    if (finished) return;
    tickets().hold(plot.world(), tile.x(), tile.z());
    held.add(tile);
  }

  private ChunkTickets tickets() {
    return plot.context().services().require(ChunkTickets.class);
  }

  private void copy(Tile tile) {
    var chunk = plot.world().getChunkAt(tile.x(), tile.z());
    before.put(tile, snapshot(chunk));
    for (var state : plot.contents().apply(chunk)) contents.put(state.getBlock(), state);
  }

  private static ChunkSnapshot snapshot(Chunk chunk) {
    return chunk.getChunkSnapshot(false, false, false, false);
  }

  /**
   * Puts the ground back over the next few seconds, then lets it go. If that fails it keeps the
   * copy, and may be asked again.
   */
  CompletableFuture<Void> restore() {
    if (finished) return CompletableFuture.completedFuture(null);
    if (!copied) {
      release();
      return CompletableFuture.completedFuture(null);
    }
    var plugin = plot.context().plugin();
    var stillness = new Stillness(plot);
    plugin.getServer().getPluginManager().registerEvents(stillness, plugin);
    sweep();
    return pass(1)
        .whenCompleteAsync(
            (ignored, failure) -> {
              HandlerList.unregisterAll(stillness);
              if (failure == null && !finished) release();
            },
            plot.context().scheduler().mainThread());
  }

  /** Puts the ground back at once, for when the server is not going to tick again. */
  void restoreNow() {
    if (finished) return;
    try {
      if (copied) mendNow();
    } finally {
      release();
    }
  }

  private void mendNow() {
    sweep();
    var now = new HashMap<Tile, ChunkSnapshot>();
    for (var tile : tiles) {
      now.put(tile, snapshot(plot.world().getChunkAt(tile.x(), tile.z())));
    }
    var changes = compare(now);
    changes.forEach(this::write);
    contents.values().forEach(Restore::refill);
    plot.context().logger().info("war: put {} blocks back at once", changes.size());
  }

  private void release() {
    finished = true;
    fixtures.free();
    for (var tile : held) tickets().release(plot.world(), tile.x(), tile.z());
    held.clear();
    before.clear();
    contents.clear();
  }

  /** Takes away what a war leaves in the air and on the ground. */
  private void sweep() {
    plot
        .world()
        .getEntitiesByClasses(
            FallingBlock.class, TNTPrimed.class, Projectile.class, ExperienceOrb.class)
        .stream()
        .filter(entity -> plot.keeps(entity.getLocation()))
        .forEach(org.bukkit.entity.Entity::remove);
  }

  /** Looks over the whole ground and mends it, again and again until there is nothing to mend. */
  private CompletableFuture<Void> pass(int number) {
    var now = new HashMap<Tile, ChunkSnapshot>();
    return batches(
            tiles.size(),
            CHUNKS_PER_TICK,
            index -> {
              var tile = tiles.get(index);
              now.put(tile, snapshot(plot.world().getChunkAt(tile.x(), tile.z())));
            })
        .thenCompose(ignored -> finished ? nothing() : compareAside(now))
        .thenComposeAsync(
            changes -> mend(number, changes), plot.context().scheduler().mainThread());
  }

  private static CompletableFuture<List<Comparison.Change<BlockData>>> nothing() {
    return CompletableFuture.completedFuture(List.of());
  }

  private CompletableFuture<List<Comparison.Change<BlockData>>> compareAside(
      Map<Tile, ChunkSnapshot> now) {
    return plot.context().compute().submit(() -> compare(now));
  }

  private CompletableFuture<Void> mend(int number, List<Comparison.Change<BlockData>> changes) {
    if (finished) return CompletableFuture.completedFuture(null);
    var logger = plot.context().logger();
    if (number > 1 && changes.isEmpty()) {
      logger.info("war: the ground is as it was, after {} looks", number);
      owed.settle(plot.world(), plot::keeps);
      return CompletableFuture.completedFuture(null);
    }
    if (number > MOST_PASSES) {
      logger.error("war: {} blocks will not stay put back: {}", changes.size(), some(changes));
      var undone = new HashSet<Block>();
      return batches(
              changes.size(), BLOCKS_PER_TICK, index -> undone.add(giveUp(changes.get(index))))
          .thenRun(() ->
              owed.settle(plot.world(), block -> plot.keeps(block) && !undone.contains(block)));
    }
    logger.info("war: putting {} blocks back", changes.size());
    return batches(changes.size(), BLOCKS_PER_TICK, index -> write(changes.get(index)))
        .thenCompose(ignored -> number == 1 ? refillAll() : CompletableFuture.completedFuture(null))
        .thenCompose(ignored -> later(settle(), this::sweep))
        .thenCompose(ignored -> pass(number + 1));
  }

  /** Puts a block back a last time, and remembers what it was in case that is not the end of it. */
  private Block giveUp(Comparison.Change<BlockData> change) {
    var block = block(change);
    owed.add(change, contents.get(block));
    write(change);
    return block;
  }

  /** How long whatever was about to move may still take. */
  private Duration settle() {
    var slow = lava;
    lava = false;
    return slow ? LAVA_SETTLE : SETTLE;
  }

  private static String some(List<Comparison.Change<BlockData>> changes) {
    return changes.stream().limit(5).map(Comparison.Change::toString).toList().toString();
  }

  /** Compares the copy with {@code now}. Reads only snapshots, so any thread will do. */
  private List<Comparison.Change<BlockData>> compare(Map<Tile, ChunkSnapshot> now) {
    var heights = new Comparison.Heights(plot.world().getMinHeight(), plot.world().getMaxHeight());
    var changes = new ArrayList<Comparison.Change<BlockData>>();
    for (var tile : tiles) {
      var old = before.get(tile);
      var current = now.get(tile);
      if (old == null || current == null) throw new IllegalStateException("no copy of " + tile);
      changes.addAll(
          Comparison.changes(
              tile, owed.over(tile, old, heights.min()), Owed.blocks(current), heights));
    }
    return changes;
  }

  private void write(Comparison.Change<BlockData> change) {
    var block = block(change);
    // Written blocks wait for nothing, but lava that was there or beside it may be about to move.
    lava = lava || TOUCHING.stream().map(block::getRelative).anyMatch(this::molten);
    var state = contents.get(block);
    if (state == null) block.setBlockData(change.before(), false);
    else refill(state);
  }

  private Block block(Comparison.Change<BlockData> change) {
    return plot.world().getBlockAt(change.x(), change.y(), change.z());
  }

  /** Whether {@code block} is lava; what is not held loaded is left alone. */
  private boolean molten(Block block) {
    return plot.keeps(block) && block.getType() == Material.LAVA;
  }

  /**
   * Puts back everything that held something, changed or not: a chest that was broken and built
   * again looks the same and is empty.
   */
  private CompletableFuture<Void> refillAll() {
    var states = List.copyOf(contents.values());
    return batches(states.size(), CONTENTS_PER_TICK, index -> refill(states.get(index)));
  }

  private static void refill(BlockState state) {
    if (!state.update(true, false)) {
      throw new IllegalStateException("could not put back " + state.getType());
    }
  }

  /** Runs {@code each} for 0 to {@code count}, {@code perTick} of them a tick. */
  private CompletableFuture<Void> batches(int count, int perTick, IntConsumer each) {
    return batches(0, count, perTick, each);
  }

  private CompletableFuture<Void> batches(int from, int count, int perTick, IntConsumer each) {
    if (from >= count || finished) return CompletableFuture.completedFuture(null);
    return later(
            TICK,
            () -> {
              if (finished) return;
              for (var index = from; index < Math.min(count, from + perTick); index++) {
                each.accept(index);
              }
            })
        .thenCompose(ignored -> batches(from + perTick, count, perTick, each));
  }

  private CompletableFuture<Void> later(Duration delay, Runnable work) {
    return CompletableFuture.runAsync(
        work,
        task -> {
          var _ = plot.context().scheduler().runOnMainThreadLater(delay, task);
        });
  }
}
