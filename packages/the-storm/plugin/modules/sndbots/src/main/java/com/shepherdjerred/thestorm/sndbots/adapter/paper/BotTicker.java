package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.shepherdjerred.thestorm.snd.app.MatchView;
import com.shepherdjerred.thestorm.snd.app.view.MatchState;
import com.shepherdjerred.thestorm.snd.app.view.StreakItems;
import com.shepherdjerred.thestorm.sndbots.app.BotProfile;
import com.shepherdjerred.thestorm.sndbots.app.BotThought;
import com.shepherdjerred.thestorm.sndbots.app.DecisionBoard;
import com.shepherdjerred.thestorm.sndbots.app.DecisionGate;
import com.shepherdjerred.thestorm.sndbots.app.Governor;
import com.shepherdjerred.thestorm.sndbots.app.LoadTelemetry;
import com.shepherdjerred.thestorm.sndbots.app.ThinkLoop;
import com.shepherdjerred.thestorm.sndbots.app.ThinkStats;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.VoxelGrid;
import com.shepherdjerred.thestorm.sndbots.domain.perception.Percept;
import com.shepherdjerred.thestorm.sndbots.domain.perception.Perception;
import com.shepherdjerred.thestorm.sndbots.domain.perception.PerceptionState;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.ActiveJump;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.DoorShut;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.Reflex;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.ReflexContext;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.ReflexInput;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.StreakPlay;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.CratePlay;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.FrozenWatch;
import com.shepherdjerred.thestorm.sndbots.domain.world.BodyCommand;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.sndbots.domain.world.CrateView;
import com.shepherdjerred.thestorm.sndbots.domain.world.SummonView;
import com.shepherdjerred.thestorm.sndbots.domain.world.WorldSnapshot;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.LongSupplier;
import java.util.function.Supplier;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.entity.Player;

/**
 * The bots' one main-thread task, every tick while a match is live: capture the world, publish it
 * to the think loop, read the newest board, judge each thought, run every bot's reflex and apply
 * the commands to its body. Then the governor hears how long the server's recent ticks took and how
 * long the bot sections did. A bot's action can end the match synchronously; the tick then stops
 * driving bots, since its snapshot and board belong to the finished match. Main thread only.
 */
public final class BotTicker {

  /** The hotbar and the main inventory slots. */
  static final int HOTBAR_AND_STORAGE = 36;

  /** A blow this recent counts as being in a fight, so a crate wait yields. */
  private static final int HURT_TICKS = 15;

  /** A landed crate this close to the call, horizontally, is the one that was called in. */
  private static final double CRATE_WATCH = 8;

  /** A crate this close to where it was last seen is still that crate. */
  private static final double CRATE_STILL = 1.5;

  private final Roster roster;
  private final ThinkLoop loop;
  private final Governor governor;
  private final DecisionGate gate;
  private final BodyDriver driver;
  private final MatchView view;
  private final Supplier<long[]> tickTimes;
  private final LongSupplier nanoClock;
  private final LobbyTicker lobby;
  private final com.shepherdjerred.thestorm.snd.app.ObservationSource observations;
  private final com.shepherdjerred.thestorm.sndbots.app.learning.MatchLearning learning;
  private final TacticalObservations tactical;
  private final BondRuntime bonds;
  private final ComponentLogger logger;
  private boolean inLobby;
  private final ThinkStats staleness = new ThinkStats();
  private final ThinkStats sections = new ThinkStats();
  private final LoadTelemetry load = new LoadTelemetry();

  /** How long each bot body has stood still, to tell a frozen bot from one holding on purpose. */
  private final Map<UUID, FrozenWatch.State> stillness = new HashMap<>();

  /** Which bot bodies stood on solid ground last tick. */
  private final Map<UUID, Boolean> groundedLastTick = new HashMap<>();

  private final NaturalRegeneration regeneration = new NaturalRegeneration();

  private long tick;
  private Optional<BotChat> chat = Optional.empty();

