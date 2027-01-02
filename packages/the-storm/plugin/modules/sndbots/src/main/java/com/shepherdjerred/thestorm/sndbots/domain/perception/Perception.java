package com.shepherdjerred.thestorm.sndbots.domain.perception;

import static java.util.Comparator.comparingDouble;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.map.CellGrid;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Stimulus;
import com.shepherdjerred.thestorm.sndbots.domain.world.SummonView;
import com.shepherdjerred.thestorm.sndbots.domain.world.WorldSnapshot;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.random.RandomGenerator;

/**
 * Turns a snapshot into what one bot can tell about it. Sight needs the target inside the awareness
 * radius and field of view, in a region that can see the bot's, and one of three rays (eye, chest,
 * feet) clear of sight-blocking cells. Invisible players show only through worn armor, a fresh hit,
 * or a chance roll point blank. A crouched player is picked out only within half the awareness
 * radius. A standing enemy's name tag shows through walls, as the client draws it: within {@link
 * #NAME_TAG_RANGE} and the field of view it places the enemy exactly, though the bot cannot see,
 * and so cannot shoot, it, and keeps that sighting to itself rather than telling its team. Hidden
 * tags (invisible kits, worn disguises) and crouched players show nothing. Disguised players pass
 * as allies until caught. Sounds place their source with an error that grows with distance. A hit
 * on the bot itself tells it who struck and roughly from where: a melee attacker exactly, a shooter
 * with an error that grows with range. That places the attacker in memory and starts a {@link
 * Grudge}; where it goes afterwards the bot learns only by seeing or hearing it. Hostile killstreak
 * creatures are seen by the same sight rules; a creature's blow starts a grudge against the
 * creature, never its owner. Where the ground changes, sight goes by what stands now and not by
 * regions. A bot with wallhacks knows every revealed enemy within its awareness radius exactly,
 * through walls and behind it, and sees (so fights) those a real line reaches.
 */
public final class Perception {

  /** Half the horizontal field of view, in degrees. */
  public static final double HALF_FOV = 70;

  /** Anything closer than this is noticed even behind the bot. */
  public static final double POINT_BLANK = 1.5;

  /** Within this distance an invisible player may be noticed by chance each tick. */
  public static final double INVISIBLE_NOTICE_RANGE = 2.0;

  /** The per-tick chance of noticing an invisible player point blank. */
  public static final double INVISIBLE_NOTICE_CHANCE = 0.25;

  /** How many ticks after a hit an invisible player's damage flash shows them. */
  public static final long HIT_FLASH_TICKS = 10;

  /** Memory time constant, in ticks: confidence drops to 1/e after ten seconds. */
  public static final double TAU_TICKS = 200;

  /**
   * How far a bot reads a standing player's name tag through blocks. The client draws tags out to
   * the server's player tracking range (48 blocks by default), but a tag that far off is a few
   * pixels a player rarely picks out; bots read one within 32 blocks, so tags place nearby enemies
   * without pulling whole teams toward distant ones.
   */
  public static final double NAME_TAG_RANGE = 32;

  /** Confidence given to a position read off a name tag: exact, but the body is not in sight. */
  public static final double NAME_TAG_CONFIDENCE = 0.95;

  /**
   * The fraction of the awareness radius within which a crouched player is seen at all. Crouching
   * dims the name tag, hides it behind blocks and lowers the silhouette, so a sneaker is picked out
   * only at half the usual distance; up close nothing changes.
   */
  public static final double SNEAK_SIGHT = 0.5;

  /** Confidence given to a heard rather than seen position. */
  public static final double SOUND_CONFIDENCE = 0.6;

  /** An attacker this close struck in melee and is placed exactly. */
  public static final double MELEE_ATTRIBUTION = 4.5;

  /** A ranged attacker is placed within this fraction of its range: three blocks at thirty. */
  public static final double ATTRIBUTION_ERROR = 0.1;

