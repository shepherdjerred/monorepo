package com.shepherdjerred.thestorm.sndbots.domain.battle;

import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockClassification;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import com.shepherdjerred.thestorm.sndbots.domain.map.MapBaker;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavArtifact;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavSites;
import java.time.Duration;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.function.LongSupplier;

/** A finished survey and the navigation behind it. */
public record Surveyed(BattleBots.Field field, NavArtifact nav, Posts.Ground ground, Duration took)
    implements BattleBots.Survey {

  private static final int CHUNK = 16;

  /** Works out where bots can go in {@code field}, whose blocks are {@code blocks}. */
  public static Surveyed of(
      BattleBots.Field field, BlockClassification blocks, LongSupplier nanoClock) {
    var started = nanoClock.getAsLong();
    var nav = MapBaker.bake("battle", blocks, sites(field));
    var posts = Posts.of(nav);
    return new Surveyed(field, nav, posts, Duration.ofNanos(nanoClock.getAsLong() - started));
  }

  /** The cells {@code field} covers. */
  public static GridBounds bounds(BattleBots.Field field) {
    var extent = field.extent();
    return new GridBounds(
        new BlockPos(extent.min().x() * CHUNK, extent.minY(), extent.min().z() * CHUNK),
        (extent.max().x() - extent.min().x() + 1) * CHUNK,
        extent.maxY() - extent.minY() + 1,
        (extent.max().z() - extent.min().z() + 1) * CHUNK);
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