  public void communication(BotChat communication) {
    chat = Optional.of(communication);
  }

  /**
   * What the ticker drives.
   *
   * @param roster the bots and the match session
   * @param loop the think loop
   * @param governor the load governor
   * @param gate the staleness gate
   * @param driver applies commands to bodies
   * @param view rwf's read model
   * @param tickTimes the server's recent tick times in nanoseconds
   * @param nanoClock a monotonic clock
   * @param lobby drives the bots before the match
   * @param observations what the learning harness observes
   * @param learning the learned policy's match state
   * @param tactical the tactical sight observations
   * @param logger the module logger, for bots found frozen in place
   */
  public record Parts(
      Roster roster,
      ThinkLoop loop,
      Governor governor,
      DecisionGate gate,
      BodyDriver driver,
      MatchView view,
      Supplier<long[]> tickTimes,
      LongSupplier nanoClock,
      LobbyTicker lobby,
      com.shepherdjerred.thestorm.snd.app.ObservationSource observations,
      com.shepherdjerred.thestorm.sndbots.app.learning.MatchLearning learning,
      TacticalObservations tactical,
      BondRuntime bonds,
      ComponentLogger logger) {}

  public BotTicker(Parts parts) {
    this.roster = parts.roster();
    this.loop = parts.loop();
    this.governor = parts.governor();
    this.gate = parts.gate();
    this.driver = parts.driver();
    this.view = parts.view();
    this.tickTimes = parts.tickTimes();
    this.nanoClock = parts.nanoClock();
    this.lobby = parts.lobby();
    this.observations = parts.observations();
    this.learning = parts.learning();
    this.tactical = parts.tactical();
    this.bonds = parts.bonds();
    this.logger = parts.logger();
  }

  /** The ticks run so far; the snapshot clock. */
  public long tick() {
    return tick;
  }

  public void resetLoadTelemetry() {
    load.reset(loop.stats().overruns());
  }

  public LoadTelemetry.Sample loadTelemetry() {
    return load.sample(loop.stats().overruns());
  }

  public LoadTelemetry.Sample drainLoadTelemetry() {
    return load.drain(loop.stats().overruns());
  }

  /** Decision age at the moment of following, in ticks, recent p95. */
  public double stalenessP95() {
    return staleness.percentileMillis(0.95) * 1_000_000;
  }

  /** How long the bot sections of recent ticks took, p95 in milliseconds. */
  public double sectionP95Millis() {
    return sections.percentileMillis(0.95);
  }

  public com.shepherdjerred.thestorm.sndbots.app.learning.MatchLearning.Metrics learningMetrics() {
    return learning.metrics();
  }

  /** One server tick. */
  public void run() {
    tick++;
    var runtime = Runtime.getRuntime();
    load.memory(runtime.totalMemory() - runtime.freeMemory(), runtime.maxMemory());
    learning.startTick(tick);
    if (view.current()
        .map(MatchState::of)
        .map(MatchState::phase)
        .filter(phase -> phase == MatchState.Phase.LIVE)
        .isEmpty()) chat.ifPresent(talk -> talk.tick(Optional.empty()));
    if (lobbyTick()) {
      return;
    }
    var session = roster.session();
    if (session.isEmpty() || !loop.inMatch()) {
      return;
    }
    var started = nanoClock.getAsLong();
    var state = view.current().map(MatchState::of);
    if (state.isEmpty() || state.orElseThrow().phase() != MatchState.Phase.LIVE) {
      return;
    }
    var match = session.orElseThrow();
    settleLandings();
    var snapshot = match.capture().capture(tick, state.orElseThrow());
    bonds.onTick(snapshot, match.ids());
    chat.ifPresent(talk -> talk.tick(Optional.of(snapshot)));
    var clouds = tactical.capture(loop, state.orElseThrow(), tick);
    roster.harness().captureTick(match.matchId(), tick);
    loop.publish(snapshot);
    var frame = new Frame(match, snapshot, loop.board(), clouds);
    load.record(snapshot, frame.board(), loop.profiles(), governor.level());
    for (var bot : roster.live()) {
      if (!sameMatch(match)) {
        // An earlier bot's action ended the match (a killing blow, a defuse) and rwf settled it
        // synchronously: the rest of this tick's snapshot and board belong to a finished match.
        break;
      }
      bot.profile().ifPresent(profile -> drive(bot, profile, frame));
    }
    if (sameMatch(match)) {
      roster.harness().finishTick(match.matchId(), tick);
      learning.finishTick(match.matchId(), tick);
    }
    var elapsed = nanoClock.getAsLong() - started;
    sections.record(elapsed);
    governor.observe(new Governor.Sample(msptP95(tickTimes.get()), elapsed / 1_000_000.0));
  }