  /** Confidence given to the place a hit came from. */
  public static final double ATTRIBUTION_CONFIDENCE = 0.9;

  /** How close a fuse click must be to one of our bombs to count as touching it. */
  private static final double BOMB_TOUCH_RANGE = 2.5;

  private static final double CHEST_HEIGHT = 0.9;
  private static final double FEET_HEIGHT = 0.1;

  private final SenseContext context;

  public Perception(SenseContext context) {
    this.context = context;
  }

  public SenseContext context() {
    return context;
  }

  /** The same senses over the ground as it is {@code now}, where that changes. */
  public Perception over(BlockView now) {
    return new Perception(context.over(now));
  }

  /** What {@code self} perceives of {@code snapshot}, carrying {@code state} forward. */
  public Percept perceive(
      PerceptionState state, CombatantView self, WorldSnapshot snapshot, RandomGenerator random) {
    var now = snapshot.tick();
    var suspicion = catchSpies(state.suspicion(), self, snapshot, state.heardThrough());
    var memory = state.memory();
    var visible = new ArrayList<CombatantView>();
    for (var other : snapshot.combatants()) {
      if (other.id().equals(self.id())) {
        continue;
      }
      if (!other.alive()) {
        memory = memory.forget(other.id());
        continue;
      }
      if (!isEnemy(self, other, suspicion)) {
        continue;
      }
      if (canSee(self, other, now, random) || wallhackSees(self, other)) {
        visible.add(other);
        memory =
            memory.remember(other.id(), new Sighting(other.pos(), other.vel(), now, 1, true, true));
      } else if (wallhackPlaces(self, other)) {
        memory =
            memory.remember(
                other.id(), new Sighting(other.pos(), other.vel(), now, 1, false, true));
      } else if (readsNameTag(self, other)) {
        memory =
            memory.remember(
                other.id(),
                new Sighting(other.pos(), other.vel(), now, NAME_TAG_CONFIDENCE, false, false));
      }
    }
    var frame = new Frame(self, snapshot, suspicion, state.heardThrough());
    memory = hear(memory, frame, random);
    var felt = feel(new Felt(memory, state.grudge()), frame, random);
    memory = felt.memory().prune(now, TAU_TICKS);
    var grudge = felt.grudge().filter(held -> held.activeAt(now));
    visible.sort(comparingDouble(other -> other.pos().distanceSquared(self.pos())));
    var heardThrough =
        snapshot.stimuli().isEmpty()
            ? state.heardThrough()
            : Math.max(state.heardThrough(), snapshot.stimuli().getLast().sequence());
    return new Percept(
        new PerceptionState(memory, suspicion, heardThrough, grudge),
        visible,
        now,
        summonsSeen(self, snapshot));
  }

  /** The hostile summons {@code self} sees, nearest first, by the same sight rules as players. */
  private List<SummonView> summonsSeen(CombatantView self, WorldSnapshot snapshot) {
    return snapshot.summons().stream()
        .filter(summon -> summon.hostileTo(self.team()))
        .filter(summon -> seesSummon(self, summon))
        .sorted(comparingDouble(summon -> summon.pos().distanceSquared(self.pos())))
        .toList();
  }

  private boolean seesSummon(CombatantView self, SummonView summon) {
    var distance = self.pos().distance(summon.pos());
    if (distance > context.levers().awarenessRadius()) {
      return false;
    }
    var toSummon = summon.centre().minus(self.eye());
    if (distance > POINT_BLANK
        && !toSummon.isZero()
        && self.facing().direction().angleTo(toSummon) > HALF_FOV) {
      return false;
    }
    return clearRay(context, self.eye(), summon.centre())
        || clearRay(context, self.eye(), summon.pos().plus(0, FEET_HEIGHT, 0));
  }

  /** Whether {@code other} is, as far as {@code self} can tell, an enemy. */
  public static boolean isEnemy(CombatantView self, CombatantView other, Suspicion suspicion) {
    return !other.appearsAlliedTo(self.team()) || suspicion.isRevealed(other.id());
  }

