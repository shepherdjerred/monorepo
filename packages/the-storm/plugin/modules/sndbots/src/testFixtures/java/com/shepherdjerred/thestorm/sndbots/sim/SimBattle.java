package com.shepherdjerred.thestorm.sndbots.sim;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.sndbots.adapter.content.PersonalityFiles;
import com.shepherdjerred.thestorm.sndbots.adapter.content.SndBotsConfig;
import com.shepherdjerred.thestorm.sndbots.app.BotProfile;
import com.shepherdjerred.thestorm.sndbots.app.BotThought;
import com.shepherdjerred.thestorm.sndbots.app.DecisionBoard;
import com.shepherdjerred.thestorm.sndbots.app.DecisionGate;
import com.shepherdjerred.thestorm.sndbots.app.Doctrine;
import com.shepherdjerred.thestorm.sndbots.app.Governor;
import com.shepherdjerred.thestorm.sndbots.app.ThinkLoop;
import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.sndbots.app.battle.Danger;
import com.shepherdjerred.thestorm.sndbots.app.battle.Order;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.sndbots.domain.battle.FrontDealer;
import com.shepherdjerred.thestorm.sndbots.domain.battle.KeepClear;
import com.shepherdjerred.thestorm.sndbots.domain.battle.Pilots;
import com.shepherdjerred.thestorm.sndbots.domain.battle.Surveyed;
import com.shepherdjerred.thestorm.sndbots.domain.difficulty.LeverCurves;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Facing;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.live.BlockWork;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.perception.Percept;
import com.shepherdjerred.thestorm.sndbots.domain.perception.PerceptionState;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Personality;
import com.shepherdjerred.thestorm.sndbots.domain.personality.PersonalityCatalog;
import com.shepherdjerred.thestorm.sndbots.domain.record.TraceHash;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.Reflex;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.ReflexContext;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.ReflexInput;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.FrozenWatch;
import com.shepherdjerred.thestorm.sndbots.domain.team.Slot;
import com.shepherdjerred.thestorm.sndbots.domain.world.BodyCommand;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.Kit;
import com.shepherdjerred.thestorm.sndbots.domain.world.MatchPhase;
import com.shepherdjerred.thestorm.sndbots.domain.world.PoisonView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Quiver;
import com.shepherdjerred.thestorm.sndbots.domain.world.TeamId;
import com.shepherdjerred.thestorm.sndbots.domain.world.WorldSnapshot;
import java.nio.file.Path;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Random;
import java.util.Set;
import java.util.SplittableRandom;
import java.util.UUID;
import java.util.function.Supplier;

/**
 * A battle without a Minecraft server: the bots of {@link BattleBots} on ground made of a {@link
 * BlockGrid}. They think with the plugin's own think loop, take orders from its own {@link
 * FrontDealer} and have their steps checked by its own movement rules; only the bodies, the blows
 * and the blocks are simulated. Everything runs on the calling thread, a tick at a time, and the
 * same seed gives the same battle.
 *
 * <p>The blocks may change between ticks. Bodies meet the change at once; the map the bots plan on
 * does not change, just as on the server.
 */
public final class SimBattle implements BattleBots.Battle {

  /** What the bots are made of, from the plugin's own configuration. */
  public record Brains(SndBotsConfig config, PersonalityCatalog personalities) {

    /** The configuration shipped in {@code directory}, the plugin's data directory. */
    public static Brains shipped(Path directory) {
      return new Brains(
          ConfigFiles.load(directory.resolve("sndbots.yml"), SndBotsConfig.class),
          PersonalityFiles.load(directory));
    }
  }

  /** A weapon: what a full swing of it does, and how many it makes a second. */
  public record Blade(double damage, double swingsPerSecond) {}

  /**
   * What a fighter wears and wields.
   *
   * @param armor armour points
   * @param toughness armour toughness
   * @param blade what it strikes with
   * @param tools how fast its pickaxe, shovel and axe are at what they are made for; 1 for none
   */
  public record Arms(int armor, int toughness, Blade blade, double tools) {

    /** Bare fists. */
    public static final Arms NOTHING = new Arms(0, 0, new Blade(1, 4), 1);
  }

  /** A bot no further than this from where it was sent is as good as there, in blocks. */
  public static final double NEAR = 8;

  private final Surveyed survey;
  private final long seed;
  private final ThinkLoop loop;
  private final DecisionGate gate;
  private final FrontDealer dealer;
  private final Pilots pilots;
  private final ArrayDeque<Personality> muster;
  private final Map<UUID, SimFighter> fighters = new LinkedHashMap<>();
  private final Sounds sounds = new Sounds();
  private final BlockGrid blocks;
  private final SimMover mover;
  private final SimCombat combat;
  private final SimWork work;
  private final List<UUID> rescued = new ArrayList<>();
  private List<Danger> dangers = List.of();
  private TraceHash hash = TraceHash.EMPTY;
  private long tick;
  private int frozen;
  private long stuckTicks;
  private double walked;
  private double shortest;
  private long sentTicks;
  private long nearTicks;
  private long thinkNanos;