  /**
   * Runs each bot body's food tick ({@link NaturalRegeneration}) and clears the fall distance of a
   * bot body that has stood on solid ground for two ticks. Vanilla resets it from its own collision
   * on-ground flag, which an NPC body without client movement does not refresh while standing
   * still, so a body could keep a landed fall's distance indefinitely and plan every route as a
   * fatal drop. The landing tick itself is left to vanilla, so a real fall still deals its damage.
   */
  private void settleLandings() {
    Set<UUID> present = new HashSet<>();
    for (var bot : roster.live()) {
      var entity = roster.bodies().entity(bot.uuid());
      if (entity.isEmpty()) continue;
      var body = entity.orElseThrow();
      present.add(bot.uuid());
      var grounded = SnapshotCapture.onGround(body);
      var wasGrounded = Boolean.TRUE.equals(groundedLastTick.put(bot.uuid(), grounded));
      if (grounded && wasGrounded && body.getFallDistance() > 0) body.setFallDistance(0);
      regeneration.tick(body);
    }
    groundedLastTick.keySet().retainAll(present);
    stillness.keySet().retainAll(present);
    regeneration.retain(present);
  }

  /**
   * Before the match the {@link LobbyTicker} drives the bots; once the lobby closes it is told so.
   * Returns whether this tick was a lobby tick.
   */
  private boolean lobbyTick() {
    var state = view.current().map(MatchState::of);
    var phase = state.map(MatchState::phase);
    var waiting = phase.filter(p -> p == MatchState.Phase.LOBBY || p == MatchState.Phase.COUNTDOWN);
    if (waiting.isPresent()) {
      inLobby = true;
      lobby.run(tick, state.orElseThrow());
      return true;
    }
    if (inLobby) {
      inLobby = false;
      lobby.leave();
    }
    return false;
  }

  /** Whether {@code match} is still the session in play; it ends when rwf settles the match. */
  private boolean sameMatch(MatchSession match) {
    return roster.session().map(MatchSession::matchId).filter(match.matchId()::equals).isPresent();
  }

  /** What every bot is driven from this tick: the session it started in, its world and board. */
  private record Frame(
      MatchSession match,
      WorldSnapshot snapshot,
      DecisionBoard board,
      List<com.shepherdjerred.thestorm.sndbots.domain.perception.SightCloud> clouds) {}