  private boolean canSee(
      CombatantView self, CombatantView other, long now, RandomGenerator random) {
    var distance = self.pos().distance(other.pos());
    var radius = context.levers().awarenessRadius() * (other.sneaking() ? SNEAK_SIGHT : 1);
    if (distance > radius) {
      return false;
    }
    if (other.invisible() && !betraysInvisibility(other, distance, now, random)) {
      return false;
    }
    if (distance > POINT_BLANK && !inFieldOfView(self, other)) {
      return false;
    }
    if (!regionsMightSee(self, other)) {
      return false;
    }
    return hasLineOfSight(context, self.eye(), other);
  }

  /**
   * Whether wallhacks reveal {@code other} to {@code self}: a revealed enemy within the full
   * awareness radius, whatever the field of view, regions, crouching or invisibility.
   */
  private boolean wallhackPlaces(CombatantView self, CombatantView other) {
    return context.revealed().contains(other.id())
        && self.pos().distance(other.pos()) <= context.levers().awarenessRadius();
  }

  /**
   * Whether wallhacks let {@code self} see {@code other} outright: revealed and with a real line to
   * it, so the bot fights only what it could hit. Behind a wall the enemy is placed, not seen.
   */
  private boolean wallhackSees(CombatantView self, CombatantView other) {
    return wallhackPlaces(self, other) && hasLineOfSight(context, self.eye(), other);
  }

  /**
   * Whether {@code self} reads {@code other}'s name tag through whatever stands between them: a
   * standing enemy whose tag shows and reads as an enemy's, within {@link #NAME_TAG_RANGE} and the
   * field of view.
   */
  private static boolean readsNameTag(CombatantView self, CombatantView other) {
    return !other.sneaking()
        && !other.nameHidden()
        && !other.invisible()
        // A disguised Spy's tag reads as one of ours, caught or not: it places no enemy.
        && !other.appearsAlliedTo(self.team())
        && self.pos().distance(other.pos()) <= NAME_TAG_RANGE
        && inFieldOfView(self, other);
  }

  private static boolean betraysInvisibility(
      CombatantView other, double distance, long now, RandomGenerator random) {
    if (other.armorValue() > 0) {
      return true;
    }
    if (other.lastHurtTick() >= 0 && now - other.lastHurtTick() <= HIT_FLASH_TICKS) {
      return true;
    }
    return distance <= INVISIBLE_NOTICE_RANGE && random.nextDouble() < INVISIBLE_NOTICE_CHANCE;
  }

  private static boolean inFieldOfView(CombatantView self, CombatantView other) {
    var toOther = other.eye().minus(self.eye());
    if (toOther.isZero()) {
      return true;
    }
    return self.facing().direction().angleTo(toOther) <= HALF_FOV;
  }

  private boolean regionsMightSee(CombatantView self, CombatantView other) {
    // Any wall the table was worked out from may be gone.
    if (!context.asBaked()) return true;
    var water = context.graph().water();
    // A submerged position may be far above or below its compressed portal's sampled region.
    if (water.contains(BlockPos.of(self.pos())) || water.contains(BlockPos.of(other.pos()))) {
      return true;
    }
    var mine = context.graph().nearestNode(self.pos());
    var theirs = context.graph().nearestNode(other.pos());
    if (mine.isEmpty() || theirs.isEmpty()) {
      return true;
    }
    var regions = context.regions();
    return regions.canSee(regions.regionOf(mine.getAsInt()), regions.regionOf(theirs.getAsInt()));
  }

  /** Whether any of the eye, chest or feet of {@code target} is visible from {@code eye}. */
  public static boolean hasLineOfSight(CellGrid grid, Vec3 eye, CombatantView target) {
    return grid.canSee(eye, target.eye())
        || grid.canSee(eye, target.pos().plus(0, CHEST_HEIGHT, 0))
        || grid.canSee(eye, target.pos().plus(0, FEET_HEIGHT, 0));
  }

