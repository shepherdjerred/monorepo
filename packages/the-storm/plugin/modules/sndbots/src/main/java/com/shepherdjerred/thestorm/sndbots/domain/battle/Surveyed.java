package com.shepherdjerred.thestorm.sndbots.domain.battle;

import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import com.shepherdjerred.thestorm.sndbots.domain.map.MapBaker;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavArtifact;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavGraph;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavSites;
import com.shepherdjerred.thestorm.sndbots.domain.map.Workshare;
import java.time.Duration;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.function.LongSupplier;

/**
 * A finished survey and the navigation behind it.
 *
 * @param field what was surveyed
 * @param terrain the ground there
 * @param ground where bots can stand on it
 * @param took how long working that out took
 */
public record Surveyed(BattleBots.Field field, Terrain terrain, Posts.Ground ground, Duration took)
    implements BattleBots.Survey {

  /**
   * The ground as it was surveyed.
   *
   * @param nav the ways over it
   * @param blocks what it is made of
   */
  public record Terrain(NavArtifact nav, BlockView blocks) {}

  private static final int CHUNK = 16;

  /**
   * Works out where bots can go in {@code field}, whose blocks are {@code blocks}.
   *
   * @param work who does the parts that can be shared out
   */
  public static Surveyed of(
      BattleBots.Field field, BlockView blocks, Workshare work, LongSupplier nanoClock) {
    var started = nanoClock.getAsLong();
    var nav = MapBaker.bake("battle", blocks, sites(field));
    var posts = Posts.of(nav, work);
    return new Surveyed(
        field, new Terrain(nav, blocks), posts, Duration.ofNanos(nanoClock.getAsLong() - started));
  }

  /**
   * The ways over the ground, and which ground that was.
   *
   * @param graph the ways
   * @param revision of the blocks they were worked out from
   */
  public record Chart(NavGraph graph, long revision) {}

  public Chart chart() {
    return new Chart(nav().graph(), terrain.blocks().revision());
  }

  public NavArtifact nav() {
    return terrain.nav();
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
    return nav().graph().nodeCount();
  }
}
