package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Capsule;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementMotor;

/**
 * Flies each sprint leap in world coordinates, launch momentum and landing included. Slower than
 * {@link Leaps} and all but always of the same mind. The order of the arithmetic is part of what
 * shipped maps were baked with: {@code NavGraphGoldenTest} holds it to them.
 */
final class FlightCorridor implements LeapFlights {
  private static final int MOST_TICKS = 80;
  private static final int SETTLING_TICKS = 30;

  private final Footing footing;
  private BlockPos from = new BlockPos(0, 0, 0);

  FlightCorridor(Footing footing) {
    this.footing = footing;
  }

  /** Left to each flight: how a direction rounds depends on how far the leap goes. */
  @Override
  public boolean runUp(int direction, int fromX, int fromY, int fromZ) {
    from = new BlockPos(fromX, fromY, fromZ);
    return true;
  }

  @Override
  public int duration(int direction, int span, int descent) {
    var to = from.offset(Leaps.dx(direction) * span, -descent, Leaps.dz(direction) * span);
    return duration(from, to);
  }

  private int duration(BlockPos from, BlockPos to) {
    var direction = feet(to).minus(feet(from)).horizontal().normalized();
    var takeoff = feet(from).plus(direction.scale(LaunchData.TAKEOFF_OFFSET));
    if (!runUp(takeoff, direction)) return 0;
    var point = takeoff;
    var velocity = MovementMotor.jump(direction.scale(MovementMotor.SPRINT_SPEED), true);
    for (var tick = 0; tick < MOST_TICKS; tick++) {
      var frame = new Frame(point, point.plus(velocity), velocity, tick);
      if (swims(frame.next()) && footing.swims(to.x(), to.y(), to.z()))
        return fluidArrival(frame, to);
      if (velocity.y() <= 0 && frame.next().y() <= feet(to).y() + 0.02)
        return groundArrival(frame, to);
      if (!sweep(point, frame.next())) return 0;
      velocity = LeapFlight.onward(velocity, feet(to).minus(frame.next()), tick);
      point = frame.next();
    }
    return 0;
  }

  private record Frame(Vec3 point, Vec3 next, Vec3 velocity, int tick) {}

  private int fluidArrival(Frame frame, BlockPos to) {
    if (!sweep(frame.point(), frame.next()) || !fluidCorridor(frame.next(), to.feet())) return 0;
    return frame.tick() + 2 + LeapFlight.swim(frame.next(), to.feet());
  }

  private int groundArrival(Frame frame, BlockPos to) {
    if (frame.point().y() < feet(to).y()) return 0;
    var contact = frame.point().withY(feet(to).y());
    if (!caught(contact) || !sweep(frame.point(), contact)) return 0;
    var landing = frame.next().withY(feet(to).y());
    if (!caught(landing) || !sweep(contact, landing)) return 0;
    var settled = groundedArrival(landing, frame.velocity().horizontal(), feet(to));
    return settled < 0 ? 0 : frame.tick() + 2 + settled;
  }

  /**
   * A broad platform may safely catch the body beyond its waypoint; certify the grounded return.
   * The ticks it takes, or -1 if it cannot.
   */
  private int groundedArrival(Vec3 start, Vec3 incoming, Vec3 goal) {
    var point = start;
    var velocity = incoming;
    for (var tick = 0; tick <= SETTLING_TICKS; tick++) {
      if (point.horizontalDistance(goal) <= 0.4) return tick;
      velocity = LeapFlight.grounded(velocity, goal.minus(point));
      var next = point.plus(velocity);
      if (!caught(next) || !sweep(point, next)) return -1;
      point = next;
    }
    return -1;
  }

  private boolean runUp(Vec3 takeoff, Vec3 direction) {
    for (var distance = 0.0; distance <= LaunchData.RUN_UP; distance += 0.2) {
      var point = takeoff.minus(direction.scale(distance));
      if (!clear(point) || !supported(point)) return false;
    }
    return true;
  }

  /** Whether all of the body's footprint is held up. */
  private boolean supported(Vec3 point) {
    return Sweep.underfoot(point).stream().allMatch(this::holds);
  }

  /** Native collision can catch a landing when any part of the footprint overlaps support. */
  private boolean caught(Vec3 point) {
    return Sweep.underfoot(point).stream().anyMatch(this::holds);
  }

  private boolean holds(BlockPos cell) {
    return (footing.at(cell.x(), cell.y(), cell.z()) & CellCode.HOLDS) != 0;
  }

  private boolean sweep(Vec3 start, Vec3 end) {
    for (var fraction = 0.25; fraction <= 1; fraction += 0.25)
      if (!clear(start.plus(end.minus(start).scale(fraction)))) return false;
    return true;
  }

  private boolean fluidCorridor(Vec3 start, Vec3 end) {
    var divisions = Math.max(1, (int) Math.ceil(start.distance(end) / 0.2));
    for (var step = 0; step <= divisions; step++) {
      var point = start.plus(end.minus(start).scale((double) step / divisions));
      if (!swims(point) || !clear(point)) return false;
    }
    return true;
  }

  private boolean clear(Vec3 point) {
    return Capsule.within(
        point,
        cell -> {
          var code = footing.at(cell.x(), cell.y(), cell.z());
          return !CellCode.blocks(code)
              || (CellCode.is(code, BlockShape.SLAB_BOTTOM) && point.y() >= cell.y() + 0.5);
        });
  }

  private boolean swims(Vec3 point) {
    var cell = BlockPos.of(point);
    return footing.swims(cell.x(), cell.y(), cell.z());
  }

  private Vec3 feet(BlockPos cell) {
    return cell.feet().plus(0, footing.halfOffset(cell.x(), cell.y(), cell.z()) * 0.5, 0);
  }
}