  public static boolean hasLineOfSight(SenseContext context, Vec3 eye, CombatantView target) {
    return clearRay(context, eye, target.eye())
        || clearRay(context, eye, target.pos().plus(0, CHEST_HEIGHT, 0))
        || clearRay(context, eye, target.pos().plus(0, FEET_HEIGHT, 0));
  }

  private static boolean clearRay(SenseContext context, Vec3 from, Vec3 to) {
    return SightCloud.clear(context.clouds(), from, to) && context.grid().canSee(from, to);
  }

  /** One bot's view of one tick while hearing. */
  private record Frame(
      CombatantView self, WorldSnapshot snapshot, Suspicion suspicion, long heardThrough) {}

  private static Memory hear(Memory memory, Frame frame, RandomGenerator random) {
    var self = frame.self();
    var snapshot = frame.snapshot();
    var suspicion = frame.suspicion();
    var result = memory;
    for (var stimulus : snapshot.stimuliAfter(frame.heardThrough())) {
      if (stimulus.sequence() <= frame.heardThrough() || stimulus.source().isEmpty()) {
        continue;
      }
      var source = snapshot.combatant(stimulus.source().get());
      if (source.isEmpty()
          || source.get().id().equals(self.id())
          || !source.get().alive()
          || !isEnemy(self, source.get(), suspicion)) {
        continue;
      }
      var distance = self.pos().distance(stimulus.pos());
      var range = stimulus.radius();
      if (distance > range) {
        continue;
      }
      var error = stimulus.kind().baseError() * (distance / range);
      var heard = blur(stimulus.pos(), error, random);
      result =
          result.remember(
              source.get().id(),
              new Sighting(heard, Vec3.ZERO, stimulus.tick(), SOUND_CONFIDENCE, false, true));
    }
    return result;
  }

  /** What the bot feels: its memory and its grudge. */
  private record Felt(Memory memory, Optional<Grudge> grudge) {}

  /** Takes in the hits on the bot since it last perceived. */
  private static Felt feel(Felt before, Frame frame, RandomGenerator random) {
    var result = before;
    for (var stimulus : frame.snapshot().stimuliAfter(frame.heardThrough())) {
      var attacker = attackerOf(stimulus, frame);
      if (attacker.isPresent()) {
        result = attribute(result, frame, new Blow(stimulus.tick(), attacker.get()), random);
      }
      var summon = summonOf(stimulus, frame);
      if (summon.isPresent()) {
        result = bitten(result, frame, stimulus.tick(), summon.get());
      }
    }
    return result;
  }

  /** The hostile summon that struck the bot in {@code stimulus}, if it is a summon's hit on it. */
  private static Optional<SummonView> summonOf(Stimulus stimulus, Frame frame) {
    var self = frame.self();
    if (stimulus.kind() != Stimulus.Kind.HIT
        || stimulus.sequence() <= frame.heardThrough()
        || !stimulus.victim().map(self.id()::equals).orElse(false)) {
      return Optional.empty();
    }
    return stimulus
        .source()
        .flatMap(frame.snapshot()::summon)
        .filter(summon -> summon.hostileTo(self.team()));
  }

  /**
   * A summon's blow: the grudge names the creature, never its owner, and memory, which tracks
   * players, learns nothing. The creature stands next to the bot, where it can see it.
   */
  private static Felt bitten(Felt before, Frame frame, long tick, SummonView summon) {
    var at = frame.self().pos();
    var grudge =
        before
            .grudge()
            .map(held -> held.hitBy(summon.id(), tick, at))
            .orElseGet(() -> new Grudge(summon.id(), tick, at));
    return new Felt(before.memory(), Optional.of(grudge));
  }

