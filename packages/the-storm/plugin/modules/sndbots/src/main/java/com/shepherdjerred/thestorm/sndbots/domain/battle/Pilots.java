package com.shepherdjerred.thestorm.sndbots.domain.battle;

import com.shepherdjerred.thestorm.sndbots.domain.live.Errand;
import com.shepherdjerred.thestorm.sndbots.domain.live.Pilot;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.record.DecisionTrace;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Situation;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Thought;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Wayfinder;
import com.shepherdjerred.thestorm.sndbots.domain.team.Slot;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.Decision;
import com.shepherdjerred.thestorm.sndbots.domain.world.Option;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.LongAdder;
import java.util.function.Supplier;

/**
 * Leads a battle's bots over the ground as it is, where the map their tactics plan on shows it as
 * it was. One bot at a time on each think worker.
 */
public final class Pilots implements Wayfinder {
  /** An enemy this near may be what keeps a bot where it is. */
  private static final double FIGHT = 5;

  /**
   * What leading the bots has come to.
   *
   * @param searches how many searches were made
   * @param positions how many positions they worked out steps from
   * @param led how many thoughts were given a live way
   * @param kept how many kept the map's for want of a live one
   */
  public record Tally(long searches, long positions, long led, long kept) {}

  private final Supplier<BlockView> blocks;
  private final Map<CombatantId, Led> bots = new ConcurrentHashMap<>();
  private final Charts charts = new Charts();
  private final LongAdder led = new LongAdder();
  private final LongAdder kept = new LongAdder();

  /** A bot's pilot, for the life it was given in. */
  private record Led(int life, Pilot pilot) {}

  public Pilots(Supplier<BlockView> blocks) {
    this.blocks = blocks;
  }

  public Tally tally() {
    return new Tally(charts.searches(), charts.positions(), led.sum(), kept.sum());
  }

  @Override
  public Decision lead(Thought thought, Situation situation) {
    var decision = thought.decision();
    var pilot = pilot(decision);
    var errand = errand(thought, situation);
    if (errand.isEmpty()) {
      pilot.rest();
      return decision;
    }
    var self = situation.self();
    var fighting =
        decision
            .target()
            .flatMap(situation.snapshot()::combatant)
            .filter(enemy -> enemy.pos().distance(self.pos()) <= FIGHT)
            .isPresent();
    var scene = new Pilot.Scene(self, situation.now(), blocks.get(), fighting);
    var way = pilot.lead(errand.orElseThrow(), scene);
    (way.isPresent() ? led : kept).increment();
    return way.map(decision::going).orElse(decision);
  }

  private Pilot pilot(Decision decision) {
    return bots.compute(
            decision.bot(),
            (id, before) ->
                before != null && before.life() == decision.lifeEpoch()
                    ? before
                    : new Led(decision.lifeEpoch(), new Pilot(id.value(), charts)))
        .pilot();
  }

  /**
   * Where a bot is being sent. One whose tactics are at a loss on their map is sent to its post:
   * the steps they have it take to get back onto the map lead nowhere once the ground has changed.
   * Of a way they planned only the end counts: the points on it are from the map as it was, and may
   * be where nobody can get to now, or a long way round.
   */
  private static Optional<Errand> errand(Thought thought, Situation situation) {
    var decision = thought.decision();
    var lost =
        decision.option() == Option.RECOVER
            || decision.routeFailure().isPresent()
            || thought.trace().movement().recovery() != DecisionTrace.Recovery.NONE;
    if (lost) return situation.slot().map(Slot::pos).map(Errand::new);
    return Optional.of(decision.waypoints())
        .filter(way -> !way.isEmpty())
        .map(way -> new Errand(way.getLast().pos()));
  }
}