  /**
   * @param brains what the bots are made of
   * @param survey the map they plan on
   * @param ground what they really walk on, which the caller may change between ticks
   * @param seed what everything random follows from
   */
  public SimBattle(Brains brains, Surveyed survey, Quarry ground, long seed) {
    this.survey = survey;
    this.seed = seed;
    var config = brains.config();
    loop =
        new ThinkLoop(
            new ThinkLoop.Parts(
                new InlinePool(),
                config.thinkRates(),
                new Governor(config.governor().toSettings()),
                (trace, decision) -> hash = hash.add(trace).add(decision),
                System::nanoTime));
    gate = new DecisionGate(config.think().maxDecisionAgeTicks());
    dealer = new FrontDealer(survey.ground().posts(), id -> fighter(id).profile.id());
    var random = new SplittableRandom(seed);
    var roster = new ArrayList<>(brains.personalities().active());
    Collections.shuffle(roster, Random.from(random.split()));
    muster = new ArrayDeque<>(roster);
    this.blocks = ground.blocks();
    mover = new SimMover(blocks);
    combat = new SimCombat(blocks, fighters.values(), sounds, random.split());
    work = new SimWork(ground, combat);
    pilots = new Pilots(blocks::now);
    loop.beginMatch(
        seed, survey.nav(), new Doctrine(Optional.of(dealer), pilots, Optional.of(blocks())));
  }

  /** The same, on {@code blocks} that are all made of earth. */
  public SimBattle(Brains brains, Surveyed survey, BlockGrid blocks, long seed) {
    this(brains, survey, Quarry.earth(blocks), seed);
  }

  @Override
  public BattleBots.Soldier enlist(BattleBots.Recruit recruit) {
    requireSide(recruit.side());
    var personality = muster.poll();
    if (personality == null) throw new IllegalStateException("no personality left to enlist");
    var number = fighters.size();
    var profile =
        new BotProfile(
            new CombatantId(number),
            number,
            personality.id(),
            new TeamId(recruit.side()),
            recruit.archer() ? Kit.LONGBOW : Kit.BERSERKER,
            LeverCurves.at(recruit.skill(), personality.leverOffsets()),
            personality.style(),
            personality.roles(),
            personality.archetype(),
            personality.quirks(),
            Set.of());
    var fighter =
        new SimFighter(
            new UUID(0, number), recruit.side(), profile, ThinkLoop.seed(seed, number, 0));
    fighters.put(fighter.uuid, fighter);
    loop.register(profile);
    var hands = fighter.hands();
    return new BattleBots.Soldier(
        fighter.uuid,
        personality.name(),
        new BattleBots.Hands(
            hands.swordSlot(), hands.hasBow() ? Optional.of(hands.bowSlot()) : Optional.empty()));
  }

  private void requireSide(String side) {
    if (!survey.field().bases().containsKey(side)) {
      throw new IllegalArgumentException("no side " + side + " in this battle");
    }
  }

  private SimFighter fighter(UUID id) {
    var fighter = fighters.get(id);
    if (fighter == null) throw new IllegalArgumentException("no bot " + id + " in this battle");
    return fighter;
  }

  @Override
  public void spawn(UUID id, Spot at) {
    var fighter = fighter(id);
    finish(fighter);
    fighter.live(new Vec3(at.x(), at.y(), at.z()));
    work.begin(fighter);
    loop.bumpEpoch(fighter.profile.id());
  }

  /** Arms the living bot {@code id}; an archer shoots {@code arrows}. */
  public void arm(UUID id, Arms arms, int arrows) {
    var fighter = fighter(id);
    fighter.arms = arms;
    fighter.body.armor = arms.armor();
    fighter.body.quiver = Quiver.of(fighter.hands().hasBow() ? arrows : 0);
  }

  /**
   * Sets off a blast of {@code power}, on the scale where TNT is 4, which hurts everybody in reach
   * whatever their side, and kills its {@code carrier}. It breaks no blocks: that is the caller's
   * to do, afterwards.
   */
  public void blast(Vec3 at, double power, Optional<UUID> carrier) {
    combat.blast(at, power, tick);
    carrier
        .map(id -> fighter(id).body)
        .filter(body -> body.alive)
        .ifPresent(body -> body.hurt(body.health + body.absorption, tick));
  }