  /**
   * The enemy player who struck the bot in {@code stimulus}, if it is a player's hit on the bot. A
   * summon's blow names the summon, never its owner, so a golem's blow never sends the bot after
   * the player who called it.
   */
  private static Optional<CombatantView> attackerOf(Stimulus stimulus, Frame frame) {
    var self = frame.self();
    if (stimulus.kind() != Stimulus.Kind.HIT
        || stimulus.sequence() <= frame.heardThrough()
        || !stimulus.victim().map(self.id()::equals).orElse(false)) {
      return Optional.empty();
    }
    return stimulus
        .source()
        .flatMap(frame.snapshot()::combatant)
        .filter(CombatantView::alive)
        .filter(source -> !source.id().equals(self.id()))
        .filter(source -> isEnemy(self, source, frame.suspicion()));
  }

  /** One hit on the bot: when it landed and who struck it. */
  private record Blow(long tick, CombatantView attacker) {}

  private static Felt attribute(Felt before, Frame frame, Blow blow, RandomGenerator random) {
    var self = frame.self();
    var attacker = blow.attacker();
    var distance = self.pos().distance(attacker.pos());
    var placed =
        distance <= MELEE_ATTRIBUTION
            ? attacker.pos()
            : blur(attacker.pos(), distance * ATTRIBUTION_ERROR, random);
    var memory =
        before
            .memory()
            .remember(
                attacker.id(),
                new Sighting(placed, Vec3.ZERO, blow.tick(), ATTRIBUTION_CONFIDENCE, false, true));
    var grudge =
        before
            .grudge()
            .map(held -> held.hitBy(attacker.id(), blow.tick(), self.pos()))
            .orElseGet(() -> new Grudge(attacker.id(), blow.tick(), self.pos()));
    return new Felt(memory, Optional.of(grudge));
  }

  private static Vec3 blur(Vec3 pos, double error, RandomGenerator random) {
    var angle = random.nextDouble() * 2 * Math.PI;
    var radius = Math.sqrt(random.nextDouble()) * error;
    return pos.plus(StrictMath.cos(angle) * radius, 0, StrictMath.sin(angle) * radius);
  }

  /**
   * Reveals disguised enemies that hit one of ours or clicked one of our bombs this tick. Only
   * evidence within the awareness radius counts.
   */
  private Suspicion catchSpies(
      Suspicion suspicion, CombatantView self, WorldSnapshot snapshot, long heardThrough) {
    var result = suspicion;
    for (var stimulus : snapshot.stimuliAfter(heardThrough)) {
      if (stimulus.source().isEmpty()
          || self.pos().distance(stimulus.pos()) > context.levers().awarenessRadius()) {
        continue;
      }
      var source = snapshot.combatant(stimulus.source().get());
      if (source.isEmpty() || !isDisguisedEnemy(self, source.get())) {
        continue;
      }
      if (isEvidence(stimulus, self, snapshot)) {
        result = result.reveal(source.get().id());
      }
    }
    return result;
  }

  private static boolean isDisguisedEnemy(CombatantView self, CombatantView other) {
    return other.disguised() && !other.team().equals(self.team());
  }

  private static boolean isEvidence(Stimulus stimulus, CombatantView self, WorldSnapshot snapshot) {
    return switch (stimulus.kind()) {
      case HIT -> stimulus.victim().map(victim -> hitOurs(victim, self, snapshot)).orElse(false);
      case FUSE_CLICK ->
          snapshot.bombsOf(self.team()).stream()
              .anyMatch(bomb -> bomb.pos().distance(stimulus.pos()) <= BOMB_TOUCH_RANGE);
      case FOOTSTEP, LAND, SPLASH, BOW_SHOT, EAT, FUSE_HISS -> false;
    };
  }

  private static boolean hitOurs(CombatantId victim, CombatantView self, WorldSnapshot snapshot) {
    return snapshot.combatant(victim).map(view -> view.team().equals(self.team())).orElse(false);
  }
}