  private void drive(BotBody bot, BotProfile profile, Frame frame) {
    if (!view.isFighting(frame.match().matchId(), bot.uuid())) {
      return;
    }
    var snapshot = frame.snapshot();
    if (bot.takeRecoveryRequest()) {
      loop.requestReplan(profile.id());
    }
    var thought = frame.board().of(profile.id());
    var self = snapshot.combatant(profile.id());
    if (self.isEmpty() || !self.orElseThrow().alive()) {
      return;
    }
    if (!roster.harness().controlled(frame.match().matchId()) && thinned(bot, profile, snapshot)) {
      return;
    }
    var epoch = loop.epoch(profile.id());
    var verdict = gate.judge(thought, profile.id(), epoch, tick);
    if (verdict.stale()) {
      loop.requestReplan(profile.id());
    }
    var decision = verdict.decision();
    decision
        .routeFailure()
        .ifPresent(
            failure -> bot.requestMovementRecovery("UNREACHABLE: " + failure.problem(), tick));
    staleness.record(tick - decision.snapshotTick());
    bot.followed(decision.planLabel(), tick - decision.snapshotTick());
    var percept =
        thought
            .map(BotThought::percept)
            .orElseGet(() -> new Percept(PerceptionState.EMPTY, List.of(), tick));
    var input =
        ReflexInput.of(self.orElseThrow(), snapshot, decision, percept).withGapples(gapples(bot));
    var match = frame.match();
    input = freshTarget(input, match.nav().grid());
    input = obscureTarget(input, frame.clouds());
    input = roster.harness().input(match.matchId(), input, match.nav());
    var context = reflexContext(bot, profile, self.orElseThrow(), match);
    roster.bodies().entity(bot.uuid()).ifPresent(CrateGear::equip);
    if (communicating(bot, input, match)) return;
    var step = Reflex.tick(bot.reflex(), input, context, bot.random());
    bot.reflex(step.state());
    var controls =
        new com.shepherdjerred.thestorm.sndbots.app.CombatHarness.Frame(
            match.matchId(),
            bot.uuid(),
            epoch,
            input,
            input.target().map(target -> match.ids().uuid(target.id()).orElseThrow()),
            step,
            roster.harness().active(match.matchId())
                    || (learning.active(match.matchId())
                        && input.self().kit()
                            == com.shepherdjerred.thestorm.sndbots.domain.world.Kit.TROOPER)
                ? observations.capture(bot.uuid())
                : java.util.Optional.empty(),
            match.nav());
    var commands =
        roster.harness().active(match.matchId())
            ? roster.harness().commands(controls)
            : learning.commands(controls);
    watchFrozen(bot, profile, input, commands);
    if (callsStreak(bot, input)) {
      commands =
          java.util.stream.Stream.concat(
                  commands.stream(), java.util.stream.Stream.of(new BodyCommand.UseStreak()))
              .toList();
      bot.nextStreak(tick + StreakPlay.GAP_TICKS);
    }
    commands = steerCrate(bot, input, commands);
    driver.apply(
        bot,
        commands,
        new BodyDriver.Navigation(match.ids(), tick, Optional.of(match.nav().graph().bounds())));
    driver.shutDoorBehind(bot, escape(input, percept, bot));
  }

  private ReflexContext reflexContext(
      BotBody bot, BotProfile profile, CombatantView self, MatchSession match) {
    var controlled = roster.harness().controlled(match.matchId());
    var levers =
        controlled ? profile.levers() : bonds.effectiveLevers(bot.uuid(), profile.levers());
    var habits =
        controlled
            ? ReflexContext.Habits.NONE
            : ReflexContext.Habits.of(profile.archetype(), profile.quirks());
    return new ReflexContext(
        match.nav(),
        levers,
        PaperLoadouts.available(
            bot.loadout(self.kit()).withBowDraw(bot.fullDrawTicks()),
            roster.bodies().entity(bot.uuid())),
        habits);
  }

