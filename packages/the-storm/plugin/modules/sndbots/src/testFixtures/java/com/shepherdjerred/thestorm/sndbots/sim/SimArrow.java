package com.shepherdjerred.thestorm.sndbots.sim;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.BowSolver;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import java.util.Collection;
import java.util.Optional;
import java.util.function.BiPredicate;

/** An arrow in flight, loosed from its shooter's eye. */
final class SimArrow {

  /** How long an arrow flies before the sim drops it. */
  private static final int LIFE_TICKS = 200;

  final SimBody shooter;
  final double damage;
  final long loosed;
  Vec3 pos;
  Vec3 vel;

  SimArrow(SimBody shooter, Vec3 vel, double damage, long loosed) {
    this.shooter = shooter;
    this.pos = shooter.pos.plus(0, CombatantView.EYE_HEIGHT, 0);
    this.vel = vel;
    this.damage = damage;
    this.loosed = loosed;
  }

  /** How a tick of flight ended: in somebody, or whether the arrow is spent some other way. */
  record Flight(Optional<SimBody> struck, boolean over) {}

  /**
   * Flies a tick with the bow solver's drag and gravity.
   *
   * @param walled whether a wall is between two points
   */
  Flight fly(Collection<SimBody> bodies, BiPredicate<Vec3, Vec3> walled, long tick) {
    var next = pos.plus(vel);
    var wall = walled.test(pos, next);
    var struck = struck(bodies, wall ? 0 : vel.length(), tick);
    if (struck.isPresent()) return new Flight(struck, true);
    if (wall || tick - loosed > LIFE_TICKS) return new Flight(struck, true);
    pos = next;
    vel = vel.scale(BowSolver.DRAG).plus(0, -BowSolver.GRAVITY, 0);
    return new Flight(struck, false);
  }

  /** The first living enemy of the arrow's shooter its path meets within {@code reach}. */
  private Optional<SimBody> struck(Collection<SimBody> bodies, double reach, long tick) {
    var direction = vel.normalized();
    SimBody first = null;
    var nearest = reach;
    for (var body : bodies) {
      if (!body.alive || body.team.equals(shooter.team)) continue;
      var entry = body.view(tick).box().rayEntry(pos, direction);
      if (entry.isPresent() && entry.getAsDouble() <= nearest) {
        nearest = entry.getAsDouble();
        first = body;
      }
    }
    return Optional.ofNullable(first);
  }
}
