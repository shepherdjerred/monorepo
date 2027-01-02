package com.shepherdjerred.thestorm.sndbots.domain.battle;

import com.shepherdjerred.thestorm.sndbots.domain.live.Errand;
import com.shepherdjerred.thestorm.sndbots.domain.live.Pilot;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavGraph;
import com.shepherdjerred.thestorm.sndbots.domain.record.DecisionTrace;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Situation;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Thought;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Wayfinder;
import com.shepherdjerred.thestorm.sndbots.domain.team.Slot;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.Decision;
import com.shepherdjerred.thestorm.sndbots.domain.world.Option;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import java.util.List;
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

  /** A way that ends this near a bot's post leads there. */
  private static final double THERE = 3;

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
  private final Charts charts;
  private final LongAdder led = new LongAdder();
  private final LongAdder kept = new LongAdder();

  /**
   * Where a bot is being sent.
   *
   * @param otherwise its post, unless that is where it is being sent
   */
  private record Sent(Errand errand, Optional<Errand> otherwise) {}

  /** A bot's pilot, for the life it was given in. */
  private record Led(int life, Pilot pilot) {}

  /**
   * @param blocks the ground now
   * @param map the ground as it was, which shows the way where a search cannot see it
   */
  public Pilots(Supplier<BlockView> blocks, NavGraph map) {
    this.blocks = blocks;
    charts = new Charts(map);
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
    var way = lead(pilot, errand.orElseThrow(), scene);
    (way.isPresent() ? led : kept).increment();
    return way.map(decision::going).orElse(decision);
  }

  /**
   * The way to where a bot is sent or, if that cannot be walked to, to its post. A post that cannot
   * be walked to either is waited for as near as it can get.
   */
  private static Optional<List<Waypoint>> lead(Pilot pilot, Sent sent, Pilot.Scene scene) {
    var goal = sent.errand();
    if (sent.otherwise().isEmpty()) return pilot.lead(goal, scene);
    if (!pilot.atALoss(goal, scene)) {
      var way = pilot.lead(goal, scene);
      if (!pilot.atALoss(goal, scene)) return way;
      pilot.rest();
    }
    return pilot.lead(sent.otherwise().orElseThrow(), scene);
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
  private static Optional<Sent> errand(Thought thought, Situation situation) {
    var decision = thought.decision();
    var lost =
        decision.option() == Option.RECOVER
            || decision.routeFailure().isPresent()
            || thought.trace().movement().recovery() != DecisionTrace.Recovery.NONE;
    var post = situation.slot().map(Slot::pos);
    if (lost) return post.map(Errand::new).map(home -> new Sent(home, Optional.empty()));
    return Optional.of(decision.waypoints())
        .filter(way -> !way.isEmpty())
        .map(way -> way.getLast().pos())
        .map(end ->
            new Sent(
                new Errand(end), post.filter(at -> at.distance(end) > THERE).map(Errand::new)));
  }
}
