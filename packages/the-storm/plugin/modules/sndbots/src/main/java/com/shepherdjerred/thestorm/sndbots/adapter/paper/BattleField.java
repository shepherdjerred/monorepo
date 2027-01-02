package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.shepherdjerred.thestorm.core.compute.ComputePool;
import com.shepherdjerred.thestorm.sndbots.app.PoolShare;
import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.domain.battle.Surveyed;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.function.LongSupplier;
import org.bukkit.ChunkSnapshot;
import org.bukkit.World;

/**
 * Surveys live ground for a battle: loads and copies the chunks on the main thread, a chunk at a
 * time as they arrive, then bakes the navigation on the compute pool.
 */
final class BattleField {

  private final ComputePool compute;
  private final Executor mainThread;
  private final LongSupplier nanoClock;

  BattleField(ComputePool compute, Executor mainThread, LongSupplier nanoClock) {
    this.compute = compute;
    this.mainThread = mainThread;
    this.nanoClock = nanoClock;
  }

  CompletableFuture<BattleBots.Survey> survey(World world, BattleBots.Field field) {
    var chunks = new HashMap<Cell, ChunkSnapshot>();
    var loads = new ArrayList<CompletableFuture<?>>();
    for (var cell : cells(field)) {
      loads.add(
          world
              .getChunkAtAsync(cell.x(), cell.z())
              .thenAcceptAsync(
                  chunk -> chunks.put(cell, chunk.getChunkSnapshot(false, false, false)),
                  mainThread));
    }
    return CompletableFuture.allOf(loads.toArray(CompletableFuture[]::new))
        .thenApplyAsync(ignored -> bake(field, chunks), compute.executor())
        // Both a survey and the failure to make one are heard of on the main thread.
        .whenCompleteAsync((survey, failure) -> {}, mainThread);
  }

  /** Every chunk of {@code field}. */
  static List<Cell> cells(BattleBots.Field field) {
    var extent = field.extent();
    var cells = new ArrayList<Cell>();
    for (var x = extent.min().x(); x <= extent.max().x(); x++) {
      for (var z = extent.min().z(); z <= extent.max().z(); z++) cells.add(new Cell(x, z));
    }
    return cells;
  }

  private BattleBots.Survey bake(BattleBots.Field field, Map<Cell, ChunkSnapshot> chunks) {
    return Surveyed.of(
        field,
        ChunkBlocks.read(chunks, Surveyed.bounds(field), new BlockStates()),
        new PoolShare(compute),
        nanoClock);
  }
}
