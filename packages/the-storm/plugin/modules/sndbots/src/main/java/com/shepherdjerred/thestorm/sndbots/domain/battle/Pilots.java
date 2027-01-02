package com.shepherdjerred.thestorm.sndbots.domain.battle;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.live.BlockWork;
import com.shepherdjerred.thestorm.sndbots.domain.live.Errand;
import com.shepherdjerred.thestorm.sndbots.domain.live.Pilot;
import com.shepherdjerred.thestorm.sndbots.domain.live.Reach;
import com.shepherdjerred.thestorm.sndbots.domain.live.Toil;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.record.DecisionTrace;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Situation;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Thought;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Wayfinder;
import com.shepherdjerred.thestorm.sndbots.domain.team.Slot;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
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
import java.util.function.UnaryOperator;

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

  /** A way that ends this near the player a bot goes along with leads to its place by them. */
  private static final double BY_THEM = 9;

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
  private final Stands stands = new Stands();
  private final Charts charts;
  private final LongAdder led = new LongAdder();
  private final LongAdder kept = new LongAdder();

  /** Where a bot is being sent, and whether that is its post. */
  private record Sent(Errand errand, boolean home) {}

  /** A bot's pilot and what it has given up, for the life it was given them in. */
  private record Led(int life, Pilot pilot, Doubt doubt, Chase chase) {}

  /**
   * @param blocks the ground now
   * @param map the ground as it was, which shows the way where a search cannot see it
   * @param tools what a bot can dig and build now, if it is alive
   */
  public Pilots(
      Supplier<BlockView> blocks,
      Surveyed.Chart map,
      Function<CombatantId, Optional<BlockWork>> tools) {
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
    var bot = bot(decision);
    var pilot = bot.pilot();
    var sent = errand(bot.chase(), thought, situation);
    if (sent.isEmpty()) pilot.rest();
    var going = sent.map(to -> go(bot, to, thought, situation)).orElse(thought);
    publish(
        pilot,
        decision,
        new Shift.Body(situation.self(), situation.percept(), decision.lifeEpoch()));
    return going;
  }

  /**
   * The way to where a bot is sent. If that cannot be walked to it goes to its post instead, and
   * only for that may it dig: nobody tunnels after an enemy. One that goes along with a player
   * stays as near them as it can, and digs only if it is itself shut in, wherever they are.
   */
  private Thought go(Led bot, Sent sent, Thought thought, Situation situation) {
    var pilot = bot.pilot();
    var decision = thought.decision();
    var post = post(situation).map(Errand::new);
    var onFoot = scene(decision, situation, false);
    var player = leader(situation).map(CombatantView::pos).map(Errand::new);
    var digs = player.isEmpty() || pilot.shutIn(sent.errand(), onFoot, Pockets.SMALL);
    UnaryOperator<Errand> home =
        errand -> {
          if (player.isEmpty()) return errand;
          return digs ? out(errand, onFoot) : beside(pilot, player.orElseThrow(), errand, onFoot);
        };
    if (sent.home() || post.isEmpty()) {
      var scene = scene(decision, situation, digs && sent.home());
      return by(pilot.lead(home.apply(sent.errand()), scene), thought);
    }
    var end = sent.errand().end();
    var atHome = scene(decision, situation, digs);
    if (bot.doubt().about(end, onFoot))
      return by(pilot.lead(home.apply(post.orElseThrow()), atHome), thought);
    if (!gone(pilot, sent.errand(), onFoot)) {
      var way = pilot.lead(sent.errand(), onFoot);
      if (!gone(pilot, sent.errand(), onFoot)) return by(way, thought);
      pilot.rest();
    }
    bot.doubt().lose(end, onFoot.blocks(), onFoot.tick());
    return by(
        pilot.lead(home.apply(post.orElseThrow()), atHome), thought.cutOff(end, situation.now()));
  }

  /**
   * Where a bot that is not to dig goes to be with {@code player}: {@code errand}, which is its
   * place at their side, if it can get to them. It does not leave where it waits near them for that
   * until they have been in reach for a while.
   */
  private Errand beside(Pilot pilot, Errand player, Errand errand, Pilot.Scene scene) {
    return wait(pilot, player, scene)
        .or(() -> wait(pilot, errand, scene))
        .or(() ->
            stands
                .lately(scene.self().id(), scene.tick())
                .map(cell -> new Errand(cell.feet()))
                .filter(stand -> stand.end().distance(player.end()) <= BY_THEM))
        .orElse(errand);
  }

  /** If a bot cannot walk to {@code errand}, where it waits, as near it as it can get. */
  private Optional<Errand> wait(Pilot pilot, Errand errand, Pilot.Scene scene) {
    return pilot
        .around(errand, scene)
        .flatMap(reach -> {
          var stand = stand(errand, reach, scene);
          if (reach.exact()) return stand;
          // There may be a gap on the way there by now.
          return stand
              .flatMap(there -> pilot.lacks(there, scene))
              .flatMap(here -> stand(errand, here, scene))
              .or(() -> stand);
        });
  }

  /** Where in {@code around} a bot waits to get to {@code errand}. */
  private Optional<Errand> stand(Errand errand, Reach around, Pilot.Scene scene) {
    return stands
        .take(scene.self().id(), errand.end(), around, scene.tick())
        .map(cell -> new Errand(cell.feet()));
  }

  /**
   * Where a bot that is shut in digs to: {@code errand}, unless that is somewhere small and shut
   * too, such as the top of a pillar, or is off the field. Then it is the open ground by it, and
   * the bot is out.
   */
  private Errand out(Errand errand, Pilot.Scene scene) {
    var end = BlockPos.of(errand.end());
    var near = scene.blocks().bounds().nearest(end);
    if (near.equals(end) && !charts.pocketed(errand.end(), scene.blocks(), scene.tick()))
      return errand;
    return charts.open(near.feet(), scene.blocks(), scene.tick()).map(Errand::new).orElse(errand);
  }

  /** Whether {@code errand} cannot be walked to, as far as anybody knows. */
  private boolean gone(Pilot pilot, Errand errand, Pilot.Scene scene) {
    return pilot.atALoss(errand, scene)
        || charts.shut(scene.self().pos(), errand.end(), scene.blocks(), scene.tick());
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

  private Led bot(Decision decision) {
    return bots.compute(
        decision.bot(),
        (id, before) ->
            before != null && before.life() == decision.lifeEpoch()
                ? before
                : new Led(
                    decision.lifeEpoch(), new Pilot(id.value(), charts), new Doubt(), new Chase()));
  }

  /** The living player the bot goes along with, if it does. */
  private static Optional<CombatantView> leader(Situation situation) {
    return situation
        .slot()
        .filter(Slot::led)
        .flatMap(Slot::buddy)
        .flatMap(situation.snapshot()::combatant)
        .filter(CombatantView::alive);
  }

  /** Where a bot belongs: by the player it goes along with, or where its slot is. */
  private static Optional<Vec3> post(Situation situation) {
    return leader(situation).map(CombatantView::pos).or(() -> situation.slot().map(Slot::pos));
  }

  /**
   * Where a bot is being sent. One whose tactics are at a loss on their map goes on after the enemy
   * it was after, if they are near, and otherwise to its post: the steps they have it take to get
   * back onto the map lead nowhere once the ground has changed. Of a way they planned only the end
   * counts: the points on it are from the map as it was, and may be where nobody can get to now, or
   * a long way round.
   */
  private static Optional<Sent> errand(Chase chase, Thought thought, Situation situation) {
    var decision = thought.decision();
    var lost =
        decision.option() == Option.RECOVER
            || decision.routeFailure().isPresent()
            || thought.trace().movement().recovery() != DecisionTrace.Recovery.NONE;
    var post = post(situation);
    var player = leader(situation).map(CombatantView::pos);
    var near = player.isPresent() ? BY_THEM : THERE;
    if (lost)
      return chase
          .on(situation, player)
          .map(enemy -> new Sent(new Errand(enemy), false))
          .or(() -> post.map(Errand::new).map(errand -> new Sent(errand, true)));
    var goal =
        Optional.of(decision.waypoints())
            .filter(way -> !way.isEmpty())
            .map(way -> way.getLast().pos());
    goal.ifPresent(end -> chase.sent(decision.option(), end, situation.now()));
    return goal.map(
        end -> new Sent(new Errand(end), post.filter(at -> at.distance(end) <= near).isPresent()));
  }
}