  @Override
  public boolean alive(UUID id) {
    return fighter(id).body.alive;
  }

  @Override
  public void join(UUID human, String side) {
    throw new UnsupportedOperationException("nobody plays in a simulated battle");
  }

  @Override
  public void leave(UUID human) {
    throw new UnsupportedOperationException("nobody plays in a simulated battle");
  }

  @Override
  public void unleash(UUID entity, BattleBots.Beast beast, String side) {
    throw new UnsupportedOperationException("creatures are not simulated");
  }

  @Override
  public void orders(String side, List<Order> orders) {
    requireSide(side);
    dealer.orders(new TeamId(side), orders);
  }

  @Override
  public void avoid(List<Danger> dangers) {
    this.dangers = List.copyOf(dangers);
  }

  /** Does nothing: whatever changes the ground here changes the blocks bots read, too. */
  @Override
  public void changed(Spot at) {}

  @Override
  public BattleBots.Vitals vitals() {
    return new BattleBots.Vitals(frozen, rescued.size(), 0, 0);
  }

  @Override
  public void close() {
    fighters.values().forEach(this::finish);
    loop.close();
  }

  /** Every fighter as it is now, in the order they enlisted. */
  public List<Sighting> sightings() {
    return fighters.values().stream().map(Sighting::of).toList();
  }

  public Tally tally() {
    return new Tally(
        new Tally.Trouble(stuckTicks, frozen, List.copyOf(rescued)),
        new Tally.Mileage(walked, shortest, sentTicks, nearTicks),
        pilots.tally(),
        thinkNanos);
  }

  /** What was decided and where everybody went, as one number: two alike battles share it. */
  public long hash() {
    return hash.value();
  }

  /** What {@code id} can dig and build now, as the server's battles say it; empty once dead. */
  public Optional<BlockWork> work(CombatantId id) {
    return work.of(id);
  }

  /** What the ground is made of now, as the server's battles give it to their bots. */
  public Supplier<BlockView> blocks() {
    return blocks::now;
  }

  /** Runs one tick, a twentieth of a second. */
  public void tick() {
    tick++;
    blocks.publish();
    work.look(fighters.values(), tick);
    var snapshot = snapshot();
    // The server reads the newest plans the moment it has asked for the next, so it follows those
    // of the tick before.
    var board = loop.board();
    var started = System.nanoTime();
    loop.publish(snapshot);
    thinkNanos += System.nanoTime() - started;
    for (var fighter : fighters.values()) {
      fighter.body.previousPos = fighter.body.pos;
      if (fighter.body.alive) drive(fighter, new Frame(snapshot, board));
    }
    for (var fighter : fighters.values()) {
      if (fighter.body.alive) live(fighter);
    }
    combat.flyArrows(tick);
  }

  private record Frame(WorldSnapshot snapshot, DecisionBoard board) {}

  private WorldSnapshot snapshot() {
    var views =
        fighters.values().stream()
            .map(fighter -> {
              var body = fighter.body;
              return body.view(tick).withMotion(body.sprinting, mover.stands(body));
            })
            .toList();
    return new WorldSnapshot(
        tick,
        MatchPhase.LIVE,
        views,
        List.of(),
        PoisonView.NONE,
        survey.nav().mapId(),
        sounds.at(tick),
        List.of(),
        List.of(),
        List.of(),
        List.of());
  }

  /** Has one bot act on its newest plan, step for step as the server's battle driver does. */
  private void drive(SimFighter bot, Frame frame) {
    var id = bot.profile.id();
    if (bot.takeRecoveryRequest()) loop.requestReplan(id);
    var thought = frame.board().of(id);
    var verdict = gate.judge(thought, id, loop.epoch(id), tick);
    if (verdict.stale()) loop.requestReplan(id);
    var decision = verdict.decision();
    if (decision.routeFailure().isPresent()) bot.requestRecovery(tick);
    var percept =
        thought
            .map(BotThought::percept)
            .orElseGet(() -> new Percept(PerceptionState.EMPTY, List.of(), tick));
    var ground = blocks.now();
    var input =
        ReflexInput.of(frame.snapshot().require(id), frame.snapshot(), decision, percept)
            .fresh(ground);
    var habits = ReflexContext.Habits.of(bot.profile.archetype(), bot.profile.quirks());
    var context =
        new ReflexContext(
            ground, bot.profile.levers(), bot.loadout(), habits, Optional.of(survey.nav()));
    var step =
        KeepClear.heed(
            Reflex.tick(bot.reflex, input, context, bot.random),
            bot.body.pos,
            KeepClear.feared(dangers, bot.uuid),
            ground);
    bot.reflex = step.state();
    bot.follow(input);
    var post = post(bot, frame.board());
    post.ifPresent(at -> {
      sentTicks++;
      if (at.distance(bot.body.pos) <= NEAR) nearTicks++;
    });
    travel(bot, post.filter(at -> bot.bound() && !bot.fighting));
    watchFrozen(bot, input);
    act(bot, step.commands());
    work.act(bot, step.commands());
  }

