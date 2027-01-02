package com.shepherdjerred.thestorm.sndbots.domain.tactics;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Facing;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.team.Slot;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Optional;

/**
 * Where a support slot ({@link com.shepherdjerred.thestorm.sndbots.domain.team.HumanSupport})
 * stands now: beside the human it accompanies, its {@link Slot#side} blocks to one side and a step
 * ahead of them towards what the slot watches, so it moves with them instead of staying where they
 * stood when it was dealt. Those the human leads ({@link Slot#led}) stand beside and behind them
 * instead, by where the human looks, and never ahead.
 */
final class Accompany {

  /** How far ahead of the human a support slot stands, towards what it watches. */
  static final double AHEAD = 1.5;

  /**
   * How many ticks a leader on the move is given to get to where their squad heads, so that it
   * keeps up with them rather than trailing behind.
   */
  private static final double CATCH_UP = 8;

  /** A place by a leader: so far to their right, and so far behind them. */
  private record Place(double right, double back) {

    Vec3 from(CombatantView leader) {
      var ahead = new Facing(leader.yaw(), 0).direction();
      var right = new Vec3(-ahead.z(), 0, ahead.x());
      var soon = leader.pos().plus(leader.vel().horizontal().scale(CATCH_UP));
      return soon.plus(right.scale(this.right)).plus(ahead.scale(-back));
    }
  }

  /**
   * The places by a leader, the first taken first. They are wide of the aim on either side, so that
   * a leader who turns right round does not find the squad in front of them.
   */
  private static final List<Place> PLACES =
      List.of(
          new Place(3, 1),
          new Place(-3, 1),
          new Place(4, 3.5),
          new Place(-4, 3.5),
          new Place(5.5, 1.5),
          new Place(-5.5, 1.5),
          new Place(6.5, 4),
          new Place(-6.5, 4));

  private Accompany() {}

  /** The walkable point beside {@code slot}'s human, or the slot's own point once they are gone. */
  static Vec3 point(Situation situation, TacticsContext context, Slot slot) {
    var human = slot.buddy().flatMap(situation.snapshot()::combatant).filter(CombatantView::alive);
    if (human.isEmpty()) {
      return slot.pos();
    }
    var by = human.orElseThrow();
    if (slot.led()) return snap(place(situation, by).from(by), by, context);
    var from = by.pos();
    var heading = slot.watch().minus(from).horizontal();
    if (heading.isZero()) {
      return from;
    }
    var forward = heading.normalized();
    var point =
        from.plus(forward.scale(AHEAD))
            .plus(new Vec3(-forward.z(), 0, forward.x()).scale(slot.side()));
    return snap(point, by, context);
  }

  private static Vec3 snap(Vec3 point, CombatantView human, TacticsContext context) {
    var graph = context.nav().graph();
    var node = graph.nearestNodeWithin(point, Planner.SNAP);
    return node.isPresent() ? graph.feet(node.getAsInt()) : human.pos();
  }

  /** Who stands how far from which place. */
  private record Way(CombatantId bot, int place, double length) {}

  /**
   * The bot's place by {@code leader}. Everybody led works out the same: each place to whoever is
   * nearest. There are as many on either side, one more than an odd squad needs, so that when the
   * leader turns round nobody has to cross to the other side of them.
   */
  private static Place place(Situation situation, CombatantView leader) {
    var squad =
        situation.board().plan().slots().stream()
            .filter(slot -> slot.led() && slot.buddy().filter(leader.id()::equals).isPresent())
            .flatMap(slot -> slot.owner().flatMap(situation.snapshot()::combatant).stream())
            .filter(CombatantView::alive)
            .toList();
    var open = Math.min(squad.size() + squad.size() % 2, PLACES.size());
    var ways = new ArrayList<Way>();
    for (var bot : squad) {
      for (var n = 0; n < open; n++) {
        var at = PLACES.get(n).from(leader);
        ways.add(new Way(bot.id(), n, at.horizontalDistance(bot.pos())));
      }
    }
    ways.sort(
        Comparator.comparingDouble(Way::length)
            .thenComparing(Way::bot)
            .thenComparingInt(Way::place));
    return mine(situation.self().id(), ways).map(PLACES::get).orElseGet(PLACES::getLast);
  }

  /** Which of {@code ways}, the shortest first, falls to {@code self}. */
  private static Optional<Integer> mine(CombatantId self, List<Way> ways) {
    var left = new ArrayList<>(ways);
    while (!left.isEmpty()) {
      var next = left.removeFirst();
      if (next.bot().equals(self)) return Optional.of(next.place());
      left.removeIf(way -> way.bot().equals(next.bot()) || way.place() == next.place());
    }
    return Optional.empty();
  }
}
