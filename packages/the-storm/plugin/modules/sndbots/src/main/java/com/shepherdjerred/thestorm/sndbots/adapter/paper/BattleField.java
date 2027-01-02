package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.shepherdjerred.thestorm.core.compute.ComputePool;
import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.sndbots.domain.battle.Posts;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import com.shepherdjerred.thestorm.sndbots.domain.map.MapBaker;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavArtifact;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavSites;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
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

  private static final int CHUNK = 16;

  private final ComputePool compute;
  private final Executor mainThread;
  private final LongSupplier nanoClock;

  BattleField(ComputePool compute, Executor mainThread, LongSupplier nanoClock) {
    this.compute = compute;
    this.mainThread = mainThread;
    this.nanoClock = nanoClock;
  }

  /** A finished survey and the navigation behind it. */
  record Surveyed(BattleBots.Field field, NavArtifact nav, Posts.Ground ground, Duration took)
      implements BattleBots.Survey {

    @Override
    public Map<Cell, List<Spot>> posts() {
      var posts = new HashMap<Cell, List<Spot>>();
      ground
          .posts()
          .forEach((cell, feet) ->
              posts.put(cell, feet.stream().map(at -> new Spot(at.x(), at.y(), at.z())).toList()));
      return posts;
    }

    @Override
    public double walk(Cell from, Cell to) {
      var cost = ground.walks().getOrDefault(from, Map.of()).get(to);
      if (cost == null) throw new IllegalArgumentException("no posts in " + from + " or " + to);
      return cost;
    }

    @Override
    public int walkable() {
      return nav.graph().nodeCount();
    }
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
    var started = nanoClock.getAsLong();
    var extent = field.extent();
    var bounds =
        new GridBounds(
            new BlockPos(extent.min().x() * CHUNK, extent.minY(), extent.min().z() * CHUNK),
            (extent.max().x() - extent.min().x() + 1) * CHUNK,
            extent.maxY() - extent.minY() + 1,
            (extent.max().z() - extent.min().z() + 1) * CHUNK);
    var nav = MapBaker.bake("battle", new ChunkClassification(chunks, bounds), sites(field));
    var posts = Posts.of(nav);
    return new Surveyed(field, nav, posts, Duration.ofNanos(nanoClock.getAsLong() - started));
  }

  private static NavSites sites(BattleBots.Field field) {
    return new NavSites(
        field.bases().entrySet().stream()
            .sorted(Comparator.comparing(Map.Entry::getKey))
            .map(base ->
                new NavSites.Site(
                    base.getKey() + "-base", Optional.of(base.getKey()), block(base.getValue())))
            .toList(),
        List.of());
  }

  private static BlockPos block(Spot spot) {
    return BlockPos.of(new Vec3(spot.x(), spot.y(), spot.z()));
  }
}