  /**
   * Reports a bot standing frozen while its decision sends it somewhere ({@link FrozenWatch}) and
   * has the think loop drop the plan it froze on, so the bot rethinks or recovers instead of
   * standing there for the rest of its plan's life. Frozen still at the next report, the body is
   * moved onto the nearest walkable node ({@link FrozenWatch#rescue}): a body that cannot take a
   * step re-plans the same way out.
   */
  private void watchFrozen(
      BotBody bot, BotProfile profile, ReflexInput input, List<BodyCommand> commands) {
    var step =
        FrozenWatch.observe(
            stillness.getOrDefault(bot.uuid(), FrozenWatch.State.START),
            input.self(),
            input.decision(),
            input.snapshot());
    stillness.put(bot.uuid(), step.state());
    if (step.frozen().isEmpty()) return;
    var decision = input.decision();
    var self = input.self();
    logger.warn(
        "sndbots: {} (bot {}, {}) stood frozen {} ticks at {} facing {}: option {} ({}), route {}"
            + " waypoints to {}, last body command {}, last movement problem {}, last stuck {};"
            + " dropping its plan",
        profile.personalityId(),
        profile.id().value(),
        profile.kit(),
        step.frozen().orElseThrow(),
        self.pos(),
        Math.round(self.yaw()),
        decision.option(),
        decision.planLabel(),
        decision.waypoints().size(),
        decision.waypoints().isEmpty() ? "-" : decision.waypoints().getLast(),
        commands.isEmpty() ? "none" : commands.getLast(),
        bot.lastMovementProblem().orElse("none"),
        bot.lastStuck().orElse("none"));
    loop.abandonPlan(profile.id());
    // A harness-controlled match measures the bots as they are.
    roster
        .session()
        .filter(match -> !roster.harness().controlled(match.matchId()))
        .flatMap(match ->
            FrozenWatch.rescue(step.frozen().orElseThrow(), self.pos(), match.nav().graph()))
        .ifPresent(feet -> rescue(bot, profile, self.pos(), feet));
  }

  /**
   * Moves a body that stayed frozen after its plan was dropped onto the walkable node at {@code
   * to}.
   */
  private void rescue(BotBody bot, BotProfile profile, Vec3 from, Vec3 to) {
    roster
        .bodies()
        .entity(bot.uuid())
        .ifPresent(player -> {
          var at = Places.at(player);
          var _ =
              roster
                  .bodies()
                  .move(
                      bot.uuid(),
                      new Location(
                          player.getWorld(), to.x(), to.y(), to.z(), at.getYaw(), at.getPitch()));
          stillness.remove(bot.uuid());
          logger.warn(
              "sndbots: {} (bot {}) still frozen after its plan was dropped; moved it {} blocks"
                  + " from {} onto the walkable node at {}",
              profile.personalityId(),
              profile.id().value(),
              Math.round(from.distance(to) * 100) / 100.0,
              from,
              to);
        });
  }

  /** What a body breaking contact weighs before pulling a door shut behind itself. */
  private static DoorShut.Escape escape(ReflexInput input, Percept percept, BotBody bot) {
    var self = input.self();
    return new DoorShut.Escape(
        self,
        input.decision(),
        bot.reflex().waypointIndex(),
        percept.visible(),
        input.snapshot().alive(self.team()).stream()
            .filter(ally -> !ally.id().equals(self.id()))
            .toList());
  }

  private boolean communicating(BotBody bot, ReflexInput input, MatchSession match) {
    if (chat.filter(talk -> communicationPaused(bot, input, talk)).isEmpty()) return false;
    driver.apply(
        bot,
        List.of(new BodyCommand.Stop()),
        new BodyDriver.Navigation(match.ids(), tick, Optional.of(match.nav().graph().bounds())));
    return true;
  }

  /**
   * Speech must yield to committed landing control and nearby fuse work: fuse work drops the line,
   * a jump or fall only holds it until the landing ({@link BodyActivity#defer}).
   */
  static boolean communicationPaused(BotBody bot, ReflexInput input, BodyActivity activity) {
    var fuse =
        switch (input.decision().option()) {
          case DEFUSE, ARM, HELP_ARM -> true;
          default -> false;
        };
    var working =
        fuse
            && input
                .decision()
                .bomb()
                .flatMap(input.snapshot()::bomb)
                .filter(bomb -> bomb.pos().distance(input.self().eye()) <= Reflex.BOMB_REACH)
                .isPresent();
    var airborne =
        bot.reflex()
            .activeJump()
            .filter(jump -> jump.stage() == ActiveJump.Stage.AIRBORNE)
            .isPresent();
    if (working) activity.cancel(bot.uuid());
    else if (airborne || input.self().traversal().fallDistance() > 0) activity.defer(bot.uuid());
    return activity.typing(bot.uuid());
  }

