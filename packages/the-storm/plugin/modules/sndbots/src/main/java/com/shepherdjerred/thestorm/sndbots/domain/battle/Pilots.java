package com.shepherdjerred.thestorm.sndbots.domain.battle;

import com.shepherdjerred.thestorm.sndbots.domain.live.BlockWork;
import com.shepherdjerred.thestorm.sndbots.domain.live.Errand;
import com.shepherdjerred.thestorm.sndbots.domain.live.Pilot;
import com.shepherdjerred.thestorm.sndbots.domain.live.Toil;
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
import java.util.function.Function;
import java.util.function.Supplier;

/**
 * Leads a battle's bots over the ground as it is, where the map their tactics plan on shows it as
 * it was. One bot at a time on each think worker.
 */
public final class Pilots implements Wayfinder {
  /** An enemy this near may be what keeps a bot where it is. */
  private static final double FIGHT = 5;

  /**
   * A way that ends this near a bot's post leads there. It is as good as on it, for a bot may dig
   * to its post but not to an enemy beside that.
   */
  private static final double THERE = 1;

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
  private final Function<CombatantId, Optional<BlockWork>> tools;
  private final Map<CombatantId, Led> bots = new ConcurrentHashMap<>();
  private final Map<CombatantId, Toil> toils = new ConcurrentHashMap<>();
  private final Byways byways = new Byways();
  private final Charts charts;
  private final LongAdder led = new LongAdder();
  private final LongAdder kept = new LongAdder();

  /** Where a bot is being sent, and whether that is its post. */
  private record Sent(Errand errand, boolean home) {}

  /** A bot's pilot, for the life it was given in. */
  private record Led(int life, Pilot pilot) {}

  /**
   * @param blocks the ground now
   * @param map the ground as it was, which shows the way where a search cannot see it
   * @param tools what a bot can dig and build now, if it is alive
   */
  public Pilots(
      Supplier<BlockView> blocks, NavGraph map, Function<CombatantId, Optional<BlockWork>> tools) {
    this.blocks = blocks;
    this.tools = tools;
    charts = new Charts(Optional.of(map), bot -> tools.apply(bot).isPresent());
  }

  /** What {@code bot} has to dig and build on its way, if anything. Any thread may ask. */
  public Optional<Toil> toil(CombatantId bot) {
    return Optional.ofNullable(toils.get(bot));
  }

  public Tally tally() {
    return new Tally(charts.searches(), charts.positions(), led.sum(), kept.sum());
  }

  @Override
  public Thought lead(Thought thought, Situation situation) {
    var decision = thought.decision();
    var pilot = pilot(decision);
    var sent = errand(thought, situation);
    if (sent.isEmpty()) pilot.rest();
    var going = sent.map(to -> go(pilot, to, thought, situation)).orElse(thought);
    publish(
        pilot,
        decision,
        new Shift.Body(situation.self(), situation.percept(), decision.lifeEpoch()));
    return going;
  }

  /**
   * The way to where a bot is sent. If that cannot be walked to it goes to its post instead, and
   * only for that may it dig: nobody tunnels after an enemy.
   */
  private Thought go(Pilot pilot, Sent sent, Thought thought, Situation situation) {
    var decision = thought.decision();
    var post = situation.slot().map(Slot::pos).map(Errand::new);
    var onFoot = scene(decision, situation, false);
    if (sent.home() || post.isEmpty()) {
      var scene = sent.home() ? scene(decision, situation, true) : onFoot;
      return by(pilot.lead(sent.errand(), scene), thought);
    }
    if (!pilot.atALoss(sent.errand(), onFoot)) {
      var way = pilot.lead(sent.errand(), onFoot);
      if (!pilot.atALoss(sent.errand(), onFoot)) return by(way, thought);
      pilot.rest();
    }
    return by(
        pilot.lead(post.orElseThrow(), scene(decision, situation, true)),
        thought.cutOff(sent.errand().end(), situation.now()));
  }

  private Thought by(Optional<List<Waypoint>> way, Thought thought) {
    (way.isPresent() ? led : kept).increment();
    return way.map(thought.decision()::going).map(thought::withDecision).orElse(thought);
  }

  private Pilot.Scene scene(Decision decision, Situation situation, boolean digs) {
    var self = situation.self();
    var fighting =
        decision
            .target()
            .flatMap(situation.snapshot()::combatant)
            .filter(enemy -> enemy.pos().distance(self.pos()) <= FIGHT)
            .isPresent();
    var hands =
        new Pilot.Hands(
            fighting,
            () ->
                Optional.of(self.id())
                    .filter(id -> digs)
                    .flatMap(tools)
                    .map(work ->
                        byways.spare(work, self.id(), situation.snapshot().alive(self.team()))));
    return new Pilot.Scene(self, situation.now(), blocks.get(), hands);
  }

  /**
   * Tells the body what work there is, and its friends which way it is going. They do not wait for
   * one that has put its work down to fight.
   */
  private void publish(Pilot pilot, Decision decision, Shift.Body body) {
    var bot = decision.bot();
    var toil = pilot.toil(decision.lifeEpoch());
    toil.ifPresentOrElse(work -> toils.put(bot, work), () -> toils.remove(bot));
    if (toil.isEmpty() || Shift.beset(body)) charts.leave(bot);
    byways.take(bot, pilot.ahead());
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
    if (lost) return post.map(Errand::new).map(errand -> new Sent(errand, true));
    return Optional.of(decision.waypoints())
        .filter(way -> !way.isEmpty())
        .map(way -> way.getLast().pos())
        .map(end ->
            new Sent(new Errand(end), post.filter(at -> at.distance(end) <= THERE).isPresent()));
  }
}
