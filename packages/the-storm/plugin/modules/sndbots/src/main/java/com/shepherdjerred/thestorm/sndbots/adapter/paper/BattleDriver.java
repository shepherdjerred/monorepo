package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.shepherdjerred.thestorm.snd.app.view.MatchState;
import com.shepherdjerred.thestorm.sndbots.app.BotProfile;
import com.shepherdjerred.thestorm.sndbots.app.BotThought;
import com.shepherdjerred.thestorm.sndbots.app.DecisionBoard;
import com.shepherdjerred.thestorm.sndbots.app.DecisionGate;
import com.shepherdjerred.thestorm.sndbots.app.ThinkLoop;
import com.shepherdjerred.thestorm.sndbots.app.battle.Danger;
import com.shepherdjerred.thestorm.sndbots.domain.battle.KeepClear;
import com.shepherdjerred.thestorm.sndbots.domain.battle.Pilots;
import com.shepherdjerred.thestorm.sndbots.domain.battle.Shift;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.perception.Percept;
import com.shepherdjerred.thestorm.sndbots.domain.perception.PerceptionState;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.Reflex;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.ReflexContext;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.ReflexInput;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.FrozenWatch;
import com.shepherdjerred.thestorm.sndbots.domain.world.WorldSnapshot;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Supplier;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;

/**
 * One tick of a battle's bots, as {@link BotTicker} runs a match's: show the think loop the world,
 * read its newest decisions and have each living body follow its own. Main thread only.
 */
final class BattleDriver {

  /** What a battle's bots run on. */
  record Parts(Minds minds, Limbs limbs, MatchSession session, ComponentLogger logger) {}

  /**
   * What decides for them.
   *
   * @param gate what a decision must pass to be followed
   * @param pilots what leads them over the ground
   * @param ground the ground as it is
   */
  record Minds(ThinkLoop loop, DecisionGate gate, Pilots pilots, Supplier<BlockView> ground) {}

  /** Their bodies, and what moves them. */
  record Limbs(Bodies bodies, BodyDriver driver) {}

  private record Frame(WorldSnapshot snapshot, DecisionBoard board) {}

  private final Parts parts;
  private final NaturalRegeneration regeneration = new NaturalRegeneration();
  private final Map<UUID, Boolean> grounded = new HashMap<>();
  private final StuckWatch stuck;
  private List<Danger> dangers = List.of();
  private Optional<BattleWork> work = Optional.empty();
  private long tick;
  private int frozen;
  private int rescued;

  BattleDriver(Parts parts) {
    this.parts = parts;
    this.stuck = new StuckWatch(parts.limbs().bodies());
  }

  int frozen() {
    return frozen;
  }

  int rescued() {
    return rescued;
  }

  /** Replaces what is about to blow up. */
  void avoid(List<Danger> next) {
    dangers = List.copyOf(next);
  }

  /** Lets the bots dig and build. */
  void work(BattleWork tools) {
    work = Optional.of(tools);
  }

  void tick(List<BotBody> bots, MatchState state) {
    tick++;
    settle(bots);
    var snapshot = parts.session().capture().capture(tick, state);
    parts.minds().loop().publish(snapshot);
    var frame = new Frame(snapshot, parts.minds().loop().board());
    for (var bot : bots) bot.profile().ifPresent(profile -> drive(bot, profile, frame));
  }

  /** What vanilla does for a player's body and nobody does for a bot's: hunger and landings. */
  private void settle(List<BotBody> bots) {
    Set<UUID> present = new HashSet<>();
    for (var bot : bots) {
      var entity = parts.limbs().bodies().entity(bot.uuid()).filter(body -> !body.isDead());
      if (entity.isEmpty()) continue;
      var body = entity.orElseThrow();
      present.add(bot.uuid());
      var stands = Grounding.FOOTPRINT.stands(body);
      var stood = Boolean.TRUE.equals(grounded.put(bot.uuid(), stands));
      if (stands && stood && body.getFallDistance() > 0) body.setFallDistance(0);
      regeneration.tick(body);
    }
    grounded.keySet().retainAll(present);
    stuck.retain(present);
    regeneration.retain(present);
  }

  private void drive(BotBody bot, BotProfile profile, Frame frame) {
    var self = frame.snapshot().combatant(profile.id());
    if (self.isEmpty() || !self.orElseThrow().alive()) return;
    var loop = parts.minds().loop();
    if (bot.takeRecoveryRequest()) loop.requestReplan(profile.id());
    var thought = frame.board().of(profile.id());
    var verdict = parts.minds().gate().judge(thought, profile.id(), loop.epoch(profile.id()), tick);
    if (verdict.stale()) loop.requestReplan(profile.id());
    var decision = verdict.decision();
    decision
        .routeFailure()
        .ifPresent(
            failure -> bot.requestMovementRecovery("UNREACHABLE: " + failure.problem(), tick));
    bot.followed(decision.planLabel(), tick - decision.snapshotTick());
    var percept =
        thought
            .map(BotThought::percept)
            .orElseGet(() -> new Percept(PerceptionState.EMPTY, List.of(), tick));
    var nav = parts.session().nav();
    var ground = parts.minds().ground().get();
    var shift =
        Shift.of(
            parts.minds().pilots().toil(profile.id()),
            decision,
            new Shift.Body(self.orElseThrow(), percept, loop.epoch(profile.id())),
            ground);
    var input =
        ReflexInput.of(self.orElseThrow(), frame.snapshot(), shift.decision(), percept)
            .fresh(ground);
    var context =
        new ReflexContext(
            ground,
            profile.levers(),
            PaperLoadouts.available(
                bot.loadout(profile.kit()), parts.limbs().bodies().entity(bot.uuid())),
            ReflexContext.Habits.of(profile.archetype(), profile.quirks()),
            Optional.of(nav));
    var step =
        KeepClear.heed(
            shift.over(bot.reflex(), Reflex.tick(bot.reflex(), input, context, bot.random())),
            self.orElseThrow().pos(),
            KeepClear.feared(dangers, bot.uuid()),
            ground);
    bot.reflex(step.state());
    watchFrozen(bot, profile, input);
    parts
        .limbs()
        .driver()
        .apply(
            bot,
            step.commands(),
            new BodyDriver.Navigation(
                parts.session().ids(), tick, Optional.of(nav.graph().bounds())));
    work.ifPresent(tools -> tools.tick(bot.uuid(), step.commands(), tick));
  }

  /** Has a bot stuck on its way rethink, and moves it to walkable ground if that fails too. */
  private void watchFrozen(BotBody bot, BotProfile profile, ReflexInput input) {
    var standing = stuck.observe(bot, input);
    if (standing.isEmpty()) return;
    frozen++;
    var ticks = standing.orElseThrow();
    parts
        .logger()
        .warn(
            "battlebots: {} stood frozen {} ticks at {}: {} ({}), last stuck {}",
            bot.name(),
            ticks,
            input.self().pos(),
            input.decision().option(),
            input.decision().planLabel(),
            bot.lastStuck().orElse("never"));
    parts.minds().loop().abandonPlan(profile.id());
    var graph = parts.session().nav().graph();
    FrozenWatch.rescue(ticks, input.self().pos(), graph)
        .ifPresent(feet -> {
          rescued++;
          var _ = stuck.move(bot, feet);
        });
  }
}
