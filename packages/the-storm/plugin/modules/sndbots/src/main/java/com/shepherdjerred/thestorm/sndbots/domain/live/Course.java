package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavGraph;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.WaypointArrival;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import java.util.List;

/**
 * A path being walked.
 *
 * @param from where the last step made ended
 * @param steps what is still to be walked
 * @param errand where the path was to lead in the end
 * @param log when and from what it was planned
 */
record Course(Setting from, List<Step> steps, Vec3 errand, Log log) {

  /** How many steps ahead a body may have got between two thoughts. */
  private static final int STRIDE = 8;

  /** This near the line between two steps, a body is walking it. */
  private static final double ON_LINE = 0.45;

  private static final double ASTRAY = 1.5;

  /** A body standing this far below a step has missed it. */
  private static final double FALLEN = 0.75;

  /** A run-up begins this far behind the edge it leaps from. */
  private static final double RUN_UP = 3;

  /** Two paths this near each other so many steps on go the same way. */
  private static final int COMMITTED = 12;

  private static final double BESIDE = 6;

  /** The share of the time left that another way may take to be worth turning round for. */
  private static final double WORTH_TURNING = 0.8;

  /** A cell and where in it the body was. */
  record Setting(BlockPos cell, Vec3 feet) {}

  /**
   * When and from what a path was planned.
   *
   * @param tick when
   * @param revision of the blocks
   * @param whole whether it leads all the way to the errand's end
   * @param abilities what the body was taken to be able to do
   */
  record Log(long tick, long revision, boolean whole, Abilities abilities) {}

  Course {
    steps = List.copyOf(steps);
  }

  /** The same path without the steps {@code self} has made, none of which has work left to do. */
  Course behind(CombatantView self, BlockView blocks) {
    var made = Math.min(made(self), ready(blocks));
    if (made == 0) return this;
    var last = steps.get(made - 1);
    return new Course(
        new Setting(last.cell(), last.waypoint().pos()),
        steps.subList(made, steps.size()),
        errand,
        log);
  }

  /** How many steps there are before one with work left to do. */
  private int ready(BlockView blocks) {
    for (var n = 0; n < Math.min(STRIDE, steps.size()); n++)
      if (steps.get(n).next(blocks).isPresent()) return n;
    return steps.size();
  }

  /** Whether any of what is left takes digging or building. */
  boolean labours() {
    return steps.stream().anyMatch(step -> !step.labour().isEmpty());
  }

  private int made(CombatantView self) {
    var made = 0;
    var cell = Starts.base(self.pos());
    for (var n = 0; n < Math.min(STRIDE, steps.size()); n++) {
      var step = steps.get(n);
      if (WaypointArrival.reached(self, step.waypoint())) made = n + 1;
      else if (n > made && (cell.equals(step.cell()) || off(self.pos(), n) <= ON_LINE)) made = n;
    }
    return made;
  }

  /**
   * How far {@code feet} are from the line of step {@code n}. A drop is walked level and then
   * fallen, so at any height between its ends a body is as near as it is seen from above.
   */
  private double off(Vec3 feet, int n) {
    var start = n == 0 ? from.feet() : steps.get(n - 1).waypoint().pos();
    var end = steps.get(n).waypoint();
    if (end.hop() == Hop.DROP && feet.y() <= start.y() && feet.y() >= end.pos().y()) {
      start = start.withY(feet.y());
      end = new Waypoint(end.pos().withY(feet.y()), Hop.DROP);
    }
    var line = end.pos().minus(start);
    var length = line.lengthSquared();
    var along = length == 0 ? 0 : Math.clamp(feet.minus(start).dot(line) / length, 0.0, 1.0);
    return feet.distance(start.plus(line.scale(along)));
  }

  /** Whether {@code self} has left the path: to one side, or by landing below it. */
  boolean astray(CombatantView self) {
    var feet = self.pos();
    if (steps.isEmpty()) return from.feet().distance(feet) > ASTRAY;
    var next = steps.getFirst().waypoint();
    var floor = Math.min(from.feet().y(), next.pos().y());
    if (self.onGround() && feet.y() < floor - FALLEN) return true;
    return off(feet, 0) > (next.hop() == Hop.LEAP ? RUN_UP : ASTRAY);
  }

  /**
   * Whether to keep to this path and not take up {@code other}, which is no more than quicker. Two
   * ways round the same thing take turns to be the quicker as the errand moves, and an automaton
   * that always took the quicker would turn round for ever.
   */
  boolean outweighs(Course other) {
    if (!log.whole() || !other.log().whole()) return false;
    if (steps.size() <= COMMITTED || other.steps().isEmpty()) return false;
    var ahead = other.steps().get(Math.min(COMMITTED, other.steps().size()) - 1).cell().feet();
    if (steps.stream().anyMatch(step -> step.cell().feet().distance(ahead) <= BESIDE)) return false;
    var extra = errand.distance(other.errand()) * NavGraph.WALK_COST;
    return other.ticks() > WORTH_TURNING * (ticks() + extra);
  }

  private double ticks() {
    return steps.stream().mapToDouble(Step::ticks).sum();
  }

  /** What is still to be walked. */
  List<Waypoint> waypoints() {
    return steps.stream().map(Step::waypoint).toList();
  }
}
