package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.Fixtures;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.map.TestBlocks;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import com.shepherdjerred.thestorm.sndbots.domain.world.TeamId;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import java.util.List;
import java.util.function.IntFunction;
import java.util.stream.IntStream;

/**
 * A pilot and a body that does whatever it says, two steps every quarter of a second, while the
 * tactics plan straight to the end over everything in between.
 */
final class Expedition implements Pilot.Chartroom {
  private static final int THOUGHT = 5;
  private static final int STRIDE = 2;

  final BlockGrid ground;
  private final LocalSearch search;
  private final Pilot pilot;
  private final boolean large;
  Vec3 feet;
  int tick;
  int searches;
  int positions;

  /** One by bot {@code id} that is granted every large search it asks for, or none. */
  Expedition(TestBlocks world, BlockPos from, int id, boolean large) {
    pilot = new Pilot(id, this);
    ground =
        BlockGrid.of(
            world.bounds(),
            (x, y, z) -> world.shape(x, y, z).blocksMovement() ? Block.SOLID : Block.AIR);
    search = new LocalSearch(ground);
    feet = from.feet();
    this.large = large;
  }

  @Override
  public boolean large(long now) {
    return large;
  }

  @Override
  public LivePath find(BlockView blocks, SearchRequest request) {
    searches++;
    var path = search.find(blocks, request);
    positions += path.effort().expanded();
    return path;
  }

  @Override
  public Recheck recheck(BlockView blocks, ShortRange.Ahead ahead) {
    return search.recheck(blocks, ahead);
  }

  static Errand straight(Vec3 feet, Vec3 end) {
    var length = Math.max(1, (int) Math.ceil(feet.distance(end)));
    return Errand.along(
        IntStream.rangeClosed(1, length)
            .mapToObj(n -> BlockPos.of(feet.lerp(end, (double) n / length)).feet())
            .map(point -> new Waypoint(point, Hop.WALK))
            .toList());
  }

  /** Thinks once and goes as far as the next thought. */
  void go(Errand errand) {
    tick += THOUGHT;
    var body = Fixtures.combatant(1, new TeamId("red"), feet);
    var way = pilot.lead(errand, new Pilot.Scene(body, tick, ground.publish(), false));
    if (way.isEmpty() || way.orElseThrow().isEmpty()) return;
    var steps = way.orElseThrow();
    feet = steps.get(Math.min(STRIDE, steps.size()) - 1).pos();
  }

  /** Thinks once and walks on at {@code speed} blocks a tick, ending wherever that gets it. */
  void walk(Errand errand, double speed) {
    tick += THOUGHT;
    var body = Fixtures.combatant(1, new TeamId("red"), feet).withMotion(true, true);
    var way = pilot.lead(errand, new Pilot.Scene(body, tick, ground.publish(), false));
    var left = speed * THOUGHT;
    for (var step : way.orElseGet(List::of)) {
      var apart = feet.distance(step.pos());
      if (apart > left) {
        feet = feet.lerp(step.pos(), left / apart);
        return;
      }
      feet = step.pos();
      left -= apart;
    }
  }

  /** Goes until it is within two blocks of {@code end}, which may move; whether that took less. */
  boolean arrives(IntFunction<Vec3> end, int most) {
    while (tick < most) {
      var now = end.apply(tick);
      if (feet.distance(now) <= 2) return true;
      go(straight(feet, now));
    }
    return false;
  }
}