  /**
   * Refreshes a previously visible target, and every perceived enemy, only while the current sight
   * line remains clear. The perceived enemies are re-ordered nearest first by where they stand now.
   */
  static ReflexInput freshTarget(ReflexInput input, VoxelGrid grid) {
    var self = input.self().pos();
    return new ReflexInput(
        input.self(),
        input.snapshot(),
        input.decision(),
        input.target().flatMap(seen -> fresh(seen, input, grid)),
        input.gapplesLeft(),
        input.perceived().stream()
            .flatMap(seen -> fresh(seen, input, grid).stream())
            .sorted(java.util.Comparator.comparingDouble(enemy -> enemy.pos().distance(self)))
            .toList(),
        input.threat());
  }

  private static Optional<CombatantView> fresh(
      CombatantView seen, ReflexInput input, VoxelGrid grid) {
    // A killstreak creature is fought where it stands this tick, like a player.
    return input
        .snapshot()
        .combatant(seen.id())
        .or(() -> input.snapshot().summon(seen.id()).map(SummonView::asTarget))
        .filter(CombatantView::alive)
        .filter(enemy ->
            !enemy.invisible()
                || enemy.armorValue() > 0
                || enemy.pos().distance(input.self().pos()) <= Perception.INVISIBLE_NOTICE_RANGE
                || (enemy.lastHurtTick() >= 0
                    && input.snapshot().tick() - enemy.lastHurtTick()
                        <= Perception.HIT_FLASH_TICKS))
        .filter(enemy -> Perception.hasLineOfSight(grid, input.self().eye(), enemy));
  }

  private static ReflexInput obscureTarget(
      ReflexInput input,
      List<com.shepherdjerred.thestorm.sndbots.domain.perception.SightCloud> clouds) {
    java.util.function.Predicate<CombatantView> clear =
        enemy ->
            com.shepherdjerred.thestorm.sndbots.domain.perception.SightCloud.clear(
                clouds, input.self().eye(), enemy.eye());
    return new ReflexInput(
        input.self(),
        input.snapshot(),
        input.decision(),
        input.target().filter(clear),
        input.gapplesLeft(),
        input.perceived().stream().filter(clear).toList(),
        input.threat());
  }

  /**
   * At governor level 1 or more, a bot with no human within the isolation radius skips odd ticks.
   */
  private boolean thinned(BotBody bot, BotProfile profile, WorldSnapshot snapshot) {
    if (!governor.thinsIsolatedReflex() || (tick + profile.slot()) % 2 == 0) {
      return false;
    }
    var self = snapshot.require(profile.id());
    var radius = governor.settings().isolationRadius();
    for (var other : snapshot.combatants()) {
      var human = roster.isHuman(other.id());
      if (human && other.alive() && other.pos().distance(self.pos()) <= radius) {
        return false;
      }
    }
    return bot.profile().isPresent();
  }

  /** Whether {@code bot} calls in its carried streak now: a supply crate only where it is safe. */
  private boolean callsStreak(BotBody bot, ReflexInput input) {
    if (!StreakPlay.now(streaks(bot), input, bot.nextStreak())) {
      return false;
    }
    var supply = roster.bodies().entity(bot.uuid()).map(CrateGear::nextIsCrate).orElse(false);
    var safe =
        CratePlay.safeToCall(
            input.self(), input.perceived(), input.target(), input.snapshot().bombs());
    return StreakPlay.placeable(supply, safe);
  }

