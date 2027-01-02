package com.shepherdjerred.thestorm.sndbots.domain.reflex;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.CellGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.VoxelGrid;
import com.shepherdjerred.thestorm.sndbots.domain.world.BodyCommand;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import java.util.Optional;

/** Terrain guards for optional separation; authored traversal keeps its own controller. */
final class WalkSteering {

  /** A body slower than this is not getting into wherever it is trying to go. */
  private static final double HALTED = 0.03;

  /** Within this of the middle of its cell a body is in line with the gaps beside it. */
  private static final double IN_LINE = 0.1;

  private WalkSteering() {}

  /**
   * Ground separation retains native wall sliding only where every clipped axis stays supported.
   */
  static BodyCommand separate(CellGrid grid, CombatantView self, Vec3 push) {
    if (push.isZero()) return new BodyCommand.Stop();
    if (!self.onGround()) return makeRoom(grid, self, push);
    var heading = push.normalized();
    return supportedSlide(grid, self.pos(), heading)
        ? new BodyCommand.MoveToward(self.pos().plus(heading), false)
        : new BodyCommand.Stop();
  }

  private static boolean supportedSlide(CellGrid grid, Vec3 from, Vec3 heading) {
    var to = from.plus(heading);
    var floor = (int) Math.floor(from.y() - 0.1);
    for (var x = (int) Math.floor(Math.min(from.x(), to.x()));
        x <= (int) Math.floor(Math.max(from.x(), to.x()));
        x++) {
      for (var z = (int) Math.floor(Math.min(from.z(), to.z()));
          z <= (int) Math.floor(Math.max(from.z(), to.z()));
          z++) {
        if (!grid.bounds().contains(x, floor, z)
            || !grid.blocks(x, floor, z, VoxelGrid.Layer.MOVEMENT)) return false;
      }
    }
    return true;
  }

  static Vec3 destination(
      ReflexContext context, CombatantView self, Waypoint waypoint, Vec3 candidate) {
    if (waypoint.hop() != Hop.WALK) return candidate;
    var destination =
        candidate.equals(waypoint.pos())
                || CombatFootwork.safe(context.grid(), self, candidate.minus(self.pos()))
            ? candidate
            : waypoint.pos();
    return context.live()
        ? lineUp(context.grid(), self, destination).orElse(destination)
        : destination;
  }

  static BodyCommand makeRoom(CellGrid grid, CombatantView self, Vec3 push) {
    return push.isZero() || !CombatFootwork.safe(grid, self, push)
        ? new BodyCommand.Stop()
        : new BodyCommand.MoveToward(self.pos().plus(push.normalized()), false);
  }

  /**
   * Where a body halted beside a gap goes to get in line with it: the middle of its own cell. Empty
   * if it is moving, already in line or has nothing in its way.
   */
  private static Optional<Vec3> lineUp(CellGrid grid, CombatantView self, Vec3 destination) {
    var at = self.pos();
    var middle = new Vec3(Math.floor(at.x()) + 0.5, at.y(), Math.floor(at.z()) + 0.5);
    return halted(self)
            && at.horizontalDistance(middle) > IN_LINE
            && !CombatFootwork.safe(grid, self, destination.minus(at))
        ? Optional.of(middle)
        : Optional.empty();
  }

  /** Standing still on the ground, whatever it was asked to do. */
  static boolean halted(CombatantView self) {
    return self.onGround() && self.vel().horizontal().length() < HALTED;
  }
}
