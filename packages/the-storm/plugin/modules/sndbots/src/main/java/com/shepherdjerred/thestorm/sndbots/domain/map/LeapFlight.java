package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementMotor;
import java.util.ArrayList;
import java.util.List;

/**
 * One shape of sprint leap, flown once by the calibrated controller including its launch momentum
 * and landing. Where the body goes does not depend on the blocks about it, only whether it gets
 * there, so the flight is kept as what it needs of each cell on the way.
 */
final class LeapFlight {
  private static final int MOST_TICKS = 80;
  private static final int SETTLING_TICKS = 30;

  /** Cells from the takeoff cell to the landing. */
  record Course(int dx, int dy, int dz) {}

  /**
   * One tick in the air on the way to water.
   *
   * @param cell where the body is at its end
   * @param onward what it needs to fly on
   * @param swum what it needs to swim the rest if it is in the water by then
   * @param ticks how long the leap takes if so
   */
  private record Splash(BlockPos cell, Sweep onward, Sweep swum, int ticks) {}

  private final List<Splash> splashes = new ArrayList<>();
  private final Vec3 goal;
  private final Sweep ground;
  // Zero if the body cannot end up on the ground there, whatever the blocks.
  private final int groundTicks;
  private final Sweep lastTick;

  /**
   * @param from half blocks the feet are below the takeoff cell's floor
   * @param to half blocks the feet are below the landing cell's floor
   */
  LeapFlight(Course course, int from, int to) {
    goal = new Vec3(course.dx() + 0.5, course.dy() - 0.5 * to, course.dz() + 0.5);
    var direction = new Vec3(course.dx(), 0, course.dz()).normalized();
    var point = RunUp.takeoff(direction, from);
    var velocity = MovementMotor.jump(direction.scale(MovementMotor.SPRINT_SPEED), true);
    var flown = new Sweep.Builder();
    var landed = new Landing(0, new Sweep.Builder());
    for (var tick = 0; tick < MOST_TICKS; tick++) {
      var next = point.plus(velocity);
      splashes.add(splash(point, next, tick));
      if (velocity.y() <= 0 && next.y() <= goal.y() + 0.02) {
        landed = land(point, next, velocity, tick);
        break;
      }
      flown.along(point, next);
      velocity = onward(velocity, goal.minus(next), tick);
      point = next;
    }
    groundTicks = landed.ticks();
    lastTick = landed.needs().build();
    ground = flown.all(landed.needs()).build();
  }

  /** How a body in the air goes on, steering {@code towards} where it is to land. */
  static Vec3 onward(Vec3 velocity, Vec3 towards, int tick) {
    var friction = tick == 0 ? 0.546 : 0.91;
    var slowed =
        new Vec3(velocity.x() * friction, (velocity.y() - 0.08) * 0.98, velocity.z() * friction);
    return MovementMotor.steer(slowed, new MovementMotor.Control(towards, true, false, 1));
  }

  /** How a body that has landed goes on. */
  static Vec3 grounded(Vec3 velocity, Vec3 towards) {
    return MovementMotor.steer(
        velocity.scale(0.546), new MovementMotor.Control(towards, true, true, 1));
  }

  /** Ticks to swim the rest. */
  static int swim(Vec3 from, Vec3 to) {
    var ticks =
        Math.max(
            from.horizontalDistance(to) / MovementMotor.WALK_SPEED,
            Math.abs(from.y() - to.y()) * TraversalCosts.SWIM_VERTICAL);
    return (int) Math.ceil(ticks);
  }

  private record Landing(int ticks, Sweep.Builder needs) {}

  private Splash splash(Vec3 point, Vec3 next, int tick) {
    var onward = new Sweep.Builder().along(point, next);
    return new Splash(
        BlockPos.of(next),
        onward.build(),
        new Sweep.Builder().along(point, next).swum(next, goal).build(),
        tick + 2 + swim(next, goal));
  }

  private Landing land(Vec3 point, Vec3 next, Vec3 velocity, int tick) {
    var needs = new Sweep.Builder();
    if (point.y() < goal.y()) return new Landing(0, needs);
    var contact = point.withY(goal.y());
    var landing = next.withY(goal.y());
    needs.caught(contact).along(point, contact).caught(landing).along(contact, landing);
    var settled = settle(landing, velocity.horizontal(), needs);
    return new Landing(settled < 0 ? 0 : tick + 2 + settled, needs);
  }

  /**
   * A broad platform may safely catch the body beyond its waypoint; certify the grounded return.
   * The ticks it takes, or -1 if it never gets there.
   */
  private int settle(Vec3 start, Vec3 incoming, Sweep.Builder needs) {
    var point = start;
    var velocity = incoming;
    for (var tick = 0; tick <= SETTLING_TICKS; tick++) {
      if (point.horizontalDistance(goal) <= 0.4) return tick;
      velocity = grounded(velocity, goal.minus(point));
      var next = point.plus(velocity);
      needs.caught(next).along(point, next);
      point = next;
    }
    return -1;
  }

  /** The fewest ticks the leap takes, over ground or into water of any depth. */
  int fewestTicks() {
    var fewest = groundTicks == 0 ? Integer.MAX_VALUE : groundTicks;
    for (var splash : splashes) fewest = Math.min(fewest, splash.ticks());
    return fewest;
  }

  /** Ticks to land on ground, or 0 if the blocks are in the way. */
  int ontoGround(Footing footing, int x, int y, int z) {
    return groundTicks != 0 && ground.passes(footing, x, y, z) ? groundTicks : 0;
  }

  /** Ticks to reach a stop under water, or 0 if the blocks are in the way. */
  int intoWater(Footing footing, int x, int y, int z) {
    for (var tick = 0; tick < splashes.size(); tick++) {
      var splash = splashes.get(tick);
      var cell = splash.cell();
      if (footing.swims(x + cell.x(), y + cell.y(), z + cell.z()))
        return splash.swum().passes(footing, x, y, z) ? splash.ticks() : 0;
      if (tick < splashes.size() - 1 && !splash.onward().passes(footing, x, y, z)) return 0;
    }
    return groundTicks != 0 && lastTick.passes(footing, x, y, z) ? groundTicks : 0;
  }
}