  /**
   * Steers a bot that just called in a supply crate: hold at the call until it lands, walk to it,
   * loot it in reach, and fight without forgetting it. The watch is set on the use tick, so this
   * runs from the tick after.
   */
  private List<BodyCommand> steerCrate(BotBody bot, ReflexInput input, List<BodyCommand> commands) {
    var watch = bot.crateWatch();
    if (watch.isEmpty()) {
      return commands;
    }
    var at = watch.orElseThrow();
    var own = ownCrate(input, bot, at);
    if (own.isPresent()) {
      bot.seeCrate(own.orElseThrow().pos());
    }
    var self = input.self();
    var hurt =
        self.lastHurtTick() >= 0 && input.snapshot().tick() - self.lastHurtTick() <= HURT_TICKS;
    var inReach =
        own.filter(crate -> crate.pos().distance(self.pos()) <= CratePlay.REACH).isPresent();
    var attention =
        CratePlay.attention(
            new CratePlay.Waiting(
                input.snapshot().tick(),
                bot.crateWatchUntil(),
                input.target().isPresent() || hurt,
                bot.crateSeen().isPresent(),
                own.isPresent(),
                inReach));
    return switch (attention) {
      case CLEAR -> {
        bot.clearCrateWatch();
        yield commands;
      }
      case FIGHT -> commands;
      case LOOT -> {
        driver.loot(bot, own.orElseThrow().pos());
        yield replaceMotion(commands, new BodyCommand.Stop());
      }
      case HOLD -> replaceMotion(commands, new BodyCommand.Stop());
      case APPROACH ->
          replaceMotion(commands, new BodyCommand.MoveToward(bot.crateSeen().orElse(at), false));
    };
  }

  private static Optional<CrateView> ownCrate(ReflexInput input, BotBody bot, Vec3 watch) {
    Optional<CrateView> best = Optional.empty();
    var bestDistance = Double.POSITIVE_INFINITY;
    for (var crate : input.snapshot().crates()) {
      if (!crate.owner().equals(input.self().id())) {
        continue;
      }
      var nearWatch = crate.pos().horizontalDistance(watch) <= CRATE_WATCH;
      var nearSeen =
          bot.crateSeen().filter(seen -> crate.pos().distance(seen) <= CRATE_STILL).isPresent();
      if (!nearWatch && !nearSeen) {
        continue;
      }
      var distance = crate.pos().distance(input.self().pos());
      if (distance < bestDistance) {
        best = Optional.of(crate);
        bestDistance = distance;
      }
    }
    return best;
  }

  private static List<BodyCommand> replaceMotion(List<BodyCommand> commands, BodyCommand motion) {
    return java.util.stream.Stream.concat(
            commands.stream()
                .filter(command ->
                    !(command instanceof BodyCommand.MoveToward)
                        && !(command instanceof BodyCommand.Stop)
                        && !(command instanceof BodyCommand.Jump)),
            java.util.stream.Stream.of(motion))
        .toList();
  }

  /** How many killstreak rewards called in from the sky {@code bot} carries. */
  private int streaks(BotBody bot) {
    return roster
        .bodies()
        .entity(bot.uuid())
        .map(entity -> {
          var count = 0;
          for (var slot = 0; slot < HOTBAR_AND_STORAGE; slot++) {
            var stack = entity.getInventory().getItem(slot);
            if (stack != null && StreakItems.DROPPED.contains(stack.getType().name())) {
              count += stack.getAmount();
            }
          }
          return count;
        })
        .orElse(0);
  }

  private int gapples(BotBody bot) {
    return roster.bodies().entity(bot.uuid()).map(BotTicker::countGapples).orElse(0);
  }

  private static int countGapples(Player entity) {
    var count = 0;
    var inventory = entity.getInventory();
    for (var slot = 0; slot < HOTBAR_AND_STORAGE; slot++) {
      var stack = inventory.getItem(slot);
      if (stack != null && stack.getType() == Material.GOLDEN_APPLE) {
        count += stack.getAmount();
      }
    }
    return count;
  }

  /** The 95th percentile of {@code nanos}, in milliseconds; zero when there are none. */
  static double msptP95(long[] nanos) {
    if (nanos.length == 0) {
      return 0;
    }
    var sorted = Arrays.copyOf(nanos, nanos.length);
    Arrays.sort(sorted);
    var index = Math.clamp((int) Math.ceil(0.95 * sorted.length) - 1, 0, sorted.length - 1);
    return sorted[index] / 1_000_000.0;
  }
}