  private Optional<Vec3> post(SimFighter bot, DecisionBoard board) {
    var plan = board.plans().get(bot.profile.team());
    if (plan == null) return Optional.empty();
    var key = plan.assignment().get(bot.profile.id());
    return plan.slots().stream().filter(slot -> slot.key().equals(key)).map(Slot::pos).findFirst();
  }

  /** Measures a bot's way to {@code goal} against the shortest one. */
  private void travel(SimFighter bot, Optional<Vec3> goal) {
    if (goal.isPresent() && bot.journey.filter(way -> way.towards(goal.orElseThrow())).isPresent())
      return;
    finish(bot);
    bot.journey = goal.map(to -> new Journey(bot.body.pos, to, 0));
  }

  private void finish(SimFighter bot) {
    bot.journey.ifPresent(way ->
        way.shortest(survey.nav().graph(), bot.body.pos)
            .ifPresent(length -> {
              walked += way.walked();
              shortest += length;
            }));
    bot.journey = Optional.empty();
  }

  private void watchFrozen(SimFighter bot, ReflexInput input) {
    var step = FrozenWatch.observe(bot.stillness, input.self(), input.decision(), input.snapshot());
    bot.stillness = step.state();
    if (step.frozen().isEmpty()) return;
    frozen++;
    loop.abandonPlan(bot.profile.id());
    FrozenWatch.rescue(step.frozen().orElseThrow(), input.self().pos(), survey.nav().graph())
        .ifPresent(feet -> {
          rescued.add(bot.uuid);
          bot.body.pos = feet;
          bot.body.previousPos = feet;
          bot.stillness = FrozenWatch.State.START;
        });
  }

  private void act(SimFighter bot, List<BodyCommand> commands) {
    for (var command : commands) {
      if (command instanceof BodyCommand.Look(var yaw, var pitch)) {
        bot.body.look = new Facing(yaw, pitch);
      }
    }
    var steered = true;
    for (var command : commands) {
      if (command instanceof BodyCommand.MoveToward movement) {
        steered = mover.move(bot, movement, tick);
      } else if (command instanceof BodyCommand.Jump && !steered) {
        bot.balk(tick);
      } else {
        act(bot, command);
      }
    }
  }

  private void act(SimFighter bot, BodyCommand command) {
    switch (command) {
      case BodyCommand.Stop _ -> mover.stop(bot);
      case BodyCommand.Jump(var hop) -> {
        if (hop) mover.hop(bot, tick);
        else mover.jump(bot, tick);
      }
      case BodyCommand.Sneak(var sneaking) -> bot.body.sneaking = sneaking;
      case BodyCommand.SelectSlot(var slot) -> combat.select(bot, slot, tick);
      case BodyCommand.Attack(var target) -> combat.swing(bot, target, tick);
      case BodyCommand.StartUse _ -> combat.raise(bot, tick);
      case BodyCommand.ReleaseUse _ -> combat.loose(bot, tick);
      case BodyCommand.CancelUse _ -> combat.lower(bot);
      // Looks, steps and work are seen to elsewhere; the rest the server's battles refuse.
      case BodyCommand.Look _,
          BodyCommand.MoveToward _,
          BodyCommand.Break _,
          BodyCommand.Place _,
          BodyCommand.Swing _,
          BodyCommand.Consume _,
          BodyCommand.ClickBomb _,
          BodyCommand.UseKit _,
          BodyCommand.UseStreak _,
          BodyCommand.UseAbility _ -> {}
    }
  }

  /** What a tick does to a body by itself: it moves, makes noise, tires and heals. */
  private void live(SimFighter bot) {
    var body = bot.body;
    var stood = mover.stands(body);
    var from = body.pos;
    mover.settle(bot, tick);
    var moved = from.horizontalDistance(body.pos);
    bot.journey = bot.journey.map(way -> way.further(moved));
    if (body.sprinting) bot.stomach.tire(Stomach.SPRINTING * moved);
    stuckTicks += bot.stuck.tick(body.pos, bot.bound() && !bot.fighting);
    hash = hash.addDouble(body.pos.x()).addDouble(body.pos.y()).addDouble(body.pos.z());
    if (!body.alive) return;
    if (mover.stands(body)) sounds.walked(body, stood, moved, tick);
    var most = body.traversal.maxHealth();
    body.health = Math.min(most, body.health + bot.stomach.tick(body.health < most));
  }
}
